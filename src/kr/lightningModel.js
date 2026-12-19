/**
 * 한국판 낙뢰 레이어의 순수 계산: 나이에 따른 투명도, 극성 색, 카드 문구.
 * 화면 문구는 한국어 고정이다 (한국어 번역 파일은 별도 작업, docs/구조분석.md 6장).
 */

export const KR_LIGHTNING_LAYER_ID = 'kr-lightning';
export const KR_LIGHTNING_ROUTE = '/api/kr/lightning';
const WINDOW_MS = 60 * 60 * 1000;
const MIN_ALPHA = 0.15;
/** 양(+)극성 주황, 음(−)극성 하늘색, 모름은 흰색. */
export const POLARITY_COLORS = Object.freeze({
  '+': [1, 0.55, 0.1],
  '-': [0.35, 0.8, 1],
  null: [1, 1, 1],
});
const STATUS_TEXT = Object.freeze({
  ok: null,
  empty: '최근 1시간 낙뢰 없음',
  no_key: '공공데이터포털 키(DATA_GO_KR_SERVICE_KEY)가 없음',
  quota_exceeded: '공공데이터포털 하루 호출 한도 초과',
  error: '기상청 응답 오류',
});

/** 낙뢰 나이(ms)에 따른 불투명도: 막 친 것은 1, 1시간이면 0.15. */
export function strikeAlpha(ageMs) {
  if (!Number.isFinite(ageMs) || ageMs <= 0) return 1;
  return Math.max(MIN_ALPHA, 1 - (ageMs / WINDOW_MS) * (1 - MIN_ALPHA));
}

/** 그릴 점 하나 (draw set의 points 항목). 1시간 지난 낙뢰는 null. */
export function strikePoint(item, now) {
  const age = now - Date.parse(item.time);
  if (!(age < WINDOW_MS)) return null;
  const [r, g, b] = POLARITY_COLORS[item.props?.polarity ?? null];
  const alpha = strikeAlpha(age);
  return {
    id: `${KR_LIGHTNING_LAYER_ID}:${item.id}`,
    pos: { lon: item.lon, lat: item.lat },
    height: 'clampGround',
    pixelSize: item.props?.lgtType === 'cloud' ? 6 : 9,
    color: [r, g, b, alpha],
    outlineColor: [0, 0, 0, 0.6 * alpha],
    outlineWidth: 1,
    disableDepthTest: 2500,
  };
}

/** '3분 전', '1시간 12분 전'. */
export function formatAge(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  if (minutes < 1) return '방금';
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  return `${hours}시간${minutes % 60 ? ` ${minutes % 60}분` : ''} 전`;
}

const KST_TIME = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

/** 카드: 발생 시각, 강도, 극성, 데이터 나이 (계획서 7.3). */
export function strikeCard(item, { fetchedAt, now }) {
  const p = item.props ?? {};
  const polarity =
    p.polarity === '+' ? '양(+)' : p.polarity === '-' ? '음(−)' : '알 수 없음';
  const kind =
    p.lgtType === 'cloud'
      ? '구름방전'
      : p.lgtType === 'ground'
        ? '대지방전'
        : '낙뢰';
  return {
    title: `낙뢰 · ${kind}`,
    details: [
      `발생 ${KST_TIME.format(new Date(item.time))} (${formatAge(now - Date.parse(item.time))})`,
      `강도 ${p.intensity ?? '-'} kA`,
      `극성 ${polarity}`,
      `데이터 나이 ${fetchedAt ? formatAge(now - Date.parse(fetchedAt)) : '-'}`,
      '출처 기상청 (공공누리 제1유형)',
    ],
  };
}

/** 패널 상태 문구: empty(정말 없음)와 error(막힘)를 구분한다. */
export function statusMessage(entry) {
  // 폴러가 아직 한 번도 조회하지 않았으면 fetchedAt이 없다.
  if (!entry || (!entry.fetchedAt && entry.status === 'empty'))
    return '불러오는 중';
  return Object.hasOwn(STATUS_TEXT, entry.status)
    ? STATUS_TEXT[entry.status]
    : STATUS_TEXT.error;
}
