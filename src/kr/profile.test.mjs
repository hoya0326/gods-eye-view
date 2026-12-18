import test from 'node:test';
import assert from 'node:assert/strict';
import { LAYER_STATE_REGISTRY } from '../data/layerState.js';
import {
  KR_HIDDEN_LAYER_IDS,
  KR_START_VIEW,
  hideKrExcludedLayers,
} from './profile.js';

test('숨김 목록의 id가 원본 레이어에 모두 있다 (원본에서 이름이 바뀌면 실패)', () => {
  const ids = new Set(LAYER_STATE_REGISTRY.map((entry) => entry.id));
  for (const id of KR_HIDDEN_LAYER_IDS) assert.ok(ids.has(id), id);
});

test('숨김 목록의 레이어만 패널에서 빠진다', () => {
  const layers = new Map(
    ['cctv', 'earthquakes'].map((id) => [id, { id, showInTogglePanel: true }]),
  );
  hideKrExcludedLayers({ get: (id) => layers.get(id) });
  assert.equal(layers.get('cctv').showInTogglePanel, false);
  assert.equal(layers.get('earthquakes').showInTogglePanel, true);
});

test('시작 시점은 광주 상공이다', () => {
  assert.ok(Math.abs(KR_START_VIEW.lat - 35.16) < 0.05);
  assert.ok(Math.abs(KR_START_VIEW.lon - 126.85) < 0.05);
});
