/**
 * 한국판(광주) 프로필: 원본 코드를 지우지 않고 호스트 설정으로만 바꾼다.
 * 원본 업데이트를 받아 올 때 충돌을 줄이려는 것이다 (docs/구조분석.md).
 */

/** 처음 켰을 때 카메라: 광주광역시청 위, 광주 시내가 한 화면에 들어오는 높이. */
export const KR_START_VIEW = Object.freeze({
  lon: 126.8526,
  lat: 35.1595,
  height: 60000,
});

/**
 * 레이어 패널·검색·음성 목록에서 숨기는 원본 레이어 (계획서 3.2).
 * 숨김일 뿐 삭제가 아니므로 공유 링크로는 아직 켜질 수 있다.
 */
export const KR_HIDDEN_LAYER_IDS = Object.freeze([
  'military-installations', // 군사시설: 국내 지도 보안 규정 위험
  'alpr-cameras', // 번호판 인식 카메라: 감시 도구로 보일 위험
  'cctv', // CCTV 영상: 재배포 조건 미확인
  'fire-perimeters', // 미국 전용 (InciWeb)
  'drone-airspace', // 미국 전용 (FAA)
]);

/** 카탈로그의 레이어를 패널에서 숨긴다. 없는 id는 건너뛴다. */
export function hideKrExcludedLayers(catalog, ids = KR_HIDDEN_LAYER_IDS) {
  for (const id of ids) {
    const layer = catalog.get(id);
    if (layer) layer.showInTogglePanel = false;
  }
  return catalog;
}
