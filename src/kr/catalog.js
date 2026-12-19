import { createHoneypotLayer } from './honeypot.js';
import { overlayHost } from '../app/layers/overlayHost.js';
import * as picking from '../data/pickRegistry.js';
import { isPointerFree } from '../data/inputOwnership.js';
import { createKrLightningLayer } from './lightning.js';

/**
 * 원본 카탈로그를 고치지 않고 한국판 레이어를 덧붙인다 (구조분석 4장: 지우지 말고 호스트에서).
 * 덧붙인 레이어는 local-only: 공유 링크·저장 상태에 들어가지 않는다.
 * 패널에는 원본 그룹에 없는 id라 "Other layers" 아래에 레이어의 name으로 보인다.
 */
export function withKrLayers(
  catalog,
  layers = [
    createHoneypotLayer(),
    createKrLightningLayer({
      overlayHost,
      picking,
      pointer: { isPointerFree },
    }),
  ],
) {
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  return Object.freeze({
    ...catalog,
    layers: Object.freeze([...catalog.layers, ...layers]),
    metadata: Object.freeze([
      ...catalog.metadata,
      ...layers.map(({ id }) =>
        Object.freeze({ id, disposition: 'local-only' }),
      ),
    ]),
    get: (id) => catalog.get(id) ?? byId.get(id),
  });
}
