import { SourceStatusError, createCachePoller } from './poller.js';
import { createCallBudget } from './budget.js';

/**
 * 한국판: 에어코리아(한국환경공단) 측정소별 실시간 대기오염 어댑터.
 * 전국 실시간 측정값 1회 + 측정소 좌표(하루 1회)를 공유 캐시 폴러로 받아,
 * 원본 대기질 레이어가 읽는 스냅샷 형식(schemaVersion 1, readings)으로 내준다.
 * 키(DATA_GO_KR_SERVICE_KEY)는 서버에만 있고 브라우저는 /api/kr/air-quality만 읽는다.
 */

export const AIRKOREA_LAYER = 'kr-air-quality';
export const AIRKOREA_SOURCE = '에어코리아 대기오염정보';
export const AIRKOREA_ROUTE = '/api/kr/air-quality';
export const AIRKOREA_REALTIME_URL =
  'https://apis.data.go.kr/B552584/ArpltnInforInqireSvc/getCtprvnRltmMesureDnsty';
export const AIRKOREA_STATIONS_URL =
  'https://apis.data.go.kr/B552584/MsrstnInfoInqireSvc/getMsrstnList';
/** 측정값은 매시 갱신된다. 15분마다 보면 하루 96회 + 측정소 목록 1회. */
export const AIRKOREA_REFRESH_MS = 15 * 60 * 1000;
const STATIONS_TTL_MS = 24 * 60 * 60 * 1000;
const ROWS_PER_PAGE = 1000;
const MAX_PAGES = 3;
/** 개발계정 일일 한도(보수적으로 500). */
const DAILY_LIMIT = 500;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const QUOTA_CODES = new Set(['22']);
const EMPTY_CODES = new Set(['03']);

/** 응답 필드 접두어 → 레이어 오염물질 id와 단위. 가스는 ppm, 먼지는 µg/m³. */
export const AIRKOREA_POLLUTANTS = Object.freeze({
  pm25: { parameter: 'PM2.5', units: 'µg/m³' },
  pm10: { parameter: 'PM10', units: 'µg/m³' },
  o3: { parameter: 'O3', units: 'ppm' },
  no2: { parameter: 'NO2', units: 'ppm' },
  so2: { parameter: 'SO2', units: 'ppm' },
  co: { parameter: 'CO', units: 'ppm' },
});
const UNITS = Object.fromEntries(
  Object.values(AIRKOREA_POLLUTANTS).map((p) => [p.parameter, p.units]),
);

const num = (value) => {
  const text = String(value ?? '').trim();
  return text === '' || text === '-' || !Number.isFinite(Number(text))
    ? null
    : Number(text);
};

/** 'YYYY-MM-DD HH:MM' (KST, 그 시간 평균의 끝) → epoch ms. '24:00'도 받는다. */
export function parseAirKoreaTime(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(
    String(value ?? '').trim(),
  );
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) - KST_OFFSET_MS;
}

/** 응답 본문의 결과 코드와 항목. JSON이 아니면(한도 초과 등 XML 오류) 코드만 읽는다. */
export function readAirKoreaBody(text) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    const tag = (name) =>
      new RegExp(`<${name}>\\s*([^<]+?)\\s*</${name}>`).exec(text)?.[1];
    return {
      code: tag('returnReasonCode') ?? tag('resultCode') ?? null,
      message:
        tag('returnAuthMsg') ?? tag('resultMsg') ?? 'unreadable response',
      items: [],
      totalCount: 0,
    };
  }
  const header = body?.response?.header ?? {};
  const responseBody = body?.response?.body ?? {};
  // 에어코리아 JSON은 items가 바로 배열이다(다른 포털 API는 items.item).
  const raw = responseBody?.items?.item ?? responseBody?.items ?? [];
  return {
    code: header.resultCode == null ? null : String(header.resultCode),
    message: String(header.resultMsg ?? ''),
    items: Array.isArray(raw) ? raw : raw ? [raw] : [],
    totalCount: Number(responseBody.totalCount) || 0,
  };
}

const inKorea = {
  lat: (v) => v != null && v >= 32 && v <= 39.5,
  lon: (v) => v != null && v >= 124 && v <= 132,
};

/**
 * 측정소 목록 항목 → { name, addr, lat, lon, network }, 좌표가 없으면 null.
 * dmX/dmY 중 어느 쪽이 위도인지는 값의 범위로 고른다(한국에서는 두 범위가 겹치지 않는다).
 */
