/**
 * 위협 피드·취약점 패널(계획서 7.7 ①)의 순수 로직: 서버의 표준 캐시 항목
 * (/api/kr/threat/*)을 패널이 그릴 줄로 바꾼다. 위치가 없는 데이터라 지도
 * 대신 왼쪽 패널에 보인다.
 */

export const THREAT_ENDPOINTS = Object.freeze({
  kev: '/api/kr/threat/kev',
  kisa: '/api/kr/threat/kisa',
  iocs: '/api/kr/threat/iocs',
  countries: '/api/kr/threat/countries',
});

const STATUS_TEXT = Object.freeze({
  ok: '',
  empty: '새 항목 없음',
  quota_exceeded: '호출 한도 초과, 잠시 뒤 다시 받음',
  error: '받지 못함 (지난 데이터 표시 중)',
  no_key: '키 없음: .env에 ABUSE_CH_AUTH_KEY를 넣으면 켜짐',
});

/** 상태 한 줄. 아직 한 번도 못 받았으면 그 사실을 말한다. */
export function statusLine(entry) {
  if (!entry) return '불러오는 중';
  if (entry.status === 'no_key') return STATUS_TEXT.no_key;
  if (!entry.fetchedAt && entry.status !== 'error') return '첫 수신 대기 중';
  return STATUS_TEXT[entry.status] ?? STATUS_TEXT.error;
}

/** "3분 전" / "2시간 전" / "1일 전": 데이터 나이. */
export function ageText(fetchedAt, now = Date.now()) {
  const at = Date.parse(fetchedAt ?? '');
  if (!Number.isFinite(at)) return '';
  const minutes = Math.max(0, Math.round((now - at) / 60_000));
  if (minutes < 60) return `${minutes}분 전`;
  if (minutes < 1440) return `${Math.round(minutes / 60)}시간 전`;
  return `${Math.round(minutes / 1440)}일 전`;
}

/** 같은 출처에서 온 https 링크만 링크로 쓴다. 그 밖에는 null(텍스트만). */
export function safeLink(url, hosts) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && hosts.includes(parsed.hostname)
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

export function kevRows(entry, limit = 20) {
  return (entry?.items ?? []).slice(0, limit).map((item) => ({
    id: item.id,
    title: `${item.props.vendor ?? ''} ${item.props.product ?? ''}`.trim(),
    name: item.props.name ?? '',
    date: item.time ?? '',
    ransomware: Boolean(item.props.ransomware),
    href: safeLink(item.props.url, ['nvd.nist.gov']),
  }));
}

export function kisaRows(entry, limit = 20) {
  return (entry?.items ?? []).slice(0, limit).map((item) => ({
    id: item.id,
    title: item.props.title ?? '',
    date: (item.time ?? '').slice(0, 10),
    href: safeLink(item.props.url, ['www.boho.or.kr', 'boho.or.kr']),
  }));
}

/** 많은 순 상위 n개. `unknown`은 순위에서 빼고 따로 센다. */
export function topCounts(counts = {}, n = 10) {
  const rows = Object.entries(counts)
    .filter(([key]) => key !== 'unknown')
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([key, count]) => ({ key, count }));
  return { rows, unknown: counts.unknown ?? 0 };
}

/** ThreatFox IOC의 악성코드별 건수 (이름이 없으면 "미상"). */
export function malwareCounts(entry) {
  const counts = {};
  for (const item of entry?.items ?? []) {
    const name = item.props?.malware || '미상';
    counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

/** 네 엔드포인트를 한 번에 읽는다. 하나가 실패해도 나머지는 보인다. */
export async function fetchThreatPanel({ fetchImpl = fetch, signal } = {}) {
  const read = async (url) => {
    try {
      const response = await fetchImpl(url, { signal });
      return response.ok ? await response.json() : null;
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      return null;
    }
  };
  const [kev, kisa, iocs, countries] = await Promise.all(
    Object.values(THREAT_ENDPOINTS).map(read),
  );
  return { kev, kisa, iocs, countries };
}
