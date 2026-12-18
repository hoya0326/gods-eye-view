import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  fetchKmaStrikes,
  kmaLightningProxy,
  kmaQueryDateTime,
  mergeLightningWindow,
} from './kmaLightning.js';

const SAMPLE = readFileSync(
  new URL('./fixtures/kma-lightning-sample.json', import.meta.url),
  'utf8',
);
const NO_DATA = JSON.stringify({
  response: { header: { resultCode: '03', resultMsg: 'NO_DATA' } },
});
const QUOTA_XML =
  '<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE ERROR</errMsg>' +
  '<returnAuthMsg>LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR</returnAuthMsg>' +
  '<returnReasonCode>22</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>';
// 2026-07-12 15:40 KST
const NOW = Date.UTC(2026, 6, 12, 6, 40);

/** lgtType별로 정해 둔 응답을 돌려주는 가짜 fetch. */
function fakeFetch(byType, calls = []) {
  return async (url) => {
    calls.push(url);
    const type = new URL(url).searchParams.get('lgtType');
    const [status, text] = byType[type];
    return { ok: status === 200, status, text: async () => text };
  };
}

test('조회 시각은 10분 전을 5분 단위로 내린 KST', () => {
  assert.equal(kmaQueryDateTime(NOW), '202607121530');
  assert.equal(kmaQueryDateTime(NOW + 4 * 60 * 1000), '202607121530');
});

/** 키를 넣은 상태로 폴러를 만들고, 한 번 조회한 표준 항목을 돌려준다. */
async function pollOnce(
  byType,
  { calls = [], clock = { now: NOW }, key = 'k' } = {},
) {
  const before = process.env.DATA_GO_KR_SERVICE_KEY;
  if (key === null) delete process.env.DATA_GO_KR_SERVICE_KEY;
  else process.env.DATA_GO_KR_SERVICE_KEY = key;
  try {
    const proxy = kmaLightningProxy({
      now: () => clock.now,
      fetchImpl: fakeFetch(byType, calls),
      autoStart: false,
    });
    const entry = await proxy.api.poller.pollOnce();
    return { proxy, entry };
  } finally {
    if (before === undefined) delete process.env.DATA_GO_KR_SERVICE_KEY;
    else process.env.DATA_GO_KR_SERVICE_KEY = before;
  }
}

test('샘플 응답을 표준 형식으로 바꾸고 깨진 항목은 버린다', async () => {
  const calls = [];
  const items = await fetchKmaStrikes({
    serviceKey: 'a+b/c==',
    now: NOW,
    fetchImpl: fakeFetch({ 1: [200, SAMPLE], 2: [200, NO_DATA] }, calls),
  });
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], {
    id: '1:654866',
    lat: 35.161,
    lon: 126.851,
    time: '2026-07-12T06:30:12.000Z',
    props: {
      intensity: -21.4,
      polarity: '-',
      lgtType: 'ground',
      altitudeKm: 0,
      errorRangeKm: 0.102,
    },
  });
  assert.equal(items[1].props.polarity, '+');
  assert.equal(calls.length, 2);
  const url = new URL(calls[0]);
  assert.equal(url.searchParams.get('serviceKey'), 'a+b/c==');
  assert.equal(url.searchParams.get('dataType'), 'JSON');
  assert.equal(url.searchParams.get('dateTime'), '202607121530');
});

test('폴러가 표준 항목 { layer, status, fetchedAt, source, count, items }를 만든다', async () => {
  const { entry } = await pollOnce({ 1: [200, SAMPLE], 2: [200, NO_DATA] });
  assert.equal(entry.layer, 'kr-lightning');
  assert.equal(entry.status, 'ok');
  assert.equal(entry.source, '기상청 낙뢰관측자료 조회서비스');
  assert.equal(entry.fetchedAt, new Date(NOW).toISOString());
  assert.equal(entry.count, 2);
  assert.deepEqual(
    entry.items.map((i) => i.id),
    ['1:654866', '1:654867'],
  );
});

test('키가 없으면 호출하지 않고 no_key', async () => {
  const calls = [];
  const { entry } = await pollOnce({}, { calls, key: null });
  assert.equal(entry.status, 'no_key');
  assert.equal(calls.length, 0);
});

test('결과 없음(03)은 empty, 한도 초과 XML은 quota_exceeded, 그 밖은 error', async () => {
  const status = async (byType) => (await pollOnce(byType)).entry.status;
  assert.equal(await status({ 1: [200, NO_DATA], 2: [200, NO_DATA] }), 'empty');
  assert.equal(await status({ 1: [200, QUOTA_XML] }), 'quota_exceeded');
  assert.equal(await status({ 1: [502, 'Bad Gateway'] }), 'error');
  await assert.rejects(
    fetchKmaStrikes({
      serviceKey: 'k',
      now: NOW,
      fetchImpl: fakeFetch({ 1: [502, 'Bad Gateway'] }),
    }),
    /HTTP 502/,
  );
});

test('1시간 창: 이전 조회의 낙뢰를 남기고, 지난 것은 버린다', () => {
  const item = (id, minutesAgo) => ({
    id,
    lat: 35,
    lon: 127,
    time: new Date(NOW - minutesAgo * 60000).toISOString(),
    props: {},
  });
  const merged = mergeLightningWindow(
    [item('old', 61), item('a', 30)],
    [item('b', 5), item('a', 30)],
    NOW,
  );
  assert.deepEqual(
    merged.map((i) => i.id),
    ['b', 'a'],
  );
});

test('다음 조회가 비어도 1시간 안의 낙뢰는 남는다', async () => {
  const clock = { now: NOW };
  const responses = { 1: [200, SAMPLE], 2: [200, NO_DATA] };
  const before = process.env.DATA_GO_KR_SERVICE_KEY;
  process.env.DATA_GO_KR_SERVICE_KEY = 'k';
  try {
    const proxy = kmaLightningProxy({
      now: () => clock.now,
      fetchImpl: fakeFetch(responses),
      autoStart: false,
    });
    await proxy.api.poller.pollOnce();
    responses[1] = [200, NO_DATA];
    clock.now += 5 * 60000;
    assert.equal((await proxy.api.poller.pollOnce()).count, 2);
    clock.now += 60 * 60000;
    assert.equal((await proxy.api.poller.pollOnce()).status, 'empty');
  } finally {
    if (before === undefined) delete process.env.DATA_GO_KR_SERVICE_KEY;
    else process.env.DATA_GO_KR_SERVICE_KEY = before;
  }
});
