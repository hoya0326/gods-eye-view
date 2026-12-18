import { createLayerCatalog } from '../app/catalog.js';
import { overlayHost } from '../app/layers/overlayHost.js';
import * as picking from '../data/pickRegistry.js';
import { isPointerFree } from '../data/inputOwnership.js';
import { createKrLightningLayer } from './lightning.js';

/**
 * 한국판 레이어를 원본 카탈로그 뒤에 붙인다. 원본 constructCatalog.js는 건드리지 않는다.
 * 공유 링크·저장 상태에 들어가지 않는 local-only로 등록한다 (공유 링크 토큰은 원본과 충돌할 수 있다).
 */
export function withKrLayers(
  catalog,
  layers = [
    createKrLightningLayer({
      overlayHost,
      picking,
      pointer: { isPointerFree },
    }),
  ],
) {
  return createLayerCatalog(
    [...catalog.layers, ...layers],
    [
      ...catalog.metadata,
      ...layers.map(({ id }) => ({ id, disposition: 'local-only' })),
    ],
  );
}
