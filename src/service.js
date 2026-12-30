import {
  createHash,
  randomBytes,
  timingSafeEqual,
  randomUUID,
} from "node:crypto";
import { UnauthorizedException, ForbiddenException } from "@nestjs/common";
import { algorithms } from "./algorithms.js";
const digest = (value) => createHash("sha256").update(value).digest();
export class LimitService {
  constructor(repo, redis, admin) {
    this.repo = repo;
    this.redis = redis;
    this.admin = digest(admin);
    for (const [name, lua] of Object.entries(algorithms))
      redis.defineCommand("consume_" + name, { numberOfKeys: 1, lua });
  }
  authorize(key) {
    if (!key) throw new UnauthorizedException();
    if (!timingSafeEqual(this.admin, digest(key)))
      throw new ForbiddenException();
  }
  async create(data) {
    const key = randomBytes(32).toString("hex");
    const client = await this.repo.create({
      ...data,
      digest: digest(key).toString("hex"),
    });
    return { ...client, key };
  }
  async consume(key) {
    if (!key) throw new UnauthorizedException();
    const client = await this.repo.lookup(digest(key).toString("hex"));
    if (!client || client.revoked) throw new UnauthorizedException();
    const { algorithm, capacity, seconds, version } = client.policy;
    const counter = "quota:" + client.id + ":" + version;
    const [ok, remaining, reset, retry] = await this.redis[
      "consume_" + algorithm
    ](counter, capacity, seconds * 1000, randomUUID());
    return {
      allowed: !!ok,
      algorithm,
      limit: capacity,
      remaining,
      reset: Math.ceil(reset / 1000),
      retry: Math.ceil(retry / 1000),
    };
  }
  async health() {
    await Promise.all([this.repo.db.$queryRaw`SELECT 1`, this.redis.ping()]);
    return { status: "ok" };
  }
}
