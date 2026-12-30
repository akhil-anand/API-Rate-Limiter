# Rate limiter backend flow

## Architecture

```mermaid
flowchart LR
  Caller --> HTTP[Express request ID, Pino, Helmet and CORS]
  HTTP -->|/admin| Admin[IP limiter and admin authorization]
  HTTP -->|/resource| Middleware[Quota middleware]
  HTTP -->|/health| Probe[Readiness]
  Admin --> Controller[Nest controller and Zod]
  Controller --> Service[Limit service]
  Middleware --> Service
  Service --> Repo[Prisma repository]
  Repo --> DB[(PostgreSQL)]
  Service --> Scripts[Lua strategy]
  Scripts --> Redis[(Redis)]
  Probe --> DB
  Probe --> Redis
  Middleware -->|Allowed| Resource[Resource handler]
```

The application factory injects the repository and Redis client into the service. The repository isolates relational queries. The strategy map selects a Lua script using the stored algorithm. Each app instance has its own connections. Shutdown hooks close both. The global filter maps validation, HTTP and database errors to sanitized responses.

## Persistent model

```mermaid
erDiagram
  Policy ||--o{ Client : governs
  Policy {
    varchar name PK
    enum algorithm
    int capacity
    int seconds
    int version
  }
  Client {
    uuid id PK
    varchar name UK
    char digest UK
    varchar policyName FK
    boolean revoked
  }
```

The policy foreign key is indexed. A unique digest supports credential lookup without storing plaintext client keys. The administrator key is an environment secret. Redis uses quota:{client UUID}:{policy version}. Each key expires when its state no longer affects decisions. No raw client key enters the Redis key or logs.

## Request lifecycle

```mermaid
sequenceDiagram
  participant C as Caller
  participant M as Middleware
  participant S as Limit service
  participant P as PostgreSQL
  participant R as Redis
  C->>M: GET /resource with X-API-Key
  M->>S: Consume one request
  S->>P: Find client by digest and load policy
  alt Unknown or revoked
    S-->>M: Unauthorized
    M-->>C: 401
  else Active
    S->>R: Atomic script on versioned client key
    R-->>S: Allowed, remaining, reset and retry delay
    S-->>M: Decision in seconds
    alt Allowed
      M->>M: Attach quota and invoke next handler
      M-->>C: 200 with quota headers
    else Exhausted
      M-->>C: 429 with Retry-After
    end
  end
```

Every protected request reads policy and revocation state. This adds a PostgreSQL lookup but avoids stale per-process caches. Requests that already read an active client can finish after revocation. A store failure returns 503. A timeout can occur after Redis applied a charge, so the client disables transparent command resends. Quota measures admissions even if downstream processing fails.

## Decision algorithms

```mermaid
flowchart TD
  T[Read Redis server time] --> A{Algorithm}
  A -->|fixed| F[Check aligned window and used count]
  A -->|sliding| S[Remove expired entries and count accepted calls]
  A -->|token| B[Refill integer credits up to capacity]
  F --> D{Capacity available?}
  S --> D
  B --> D
  D -->|Yes| U[Charge one unit and set expiry]
  D -->|No| W[Calculate wait without consuming]
```

- Fixed windows divide Redis time by the interval. A boundary resets the count. Two back-to-back bursts around a boundary can admit twice the capacity.
- Sliding windows use a sorted set of accepted request UUIDs scored by milliseconds. Unique members preserve simultaneous calls. The oldest timestamp determines the next slot and the newest determines full reset. Pruning cost grows with expired entries.
- Token buckets start full. Each elapsed millisecond adds capacity credits. A request costs one interval in milliseconds. At capacity 10 over 60 seconds, one unit refills every six seconds. Integer credits retain fractional progress.

Redis runs each script atomically on one key. No separate read and increment race exists between API replicas. Bound policy sizes keep the sorted set finite. Monitor Redis memory, latency and persistence. An evicted counter would restore capacity prematurely.

## Administration and deployment

```mermaid
flowchart LR
  Key[Admin key] --> Save[PUT named policy]
  Save --> Lock[Create if absent and lock row]
  Lock --> Change{Settings changed?}
  Change -->|Yes| Version[Increment version]
  Change -->|No| Keep[Reuse current version]
  Version --> Commit[Commit]
  Keep --> Commit
  Commit --> Issue[Issue client key]
  Issue --> Store[Persist digest and return key once]
  Store --> Revoke[Revoke by UUID]
```

Policy writes serialize in a PostgreSQL transaction. New versions start fresh counters without scanning Redis. Old keys expire naturally. Repeating an identical policy update preserves the version. Existing clients retain their policy assignment.

```mermaid
flowchart LR
  Git[Push or PR] --> Setup[Generate isolated credentials]
  Setup --> Data[Start Redis and PostgreSQL]
  Data --> Schema[Generate client, migrate and seed]
  Schema --> QA[Lint, format, audit and coverage]
  QA --> Report[Coverage artifact]
  QA --> Build[Compose build and health checks]
  Build --> Gate{Main branch push?}
  Gate -->|Yes| Publish[Tag tested image with SHA and latest]
  Publish --> GHCR[GitHub Container Registry]
  Gate -->|No| Cleanup[CI cleanup]
  GHCR --> Cleanup
```

Compose runs a one-shot migration before the non-root runtime starts. The runtime image omits development dependencies. See the [README](README.md) for commands and package permissions.
