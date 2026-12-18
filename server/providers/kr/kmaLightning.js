import { SourceStatusError, createCachePoller } from './poller.js';
import { createCallBudget } from './budget.js';

/**
 * 한국판: 기상청 낙뢰관측자료 조회서비스(공공데이터포털) 어댑터.
 * 응답을 계획서 5.2의 표준 캐시 항목 { layer, status, fetchedAt, source, count, items }로 바꾼다.
 * 키(DATA_GO_KR_SERVICE_KEY)는 서버에만 있고 브라우저는 /api/kr/lightning만 읽는다.
 */

export const KMA_LIGHTNING_LAYER = 'kr-lightning';
export const KMA_LIGHTNING_SOURCE = '기상청 낙뢰관측자료 조회서비스';
export const KMA_LIGHTNING_URL =
  'https://apis.data.go.kr/1360000/LgtInfoService/getLgt';
export const KMA_LIGHTNING_ROUTE = '/api/kr/lightning';
/** 기상청이 5분 주기로 생산한다 (계획서 7.3: 하루 288회). */
export const KMA_LIGHTNING_REFRESH_MS = 5 * 60 * 1000;
/** 화면에는 최근 1시간 낙뢰만 남긴다. */
export const KMA_LIGHTNING_WINDOW_MS = 60 * 60 * 1000;
/** 조회는 현재 시각 10분 전부터 가능하다 (API 문서). */
const QUERY_DELAY_MS = 10 * 60 * 1000;
const ROWS_PER_PAGE = 1000;
const MAX_PAGES = 3;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
/** 대지방전 1, 구름방전 2. */
const LGT_TYPES = Object.freeze({ 1: 'ground', 2: 'cloud' });
// 공공데이터포털 공통 오류 코드: 22 한도 초과, 03 자료 없음.
const QUOTA_CODES = new Set(['22']);
const EMPTY_CODES = new Set(['03']);

/** epoch ms → 'YYYYMMDDHHmm' (KST): 10분 전 시각을 5분 단위로 내림. */
export function kmaQueryDateTime(at) {
  const step = 5 * 60 * 1000;
  const kst = new Date(
    Math.floor((at - QUERY_DELAY_MS) / step) * step + KST_OFFSET_MS,
  );
  return kst.toISOString().slice(0, 16).replace(/[-T:]/g, '');
}

/** 'YYYYMMDDHHMISS' (KST) → epoch ms, 형식이 틀리면 null. */
export function parseKmaTime(value) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?$/.exec(
    String(value ?? ''),
  );
  if (!m) return null;
  return (
    Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)) -
    KST_OFFSET_MS
  );
}

/** 응답 본문의 결과 코드와 항목. JSON이 아니면(한도 초과 등 XML 오류) 코드만 읽는다. */
export function readKmaBody(text) {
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
  const raw = responseBody?.items?.item ?? [];
  return {
    code: header.resultCode == null ? null : String(header.resultCode),
    message: String(header.resultMsg ?? ''),
    // 한 건이면 배열이 아니라 객체로 올 수 있다.
    items: Array.isArray(raw) ? raw : raw ? [raw] : [],
    totalCount: Number(responseBody.totalCount) || 0,
  };
}

const num = (value) =>
  value === null || value === '' || !Number.isFinite(Number(value))
    ? null
    : Number(value);

