import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createCallBudget, kstDay } from './budget.js';
import { createCachePoller, SourceStatusError } from './poller.js';
import {
  fetchGwangjuBus,
  normalizeServiceKey,
  parseRouteIds,
  parseTagoBusLocations,
} from './sources/gwangjuBus.js';
import {
  GWANGJU_BUS_FEED,
  gwangjuBusProxy,
  gwangjuBusSnapshot,
} from './gwangjuBus.js';
import { transitFeedFromCatalog } from '../../../src/data/transitFeeds.js';

const fixture = (name) =>
  fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const SAMPLE = fixture('tago-bus-locations.json');
const QUOTA_XML = fixture('tago-quota.xml');
const NOW = Date.parse('2026-12-21T09:00:00+09:00');
const AT = new Date(NOW).toISOString();
const ok = (body) => new Response(body, { status: 200 });

test('budget: 10,000/day gives about 13 s per call and resets at KST midnight', () => {
  let now = Date.parse('2026-12-21T23:59:00+09:00');
  const budget = createCallBudget({ dailyLimit: 10, now: () => now });
  assert.equal(
    Math.round(createCallBudget().intervalMs('x', 1) / 10) / 100,
    12.96,
  );
  assert.equal(createCallBudget().intervalMs('x', 5), 5 * 12_960);
  for (let i = 0; i < 9; i += 1) assert.equal(budget.take('a'), true);
  // 90% spent: the interval doubles.
  assert.equal(budget.intervalMs('a'), 2 * 8640 * 1.5 * 1000);
  assert.equal(budget.take('a', 2), false, 'would pass the limit');
  assert.equal(budget.used('a'), 9, 'a refused take spends nothing');
  assert.equal(budget.take('a'), true);
  assert.equal(budget.take('a'), false);
  assert.equal(budget.used('b'), 0, 'APIs are counted apart');
  now += 60_000; // 00:00 KST
  assert.equal(kstDay(now), kstDay(now - 60_000) + 1);
  assert.equal(budget.take('a'), true);
});

test('adapter: TAGO sample becomes standard items, bad fixes dropped', () => {
  const items = parseTagoBusLocations(SAMPLE, 'GJB518', AT);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {
    id: '광주70자1234',
    lat: 35.1468,
    lon: 126.9223,
    time: AT,
    props: {
      routeId: 'GJB518',
      routeNo: '518',
      routeType: '간선버스',
      nodeId: 'GJB5000001',
      nodeName: '금남로4가역',
      nodeOrd: 12,
      vehicleNo: '광주70자1234',
    },
  });
  assert.equal(
    items[1].props.routeNo,
    '518',
    'numeric route names become text',
  );
});

test('adapter: single bus object, empty "" items, quota and error answers', () => {
  const one = JSON.parse(SAMPLE);
  one.response.body.items.item = one.response.body.items.item[0];
  assert.equal(parseTagoBusLocations(JSON.stringify(one), 'r', AT).length, 1);
  const none = JSON.parse(SAMPLE);
  none.response.body.items = '';
  assert.deepEqual(parseTagoBusLocations(JSON.stringify(none), 'r', AT), []);
  assert.throws(
    () => parseTagoBusLocations(QUOTA_XML, 'r', AT),
    (e) => e instanceof SourceStatusError && e.status === 'quota_exceeded',
  );
  const refused = JSON.stringify({
    response: {
      header: {
        resultCode: '30',
        resultMsg: 'SERVICE_KEY_IS_NOT_REGISTERED_ERROR',
      },
    },
  });
  assert.throws(
    () => parseTagoBusLocations(refused, 'r', AT),
    /TAGO result 30/,
  );
});

test('adapter: settings parsing and one call per route with the decoded key', async () => {
  assert.equal(normalizeServiceKey('ab%2Bc%3D%3D'), 'ab+c==');
  assert.equal(normalizeServiceKey(' plain+key== '), 'plain+key==');
  assert.deepEqual(parseRouteIds('GJB1, GJB2,,GJB1,bad id,../x'), [
    'GJB1',
    'GJB2',
  ]);
  const urls = [];
  const items = await fetchGwangjuBus({
    serviceKey: 'ab%2Bc',
    routeIds: ['GJB1', 'GJB2'],
    fetchImpl: async (url) => {
      urls.push(new URL(url));
      return ok(SAMPLE);
    },
    now: () => NOW,
  });
  assert.equal(urls.length, 2);
  assert.equal(urls[0].hostname, 'apis.data.go.kr');
  assert.equal(urls[0].searchParams.get('serviceKey'), 'ab+c');
  assert.equal(urls[1].searchParams.get('routeId'), 'GJB2');
  assert.equal(urls[0].searchParams.get('_type'), 'json');
  assert.equal(items.length, 4);
  await assert.rejects(
    fetchGwangjuBus({
      serviceKey: 'k',
      routeIds: ['r'],
      fetchImpl: async () => new Response('', { status: 429 }),
    }),
    (e) => e.status === 'quota_exceeded',
  );
});

