import assert from 'node:assert/strict';
import test from 'node:test';
import { layerFeedState } from '../data/feedState.js';
import { KR_STATUS_TEXT, krCacheStats } from './cacheStats.js';

const at = '2026-12-18T00:00:00Z';
const entry = (status, fetchedAt = at, count = 3) => ({
  layer: 'kr-x',
  status,
  fetchedAt,
  source: '기상청',
  count,
  items: [],
});

test('each cache status reads as its own panel state', () => {
  const ok = krCacheStats(entry('ok'));
  assert.equal(layerFeedState(ok), 'nominal');
  assert.equal(ok.lastUpdate, Date.parse(at));

  // 0건 정상 vs 0건 차단: the same zero count, different chips.
  const empty = krCacheStats(entry('empty', at, 0));
  assert.equal(layerFeedState(empty), 'nominal');
  assert.equal(empty.statusMessage, KR_STATUS_TEXT.empty);
  const blocked = krCacheStats(entry('quota_exceeded', null, 0));
  assert.equal(layerFeedState(blocked), 'unavailable');
  assert.equal(blocked.error, KR_STATUS_TEXT.quota_exceeded);

  // Blocked after earlier data: the old data shows with its age.
  const stale = krCacheStats(entry('error'));
  assert.equal(layerFeedState(stale), 'stale');
  assert.equal(stale.error, KR_STATUS_TEXT.error);

  const noKey = krCacheStats(entry('no_key', null, 0));
  assert.equal(layerFeedState(noKey), 'nominal');
  assert.equal(noKey.statusMessage, KR_STATUS_TEXT.no_key);

  assert.equal(layerFeedState(krCacheStats(null)), 'unavailable');
});