/** 원본 항목 하나 → 표준 항목, 위치·시각이 틀리면 null. */
export function normalizeKmaStrike(raw) {
  const lat = num(raw?.wgs84Lat);
  const lon = num(raw?.wgs84Lon);
  const time = parseKmaTime(raw?.dateTime);
  if (lat == null || lon == null || time == null) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const intensity = num(raw?.intensity);
  return {
    id: `${raw?.lgtType ?? 0}:${raw?.strokesId ?? `${raw.dateTime}:${lat}:${lon}`}`,
    lat,
    lon,
    time: new Date(time).toISOString(),
    props: {
      intensity,
      // shortcut: 극성은 강도의 부호로 본다(문서에 명시 없음). 실데이터로 확인되면 이 주석을 지운다.
      polarity: intensity == null ? null : intensity < 0 ? '-' : '+',
      lgtType: LGT_TYPES[Number(raw?.lgtType)] ?? null,
      altitudeKm: num(raw?.altitudeKm),
      errorRangeKm: num(raw?.errorRangeKm),
    },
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

/**
 * 대지·구름방전을 한 번씩(페이지가 넘치면 최대 3쪽) 조회해 표준 항목 목록을 돌려준다.
 * 한도 초과·오류는 SourceStatusError로 던져 폴러가 status로 바꾼다.
 */
export async function fetchKmaStrikes({
  serviceKey = serviceKeyFromEnv(),
  now = Date.now(),
  fetchImpl = fetch,
  signal,
} = {}) {
  const dateTime = kmaQueryDateTime(now);
  const items = [];
  for (const lgtType of Object.keys(LGT_TYPES)) {
    for (let pageNo = 1; pageNo <= MAX_PAGES; pageNo++) {
      const url =
        `${KMA_LIGHTNING_URL}?serviceKey=${keyParam(serviceKey)}&pageNo=${pageNo}` +
        `&numOfRows=${ROWS_PER_PAGE}&dataType=JSON&lgtType=${lgtType}&dateTime=${dateTime}`;
      const response = await fetchImpl(url, { signal });
      const body = readKmaBody(await response.text());
      if (QUOTA_CODES.has(body.code))
        throw new SourceStatusError('quota_exceeded', body.message);
      if (EMPTY_CODES.has(body.code)) break;
      if (body.code !== '00')
        throw new SourceStatusError(
          'error',
          body.code
            ? `${body.code}: ${body.message}`
            : `HTTP ${response.status}`,
        );
      for (const raw of body.items) {
        const strike = normalizeKmaStrike(raw);
        if (strike) items.push(strike);
      }
      if (pageNo * ROWS_PER_PAGE >= body.totalCount) break;
    }
  }
  return items;
}

/** 최근 1시간 창: 이전 낙뢰와 새 낙뢰를 합치고(같은 id는 한 번) 1시간 지난 것을 버린다. 최신순. */
export function mergeLightningWindow(previous, next, now = Date.now()) {
  const cutoff = now - KMA_LIGHTNING_WINDOW_MS;
  const byId = new Map();
  for (const item of [...previous, ...next])
    if (Date.parse(item.time) >= cutoff) byId.set(item.id, item);
  return [...byId.values()].sort(
    (a, b) => Date.parse(b.time) - Date.parse(a.time),
  );
}

/**
 * Vite 미들웨어: GET /api/kr/lightning → 공유 캐시 폴러의 표준 항목.
 * 폴러가 5분마다 기상청을 부르므로 접속자 수와 호출 수는 상관없다.
 */
export function kmaLightningProxy({
  fetchImpl = fetch,
  now = Date.now,
  budget = createCallBudget({ now }),
  autoStart = true,
} = {}) {
  let window = [];
  const poller = createCachePoller({
    layer: KMA_LIGHTNING_LAYER,
    source: KMA_LIGHTNING_SOURCE,
    configured: () => Boolean(serviceKeyFromEnv()),
    budget,
    api: 'kma-lightning',
    // 대지·구름방전 각 1회 (한 쪽을 넘는 날은 드물다).
    callsPerRefresh: 2,
    intervalMs: KMA_LIGHTNING_REFRESH_MS,
    now,
    async fetchItems(signal) {
      const at = now();
      const fresh = await fetchKmaStrikes({ now: at, fetchImpl, signal });
      window = mergeLightningWindow(window, fresh, at);
      return window;
    },
  });

  function install(server) {
    server.middlewares.use(KMA_LIGHTNING_ROUTE, (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { Allow: 'GET, HEAD' });
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(
        req.method === 'HEAD' ? undefined : JSON.stringify(poller.read()),
      );
    });
    if (autoStart) poller.start();
    server.httpServer?.once('close', poller.stop);
  }

  return {
    name: 'kr-kma-lightning',
    configureServer: install,
    configurePreviewServer: install,
    closeBundle: poller.stop,
    api: { poller },
  };
}
