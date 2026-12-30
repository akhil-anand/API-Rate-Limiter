import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import {
  ApiOperation,
  ApiSecurity,
  ApiParam,
  ApiQuery,
  ApiBody,
  ApiResponse,
} from "@nestjs/swagger";
import { z } from "zod";
import { page, policy, client, id } from "./config.js";
export function controller(service) {
  const repo = service.repo;
  class LimitsController {
    health() {
      return service.health();
    }
    resource(req) {
      if (!req.quota) throw new UnauthorizedException();
      return req.quota;
    }
    policies(req) {
      return repo.policies(page.parse(req.query));
    }
    clients(req) {
      return repo.clients(page.parse(req.query));
    }
    async save(req) {
      const row = await repo.save(policy.parse(req.body));
      req.log.info({ policy: row.name, version: row.version }, "Policy saved");
      return row;
    }
    async issue(req) {
      req.res.set("Cache-Control", "no-store");
      const result = await service.create(client.parse(req.body));
      req.log.info({ clientId: result.id }, "Client created");
      return result;
    }
    async revoke(req) {
      const row = await repo.revoke(id.parse(req.params.id));
      req.log.info({ clientId: row.id }, "Client revoked");
      return row;
    }
  }
  Controller()(LimitsController);
  // Native JavaScript equivalent of Nest method decorators.
  function route(method, path, name, summary, body) {
    const proto = LimitsController.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, name);
    const handler = descriptor.value;
    if (path.startsWith("admin/")) {
      descriptor.value = function (req) {
        service.authorize(req.get("X-API-Key"));
        return handler.call(this, req);
      };
      Object.defineProperty(descriptor.value, "name", { value: name });
      Object.defineProperty(proto, name, descriptor);
    }
    Req()(proto, name, 0);
    const apply = (d) => d(proto, name, descriptor);
    apply(method(path));
    apply(ApiOperation({ summary }));
    if (name !== "health") apply(ApiSecurity("apiKey"));
    if (body) apply(ApiBody({ schema: z.toJSONSchema(body) }));
    if (method === Delete)
      apply(ApiParam({ name: "id", format: "uuid", type: String }));
    if (name === "resource")
      apply(
        ApiResponse({
          status: 429,
          description: "Quota exhausted. Wait Retry-After seconds.",
        }),
      );
    if (name === "clients" || name === "policies")
      for (const key of ["offset", "limit"])
        apply(ApiQuery({ name: key, type: Number, required: false }));
  }
  route(Get, "health", "health", "Check PostgreSQL and Redis");
  route(Get, "resource", "resource", "Consume one request using a client key");
  route(Get, "admin/policies", "policies", "List policies");
  route(
    Put,
    "admin/policies",
    "save",
    "Create or replace a named policy",
    policy,
  );
  route(Get, "admin/clients", "clients", "List clients without credentials");
  route(Post, "admin/clients", "issue", "Issue a client key once", client);
  route(Delete, "admin/clients/:id", "revoke", "Revoke a client key");
  return LimitsController;
}
