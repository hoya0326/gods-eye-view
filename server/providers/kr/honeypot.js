import {
  readResponseJsonCapped,
  coalesceProxyRequest,
} from '../common/http.js';
import { makeRateLimiter, clientKey } from '../common/rate-limit.js';
import { admitSameSiteKeyless } from '../common/same-site.js';

// 한국판 허니팟 공격 레이어 (계획서 7.4). 허니팟 VM의 집계 API(honeypot/api.py)를
// SSH 터널로 받아 계획서 5.2②의 표준 캐시 형식으로 낸다. 토큰은 서버 전용(.env).
export const HONEYPOT_ROUTE = '/api/kr/honeypot';
const LAYER = 'kr-honeypot';
const SOURCE = 'Cowrie 허니팟 (직접 운영)';
const TTL_MS = 60_000;
const WINDOW_HOURS = 24;
const MAX_BYTES = 2 * 1024 * 1024;
/** 갱신이 실패해도 마지막 집계를 stale로 함께 내는 최대 시간. */
const STALE_MAX_MS = 60 * 60 * 1000;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const count = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);
const text = (value) => (typeof value === 'string' ? value : '');

/** api.py 응답 → 표준 형식의 items + 도착점(target). 깨진 응답이면 throw. */
export function normalizeHoneypotAggregate(body) {
  if (!Array.isArray(body?.origins)) throw new Error('malformed_aggregate');
  const target = body.honeypot;
  if (!finite(target?.lat) || !finite(target?.lon))
    throw new Error('malformed_aggregate');
  const items = [];
  for (const o of body.origins) {
    if (!finite(o?.lat) || !finite(o?.lon)) continue;
    if (Math.abs(o.lat) > 90 || Math.abs(o.lon) > 180) continue;
    items.push({
      id: `${text(o.countryCode)}:${text(o.city)}:${o.lat},${o.lon}`,
      lat: o.lat,
      lon: o.lon,
      time: text(o.lastSeen) || null,
      props: {
        country: text(o.country),
        countryCode: text(o.countryCode),
        city: text(o.city),
        total: count(o.total),
        connects: count(o.connects),
        loginFailures: count(o.loginFailures),
        loginSuccesses: count(o.loginSuccesses),
        commands: count(o.commands),
        downloads: count(o.downloads),
        uniqueSources: count(o.uniqueSources),
      },
    });
  }
  return {
    items,
    target: { lat: target.lat, lon: target.lon, label: text(target.label) },
    windowHours: count(body.windowHours) || WINDOW_HOURS,
  };
}

/** 토큰이 평문으로 인터넷을 지나지 않게: http는 터널(루프백)만 허용한다. */
function aggregateUrl(base) {
  const url = new URL(`/v1/attacks?hours=${WINDOW_HOURS}`, base);
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return url;
  throw new Error('insecure_url');
}

/**
 * GET /api/kr/honeypot → { layer, status, fetchedAt, source, count, items, target }.
 * status: ok / empty / no_key / error (error면 1시간 안의 마지막 집계를 stale로 함께 낸다).
 */
export function honeypotProxy({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  env = process.env,
} = {}) {
  // shortcut: 요청이 올 때만 갱신하는 1분 캐시. 공유 캐시 폴러가 생기면 그쪽으로 옮긴다.
  let last = null; // { snapshot, savedAt }
  let lastOk = null;
  const inFlight = new Map();
  const allow = makeRateLimiter({ windowMs: 60_000, max: 60, globalMax: 600 });

  const base = (status, extra = {}) => ({
    layer: LAYER,
    status,
    fetchedAt: null,
    source: SOURCE,
    count: 0,
    items: [],
    ...extra,
  });

  async function load() {
    const url = aggregateUrl(String(env.HONEYPOT_API_URL).trim());
    const signal = AbortSignal.timeout(10_000);
    const response = await fetchImpl(url, {
      signal,
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${String(env.HONEYPOT_API_TOKEN).trim()}`,
      },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`honeypot_http_${response.status}`);
    }
    const { items, target, windowHours } = normalizeHoneypotAggregate(
      await readResponseJsonCapped(response, MAX_BYTES, signal),
    );
    return base(items.length ? 'ok' : 'empty', {
      fetchedAt: new Date(now()).toISOString(),
      count: items.length,
      items,
      target,
      windowHours,
    });
  }

  async function snapshot() {
    if (!env.HONEYPOT_API_URL?.trim() || !env.HONEYPOT_API_TOKEN?.trim())
      return base('no_key');
    if (last && now() - last.savedAt < TTL_MS) return last.snapshot;
    try {
      const value = await coalesceProxyRequest(inFlight, 'aggregate', load)
        .promise;
      last = lastOk = { snapshot: value, savedAt: now() };
      return value;
    } catch (error) {
      const reason =
        error?.message === 'insecure_url' ? 'insecure_url' : 'unreachable';
      const fallback =
        lastOk && now() - lastOk.savedAt <= STALE_MAX_MS
          ? { ...lastOk.snapshot, stale: true }
          : {};
      // 실패도 1분 캐시해, 터널이 끊긴 동안 매 요청마다 다시 두드리지 않는다.
      const value = {
        ...base('error'),
        ...fallback,
        status: 'error',
        error: reason,
      };
      last = { snapshot: value, savedAt: now() };
      return value;
    }
  }

  async function handler(req, res) {
    const json = (status, value) => {
      if (res.destroyed) return;
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...(status === 405 ? { Allow: 'GET' } : {}),
        ...(status === 429 ? { 'Retry-After': '60' } : {}),
      });
      res.end(JSON.stringify(value));
    };
    if (admitSameSiteKeyless(req, res)) return;
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
    const path = (req.url || '/').split('?')[0];
    if (path !== '/' && path !== '')
      return json(404, { error: 'unknown_route' });
    if (!allow(clientKey(req))) return json(429, { error: 'rate_limited' });
    json(200, await snapshot());
  }

  return {
    name: 'kr-honeypot',
    configureServer({ middlewares }) {
      middlewares.use(HONEYPOT_ROUTE, handler);
    },
    configurePreviewServer({ middlewares }) {
      middlewares.use(HONEYPOT_ROUTE, handler);
    },
  };
}
