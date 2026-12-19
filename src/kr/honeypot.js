import { fromDegrees } from '../geo/ellipsoid.js';
import { drawOf } from '../render/rendererOf.js';
import { cssColor, withAlpha } from '../render/color.js';

/**
 * 한국판 허니팟 공격 레이어 (계획서 7.4): 공격 출발 도시 → 허니팟 위치를 호(arc)로
 * 그린다. 공격 수가 많을수록 굵다. 데이터는 /api/kr/honeypot (server/providers/kr/honeypot.js).
 */
export const HONEYPOT_LAYER_ID = 'kr-honeypot';
const ROUTE = '/api/kr/honeypot';
const ARC_COLOR = cssColor('#ff453a');
const TARGET_COLOR = cssColor('#ffd60a');
const EARTH_RADIUS_M = 6_371_000;
const STATUS_TEXT = {
  no_key: '허니팟 미연결 (.env의 HONEYPOT_API_URL·TOKEN)',
  error: '허니팟 API에 닿지 않음 (SSH 터널 확인)',
  quota_exceeded: '호출 한도 초과',
};

/** 표준 캐시 항목을 받는다. 형식이 깨졌으면 throw. */
export async function fetchHoneypotSnapshot({
  fetchImpl = (...args) => globalThis.fetch(...args),
  signal,
} = {}) {
  const response = await fetchImpl(ROUTE, { signal });
  if (!response.ok) throw new Error(`honeypot HTTP ${response.status}`);
  const body = await response.json();
  if (body?.layer !== HONEYPOT_LAYER_ID || !Array.isArray(body.items))
    throw new Error('Malformed honeypot snapshot');
  return body;
}

const toVector = (lon, lat) => {
  const φ = (lat * Math.PI) / 180;
  const λ = (lon * Math.PI) / 180;
  return [Math.cos(φ) * Math.cos(λ), Math.cos(φ) * Math.sin(λ), Math.sin(φ)];
};

/**
 * 대원(great circle)을 따라 `from`→`to`를 나눈 점들. 가운데가 거리에 비례해 솟는다.
 * @returns {{lon: number, lat: number, height: number}[]}
 */
export function attackArc(from, to, steps = 48) {
  const a = toVector(from.lon, from.lat);
  const b = toVector(to.lon, to.lat);
  const dot = Math.min(
    1,
    Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]),
  );
  const ω = Math.acos(dot);
  const peak = Math.min(ω * EARTH_RADIUS_M * 0.15, 1_500_000);
  const points = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    // 거의 같은 점이면 선형 보간 (sin ω ≈ 0)
    const [wa, wb] =
      ω < 1e-6
        ? [1 - t, t]
        : [Math.sin((1 - t) * ω) / Math.sin(ω), Math.sin(t * ω) / Math.sin(ω)];
    const [x, y, z] = [0, 1, 2].map((k) => wa * a[k] + wb * b[k]);
    points.push({
      lon: (Math.atan2(y, x) * 180) / Math.PI,
      lat: (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI,
      height: peak * Math.sin(Math.PI * t),
    });
  }
  return points;
}

/** 최다 공격 도시는 6px, 1건은 1.5px: 제곱근으로 눌러 작은 곳도 보이게 한다. */
export const arcWidthPx = (total, max) =>
  1.5 + 4.5 * Math.sqrt(Math.max(0, total) / Math.max(1, max));

export function createHoneypotLayer({
  fetchSnapshot = fetchHoneypotSnapshot,
} = {}) {
  let arcs = null;
  let dots = null;
  let request = null;
  let enabled = false;
  let stats = { count: 0, lastUpdate: null, error: null, stale: false };

  function show(visible) {
    if (arcs) arcs.show = dots.show = visible;
  }

  function draw(items) {
    // 도착점(허니팟 위치)은 서버가 각 항목의 props.target에 넣어 준다.
    const target = items[0]?.props?.target;
    if (!target) {
      arcs.set([]);
      dots.set([]);
      return;
    }
    const max = Math.max(...items.map((item) => item.props?.total ?? 0));
    arcs.set(
      items.map((item) => ({
        id: `${HONEYPOT_LAYER_ID}:arc:${item.id}`,
        positions: attackArc(item, target).map((p) =>
          fromDegrees(p.lon, p.lat, p.height),
        ),
        widthPx: arcWidthPx(item.props?.total ?? 0, max),
        mode: '3d',
        style: { kind: 'solid', color: withAlpha(ARC_COLOR, 0.8) },
      })),
    );
    dots.set([
      ...items.map((item) => ({
        id: `${HONEYPOT_LAYER_ID}:origin:${item.id}`,
        pos: fromDegrees(item.lon, item.lat),
        pixelSize: 6,
        color: ARC_COLOR,
      })),
      {
        id: `${HONEYPOT_LAYER_ID}:target`,
        pos: fromDegrees(target.lon, target.lat),
        pixelSize: 10,
        color: TARGET_COLOR,
        outlineColor: cssColor('#000000'),
        outlineWidth: 2,
      },
    ]);
  }

  return {
    id: HONEYPOT_LAYER_ID,
    name: '허니팟 공격',
    icon: '🛡',
    source: 'Cowrie 허니팟',
    updateInterval: 60_000,

    init(viewer) {
      const renderer = drawOf(viewer);
      arcs = renderer.lines({ id: `${HONEYPOT_LAYER_ID}:arcs`, show: false });
      dots = renderer.points({ id: `${HONEYPOT_LAYER_ID}:dots`, show: false });
    },

    enable() {
      enabled = true;
      show(true);
    },

    disable() {
      enabled = false;
      request?.abort();
      request = null;
      show(false);
    },

    async update() {
      if (!enabled || !arcs) return false;
      request?.abort();
      const current = new AbortController();
      request = current;
      try {
        const snapshot = await fetchSnapshot({ signal: current.signal });
        if (request !== current || !enabled) return false;
        // 갱신이 실패해도 폴러는 마지막 항목을 그 시각(fetchedAt)과 함께 지킨다.
        draw(snapshot.items);
        stats = {
          count: snapshot.items.length,
          lastUpdate: Date.parse(snapshot.fetchedAt) || null,
          error: STATUS_TEXT[snapshot.status] ?? null,
          stale: snapshot.status !== 'ok' && snapshot.items.length > 0,
        };
        return snapshot.status === 'ok' || snapshot.status === 'empty';
      } catch (error) {
        if (request !== current || !enabled) return false;
        stats = {
          ...stats,
          error: error?.message || 'honeypot unavailable',
          stale: stats.count > 0,
        };
        return false;
      } finally {
        if (request === current) request = null;
      }
    },

    destroy() {
      request?.abort();
      request = null;
      enabled = false;
      arcs?.dispose();
      dots?.dispose();
      arcs = dots = null;
      stats = { count: 0, lastUpdate: null, error: null, stale: false };
    },

    getStats() {
      return { ...stats };
    },
  };
}
