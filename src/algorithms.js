// All strategies return [allowed, remaining, milliseconds until full reset, retry delay].
// Redis time avoids disagreements between hosts. A single key keeps each script atomic.
const clock = `
local key = KEYS[1]
local cap, span = tonumber(ARGV[1]), tonumber(ARGV[2])
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
`;
export const algorithms = {
  fixed:
    clock +
    `
local ttl = span - now % span
local bucket = math.floor(now / span)
local row = redis.call('HMGET', key, 'bucket', 'used')
local used = tonumber(row[1]) == bucket and tonumber(row[2]) or 0
if used >= cap then return {0,0,ttl,ttl} end
redis.call('HSET', key, 'bucket', bucket, 'used', used+1)
redis.call('PEXPIRE', key, ttl)
return {1,cap-used-1,ttl,0}
`,
  sliding:
    clock +
    `
redis.call('ZREMRANGEBYSCORE', key, '-inf', now-span)
local used = redis.call('ZCARD', key)
if used >= cap then
  local first = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local last = redis.call('ZRANGE', key, -1, -1, 'WITHSCORES')
  return {0,0,last[2]+span-now,first[2]+span-now}
end
redis.call('ZADD', key, now, ARGV[3])
redis.call('PEXPIRE', key, span)
return {1,cap-used-1,span,0}
`,
  // Store integer credits. One token costs span credits and every ms earns cap credits.
  token:
    clock +
    `
local state = redis.call('HMGET', key, 'credits', 'at')
local max = cap * span
local elapsed = math.max(0, now - (tonumber(state[2]) or now))
local credits = math.min(max,(tonumber(state[1]) or max)+elapsed*cap)
if credits < span then
  return {0,0,math.ceil((max-credits)/cap),math.ceil((span-credits)/cap)}
end
credits = credits - span
local ttl = math.ceil((max-credits)/cap)
redis.call('HSET',key,'credits',credits,'at',now)
redis.call('PEXPIRE',key,ttl)
return {1,math.floor(credits/span),ttl,0}
`,
};
