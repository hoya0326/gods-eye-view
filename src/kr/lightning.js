import { fromDegrees } from '../geo/ellipsoid.js';
import { drawOf, findFrame } from '../render/rendererOf.js';
import { inputFor } from '../input/dispatcher.js';
import {
  SELECTED_CARD_SOURCE_OPTIONS,
  selectedCard,
} from '../overlays/worldOverlayTokens.js';
import {
  KR_LIGHTNING_LAYER_ID,
  KR_LIGHTNING_ROUTE,
  POLARITY_COLORS,
  statusMessage,
  strikeCard,
  strikePoint,
} from './lightningModel.js';

const CARD_SOURCE_ID = KR_LIGHTNING_LAYER_ID;
const PICK_PREFIX = `${KR_LIGHTNING_LAYER_ID}:`;
const toCss = ([r, g, b]) =>
  `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`;
let instances = 0;

/**
 * 기상청 낙뢰: 서버 캐시(/api/kr/lightning)를 5분마다 읽어 최근 1시간 낙뢰를 점으로 찍는다.
 * 오래된 낙뢰일수록 흐리고, 극성(+/−)에 따라 색이 다르다. 점을 누르면 카드가 뜬다.
 */
export function createKrLightningLayer({
  overlayHost = null,
  picking = null,
  pointer = null,
  fetchImpl = (...args) => fetch(...args),
  now = () => Date.now(),
  input = (viewer) => inputFor(viewer),
} = {}) {
  let viewer = null;
  let points = null;
  let enabled = false;
  let entry = null;
  let error = null;
  let byPickId = new Map();
  let selected = null;
  let clickOff = null;
  const canSelect = () => overlayHost && picking;

  function render() {
    if (!points) return;
    const at = now();
    byPickId = new Map();
    const items = [];
    for (const item of entry?.items ?? []) {
      const point = strikePoint(item, at);
      if (!point) continue;
      byPickId.set(point.id, item);
      items.push(point);
    }
    points.set(items);
    if (selected && !byPickId.has(selected)) clearCard();
    else if (selected) publishCard();
    if (viewer) findFrame(viewer)?.requestRender(KR_LIGHTNING_LAYER_ID);
  }

  function publishCard() {
    const item = byPickId.get(selected);
    if (!item || !canSelect()) return;
    const { title, details } = strikeCard(item, {
      fetchedAt: entry?.fetchedAt,
      now: now(),
    });
    overlayHost.setEntries(
      CARD_SOURCE_ID,
      [
        selectedCard({
          id: `kr-lightning-card:${item.id}`,
          title,
          details,
          accent: toCss(POLARITY_COLORS[item.props?.polarity ?? null]),
          position: fromDegrees(item.lon, item.lat),
        }),
      ],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
    overlayHost.setVisible(CARD_SOURCE_ID, true);
  }

  function clearCard() {
    selected = null;
    overlayHost?.setEntries(CARD_SOURCE_ID, [], SELECTED_CARD_SOURCE_OPTIONS);
  }

  function installClicks() {
    if (!canSelect() || clickOff || !viewer) return;
    picking.registerPickOwner(
      KR_LIGHTNING_LAYER_ID,
      (id) => typeof id === 'string' && id.startsWith(PICK_PREFIX),
    );
    let clicks = null;
    try {
      clicks = input(viewer) ?? null;
    } catch {
      clicks = null;
    }
    if (!clicks) return;
    const off = clicks.onClick((click) => {
      if (!enabled || (pointer && !pointer.isPointerFree())) return;
      if (picking.clickCard(click)) return;
      const pickId = click.topHit
        ? (picking.resolvePickId(click.topHit) ?? null)
        : null;
      if (pickId && byPickId.has(pickId)) {
        selected = pickId;
        publishCard();
        return;
      }
      if (pickId && picking.isOwnedByOtherLayer(KR_LIGHTNING_LAYER_ID, pickId))
        return;
      if (selected) clearCard();
    });
    clickOff = () => {
      off?.();
      picking.unregisterPickOwner(KR_LIGHTNING_LAYER_ID);
    };
  }

  const layer = {
    id: KR_LIGHTNING_LAYER_ID,
    name: '기상청 낙뢰 (1시간)',
    icon: 'ϟ',
    source: '기상청',
    // 서버가 5분마다 기상청을 조회하므로 화면도 5분마다 읽는다.
    updateInterval: 5 * 60 * 1000,

    init(nextViewer) {
      viewer = nextViewer;
      points?.dispose();
      points = drawOf(viewer).points({
        id: `${KR_LIGHTNING_LAYER_ID}:${++instances}:points`,
        show: false,
      });
    },

    enable() {
      enabled = true;
      if (points) points.show = true;
      installClicks();
      render();
      return true;
    },

    disable() {
      enabled = false;
      if (points) points.show = false;
      clearCard();
      clickOff?.();
      clickOff = null;
      return true;
    },

    async update() {
      try {
        const response = await fetchImpl(KR_LIGHTNING_ROUTE, {
          headers: { Accept: 'application/json' },
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        entry = await response.json();
        error = null;
      } catch (e) {
        // 받은 낙뢰는 그대로 두고 오류만 알린다.
        error = e?.message || '낙뢰 서버 응답 없음';
      }
      render();
      return !error;
    },

    destroy() {
      layer.disable();
      points?.dispose();
      points = null;
      viewer = null;
      entry = null;
    },

    getStats() {
      const problem =
        error ?? (entry?.status === 'error' ? entry.message : null);
      return {
        count: byPickId.size,
        lastUpdate: entry?.fetchedAt ? Date.parse(entry.fetchedAt) : null,
        error: problem
          ? `${statusMessage({ status: 'error' })}: ${problem}`
          : null,
        statusMessage: statusMessage(entry),
      };
    },

    /** 도구·QA용: 지금 그린 낙뢰를 표준 항목 그대로. */
    getAnalystRecords(maxCount = 2000) {
      if (!enabled) return [];
      return [...byPickId.values()].slice(0, maxCount).map((item) => ({
        id: item.id,
        lat: item.lat,
        lon: item.lon,
        time: item.time,
        ...item.props,
      }));
    },
  };
  return layer;
}
