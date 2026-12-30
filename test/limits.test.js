import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import request from "supertest";
import { config, policy } from "../src/config.js";
import { build } from "../src/app.js";
import { errorResponse } from "../src/http.js";
import { quotaMiddleware } from "../src/limiter.js";
test("validation rejects unsafe bounds and suppresses secrets", () => {
  assert.throws(() => config({ ADMIN_KEY: "short" }), /Invalid settings/);
  assert.equal(
    policy.safeParse({
      name: "x",
      algorithm: "fixed",
      capacity: 10001,
      seconds: 1,
    }).success,
    false,
  );
  assert.deepEqual(errorResponse(new Error("private")), [
    503,
    "Service unavailable",
  ]);
});
test("middleware fails closed on a dependency error", async () => {
  const error = new Error("offline");
  const handler = quotaMiddleware({
    consume: async () => {
      throw error;
    },
  });
  let failure;
  await handler({ get: () => randomUUID() }, {}, (e) => {
    failure = e;
  });
  assert.equal(failure, error);
});
test("two API instances share one store", { timeout: 30000 }, async (t) => {
  const admin = randomUUID();
  const options = config({
    ...process.env,
    ADMIN_KEY: admin,
    LOG_LEVEL: "silent",
  });
  const names = [];
  const instances = [];
  t.after(async () => {
    const first = instances[0];
    try {
      if (first) {
        const where = { policyName: { in: names } };
        const clients = await first.db.client.findMany({ where });
        for (const { id } of clients)
          await first.redis.del("quota:" + id + ":1", "quota:" + id + ":2");
        await first.db.client.deleteMany({ where });
        await first.db.policy.deleteMany({ where: { name: { in: names } } });
      }
    } finally {
      await Promise.all(instances.map(({ app }) => app.close()));
    }
  });
  for (let i = 0; i < 2; i++) {
    const server = await build(options);
    instances.push(server);
    await server.app.init();
  }
  const apis = instances.map(({ app }) => request(app.getHttpServer()));
  const [api] = apis;
  const manage = (verb, path) =>
    api[verb]("/admin/" + path).set("X-API-Key", admin);
  const hit = (key, i = 0) =>
    apis[i % 2].get("/resource").set("X-API-Key", key);
  const save = (data) => manage("put", "policies").send(data).expect(200);
  async function issue(policyName) {
    return (
      await manage("post", "clients")
        .send({ name: randomUUID(), policyName })
        .expect(201)
    ).body;
  }
  await t.test("authorization, validation, health and Swagger", async () => {
    await api.get("/health").expect(200, { status: "ok" });
    assert.ok(
      (await api.get("/api-json").expect(200)).body.paths["/admin/policies"].put
        .requestBody,
    );
    await api.get("/admin/clients").expect(401);
    await api.get("/admin/clients").set("X-API-Key", "invalid").expect(403);
    await api.get("/resource").expect(401);
    await hit(admin).expect(401);
    await manage("put", "policies").send({}).expect(400);
    await manage("post", "clients")
      .send({ name: randomUUID(), policyName: randomUUID() })
      .expect(404);
    await manage("get", "policies?limit=1").expect(200);
    await manage("get", "clients?limit=1").expect(200);
  });
  for (const algorithm of ["fixed", "sliding", "token"]) {
    await t.test(algorithm + " enforces quotas across instances", async () => {
      const name = randomUUID();
      names.push(name);
      const data = {
        name,
        algorithm,
        capacity: 3,
        seconds: Date.now() % 3600000 > 3590000 ? 7201 : 3600,
      };
      await save(data);
      const { key, id } = await issue(name);
      const responses = await Promise.all(
        Array.from({ length: 12 }, (_, i) => hit(key, i)),
      );
      assert.equal(responses.filter((r) => r.status === 200).length, 3);
      assert.equal(responses.filter((r) => r.status === 429).length, 9);
      assert.ok((await instances[0].redis.pttl("quota:" + id + ":1")) > 0);
      assert.equal((await save(data)).body.version, 1);
      const denied = await hit(key).expect(429);
      assert.ok(Number(denied.headers["retry-after"]) > 0);
      assert.equal(denied.headers["ratelimit-remaining"], "0");
      const other = await issue(name);
      await hit(other.key).expect(200);
      assert.equal(
        (await save({ ...data, capacity: 1, seconds: 1 })).body.version,
        2,
      );
      await hit(key).expect(200);
      await delay(1050);
      await hit(key, 1).expect(200);
      await manage("delete", "clients/" + id).expect(200);
      await hit(key).expect(401);
    });
  }
  await t.test("Redis outage returns 503 without granting access", async () => {
    const name = randomUUID();
    names.push(name);
    await save({ name, algorithm: "token", capacity: 1, seconds: 10 });
    const { key } = await issue(name);
    instances[1].redis.disconnect();
    await hit(key, 1).expect(503);
  });
});
