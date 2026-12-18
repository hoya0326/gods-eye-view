import assert from 'node:assert/strict';
import test from 'node:test';
import { createCachePoller } from './poller.js';
import { createSnapshotStore } from './snapshots.js';

const DAY = 86_400_000;
const entry = (layer, iso, items, status = items.length ? 'ok' : 'empty') => ({
  layer,
  status,
  fetchedAt: iso,
  source: 'test',
  count: items.length,
  items,
});
const bus = {
  id: 'b1',
  lat: 35.1,
  lon: 126.8,
  time: '2026-12-18T00:00:00Z',
  props: {},
};

test('saves each refresh once, skips repeats, and reads back by time', () => {
  const store = createSnapshotStore({ path: ':memory:' });
  assert.equal(store.save(entry('kr-x', '2026-12-18T00:00:00Z', [bus])), true);
  // Same fetch again, and a later fetch with the same items: neither saved.
  assert.equal(store.save(entry('kr-x', '2026-12-18T00:00:00Z', [bus])), false);
  assert.equal(store.save(entry('kr-x', '2026-12-18T00:01:00Z', [bus])), false);
  assert.equal(store.save(entry('kr-x', '2026-12-18T00:02:00Z', [])), true);
  assert.equal(
    store.save({ ...entry('kr-x', null, []) }),
    false,
    'never fetched',
  );

  assert.equal(store.at('kr-x', Date.parse('2026-12-17T23:59:00Z')), null);
  const early = store.at('kr-x', Date.parse('2026-12-18T00:01:30Z'));
  assert.deepEqual(early, {
    layer: 'kr-x',
    status: 'ok',
    fetchedAt: '2026-12-18T00:00:00.000Z',
    count: 1,
    items: [bus],
  });
  assert.equal(
    store.at('kr-x', Date.parse('2026-12-19T00:00:00Z')).status,
    'empty',
  );
  store.close();
});

test('prunes by layer retention and keeps unlimited layers', () => {
  let now = Date.parse('2026-12-01T00:00:00Z');
  const store = createSnapshotStore({
    path: ':memory:',
    retentionDays: { 'kr-gwangju-bus': 7, 'kr-honeypot': Infinity },
    now: () => now,
  });
  const iso = new Date(now).toISOString();
  store.save(entry('kr-gwangju-bus', iso, [bus]));
  store.save(entry('kr-honeypot', iso, [bus]));
  store.save(entry('kr-other', iso, [bus])); // default 90 days
  now += 8 * DAY;
  assert.equal(store.prune(), 1);
  assert.equal(store.at('kr-gwangju-bus', now), null);
  assert.ok(store.at('kr-honeypot', now));
  assert.ok(store.at('kr-other', now));
  now += 100 * DAY;
  assert.equal(store.prune(), 1);
  assert.ok(store.at('kr-honeypot', now));
  store.close();
});

test('poller saves successful refreshes only, and a store failure keeps the live cache', async () => {
  const saved = [];
  let fail = false;
  const poller = createCachePoller({
    layer: 'kr-x',
    source: 'test',
    store: {
      save(e) {
        if (fail) throw new Error('disk full');
        saved.push(e);
        return true;
      },
    },
    fetchItems: async () => {
      if (fail === 'upstream') throw new Error('down');
      return [bus];
    },
    now: () => Date.parse('2026-12-18T00:00:00Z'),
  });
  await poller.pollOnce();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].status, 'ok');
  fail = 'upstream';
  await poller.pollOnce();
  assert.equal(
    saved.length,
    1,
    'an error keeps old items; nothing new to save',
  );
  fail = true;
  const live = await poller.pollOnce();
  assert.equal(live.status, 'ok');
  assert.equal(live.count, 1);
});