export function normalizeAirKoreaStation(raw) {
  const name = String(raw?.stationName ?? '').trim();
  const x = num(raw?.dmX);
  const y = num(raw?.dmY);
  const [lat, lon] =
    inKorea.lat(x) && inKorea.lon(y)
      ? [x, y]
      : inKorea.lat(y) && inKorea.lon(x)
        ? [y, x]
        : [null, null];
  if (!name || lat == null) return null;
  return {
    name,
    addr: String(raw?.addr ?? '').trim(),
    lat,
    lon,
    network: String(raw?.mangName ?? '').trim() || null,
  };
}

/** 이름이 같은 측정소가 여러 시도에 있으면 주소의 시도명으로 가른다. */
export function findStation(stations, name, sido) {
  const named = stations.get(name);
  if (!named?.length) return null;
  if (named.length === 1) return named[0];
  return named.find((s) => sido && s.addr.startsWith(sido)) ?? null;
}

/**
 * 실시간 항목 + 측정소 → 폴러 표준 항목 { id, lat, lon, time, props }, 못 맞추면 null.
 * props.values[parameter] = { hour, day, flagged }: hour는 1시간 값, day는 24시간 이동평균(먼지).
 */
export function normalizeAirKoreaMeasurement(raw, stations) {
  const name = String(raw?.stationName ?? '').trim();
  const sido = String(raw?.sidoName ?? '').trim();
  const time = parseAirKoreaTime(raw?.dataTime);
  const station = findStation(stations, name, sido);
  if (!station || time == null) return null;
  const values = {};
  for (const [key, { parameter }] of Object.entries(AIRKOREA_POLLUTANTS)) {
    const hour = num(raw[`${key}Value`]);
    const day = num(raw[`${key}Value24`]);
    const flagged = String(raw[`${key}Flag`] ?? '').trim() !== '';
    if (hour == null && day == null && !flagged) continue;
    values[parameter] = { hour, day, flagged };
  }
  return {
    id: `${sido}:${name}`,
    lat: station.lat,
    lon: station.lon,
    time: new Date(time).toISOString(),
    props: { name, sido, network: station.network, values },
  };
}

function keyParam(serviceKey) {
  // 포털의 "Encoding" 키는 이미 인코딩돼 있고 "Decoding" 키는 아니다. 둘 다 받는다.
  return /%[0-9A-Fa-f]{2}/.test(serviceKey)
    ? serviceKey
    : encodeURIComponent(serviceKey);
}

const serviceKeyFromEnv = () =>
  String(process.env.DATA_GO_KR_SERVICE_KEY ?? '').trim();

/** 쪽을 넘기며 항목을 모두 읽는다. 한도 초과·오류는 SourceStatusError. */
async function fetchAllPages(
  baseUrl,
  query,
  { serviceKey, fetchImpl, signal },
) {
  const items = [];
  for (let pageNo = 1; pageNo <= MAX_PAGES; pageNo++) {
    const url =
      `${baseUrl}?serviceKey=${keyParam(serviceKey)}&returnType=json` +
      `&numOfRows=${ROWS_PER_PAGE}&pageNo=${pageNo}${query}`;
    const response = await fetchImpl(url, { signal });
    const body = readAirKoreaBody(await response.text());
    if (QUOTA_CODES.has(body.code))
      throw new SourceStatusError('quota_exceeded', body.message);
    if (EMPTY_CODES.has(body.code)) break;
    if (body.code !== '00')
      throw new SourceStatusError(
        'error',
        body.code ? `${body.code}: ${body.message}` : `HTTP ${response.status}`,
      );
    items.push(...body.items);
    if (pageNo * ROWS_PER_PAGE >= body.totalCount) break;
  }
  return items;
}

/** 측정소 좌표: 이름 → [측정소…]. */
export async function fetchAirKoreaStations({
  serviceKey = serviceKeyFromEnv(),
  fetchImpl = fetch,
  signal,
} = {}) {
  const raw = await fetchAllPages(AIRKOREA_STATIONS_URL, '', {
    serviceKey,
    fetchImpl,
    signal,
  });
  const stations = new Map();
  for (const item of raw) {
    const station = normalizeAirKoreaStation(item);
    if (!station) continue;
    stations.set(station.name, [
      ...(stations.get(station.name) ?? []),
      station,
    ]);
  }
  return stations;
}

/** 전국 실시간 측정값(ver 1.3: 먼지 24시간 이동평균 포함). */
export async function fetchAirKoreaMeasurements({
  stations,
  serviceKey = serviceKeyFromEnv(),
  fetchImpl = fetch,
  signal,
} = {}) {
  const raw = await fetchAllPages(
    AIRKOREA_REALTIME_URL,
    `&sidoName=${encodeURIComponent('전국')}&ver=1.3`,
    { serviceKey, fetchImpl, signal },
  );
  return raw
    .map((item) => normalizeAirKoreaMeasurement(item, stations))
    .filter(Boolean);
}

