import assert from 'node:assert/strict';
import test from 'node:test';
import { bindFakeDraw } from '../testSupport/fakeDrawPort.mjs';
import { attackArc, arcWidthPx, createHoneypotLayer } from './honeypot.js';
import { withKrLayers } from './catalog.js';

const TARGET = { lat: 37.57, lon: 126.98, label: 'Seoul' };
const SNAPSHOT = {
  layer: 'kr-honeypot',
  status: 'ok',
  fetchedAt: '2026-12-18T12:00:00.000Z',
  source: 'Cowrie 허니팟 (직접 운영)',
  count: 2,
  items: [
    {
      id: 'CN:Beijing',
      lat: 39.9,
      lon: 116.41,
      props: { total: 100, target: TARGET },
    },
    {
      id: 'BR:São Paulo',
      lat: -23.55,
      lon: -46.63,
      props: { total: 1, target: TARGET },
    },
  ],
};

test('the arc runs from origin to target and rises in the middle', () => {
  const arc = attackArc(
    { lon: 116.41, lat: 39.9 },
    { lon: 126.98, lat: 37.57 },
  );
  assert.equal(arc.length, 49);
  assert.ok(Math.abs(arc[0].lon - 116.41) < 1e-9);
  assert.ok(Math.abs(arc.at(-1).lat - 37.57) < 1e-9);
  assert.ok(
    Math.abs(arc[0].height) < 1e-6 && Math.abs(arc.at(-1).height) < 1e-6,
  );
  assert.ok(arc[24].height > 100_000); // ~950 km apart → ~140 km peak
  // across the antimeridian/half the globe stays finite and capped
  const far = attackArc(
    { lon: -46.63, lat: -23.55 },
    { lon: 126.98, lat: 37.57 },
  );
  assert.ok(far.every((p) => Number.isFinite(p.lon) && p.height <= 1_500_000));
  // the same point does not divide by zero
  assert.ok(
    attackArc({ lon: 1, lat: 1 }, { lon: 1, lat: 1 }).every((p) =>
      Number.isFinite(p.lat),
    ),
  );
});

test('more attacks, thicker arc', () => {
  assert.equal(arcWidthPx(100, 100), 6);
  assert.ok(arcWidthPx(1, 100) < 2);
  assert.equal(arcWidthPx(0, 0), 1.5);
});

test('the layer draws one arc per origin plus the honeypot dot, and reports status', async () => {
  const viewer = { scene: {} };
  const { draw } = bindFakeDraw(viewer);
  let snapshot = SNAPSHOT;
  const layer = createHoneypotLayer({ fetchSnapshot: async () => snapshot });
  layer.init(viewer);
  assert.equal(await layer.update(), false); // off: nothing fetched
  layer.enable();
  assert.equal(await layer.update(), true);
  const arcs = draw.set('kr-honeypot:arcs');
  const dots = draw.set('kr-honeypot:dots');
  assert.equal(arcs.show, true);
  assert.equal(arcs.items.size, 2);
  assert.equal(dots.items.size, 3);
  const widths = [...arcs.items.values()].map((item) => item.widthPx);
  assert.deepEqual(widths, [6, arcWidthPx(1, 100)]);
  assert.deepEqual(layer.getStats(), {
    count: 2,
    lastUpdate: Date.parse('2026-12-18T12:00:00.000Z'),
    error: null,
    stale: false,
  });

  snapshot = {
    ...SNAPSHOT,
    status: 'no_key',
    fetchedAt: null,
    count: 0,
    items: [],
  };
  assert.equal(await layer.update(), false);
  assert.equal(arcs.items.size, 0);
  assert.match(layer.getStats().error, /HONEYPOT_API_URL/);

  layer.disable();
  assert.equal(arcs.show, false);
  layer.destroy();
  assert.equal(arcs.disposed, true);
});

test('withKrLayers appends local-only layers without touching the core catalog', () => {
  const core = { id: 'earthquakes' };
  const catalog = {
    layers: [core],
    metadata: [{ id: 'earthquakes', disposition: 'enabled-only' }],
    get: (id) => (id === 'earthquakes' ? core : undefined),
    weatherClock: 'kept',
  };
  const extended = withKrLayers(catalog);
  assert.deepEqual(
    extended.layers.map((l) => l.id),
    ['earthquakes', 'kr-honeypot'],
  );
  assert.deepEqual(extended.metadata.at(-1), {
    id: 'kr-honeypot',
    disposition: 'local-only',
  });
  assert.equal(extended.get('earthquakes'), core);
  assert.equal(extended.get('kr-honeypot').name, '허니팟 공격');
  assert.equal(extended.weatherClock, 'kept');
  assert.equal(catalog.layers.length, 1);
});
