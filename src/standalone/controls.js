import { createApplicationControls } from '../app/controls.js';
import { applicationServices } from '../services/application.js';
import { getStandaloneCatalog } from './catalog.js';
import { KR_START_VIEW, hideKrExcludedLayers } from '../kr/profile.js';
export function createStandaloneControls(options) {
  return createApplicationControls({
    // 한국판: 광주에서 시작하고, 제목 로고도 광주로 돌아온다.
    startView: KR_START_VIEW,
    spotWeatherService: applicationServices.weather,
    ...options,
    // 한국판: 계획서 3.2의 제외 레이어를 패널·검색·음성 목록에서 숨긴다.
    catalog: hideKrExcludedLayers(options?.catalog ?? getStandaloneCatalog()),
  });
}