/**
 * 캐시 항목 → 대기질 레이어 행(src/layers/airQuality/providers.js의 형식).
 * - parameter를 주면 그 오염물질의 1시간 값만(EEA 시간 등급으로 칠해진다).
 * - mode 'aqi'면 모든 오염물질: 먼지는 24시간 이동평균(US AQI의 24시간 표),
 *   가스는 1시간 값. 24시간 값이 없는 먼지는 1시간 값을 보내 등급 없이 남긴다.
 */
export function airKoreaReadings(items, { parameter, mode } = {}) {
  const rows = [];
  for (const item of items) {
    const observedMs = Date.parse(item.time);
    for (const [param, v] of Object.entries(item.props.values)) {
      if (mode !== 'aqi' && param !== parameter) continue;
      const pm = param === 'PM2.5' || param === 'PM10';
      const daily = mode === 'aqi' && pm && v.day != null;
      const value = daily ? v.day : v.hour;
      if (value == null && !v.flagged) continue;
      // shortcut: O3·CO는 1시간 값 하나라 US AQI에서 등급이 안 붙는다(NowCast·8시간 평균엔 시간별 이력이 필요). 이력을 저장하게 되면 여기서 보낸다.
      rows.push({
        id: `airkorea:${item.id}:${param}`,
        provider: 'airkorea',
        stationId: item.id,
        name: item.props.name,
        lat: item.lat,
        lon: item.lon,
        observedMs,
        parameter: param,
        units: UNITS[param],
        value,
        kind: 'observation',
        averagingMinutes: daily ? 1440 : 60,
        ...(v.flagged && !daily ? { qualityFlagged: true } : {}),
        monitor: true,
      });
    }
  }
  return rows;
}

/** 폴러 항목 → 레이어 스냅샷 응답(상태 코드와 본문). */
export function airKoreaSnapshot(entry, query = {}) {
  // 키가 없으면 레이어는 이 측정망을 조용히 빼고 OpenAQ만 그린다.
  if (entry.status === 'no_key')
    return { status: 200, body: { unavailable: true, code: 'not_configured' } };
  const fresh = entry.status === 'ok' || entry.status === 'empty';
  if (!fresh && !entry.items.length)
    return { status: 503, body: { error: entry.status } };
  return {
    status: 200,
    body: {
      schemaVersion: 1,
      readings: airKoreaReadings(entry.items, query),
      // 마지막 갱신이 실패했으면 이전 값을 stale로 내보낸다.
      ...(fresh ? {} : { stale: true }),
    },
  };
}

/**
 * Vite 미들웨어: GET /api/kr/air-quality[?parameter=PM2.5 | ?mode=aqi]
 * 폴러가 15분마다 에어코리아를 부르므로 접속자 수와 호출 수는 상관없다.
 */
export function airKoreaProxy({
  fetchImpl = fetch,
  now = Date.now,
  budget = createCallBudget({ now, limits: { airkorea: DAILY_LIMIT } }),
  autoStart = true,
} = {}) {
  let stations = null;
  let stationsAt = -Infinity;
  const stationsDue = () => !stations || now() - stationsAt >= STATIONS_TTL_MS;
  const poller = createCachePoller({
    layer: AIRKOREA_LAYER,
    source: AIRKOREA_SOURCE,
    configured: () => Boolean(serviceKeyFromEnv()),
    budget,
    api: 'airkorea',
    callsPerRefresh: () => (stationsDue() ? 2 : 1),
    intervalMs: AIRKOREA_REFRESH_MS,
    now,
    async fetchItems(signal) {
      if (stationsDue()) {
        stations = await fetchAirKoreaStations({ fetchImpl, signal });
        stationsAt = now();
      }
      return fetchAirKoreaMeasurements({ stations, fetchImpl, signal });
    },
  });

  function install(server) {
    server.middlewares.use(AIRKOREA_ROUTE, (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' });
        res.end();
        return;
      }
      const params = new URL(req.url ?? '/', 'http://local').searchParams;
      const { status, body } = airKoreaSnapshot(poller.read(), {
        parameter: params.get('parameter') ?? undefined,
        mode: params.get('mode') ?? undefined,
      });
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body));
    });
    if (autoStart) poller.start();
    server.httpServer?.once('close', poller.stop);
  }

  return {
    name: 'kr-airkorea',
    configureServer: install,
    configurePreviewServer: install,
    closeBundle: poller.stop,
    api: { poller },
  };
}
