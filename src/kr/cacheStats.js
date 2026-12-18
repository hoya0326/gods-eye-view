/**
 * 출처 상태 배지 (계획서 v0.3 4.2): 서버 캐시 항목
 *   { layer, status, fetchedAt, source, count, items }
 * 을 원본 레이어 패널이 읽는 `getStats()` 모양으로 바꾼다. 원본 패널이 이미
 * 상태 칩(LIVE / STALE / UNAVAILABLE)과 "N분 전 갱신"을 그리므로 새 UI 없이
 * 한국 레이어도 같은 배지를 얻는다.
 *
 *   ok             → 정상, "{출처} · 3m ago"
 *   empty          → 정상, "수신 0건 (정상)"
 *   quota_exceeded → 예전 데이터가 있으면 STALE + 나이, 없으면 UNAVAILABLE ("0건 차단")
 *   error          → 위와 같음, 문구만 다름
 *   no_key         → 안내 상태, "API 키 없음"
 */

/** 상태별 화면 문구. 한국어 UI 번역 전에도 그대로 보인다. */
export const KR_STATUS_TEXT = Object.freeze({
  ok: '정상',
  empty: '수신 0건 (정상)',
  quota_exceeded: '호출 한도 초과',
  error: '출처 오류',
  no_key: 'API 키 없음 (.env 설정 필요)',
});

/**
 * @param {{status?: string, fetchedAt?: string|null, source?: string,
 *   count?: number}|null} entry 서버 캐시 항목 (`/api/kr/<레이어>`).
 * @returns {object} 레이어 `getStats()`에 넣을 값. `krStatus`는 원래 상태.
 */
export function krCacheStats(entry) {
  const status = entry?.status || 'error';
  const fetchedMs = Date.parse(entry?.fetchedAt ?? '');
  const stats = {
    source: entry?.source || '',
    count: Number(entry?.count) || 0,
    lastUpdate: Number.isFinite(fetchedMs) ? fetchedMs : null,
    krStatus: status,
  };
  if (status === 'ok') return stats;
  // 'empty'·'idle'은 원본의 안내 상태: 고장이 아니라 문구만 보인다.
  if (status === 'empty')
    return { ...stats, status: 'empty', statusMessage: KR_STATUS_TEXT.empty };
  if (status === 'no_key')
    return { ...stats, status: 'idle', statusMessage: KR_STATUS_TEXT.no_key };
  // 한도 초과·오류: 남은 데이터가 있으면 STALE(나이 표시), 없으면 UNAVAILABLE.
  return {
    ...stats,
    stale: stats.lastUpdate !== null,
    error: KR_STATUS_TEXT[status] || KR_STATUS_TEXT.error,
  };
}
