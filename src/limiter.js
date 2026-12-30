// Mount before a protected Express route. A denied request never reaches the handler.
export function quotaMiddleware(service) {
  return async function limit(req, res, next) {
    try {
      const decision = await service.consume(req.get("X-API-Key"));
      const { allowed, algorithm, limit, remaining, reset, retry } = decision;
      res.set({
        "RateLimit-Limit": String(limit),
        "RateLimit-Remaining": String(remaining),
        "RateLimit-Reset": String(reset),
        "Cache-Control": "no-store",
      });
      if (!allowed) {
        req.log.warn({ algorithm, retry }, "Quota exhausted");
        res.set("Retry-After", String(retry));
        return res.status(429).json({
          status: 429,
          message: "Quota exhausted",
          requestId: req.id,
          ...decision,
        });
      }
      req.quota = decision;
      next();
    } catch (error) {
      next(error);
    }
  };
}
