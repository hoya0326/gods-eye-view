/**
 * Daily call budget for keyed Korean public APIs (plan v0.3 section 7.1).
 *
 * data.go.kr development accounts allow about 10,000 calls a day per API and
 * reset at midnight KST. One refresh may need several calls (one per bus
 * route), so the refresh interval is
 *   86,400 s / dailyLimit x callsPerRefresh x safety (1.5)
 * and it doubles once 90% of today's limit is spent. `take` refuses a refresh
 * that would pass the limit, which the poller reports as `quota_exceeded`.
 */

const DAY_MS = 86_400_000;
const KST_OFFSET_MS = 9 * 3_600_000;

/** Day number in Korea time, so the count resets when data.go.kr's does. */
export function kstDay(ms) {
  return Math.floor((ms + KST_OFFSET_MS) / DAY_MS);
}

/**
 * @param {{dailyLimit?: number, limits?: Record<string, number>,
 *   safety?: number, slowAt?: number, now?: () => number}} [options]
 *   `limits` overrides `dailyLimit` for named APIs.
 */
export function createCallBudget({
  dailyLimit = 10_000,
  limits = {},
  safety = 1.5,
  slowAt = 0.9,
  now = Date.now,
} = {}) {
  /** @type {Map<string, {day: number, count: number}>} */
  const usage = new Map();
  const limitOf = (api) =>
    Number.isFinite(limits[api]) && limits[api] > 0 ? limits[api] : dailyLimit;

  function used(api) {
    const entry = usage.get(api);
    return entry && entry.day === kstDay(now()) ? entry.count : 0;
  }

  return {
    used,
    limit: limitOf,
    /** Spend `calls` from today's budget; false (nothing spent) if it would pass the limit. */
    take(api, calls = 1) {
      const count = used(api);
      if (count + calls > limitOf(api)) return false;
      usage.set(api, { day: kstDay(now()), count: count + calls });
      return true;
    },
    /** Minimum wait between refreshes that each make `callsPerRefresh` calls. */
    intervalMs(api, callsPerRefresh = 1) {
      const limit = limitOf(api);
      const base = (DAY_MS / limit) * Math.max(1, callsPerRefresh) * safety;
      return used(api) >= limit * slowAt ? base * 2 : base;
    },
  };
}
