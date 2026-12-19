import { HttpError } from "./util.js";

const MAX_TRACKED_KEYS = 100_000;

/**
 * Fixed-window limiter. `take(key)` throws 429 once `key` is over `limit` calls within
 * `windowMs`.
 */
export function createLimiter({ limit, windowMs }) {
  const windows = new Map();

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, window] of windows) {
      if (window.resetAt <= now) windows.delete(key);
    }
  }, windowMs);
  sweep.unref();

  return function take(key) {
    const now = Date.now();
    let window = windows.get(key);
    if (!window || window.resetAt <= now) {
      if (windows.size >= MAX_TRACKED_KEYS) windows.clear();
      window = { count: 0, resetAt: now + windowMs };
      windows.set(key, window);
    }
    window.count++;
    if (window.count > limit) {
      const retryAfter = Math.ceil((window.resetAt - now) / 1000);
      throw new HttpError(429, "too many requests, slow down", { "Retry-After": String(retryAfter) });
    }
  };
}

export const limits = {
  loginPerIp: createLimiter({ limit: 20, windowMs: 60_000 }),
  loginPerAccount: createLimiter({ limit: 5, windowMs: 60_000 }),
  admin: createLimiter({ limit: 600, windowMs: 60_000 }),
  streamsPerIp: createLimiter({ limit: 120, windowMs: 60_000 }),
  eventsPerIp: createLimiter({ limit: 600, windowMs: 60_000 }),
  triggersPerIp: createLimiter({ limit: 30, windowMs: 60_000 }),
};
