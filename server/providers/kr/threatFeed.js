/**
 * Threat feed and vulnerability notices (plan v0.3 section 7.7 ①), on the
 * shared cache poller. Each source has its own poller and cache entry:
 *   GET /api/kr/threat/kev        CISA KEV, newest 50, every 6 h
 *   GET /api/kr/threat/kisa       KISA 보호나라 보안공지, every 6 h
 *   GET /api/kr/threat/iocs       ThreatFox IOCs of the last day, every 30 min
 *   GET /api/kr/threat/countries  IOC counts per country, for the choropleth
 *
 * Settings (server-only, .env):
 *   ABUSE_CH_AUTH_KEY  free abuse.ch Auth-Key; without it ThreatFox is
 *                      `no_key` and never called
 *   KR_KEV_URL, KR_KISA_RSS_URL  optional source overrides
 */

import { createCachePoller } from './poller.js';
import {
  countByCountry,
  fetchKev,
  fetchKisa,
  fetchThreatFox,
} from './sources/threatFeeds.js';

const HOUR_MS = 3_600_000;

/**
 * @param {{env?: Record<string, string|undefined>, fetchImpl?: typeof fetch,
 *   lookupCountry?: (ip: string) => ?string, autoStart?: boolean}} [options]
 *   `lookupCountry` is where a GeoIP database plugs in; until then every IOC
 *   counts under `unknown`.
 */
export function threatFeedProxy({
  env = process.env,
  fetchImpl = fetch,
  lookupCountry = () => null,
  autoStart = true,
} = {}) {
  const setting = (name) => String(env[name] || '').trim();
  const pollers = {
    kev: createCachePoller({
      layer: 'kr-threat-kev',
      source: 'CISA Known Exploited Vulnerabilities',
      intervalMs: 6 * HOUR_MS,
      fetchItems: (signal) =>
        fetchKev({
          url: setting('KR_KEV_URL') || undefined,
          fetchImpl,
          signal,
        }),
    }),
    kisa: createCachePoller({
      layer: 'kr-threat-kisa',
      source: 'KISA 보호나라 보안공지',
      intervalMs: 6 * HOUR_MS,
      fetchItems: (signal) =>
        fetchKisa({
          url: setting('KR_KISA_RSS_URL') || undefined,
          fetchImpl,
          signal,
        }),
    }),
    iocs: createCachePoller({
      layer: 'kr-threat-iocs',
      source: 'abuse.ch ThreatFox',
      intervalMs: HOUR_MS / 2,
      configured: () => Boolean(setting('ABUSE_CH_AUTH_KEY')),
      fetchItems: (signal) =>
        fetchThreatFox({
          authKey: setting('ABUSE_CH_AUTH_KEY'),
          lookupCountry,
          fetchImpl,
          signal,
        }),
    }),
  };

  function countries() {
    const { layer, status, fetchedAt, source, items } = pollers.iocs.read();
    return { layer, status, fetchedAt, source, counts: countByCountry(items) };
  }

  function json(res, status, body) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(body));
  }

  /** Connect handler mounted at /api; `req.url` is relative to it. */
  function handle(req, res, next) {
    const name = /^\/kr\/threat\/([a-z]+)\/?(?:\?|$)/.exec(
      String(req.url || ''),
    )?.[1];
    if (!name || !(Object.hasOwn(pollers, name) || name === 'countries'))
      return next();
    if (req.method !== 'GET')
      return json(res, 405, { error: 'Method Not Allowed' });
    json(res, 200, name === 'countries' ? countries() : pollers[name].read());
  }

  const stopAll = () => Object.values(pollers).forEach((p) => p.stop());
  function install(server) {
    server.middlewares.use('/api', handle);
    if (autoStart) Object.values(pollers).forEach((p) => p.start());
    server.httpServer?.once('close', stopAll);
  }

  return {
    name: 'kr-threat-feed',
    configureServer: install,
    configurePreviewServer: install,
    closeBundle: stopAll,
    api: { pollers, handle, countries },
  };
}
