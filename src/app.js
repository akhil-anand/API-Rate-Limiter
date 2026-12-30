import "reflect-metadata";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { SwaggerModule, DocumentBuilder } from "@nestjs/swagger";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import pino from "pino";
import { controller } from "./controller.js";
import { Repository } from "./repository.js";
import { LimitService } from "./service.js";
import { middleware } from "./http.js";
import { quotaMiddleware } from "./limiter.js";
export async function build(options) {
  const db = new PrismaClient({ datasourceUrl: options.DATABASE_URL });
  const log = pino({ level: options.LOG_LEVEL });
  const redis = new Redis(options.REDIS_URL, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    autoResendUnfulfilledCommands: false,
    commandTimeout: 2000,
    connectTimeout: 3000,
  });
  redis.on("error", (e) => log.error({ type: e.name }, "Redis unavailable"));
  const service = new LimitService(
    new Repository(db),
    redis,
    options.ADMIN_KEY,
  );
  class LimitsModule {
    async onModuleDestroy() {
      redis.disconnect();
      await db.$disconnect();
      log.info("Connections closed");
    }
  }
  Module({ controllers: [controller(service)] })(LimitsModule);
  const app = await NestFactory.create(LimitsModule, {
    logger: false,
    abortOnError: false,
  });
  middleware(app, options, log);
  app.use("/resource", quotaMiddleware(service));
  const spec = new DocumentBuilder()
    .setTitle("API Rate Limiter")
    .setVersion("1")
    .setDescription(
      "Use X-API-Key with ADMIN_KEY for /admin routes or a client key for /resource. Capacity is the number of requests per interval in seconds.",
    )
    .addApiKey({ type: "apiKey", in: "header", name: "X-API-Key" }, "apiKey")
    .build();
  SwaggerModule.setup("api", app, SwaggerModule.createDocument(app, spec));
  try {
    await redis.connect();
    await db.$connect();
    log.info("Redis and PostgreSQL connected");
  } catch (error) {
    await app.close();
    throw error;
  }
  return { app, db, redis, log };
}
