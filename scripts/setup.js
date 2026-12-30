import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
const key = () => randomBytes(32).toString("hex");
const pg = key(),
  redis = key();
const values = {
  POSTGRES_PASSWORD: pg,
  REDIS_PASSWORD: redis,
  ADMIN_KEY: key(),
  DEMO_KEY: key(),
  DATABASE_URL: "postgresql://limiter:" + pg + "@127.0.0.1:55448/limiter",
  REDIS_URL: "redis://:" + redis + "@127.0.0.1:56381",
};
writeFileSync(
  ".env",
  readFileSync(".env.example", "utf8").replace(
    /^(\w+)=(?=\r?$)/gm,
    (_, k) => k + "=" + values[k],
  ),
  { flag: "wx", mode: 0o600 },
);
