import { z } from "zod";
const port = z.coerce.number().int().min(1).max(65535);
export function config(env) {
  const result = z
    .object({
      PORT: port.default(3500),
      PUBLIC_PORT: port.optional(),
      ADMIN_KEY: z.string().min(32).max(256),
      DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
      REDIS_URL: z.url({ protocol: /^rediss?$/ }),
      ORIGIN: z.url({ protocol: /^https?$/ }).default("http://localhost:5173"),
      LOG_LEVEL: z
        .enum(["info", "debug", "warn", "error", "silent"])
        .default("info"),
    })
    .safeParse(env);
  if (!result.success)
    throw Error(
      "Invalid settings: " +
        result.error.issues.map((i) => i.path.join(".")).join(", "),
    );
  return result.data;
}
const name = z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/);
export const policy = z.strictObject({
  name,
  algorithm: z.enum(["fixed", "sliding", "token"]),
  capacity: z.number().int().min(1).max(10000),
  seconds: z.number().int().min(1).max(86400),
});
export const client = z.strictObject({ name, policyName: name });
export const page = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(1000000).default(0),
});
export const id = z.uuid();
