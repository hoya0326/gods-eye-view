import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AIRKOREA_REALTIME_URL,
  AIRKOREA_STATIONS_URL,
  airKoreaProxy,
  airKoreaReadings,
  airKoreaSnapshot,
  normalizeAirKoreaStation,
  parseAirKoreaTime,
  readAirKoreaBody,
} from './airKorea.js';
import { createAirQualitySource } from '../../../src/layers/airQuality/providers.js';
import { createAirKoreaProvider } from '../../../src/kr/airQuality.js';

const NOW = Date.parse('2026-12-19T21:10:00+09:00');
const page = (items) =>
  JSON.stringify({
    response: {
      header: { resultCode: '00', resultMsg: 'NORMAL_CODE' },
      body: { totalCount: items.length, items, pageNo: 1, numOfRows: 1000 },
    },
  });
const STATIONS = [
  // dmX가 위도인 경우와 경도인 경우 둘 다 받아야 한다.
  {
    stationName: '농성동',
    addr: '광주 서구 농성동',
    dmX: '35.1531',
    dmY: '126.8890',
    mangName: '도시대기',
  },
  {
    stationName: '중앙동',
    addr: '부산 중구 중앙동',
    dmX: '129.0350',
    dmY: '35.1040',
    mangName: '도시대기',
  },
  {
    stationName: '중앙동',
    addr: '경남 창원시 중앙동',
    dmX: '35.2270',
    dmY: '128.6810',
    mangName: '도시대기',
  },
  { stationName: '좌표없음', addr: '서울', dmX: '', dmY: '' },
];
const REALTIME = [
  {
    stationName: '농성동',
    sidoName: '광주',
    dataTime: '2026-12-19 21:00',
    pm25Value: '41',
    pm25Value24: '33',
    pm25Flag: null,
    pm10Value: '-',
    pm10Value24: '-',
    pm10Flag: '점검및교정',
    o3Value: '0.021',
    no2Value: '0.030',
    so2Value: '0.003',
    coValue: '0.5',
  },
  {
    stationName: '중앙동',
    sidoName: '부산',
    dataTime: '2026-12-19 21:00',
    pm25Value: '12',
    pm25Value24: '10',
  },
  {
    stationName: '없는곳',
    sidoName: '서울',
    dataTime: '2026-12-19 21:00',
    pm25Value: '5',
  },
];

function fakeFetch(calls) {
  return async (url) => {
    calls.push(url);
    if (url.startsWith(AIRKOREA_STATIONS_URL))
      return new Response(page(STATIONS));
    if (url.startsWith(AIRKOREA_REALTIME_URL))
      return new Response(page(REALTIME));
    throw new Error(`unexpected ${url}`);
  };
}

test('time and station parsing', () => {
  assert.equal(
    parseAirKoreaTime('2026-12-19 21:00'),
    Date.parse('2026-12-19T12:00:00Z'),
  );
  assert.equal(
    parseAirKoreaTime('2026-12-19 24:00'),
    Date.parse('2026-12-19T15:00:00Z'),
  );
  assert.equal(parseAirKoreaTime('bad'), null);
  assert.deepEqual(
    [STATIONS[1]].map(normalizeAirKoreaStation).map((s) => [s.lat, s.lon]),
    [[35.104, 129.035]],
    'swapped dmX/dmY is read by range',
  );
  assert.equal(normalizeAirKoreaStation(STATIONS[3]), null);
  const xml =
    '<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>LIMITED_NUMBER_OF_SERVICE_REQUESTS_EXCEEDS_ERROR</returnAuthMsg><returnReasonCode>22</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>';
  assert.equal(readAirKoreaBody(xml).code, '22');
});

