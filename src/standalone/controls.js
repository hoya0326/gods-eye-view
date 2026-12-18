import { createApplicationControls } from '../app/controls.js';
import { applicationServices } from '../services/application.js';
import { getStandaloneCatalog } from './catalog.js';
import { KR_START_VIEW } from '../kr/profile.js';
export function createStandaloneControls(options) {
  return createApplicationControls({
    catalog: options?.catalog ?? getStandaloneCatalog(),
    // 한국판: 광주에서 시작하고, 제목 로고도 광주로 돌아온다.
    startView: KR_START_VIEW,
    spotWeatherService: applicationServices.weather,
    ...options,
  });
}
