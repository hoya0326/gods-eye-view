import { readResponseJsonCapped } from '../common/http.js';
import { admitSameSiteKeyless } from '../common/same-site.js';
import { createCachePoller } from './poller.js';

// 한국판 허니팟 공격 레이어 (계획서 7.4). 허니팟 VM의 집계 API(honeypot/api.py)를
// SSH 터널로 1분마다 받아 공유 폴러의 표준 캐시 항목으로 낸다. 토큰은 서버 전용(.env).
export const HONEYPOT_ROUTE = '/api/kr/honeypot';
export const HONEYPOT_LAYER = 'kr-honeypot';
const SOURCE = 'Cowrie 허니팟 (직접 운영)';
const WINDOW_HOURS = 24;
const MAX_BYTES = 2 * 1024 * 1024;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const count = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);
const text = (value) => (typeof value === 'string' ? value : '');

/**
 * api.py 응답 → 표준 items. 호의 도착점(허니팟 위치)은 각 항목의 props.target에 둔다.
 * 깨진 응답이면 throw (폴러가 error로 바꾸고 마지막 항목을 지킨다).
 */
export function normalizeHoneypotAggregate(body) {
  if (!Array.isArray(body?.origins)) throw new Error('malformed_aggregate');
  const hp = body.honeypot;
  if (!finite(hp?.lat) || !finite(hp?.lon))
    throw new Error('malformed_aggregate');
  const target = Object.freeze({
    lat: hp.lat,
    lon: hp.lon,
    label: text(hp.label),
  });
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
        target,
      },
    });
  }
  return items;
}

/** 토큰이 평문으로 인터넷을 지나지 않게: http는 터널(루프백)만 허용한다. */
function aggregateUrl(base) {
  const url = new URL(`/v1/attacks?hours=${WINDOW_HOURS}`, base);
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return url;
  throw new Error('insecure_url: use the SSH tunnel (127.0.0.1) or https');
}

/** GET /api/kr/honeypot → 표준 항목 { layer, status, fetchedAt, source, count, items }. */
export function honeypotProxy({
  fetchImpl = (...args) => globalThis.fetch(...args),
  env = process.env,
  autoStart = true,
  now,
} = {}) {
  const setting = (name) => String(env[name] ?? '').trim();
  const poller = createCachePoller({
    layer: HONEYPOT_LAYER,
    source: SOURCE,
    configured: () =>
      Boolean(setting('HONEYPOT_API_URL') && setting('HONEYPOT_API_TOKEN')),
    intervalMs: 60_000, // 자체 서버라 호출 예산이 필요 없다
    timeoutMs: 10_000,
    ...(now ? { now } : {}),
    async fetchItems(signal) {
      const response = await fetchImpl(
        aggregateUrl(setting('HONEYPOT_API_URL')),
        {
          signal,
          redirect: 'error',
          headers: { Authorization: `Bearer ${setting('HONEYPOT_API_TOKEN')}` },
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`honeypot HTTP ${response.status}`);
      }
      return normalizeHoneypotAggregate(
        await readResponseJsonCapped(response, MAX_BYTES, signal),
      );
    },
  });

  function handler(req, res) {
    if (admitSameSiteKeyless(req, res)) return;
    const path = (req.url || '/').split('?')[0];
    const [status, body] =
      req.method !== 'GET'
        ? [405, { error: 'method_not_allowed' }]
        : path !== '/' && path !== ''
          ? [404, { error: 'unknown_route' }]
          : [200, poller.read()];
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(status === 405 ? { Allow: 'GET' } : {}),
    });
    res.end(JSON.stringify(body));
  }

  function install(server) {
    server.middlewares.use(HONEYPOT_ROUTE, handler);
    if (autoStart) poller.start();
    server.httpServer?.once('close', poller.stop);
  }

  return {
    name: 'kr-honeypot',
    configureServer: install,
    configurePreviewServer: install,
    closeBundle: poller.stop,
    api: { poller },
  };
}