test('poller joins stations, fetches the station list once a day, serves layer rows', async () => {
  process.env.DATA_GO_KR_SERVICE_KEY = 'abc+/=';
  const calls = [];
  let now = NOW;
  const plugin = airKoreaProxy({
    fetchImpl: fakeFetch(calls),
    now: () => now,
    autoStart: false,
  });
  const entry = await plugin.api.poller.pollOnce();
  assert.equal(entry.status, 'ok');
  assert.equal(calls.length, 2);
  assert.match(calls[1], /sidoName=%EC%A0%84%EA%B5%AD/);
  assert.match(calls[1], /serviceKey=abc%2B%2F%3D/);
  // 이름이 같은 '중앙동'은 시도로 부산 것을 고르고, 목록에 없는 측정소는 버린다.
  assert.deepEqual(
    entry.items.map((i) => [i.id, i.lat]),
    [
      ['광주:농성동', 35.1531],
      ['부산:중앙동', 35.104],
    ],
  );
  now += 60 * 60 * 1000;
  await plugin.api.poller.pollOnce();
  assert.equal(calls.length, 3, 'station list is not asked again within a day');

  const hourly = airKoreaSnapshot(entry, { parameter: 'PM2.5' }).body;
  assert.equal(hourly.schemaVersion, 1);
  assert.deepEqual(
    hourly.readings.map((r) => [r.stationId, r.value, r.averagingMinutes]),
    [
      ['광주:농성동', 41, 60],
      ['부산:중앙동', 12, 60],
    ],
  );
  const pm10 = airKoreaReadings(entry.items, { parameter: 'PM10' });
  assert.equal(pm10.length, 1);
  assert.equal(pm10[0].qualityFlagged, true, 'flagged value is kept, unrated');

  const aqi = airKoreaReadings(entry.items, { mode: 'aqi' });
  const gwangju = aqi.filter((r) => r.stationId === '광주:농성동');
  assert.deepEqual(
    gwangju.map((r) => [r.parameter, r.value, r.averagingMinutes, r.units]),
    [
      ['PM2.5', 33, 1440, 'µg/m³'],
      ['PM10', null, 60, 'µg/m³'],
      ['O3', 0.021, 60, 'ppm'],
      ['NO2', 0.03, 60, 'ppm'],
      ['SO2', 0.003, 60, 'ppm'],
      ['CO', 0.5, 60, 'ppm'],
    ],
  );
});

test('snapshot statuses: no key is quiet, failure without data is 503, old data is stale', () => {
  const base = {
    layer: 'kr-air-quality',
    fetchedAt: null,
    source: '',
    count: 0,
    items: [],
  };
  assert.deepEqual(airKoreaSnapshot({ ...base, status: 'no_key' }).body, {
    unavailable: true,
    code: 'not_configured',
  });
  assert.equal(
    airKoreaSnapshot({ ...base, status: 'quota_exceeded' }).status,
    503,
  );
  const item = {
    id: 'a:b',
    lat: 35,
    lon: 127,
    time: new Date(NOW).toISOString(),
    props: {
      name: 'b',
      values: { 'PM2.5': { hour: 3, day: 2, flagged: false } },
    },
  };
  const stale = airKoreaSnapshot(
    { ...base, status: 'error', items: [item] },
    { parameter: 'PM2.5' },
  );
  assert.equal(stale.body.stale, true);
  assert.equal(stale.body.readings.length, 1);
});

test('the layer reads the route through its standard snapshot source', async () => {
  const entry = {
    status: 'ok',
    items: [
      {
        id: '광주:농성동',
        lat: 35.15,
        lon: 126.89,
        time: new Date(NOW - 10 * 60_000).toISOString(),
        props: {
          name: '농성동',
          values: { 'PM2.5': { hour: 41, day: 33, flagged: false } },
        },
      },
    ],
  };
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    const query = new URL(url, 'http://local').searchParams;
    const { status, body } = airKoreaSnapshot(entry, {
      parameter: query.get('parameter') ?? undefined,
      mode: query.get('mode') ?? undefined,
    });
    return new Response(JSON.stringify(body), { status });
  };
  const source = createAirQualitySource({
    providers: [createAirKoreaProvider({ fetchImpl, now: () => NOW })],
  });
  const view = [126, 34, 128, 36];
  const hourly = await source.getSnapshot({
    provider: 'airkorea',
    parameter: 'PM2.5',
    view,
  });
  assert.equal(hourly.length, 1);
  assert.equal(hourly[0].value, 41);
  assert.ok(hourly[0].color, 'hourly reading is coloured on the EEA bands');
  const aqi = await source.getSnapshot({
    provider: 'airkorea',
    mode: 'aqi',
    view,
  });
  assert.equal(aqi[0].averagingMinutes, 1440);
  assert.match(
    asked[0],
    /^\/api\/kr\/air-quality\?view=126%2C34%2C128%2C36&parameter=PM2\.5$/,
  );
  assert.match(asked[1], /mode=aqi/);
});
