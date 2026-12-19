/**
 * Shared cache poller (plan v0.3 section 5.2): one poller per upstream API,
 * on the server, so the number of public-API calls does not grow with the
 * number of open browsers. Browsers only ever read `read()`.
 *
 * Every layer's cache entry has the same shape:
 *   { layer, status, fetchedAt, source, count, items }
 * `status` is one of CACHE_STATUSES. `empty` (the API answered with nothing)
 * and `error` (we could not ask) are kept apart so the screen can tell them
 * apart. On a failed refresh the last good items stay, and `fetchedAt` stays
 * the time they were fetched, so their age is still honest.
 */

export const CACHE_STATUSES = Object.freeze([
  'ok',
  'empty',
  'quota_exceeded',
  'error',
  'no_key',
]);

import { sharedNotifier } from './notify.js';

const FAILURE_STATUSES = new Set(['error', 'quota_exceeded']);

/** Thrown by an adapter to report a specific cache status (e.g. quota_exceeded). */
export class SourceStatusError extends Error {
  constructor(status, message = status) {
    super(message);
    this.name = 'SourceStatusError';
    this.status = status;
  }
}

/**
 * @param {object} options
 * @param {string} options.layer Layer id, e.g. `kr-gwangju-bus`.
 * @param {string} options.source Human-readable source name.
 * @param {(signal: AbortSignal) => Promise<object[]>} options.fetchItems
 *   Calls the upstream API and returns standard items
 *   `{ id, lat, lon, time, props }`. Throw SourceStatusError for a known status.
 * @param {() => boolean} [options.configured] False when the key (or other
 *   required setting) is missing: the poll reports `no_key` and spends nothing.
 * @param {ReturnType<import('./budget.js').createCallBudget>} [options.budget]
 * @param {string} [options.api] Budget bucket; defaults to `layer`.
 * @param {number | (() => number)} [options.callsPerRefresh] Upstream calls one refresh makes.
 * @param {number} [options.intervalMs] Fixed interval; otherwise the budget decides.
 * @param {number} [options.timeoutMs] Abort one refresh after this long.
 * @param {{save(entry: object): boolean} | null} [options.store] Snapshot
 *   store (./snapshots.js); every successful refresh is offered to it.
 * @param {() => number} [options.now]
 * @param {(entry: object, previous: object) => {key: string, text: string}[]} [options.alerts]
 *   Layer rules for "something important happened" (e.g. a strike near
 *   Gwangju), run after each refresh; each result goes to `notifier`.
 * @param {ReturnType<import('./notify.js').createNotifier>} [options.notifier]
 *   Also told when the source starts failing (error / quota_exceeded).
 */
export function createCachePoller({
  layer,
  source,
  fetchItems,
  configured = () => true,
  budget = null,
  api = layer,
  callsPerRefresh = 1,
  intervalMs = null,
  timeoutMs = 30_000,
  store = null,
  now = Date.now,
  alerts = null,
  notifier = sharedNotifier,
}) {
  let entry = Object.freeze({
    layer,
    status: 'empty',
    fetchedAt: null,
    source,
    count: 0,
    items: Object.freeze([]),
  });
  let timer = null;
  let running = false;
  let inFlight = null;

  const calls = () =>
    typeof callsPerRefresh === 'function' ? callsPerRefresh() : callsPerRefresh;

  function set(status, items = entry.items, fetchedAt = entry.fetchedAt) {
    entry = Object.freeze({
      layer,
      status,
      fetchedAt,
      source,
      count: items.length,
      items: Object.freeze([...items]),
    });
    return entry;
  }

  async function refresh() {
    if (!configured()) return set('no_key');
    if (budget && !budget.take(api, calls())) return set('quota_exceeded');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const items = await fetchItems(controller.signal);
      if (!Array.isArray(items))
        throw new Error('adapter returned no item list');
      const fresh = set(
        items.length ? 'ok' : 'empty',
        items,
        new Date(now()).toISOString(),
      );
      try {
        store?.save(fresh);
      } catch (error) {
        // History is a bonus: a full disk must not take the live layer down.
        console.warn(
          `[kr-poller] ${layer}: snapshot not saved (${error?.message || error})`,
        );
      }
      return fresh;
    } catch (error) {
      const status = CACHE_STATUSES.includes(error?.status)
        ? error.status
        : 'error';
      console.warn(
        `[kr-poller] ${layer}: ${status} (${error?.message || error})`,
      );
      return set(status);
    } finally {
      clearTimeout(timeout);
    }
  }

  function notify(next, previous) {
    if (!notifier.configured()) return;
    const out = [];
    if (FAILURE_STATUSES.has(next.status) && next.status !== previous.status) {
      out.push({
        key: `${layer}:status:${next.status}`,
        text: `${source} 수집 실패 (${next.status}). 마지막 성공: ${next.fetchedAt ?? '없음'}`,
      });
    }
    try {
      if (alerts) out.push(...alerts(next, previous));
    } catch (error) {
      console.warn(
        `[kr-poller] ${layer}: alert rule failed (${error?.message})`,
      );
    }
    for (const alert of out) notifier.send(alert); // fire and forget: never slows a poll
  }

  async function refreshAndNotify() {
    const previous = entry;
    const next = await refresh();
    notify(next, previous);
    return next;
  }

  /** Run one refresh now; concurrent callers share it. */
  function pollOnce() {
    inFlight ??= refreshAndNotify().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  function nextDelay() {
    if (Number.isFinite(intervalMs)) return intervalMs;
    if (budget) return budget.intervalMs(api, calls());
    return 60_000;
  }

  async function loop() {
    if (!running) return;
    await pollOnce();
    if (!running) return;
    timer = setTimeout(loop, nextDelay());
    timer.unref?.();
  }

  return {
    read: () => entry,
    pollOnce,
    start() {
      if (running) return;
      running = true;
      loop();
    },
    stop() {
      running = false;
      clearTimeout(timer);
      timer = null;
    },
  };
}
