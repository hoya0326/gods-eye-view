import {
  createAirQualitySnapshotSource,
  createDefaultAirQualityProviders,
} from '../layers/airQuality/providers.js';
import { createReferenceAirQualitySource } from '../sources/reference.js';

/**
 * 한국판: 원본 대기질 레이어에 에어코리아 측정망을 OpenAQ 옆에 덧붙인다.
 * 서버(server/providers/kr/airKorea.js)가 15분마다 받아 둔 값을 /api/kr/air-quality로 읽는다.
 * direct: 에어코리아가 직접 낸 측정소라, OpenAQ가 같은 측정소를 옮겨 실은 값보다 우선한다.
 * 키가 없으면 서버가 not_configured로 답하고 레이어는 이 측정망을 조용히 뺀다.
 */
export function createAirKoreaProvider({ fetchImpl, now } = {}) {
  return {
    id: 'airkorea',
    // 요청마다 pollutant/mode를 보내 서버가 그에 맞는 행만 준다. 값은 서버 메모리에서 나온다.
    viewDriven: true,
    title: '한국 · 에어코리아',
    label: '대기질 · 한국',
    network: '에어코리아',
    sourceLabel: '에어코리아 · 한국',
    direct: true,
    parameters: ['PM2.5', 'PM10', 'O3', 'NO2', 'SO2', 'CO'],
    source: createAirQualitySnapshotSource({
      endpoint: '/api/kr/air-quality',
      hourly: true,
      keyed: false,
      ...(fetchImpl ? { fetchImpl } : {}),
      ...(now ? { now } : {}),
    }),
  };
}

/** 원본 기본 측정망(OpenAQ) + 에어코리아. */
export function createKrAirQualitySource(options = {}) {
  return createReferenceAirQualitySource({
    providers: [
      ...createDefaultAirQualityProviders(options),
      createAirKoreaProvider(options),
    ],
  });
}
