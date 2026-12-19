/**
 * Gwangju bus on the existing Transit layer (plan v0.3 section 7.2).
 *
 * A shared cache poller asks TAGO for each configured route and keeps one
 * standard cache entry. This plugin then:
 *   GET /api/kr/gwangju-bus                    → the standard cache entry
 *   GET /api/transit/feeds                     → upstream catalog + Gwangju
 *   GET /api/transit/vehicles/kr-gwangju-bus   → the entry as a transit snapshot
 * so the Transit layer draws, trails and cards the buses like any GTFS-RT
 * feed. It must be installed before transitProxy(); other /api/transit paths
 * fall through to it.
 *
 * Settings (server-only, .env):
 *   DATA_GO_KR_SERVICE_KEY  data.go.kr key (Encoding or Decoding form)
 *   KR_GWANGJU_BUS_ROUTES   comma-separated TAGO route ids (max 10)
 *   KR_GWANGJU_CITY_CODE    optional, defaults to GWANGJU_CITY_CODE
 * Without a key or routes the feed is not listed and nothing is called.
 */

import { publicTransitCatalog } from '../../../src/data/transitFeeds.js';
import { transitResponseHeaders } from '../../../src/data/transitProxy.js';
import { createCallBudget } from './budget.js';
import { createCachePoller } from './poller.js';
import { sharedSnapshots } from './snapshots.js';
import {
  GWANGJU_CITY_CODE,
  fetchGwangjuBus,
  parseRouteIds,
} from './sources/gwangjuBus.js';

export const GWANGJU_BUS_FEED_ID = 'kr-gwangju-bus';
export const GWANGJU_BUS_SOURCE = '국토교통부 TAGO 버스위치정보';

/** Catalog entry in the shape `transitFeedFromCatalog` accepts. */
export const GWANGJU_BUS_FEED = Object.freeze({
  id: GWANGJU_BUS_FEED_ID,
  name: '광주 시내버스',
  operator: '광주광역시',
  region: '광주광역시',
  center: Object.freeze({ lat: 35.1595, lon: 126.8526 }),
  loadRadiusKm: 35,
  license: '공공데이터포털 이용허락범위',
  licenseUrl: 'https://www.data.go.kr/',
  attribution: '국토교통부 TAGO (data.go.kr)',
  historyRetention: false,
  defaultMode: 'bus',
});

/** The cache entry as the snapshot `/api/transit/vehicles/<id>` serves. */
export function gwangjuBusSnapshot(entry) {
  const fetchedAt = Date.parse(entry.fetchedAt);
  const vehicles = entry.items.map((item) => ({
    id: item.id,
    lat: item.lat,
    lon: item.lon,
    bearing: null,
    speedMps: null,
    timestamp: Math.floor(Date.parse(item.time) / 1000),
    // TAGO gives no per-bus time; the layer ages fetch-time fixes conservatively.
    timestampSource: 'fetch',
    routeId: item.props.routeNo ?? item.props.routeId,
    tripId: null,
    directionId: null,
    label: item.props.vehicleNo,
    stopId: item.props.nodeName ?? item.props.nodeId,
    status: null,
    occupancy: null,
  }));
  return {
    feedId: GWANGJU_BUS_FEED_ID,
    name: GWANGJU_BUS_FEED.name,
    fetchedAt,
    feedTimestamp: null,
    version: null,
    entityCount: vehicles.length,
    truncated: false,
    count: vehicles.length,
    vehicles,
  };
}

function readSettings(env) {
  return {
    serviceKey: String(env.DATA_GO_KR_SERVICE_KEY || '').trim(),
    routeIds: parseRouteIds(env.KR_GWANGJU_BUS_ROUTES),
    cityCode:
      String(env.KR_GWANGJU_CITY_CODE || '').trim() || GWANGJU_CITY_CODE,
  };
}

/**
 * @param {{env?: Record<string, string|undefined>, fetchImpl?: typeof fetch,
 *   budget?: ReturnType<typeof createCallBudget>, autoStart?: boolean,
 *   store?: object|null}} [options] `store` defaults to the shared snapshot
 *   store when the poller auto-starts (the dev server), else none (tests).
 */
export function gwangjuBusProxy({
  env = process.env,
  fetchImpl = fetch,
  budget = createCallBudget(),
  autoStart = true,
  store = autoStart ? sharedSnapshots : null,
} = {}) {
  const configured = () => {
    const { serviceKey, routeIds } = readSettings(env);
    return Boolean(serviceKey) && routeIds.length > 0;
  };
  const poller = createCachePoller({
    layer: GWANGJU_BUS_FEED_ID,
    source: GWANGJU_BUS_SOURCE,
    api: 'tago-bus-location',
    budget,
    store,
    configured,
    callsPerRefresh: () => Math.max(1, readSettings(env).routeIds.length),
    fetchItems: (signal) =>
      fetchGwangjuBus({ ...readSettings(env), fetchImpl, signal }),
  });

  function json(res, status, body, headers = {}) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    });
    res.end(JSON.stringify(body));
  }

  /** Connect handler mounted at /api; `req.url` is relative to it. */
  function handle(req, res, next) {
    const path = String(req.url || '')
      .split('?')[0]
      .replace(/\/$/, '');
    const known =
      path === '/kr/gwangju-bus' ||
      path === '/transit/feeds' ||
      path === `/transit/vehicles/${GWANGJU_BUS_FEED_ID}`;
    if (!known) return next();
    // Catalog without Gwangju when unconfigured: transitProxy answers as before.
    if (path === '/transit/feeds' && !configured()) return next();
    if (req.method !== 'GET')
      return json(res, 405, { error: 'Method Not Allowed' });
    if (path === '/kr/gwangju-bus') return json(res, 200, poller.read());
    if (path === '/transit/feeds') {
      return json(
        res,
        200,
        { feeds: [...publicTransitCatalog(), GWANGJU_BUS_FEED] },
        { 'Cache-Control': 'public, max-age=3600' },
      );
    }
    const entry = poller.read();
    // Never fetched yet: say so. A fetched-but-empty route (night) is a 200 with no buses.
    if (!entry.fetchedAt) {
      const retry = Math.ceil(budget.intervalMs('tago-bus-location') / 1000);
      return json(
        res,
        503,
        {
          error: 'Transit feed unavailable',
          feedId: GWANGJU_BUS_FEED_ID,
          status: entry.status,
          retryInSec: retry,
        },
        { 'Retry-After': String(retry), 'X-GEV-Cache': 'NONE' },
      );
    }
    const fetchedAt = Date.parse(entry.fetchedAt);
    res.writeHead(
      200,
      transitResponseHeaders(
        entry.status === 'ok' || entry.status === 'empty'
          ? 'HIT'
          : 'STALE-ERROR',
        'apis.data.go.kr',
        fetchedAt,
      ),
    );
    res.end(JSON.stringify(gwangjuBusSnapshot(entry)));
  }

  function install(server) {
    server.middlewares.use('/api', handle);
    if (autoStart) poller.start();
    server.httpServer?.once('close', poller.stop);
  }

  return {
    name: 'kr-gwangju-bus',
    configureServer: install,
    configurePreviewServer: install,
    closeBundle: poller.stop,
    api: { poller, handle },
  };
}
