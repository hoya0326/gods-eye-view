/**
 * Gwangju bus positions from the MOLIT TAGO bus location service
 * (국토교통부_(TAGO)_버스위치정보, data.go.kr), as standard cache items.
 *
 * One call per route: getRouteAcctoBusLcList(cityCode, routeId). The key is
 * read on the server only (DATA_GO_KR_SERVICE_KEY) and never reaches the
 * browser. TAGO gives no per-bus timestamp, so `time` is the fetch time.
 */

import { SourceStatusError } from '../poller.js';

export const TAGO_BUS_LOCATION_URL =
  'https://apis.data.go.kr/1613000/BusLcInfoInqireService/getRouteAcctoBusLcList';
// shortcut: TAGO city code for 광주광역시 taken from TAGO docs, not yet confirmed
// by a live getCtyCodeList call; override with KR_GWANGJU_CITY_CODE if it differs.
export const GWANGJU_CITY_CODE = '24';
/** Most routes one refresh may ask for: each costs one call per refresh. */
export const GWANGJU_MAX_ROUTES = 10;
const ROUTE_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

/** data.go.kr hands out an "Encoding" and a "Decoding" key; accept either. */
export function normalizeServiceKey(raw) {
  const key = String(raw || '').trim();
  if (!/%[0-9a-f]{2}/i.test(key)) return key;
  try {
    return decodeURIComponent(key);
  } catch {
    return key;
  }
}

/** Route ids from a comma-separated setting, deduplicated, invalid ones dropped. */
export function parseRouteIds(raw) {
  const ids = String(raw || '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => ROUTE_ID_PATTERN.test(id));
  return [...new Set(ids)].slice(0, GWANGJU_MAX_ROUTES);
}

const finite = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const text = (value) =>
  value === undefined || value === null || value === '' ? null : String(value);

/**
 * Turn one TAGO response body (text) into standard items.
 * Throws SourceStatusError('quota_exceeded') for the daily-limit answer and a
 * plain Error for any other refusal or malformed body.
 * @param {string} bodyText
 * @param {string} routeId The route asked for.
 * @param {string} fetchedAt ISO time of the call.
 */
export function parseTagoBusLocations(bodyText, routeId, fetchedAt) {
  let body;
  try {
    body = JSON.parse(bodyText);
  } catch {
    // The data.go.kr gateway answers key and quota faults in XML even when
    // JSON was asked for.
    const code = /<returnReasonCode>\s*(\d+)\s*</.exec(bodyText)?.[1];
    if (code === '22' || /LIMITED_NUMBER_OF_SERVICE_REQUESTS/.test(bodyText))
      throw new SourceStatusError('quota_exceeded', 'TAGO daily limit reached');
    throw new Error(`TAGO answered non-JSON (reason code ${code ?? 'none'})`);
  }
  const header = body?.response?.header;
  const code = text(header?.resultCode);
  if (code === '22')
    throw new SourceStatusError('quota_exceeded', 'TAGO daily limit reached');
  if (code !== '00')
    throw new Error(`TAGO result ${code ?? '?'}: ${header?.resultMsg ?? ''}`);
  const raw = body.response.body?.items?.item;
  // TAGO sends one bus as an object, several as an array, none as "".
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? [raw]
      : [];
  const items = [];
  for (const bus of list) {
    const lat = finite(bus.gpslati);
    const lon = finite(bus.gpslong);
    const vehicleNo = text(bus.vehicleno);
    // Gwangju lies near 35.1N 126.9E: anything far off is a bad fix.
    if (lat === null || lon === null || !vehicleNo) continue;
    if (Math.abs(lat - 35.15) > 1 || Math.abs(lon - 126.85) > 1) continue;
    items.push({
      id: vehicleNo,
      lat,
      lon,
      time: fetchedAt,
      props: {
        routeId,
        routeNo: text(bus.routenm),
        routeType: text(bus.routetp),
        nodeId: text(bus.nodeid),
        nodeName: text(bus.nodenm),
        nodeOrd: finite(bus.nodeord),
        vehicleNo,
      },
    });
  }
  return items;
}

/**
 * Fetch every configured route and merge the buses. Any failed route fails
 * the refresh, so a half-empty map is never reported as `ok`.
 * @param {{serviceKey: string, routeIds: string[], cityCode?: string,
 *   fetchImpl?: typeof fetch, signal?: AbortSignal, now?: () => number}} options
 */
export async function fetchGwangjuBus({
  serviceKey,
  routeIds,
  cityCode = GWANGJU_CITY_CODE,
  fetchImpl = fetch,
  signal,
  now = Date.now,
}) {
  const items = [];
  for (const routeId of routeIds) {
    const url = new URL(TAGO_BUS_LOCATION_URL);
    url.search = new URLSearchParams({
      serviceKey: normalizeServiceKey(serviceKey),
      cityCode,
      routeId,
      numOfRows: '100',
      pageNo: '1',
      _type: 'json',
    }).toString();
    const response = await fetchImpl(url, {
      signal,
      headers: { Accept: 'application/json' },
    });
    if (response.status === 429)
      throw new SourceStatusError('quota_exceeded', 'TAGO HTTP 429');
    if (!response.ok) throw new Error(`TAGO HTTP ${response.status}`);
    const fetchedAt = new Date(now()).toISOString();
    items.push(
      ...parseTagoBusLocations(await response.text(), routeId, fetchedAt),
    );
  }
  return items;
}
