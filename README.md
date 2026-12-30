# API Rate Limiter

Control how frequently each client can call an Express endpoint across multiple NestJS instances. PostgreSQL holds client credentials and policies. Redis Lua scripts make atomic quota decisions. [Backend flow](BACKEND_FLOW.md) covers the data model, request lifecycle and algorithms.

## Run locally

Install Node.js 24+, npm and Docker with Compose v2. Start Docker Desktop on Windows. Run one setup from this directory.

### Bash

```bash
npm ci
test -f .env || npm run setup
npm run docker:up
npm run generate
npm run seed
curl -fsS http://localhost:3500/health
```

### PowerShell

```powershell
Set-Location C:\coding\Backend\API-Rate-Limiter
npm.cmd ci
if (-not (Test-Path .env)) { npm.cmd run setup }
npm.cmd run docker:up
npm.cmd run generate
npm.cmd run seed
Invoke-RestMethod http://localhost:3500/health
```

Setup generates local secrets in .env and refuses to overwrite it. Compose starts PostgreSQL and Redis, applies migrations and waits for the API. The optional seed creates demo-fixed, demo-sliding and demo-token policies plus one demo client assigned to demo-sliding. Reruns preserve existing records.

## Try the limiter

Open [Swagger UI](http://localhost:3500/api). Click **Authorize** and enter just the value of DEMO_KEY from .env. Use GET /resource six times within 60 seconds on a fresh quota. Expect five successes and a 429. Check Retry-After before sending the next request. The [OpenAPI document](http://localhost:3500/api-json) and [readiness check](http://localhost:3500/health) are public.

To load the demo key directly into your Windows clipboard on a private machine, run

```powershell
node --env-file=.env -p "process.env.DEMO_KEY" | Set-Clipboard
```

Use ADMIN_KEY instead to manage policies and clients. Switch keys in Swagger by logging out of the current authorization first. In Postman use **API Key**, header name X-API-Key, and the raw key without quotes or a Bearer prefix.

### Bash demo

```bash
base=http://localhost:3500
demo=$(node --env-file=.env -p 'process.env.DEMO_KEY')
for i in {1..6}; do
  curl -si "$base/resource" -H "X-API-Key: $demo"
  echo
done
unset demo
```

A successful first request on a fresh sliding window returns HTTP 200.

```json
{
  "allowed": true,
  "algorithm": "sliding",
  "limit": 5,
  "remaining": 4,
  "reset": 60,
  "retry": 0
}
```

RateLimit-Limit is the capacity. RateLimit-Remaining counts whole requests available now. RateLimit-Reset estimates seconds to a full quota without further consumption. On 429, Retry-After is the shorter or equal wait until one request can pass. Another caller sharing the same key may claim that slot.

## Administration

| Method and path            | Key    | Purpose                                  |
| -------------------------- | ------ | ---------------------------------------- |
| GET /health                | Public | Check Redis and PostgreSQL               |
| GET /resource              | Client | Consume one unit and return the decision |
| GET /admin/policies        | Admin  | List policies by name                    |
| PUT /admin/policies        | Admin  | Create or replace a policy by name       |
| GET /admin/clients         | Admin  | List clients without keys or digests     |
| POST /admin/clients        | Admin  | Create a client and return its key once  |
| DELETE /admin/clients/{id} | Admin  | Permanently revoke a client UUID         |

List endpoints accept limit (1–100, default 50) and offset (0–1,000,000). Policy and client names allow 1–48 letters, digits, underscores and hyphens. Capacity ranges from 1 to 10,000 requests and seconds from 1 to 86,400.

### Create a policy and issue a client key

The following Bash example uses jq and curl 7.82+. It keeps credentials out of the printed response. Pick a unique client name for each run.

```bash
base=http://localhost:3500
admin=$(node --env-file=.env -p 'process.env.ADMIN_KEY')
curl -fsS -X PUT "$base/admin/policies" -H "X-API-Key: $admin" \
  --json '{"name":"checkout","algorithm":"token","capacity":10,"seconds":60}'
client=$(curl -fsS "$base/admin/clients" -H "X-API-Key: $admin" \
  --json '{"name":"shop-01","policyName":"checkout"}')
key=$(jq -er '.key' <<< "$client")
id=$(jq -er '.id' <<< "$client")
curl -i "$base/resource" -H "X-API-Key: $key"
# Revoke this test credential when done
curl -fsS -X DELETE "$base/admin/clients/$id" -H "X-API-Key: $admin"
unset admin client key id
```

Store newly issued keys securely. PostgreSQL retains only their SHA-256 digests. A lost client key requires a new client and revocation of the old one. Updating the demo key in .env alone does not change an existing seeded client.

## Choosing a policy

| Algorithm | Behavior                                                              | Redis cost per active client |
| --------- | --------------------------------------------------------------------- | ---------------------------- |
| fixed     | Reset on epoch-aligned boundaries. Bursts can span adjacent windows.  | Constant                     |
| sliding   | Count accepted requests in the preceding interval.                    | Up to capacity timestamps    |
| token     | Allow an initial burst and refill continuously at capacity / seconds. | Constant                     |

A policy is shared configuration. Each client has independent counters. Identical policy updates preserve usage. Changes start a new quota version for **every** attached client. Denied requests consume no additional units. A repeated HTTP request is a new attempt and may consume another unit.

## Using the middleware

The protected sample endpoint returns quota metadata. To protect an existing handler in this Nest application, register the middleware before routes are initialized in src/app.js using the existing service instance.

```js
app.use("/orders", quotaMiddleware(service));
```

This applies to the entire path prefix. The middleware depends on the request logger, ID and error filter registered in src/http.js. It sets req.quota on acceptance and ends rejected requests before the handler runs. All protected paths using this service share the same client allowance. Add separate application authentication and resource permissions where needed.

## Configuration and operations

| Setting                           | Purpose                                                                                                   |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| PORT, PUBLIC_PORT                 | Host port 3500. Compose supplies PUBLIC_PORT for startup logs and binds the container internally to 3000. |
| DATABASE_URL, REDIS_URL           | Host connection strings. Compose uses internal service names db and redis.                                |
| DB_PORT, REDIS_PORT               | Loopback ports 55448 and 56381. Update host URLs if changing ports.                                       |
| POSTGRES_PASSWORD, REDIS_PASSWORD | Generated passwords for local services.                                                                   |
| ADMIN_KEY, DEMO_KEY               | Admin credential and optional seed credential. Use independent random keys of at least 32 characters.     |
| ORIGIN                            | Allowed browser origin, default http://localhost:5173.                                                    |
| LOG_LEVEL                         | Pino level, default info.                                                                                 |

Use TLS and a secret manager in production. Keep .env private. Rotate the admin key by changing ADMIN_KEY and recreating the app container. Protect the public edge against unauthenticated traffic. Admin requests have an additional process-local limit of 180 per IP per minute. Configure proxy trust for your topology before relying on client IPs.

Use `docker compose ps` and `docker compose logs -f app`. Match X-Request-ID with request duration, status and quota logs. For 401 check the current key and seed. For 403 check admin credentials. For 400 check names and limits. Missing policies return 404 and duplicate clients return 409. On 503 inspect both stores. The API fails closed. Redis uses AOF and a persistent volume. Losing counter data restores quotas. Use `npm run docker:down` to stop services while retaining volumes.

## Development and CI

For native development run the following after setup and npm ci.

```bash
docker compose stop app
docker compose up -d --wait db redis
npm run build
npm run migrate
npm run seed
npm run dev
```

Use npm start without watch mode. Run npm run db:studio to inspect PostgreSQL. Prisma handles SQL persistence, ioredis loads Lua scripts, Zod validates inputs, Helmet applies HTTP headers and Pino emits structured logs.

```bash
npm run lint
npm run format:check
npm test
npm run coverage
npm audit
```

Use isolated development stores for tests. Native node:test and Supertest exercise two API instances sharing PostgreSQL and Redis. The coverage gate requires 90% of JavaScript lines, branches and functions in src except the startup launcher. Redis executes Lua separately. Use npm run format to rewrite files. Husky runs lint-staged before commits and coverage before pushes.

GitHub Actions runs quality checks, uploads coverage and verifies container health. Main pushes publish the tested image to GHCR with SHA and latest tags. If denied, check Package settings → Manage Actions access and grant the repository Write access. The workflow needs contents read and packages write. Run matching migrations before deploying the runtime image. Publishing alone does not start a cloud service.
