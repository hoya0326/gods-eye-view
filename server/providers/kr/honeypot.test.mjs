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

function install(options) {
  let handler;
  honeypotProxy(options).configureServer({
    middlewares: {
      use(path, callback) {
        assert.equal(path, HONEYPOT_ROUTE);
        handler = callback;
      },
    },
  });
  return async (method = 'GET') => {
    const res = {
      headers: {},
      writeHead(status) {
        this.status = status;
      },
      setHeader() {},
      end(body) {
        this.status ??= this.statusCode;
        this.body = JSON.parse(body);
      },
    };
    await handler(
      { url: '/', method, headers: {}, socket: { remoteAddress: 'local' } },
      res,
    );
    return res;
  };
}

test('no token or URL answers no_key without calling the honeypot', async () => {
  const get = install({
    env: {},
    fetchImpl: () => assert.fail('must not fetch'),
  });
  const { status, body } = await get();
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

test('maps the aggregate to the standard shape, with the bearer token', async () => {
  const calls = [];
  const get = install({
    env: ENV,
    now: () => Date.UTC(2026, 11, 18, 12),
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), auth: init.headers.Authorization });
      return Response.json(AGGREGATE);
    },
  });
  const { body } = await get();
  assert.deepEqual(calls, [
    {
      url: 'http://127.0.0.1:8022/v1/attacks?hours=24',
      auth: `Bearer ${ENV.HONEYPOT_API_TOKEN}`,
    },
  ]);
  assert.equal(body.status, 'ok');
  assert.equal(body.fetchedAt, '2026-12-18T12:00:00.000Z');
  assert.equal(body.count, 1); // 좌표가 깨진 행은 버린다
  assert.deepEqual(body.target, { lat: 37.57, lon: 126.98, label: 'Seoul' });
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
    },
  });
  await get(); // 1분 캐시
  assert.equal(calls.length, 1);
});

test('an empty window is empty, not error', async () => {
  const get = install({
    env: ENV,
    fetchImpl: async () => Response.json({ ...AGGREGATE, origins: [] }),
  });
  const { body } = await get();
  assert.equal(body.status, 'empty');
  assert.equal(body.count, 0);
});

test('a failed refresh is error and keeps the last aggregate, marked stale', async () => {
  let clock = 0;
  let up = true;
  const get = install({
    env: ENV,
    now: () => clock,
    fetchImpl: async () => {
      if (!up) throw new TypeError('fetch failed');
      return Response.json(AGGREGATE);
    },
  });
  assert.equal((await get()).body.status, 'ok');
  up = false;
  clock += 61_000;
  const { body } = await get();
  assert.equal(body.status, 'error');
  assert.equal(body.error, 'unreachable');
  assert.equal(body.stale, true);
  assert.equal(body.count, 1);
  clock += 2 * 60 * 60 * 1000; // 1시간이 넘으면 옛 집계를 내지 않는다
  const late = (await get()).body;
  assert.equal(late.status, 'error');
  assert.equal(late.count, 0);
});

test('a 401 from the honeypot is error, and a plain-http remote URL is refused', async () => {
  const denied = install({
    env: ENV,
    fetchImpl: async () => new Response('{}', { status: 401 }),
  });
  assert.equal((await denied()).body.status, 'error');

  const remote = install({
    env: { ...ENV, HONEYPOT_API_URL: 'http://203.0.113.5:8022' },
    fetchImpl: () => assert.fail('token must not leave over plain http'),
  });
  const { body } = await remote();
  assert.equal(body.status, 'error');
  assert.equal(body.error, 'insecure_url');
});

test('only GET', async () => {
  const get = install({ env: {} });
  assert.equal((await get('POST')).status, 405);
});
