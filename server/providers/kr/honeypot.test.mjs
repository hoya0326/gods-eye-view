import test from 'node:test';
import assert from 'node:assert/strict';
import { honeypotProxy, HONEYPOT_ROUTE } from './honeypot.js';

const AGGREGATE = {
  generatedAt: '2026-12-18T12:00:00Z',
  windowHours: 24,
  honeypot: { lat: 37.57, lon: 126.98, label: 'Seoul' },
  totals: { events: 9, uniqueSources: 3, unlocated: 1 },
  origins: [
    {
      country: 'China',
      countryCode: 'CN',
      city: 'Beijing',
      lat: 39.9,
      lon: 116.41,
      connects: 2,
      loginFailures: 2,
      loginSuccesses: 1,
      commands: 1,
      downloads: 1,
      total: 7,
      uniqueSources: 2,
      lastSeen: '2026-12-18T10:05:03Z',
    },
    { country: 'Nowhere', lat: 'x', lon: 1, total: 1 },
  ],
};
const ENV = {
  HONEYPOT_API_URL: 'http://127.0.0.1:8022',
  HONEYPOT_API_TOKEN: 't'.repeat(64),
};

/** The plugin with its route handler and poller, never started. */
function install(options) {
  let handler;
  const plugin = honeypotProxy({ autoStart: false, ...options });
  plugin.configureServer({
    middlewares: {
      use(path, callback) {
        assert.equal(path, HONEYPOT_ROUTE);
        handler = callback;
      },
    },
  });
  const get = (method = 'GET') => {
    const res = {
      writeHead(status) {
        this.status = status;
      },
      end(body) {
        this.body = JSON.parse(body);
      },
    };
    handler({ url: '/', method, headers: {} }, res);
    return res;
  };
  return { get, poll: () => plugin.api.poller.pollOnce() };
}

test('no token or URL is no_key, without calling the honeypot', async () => {
  const { get, poll } = install({
    env: {},
    fetchImpl: () => assert.fail('must not fetch'),
  });
  await poll();
  const { status, body } = get();
  assert.equal(status, 200);
  assert.deepEqual(body, {
    layer: 'kr-honeypot',
    status: 'no_key',
    fetchedAt: null,
    source: 'Cowrie 허니팟 (직접 운영)',
    count: 0,
    items: [],
  });
});

test('maps the aggregate to standard items, with the bearer token', async () => {
  const calls = [];
  const { get, poll } = install({
    env: ENV,
    now: () => Date.UTC(2026, 11, 18, 12),
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), auth: init.headers.Authorization });
      return Response.json(AGGREGATE);
    },
  });
  await poll();
  assert.deepEqual(calls, [
    {
      url: 'http://127.0.0.1:8022/v1/attacks?hours=24',
      auth: `Bearer ${ENV.HONEYPOT_API_TOKEN}`,
    },
  ]);
  const { body } = get();
  assert.equal(body.status, 'ok');
  assert.equal(body.fetchedAt, '2026-12-18T12:00:00.000Z');
  assert.equal(body.count, 1); // 좌표가 깨진 행은 버린다
  assert.deepEqual(body.items[0], {
    id: 'CN:Beijing:39.9,116.41',
    lat: 39.9,
    lon: 116.41,
    time: '2026-12-18T10:05:03Z',
    props: {
      country: 'China',
      countryCode: 'CN',
      city: 'Beijing',
      total: 7,
      connects: 2,
      loginFailures: 2,
      loginSuccesses: 1,
      commands: 1,
      downloads: 1,
      uniqueSources: 2,
      target: { lat: 37.57, lon: 126.98, label: 'Seoul' },
    },
  });
});

test('an empty window is empty, not error', async () => {
  const { get, poll } = install({
    env: ENV,
    fetchImpl: async () => Response.json({ ...AGGREGATE, origins: [] }),
  });
  await poll();
  assert.equal(get().body.status, 'empty');
});

test('a failed refresh is error and keeps the last items at their age', async () => {
  let up = true;
  const { get, poll } = install({
    env: ENV,
    fetchImpl: async () => {
      if (!up) throw new TypeError('fetch failed');
      return Response.json(AGGREGATE);
    },
  });
  await poll();
  const before = get().body;
  up = false;
  await poll();
  const after = get().body;
  assert.equal(after.status, 'error');
  assert.equal(after.count, 1);
  assert.equal(after.fetchedAt, before.fetchedAt);
});

test('a 401 or malformed answer is error; plain http off the tunnel never sends the token', async () => {
  for (const reply of [
    () => new Response('{}', { status: 401 }),
    () => Response.json({ origins: 'nope' }),
  ]) {
    const { get, poll } = install({ env: ENV, fetchImpl: async () => reply() });
    await poll();
    assert.equal(get().body.status, 'error');
  }
  const { get, poll } = install({
    env: { ...ENV, HONEYPOT_API_URL: 'http://203.0.113.5:8022' },
    fetchImpl: () => assert.fail('token must not leave over plain http'),
  });
  await poll();
  assert.equal(get().body.status, 'error');
});

test('only GET on the route itself', () => {
  const { get } = install({ env: {} });
  assert.equal(get('POST').status, 405);
});