test('poller: ok, empty, error keeps last items, quota and no_key', async () => {
  let answer = [{ id: 'a', lat: 35, lon: 126, time: AT, props: {} }];
  let key = true;
  const budget = createCallBudget({ dailyLimit: 4, now: () => NOW });
  const poller = createCachePoller({
    layer: 'kr-test',
    source: '샘플',
    budget,
    callsPerRefresh: 2,
    configured: () => key,
    now: () => NOW,
    fetchItems: async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  assert.deepEqual(poller.read(), {
    layer: 'kr-test',
    status: 'empty',
    fetchedAt: null,
    source: '샘플',
    count: 0,
    items: [],
  });
  let entry = await poller.pollOnce();
  assert.deepEqual(Object.keys(entry), [
    'layer',
    'status',
    'fetchedAt',
    'source',
    'count',
    'items',
  ]);
  assert.equal(entry.status, 'ok');
  assert.equal(entry.fetchedAt, AT);
  assert.equal(entry.count, 1);
  answer = new Error('network down');
  entry = await poller.pollOnce();
  assert.equal(entry.status, 'error');
  assert.equal(entry.count, 1, 'last good items stay');
  assert.equal(entry.fetchedAt, AT, 'with their own fetch time');
  entry = await poller.pollOnce();
  assert.equal(entry.status, 'quota_exceeded', '4 calls spent, 2 more refused');
  key = false;
  assert.equal((await poller.pollOnce()).status, 'no_key');
  key = true;
  const fresh = createCachePoller({
    layer: 'kr-test',
    source: 's',
    fetchItems: async () => [],
    now: () => NOW,
  });
  assert.equal((await fresh.pollOnce()).status, 'empty');
  const quota = createCachePoller({
    layer: 'kr-test',
    source: 's',
    fetchItems: async () => {
      throw new SourceStatusError('quota_exceeded');
    },
  });
  assert.equal((await quota.pollOnce()).status, 'quota_exceeded');
});

test('poller: concurrent polls share one upstream call', async () => {
  let calls = 0;
  const poller = createCachePoller({
    layer: 'l',
    source: 's',
    fetchItems: async () => {
      calls += 1;
      return [];
    },
  });
  await Promise.all([poller.pollOnce(), poller.pollOnce(), poller.pollOnce()]);
  assert.equal(calls, 1);
});

test('transit: the catalog entry is one the Transit layer accepts', () => {
  const feed = transitFeedFromCatalog(GWANGJU_BUS_FEED);
  assert.ok(feed);
  assert.equal(feed.defaultMode, 'bus');
});

function call(plugin, url, method = 'GET') {
  return new Promise((resolve) => {
    const res = {
      writeHead(status, headers) {
        this.status = status;
        this.headers = headers;
      },
      end(body) {
        resolve({
          status: this.status,
          headers: this.headers,
          body: body && JSON.parse(body),
        });
      },
    };
    plugin.api.handle({ url, method }, res, () => resolve('next'));
  });
}

test('middleware: unconfigured leaves /api/transit to the upstream proxy', async () => {
  const plugin = gwangjuBusProxy({
    env: {},
    autoStart: false,
    fetchImpl: async () => assert.fail('no call without a key'),
  });
  assert.equal(await call(plugin, '/transit/feeds'), 'next');
  assert.equal(await call(plugin, '/transit/vehicles/mbta'), 'next');
  const vehicles = await call(plugin, '/transit/vehicles/kr-gwangju-bus');
  assert.equal(vehicles.status, 503);
  await plugin.api.poller.pollOnce();
  assert.equal((await call(plugin, '/kr/gwangju-bus')).body.status, 'no_key');
});

test('middleware: configured serves catalog, snapshot and standard entry', async () => {
  const plugin = gwangjuBusProxy({
    env: { DATA_GO_KR_SERVICE_KEY: 'k', KR_GWANGJU_BUS_ROUTES: 'GJB518' },
    autoStart: false,
    fetchImpl: async () => ok(SAMPLE),
  });
  const feeds = await call(plugin, '/transit/feeds');
  assert.equal(feeds.body.feeds.at(-1).id, 'kr-gwangju-bus');
  assert.ok(feeds.body.feeds.length > 1, 'upstream feeds are kept');
  await plugin.api.poller.pollOnce();
  const snapshot = await call(plugin, '/transit/vehicles/kr-gwangju-bus?x=1');
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.headers['X-GEV-Cache'], 'HIT');
  assert.equal(snapshot.body.count, 2);
  assert.equal(snapshot.body.vehicles[0].routeId, '518');
  assert.equal(snapshot.body.vehicles[0].stopId, '금남로4가역');
  assert.equal(snapshot.body.vehicles[0].timestampSource, 'fetch');
  const entry = await call(plugin, '/kr/gwangju-bus');
  assert.equal(entry.body.layer, 'kr-gwangju-bus');
  assert.equal(entry.body.status, 'ok');
  assert.equal((await call(plugin, '/kr/gwangju-bus', 'POST')).status, 405);
  assert.deepEqual(
    gwangjuBusSnapshot({ ...entry.body, items: [] }).vehicles,
    [],
  );
});
