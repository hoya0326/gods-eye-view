import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import {
  checkBreaches,
  checkUsername,
  pwnedRange,
  LookupInputError,
} from './sources/selfFootprint.js';
import {
  assemblyRows,
  memberCard,
  officerCard,
  parseCorpCodes,
  corpOfficers,
} from './sources/publicRecords.js';
import { publicLookupProxy } from './publicLookup.js';

const reply = (status, body) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
  });

test('breach check lists breach names with catalog metadata', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return reply(200, { breaches: [['Example', 'Other']], status: 'success' });
  };
  const catalog = async () =>
    new Map([['example', { domain: 'example.com', exposedData: ['Emails'] }]]);
  const r = await checkBreaches('me@example.com', { fetchImpl, catalog });
  assert.equal(r.found, true);
  assert.deepEqual(r.breaches[0], {
    name: 'Example',
    domain: 'example.com',
    exposedData: ['Emails'],
  });
  assert.equal(r.breaches[1].name, 'Other');
  assert.match(calls[0], /check-email\/me%40example\.com$/);
});

test('breach check: not found and bad input', async () => {
  const fetchImpl = async () => reply(404, { Error: 'Not found', email: null });
  assert.deepEqual(await checkBreaches('me@example.com', { fetchImpl }), {
    found: false,
    breaches: [],
  });
  await assert.rejects(checkBreaches('nope', { fetchImpl }), LookupInputError);
});

test('pwned range parses SUFFIX:COUNT and drops padding rows', async () => {
  const sfx = 'A'.repeat(35);
  const fetchImpl = async (url) => {
    assert.match(String(url), /range\/ABCDE$/);
    return reply(200, `${sfx}:3\r\n${'B'.repeat(35)}:0\r\n`);
  };
  assert.deepEqual(await pwnedRange('abcde', { fetchImpl }), [
    { suffix: sfx, count: 3 },
  ]);
  await assert.rejects(pwnedRange('password', { fetchImpl }), LookupInputError);
});

test('username check maps 200/404/other to true/false/null', async () => {
  const sites = ['a', 'b', 'c'].map((h) => ({
    site: h,
    api: () => `https://${h}/`,
    profile: (u) => `https://${h}/${u}`,
  }));
  const status = { 'https://a/': 200, 'https://b/': 404, 'https://c/': 503 };
  const fetchImpl = async (url) => reply(status[url], '{}');
  const r = await checkUsername('hoya', { fetchImpl, sites });
  assert.deepEqual(
    r.map((x) => x.found),
    [true, false, null],
  );
  await assert.rejects(checkUsername('../x', { fetchImpl }), LookupInputError);
});

test('assembly rows keep duty fields only', () => {
  const body = {
    nwvrqwxyaytdsfvhu: [
      { head: [{ list_total_count: 1 }, { RESULT: { CODE: 'INFO-000' } }] },
      {
        row: {
          HG_NM: '홍길동',
          POLY_NM: '예시당',
          ORIG_NM: '광주 북구갑',
          BTH_DATE: '1970-01-01',
          TEL_NO: '02-000-0000',
          E_MAIL: 'x@example.com',
          HOMEPAGE: 'javascript:alert(1)',
        },
      },
    ],
  };
  const [m] = assemblyRows(body).map(memberCard);
  assert.equal(m.name, '홍길동');
  assert.equal(m.homepage, null);
  assert.ok(!JSON.stringify(m).includes('1970'));
  assert.ok(!JSON.stringify(m).includes('example.com'));
  assert.deepEqual(assemblyRows({ RESULT: { CODE: 'INFO-200' } }), []);
});

test('DART officers drop birth month, sex and career', async () => {
  const card = officerCard({
    nm: '김예시',
    ofcps: '사내이사',
    sexdstn: '남',
    birth_ym: '1970년 01월',
    main_career: '...',
  });
  assert.deepEqual(Object.keys(card).sort(), [
    'duty',
    'fullTime',
    'name',
    'position',
    'registered',
    'tenure',
    'tenureEnds',
  ]);
  const fetchImpl = async () => reply(200, { status: '013', message: '없음' });
  const r = await corpOfficers('00000001', 2025, { key: 'k', fetchImpl });
  assert.deepEqual(r.officers, []);
});

test('corp codes parse from CORPCODE.xml', () => {
  const xml = `<result><list><corp_code>00000001</corp_code><corp_name>예시전자</corp_name><stock_code>000001</stock_code><modify_date>20250101</modify_date></list><list><corp_code>00000002</corp_code><corp_name>예시상사</corp_name><stock_code> </stock_code></list></result>`;
  assert.deepEqual(parseCorpCodes(xml), [
    { code: '00000001', name: '예시전자', stock: '000001' },
    { code: '00000002', name: '예시상사', stock: null },
  ]);
});

function call(handle, { url, method = 'GET', peer = '127.0.0.1', body }) {
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  Object.assign(req, {
    url,
    method,
    headers: { host: 'localhost:5173' },
    socket: { remoteAddress: peer },
  });
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) {
        this.headers[k.toLowerCase()] = v;
      },
      writeHead(s, h) {
        this.statusCode = s;
        Object.assign(this.headers, h);
      },
      end(b) {
        resolve({ status: this.statusCode, body: String(b ?? '') });
      },
    };
    handle(req, res, () => resolve({ status: 'next' }));
  });
}

test('plugin: loopback only, no_key without settings, 400 on bad input', async () => {
  const { handle } = publicLookupProxy({
    env: {},
    fetchImpl: async () => reply(500, ''),
    cacheDir: '/nonexistent',
  }).api;
  assert.equal((await call(handle, { url: '/other' })).status, 'next');
  assert.equal(
    (await call(handle, { url: '/kr/lookup', peer: '10.0.0.5' })).status,
    403,
  );
  const page = await call(handle, { url: '/kr/lookup' });
  assert.equal(page.status, 200);
  assert.match(page.body, /공개 정보 조회/);
  const asm = await call(handle, { url: '/api/kr/lookup/assembly?name=x' });
  assert.deepEqual(JSON.parse(asm.body), {
    status: 'no_key',
    setting: 'ASSEMBLY_API_KEY',
  });
  const bad = await call(handle, { url: '/api/kr/lookup/username?u=../x' });
  assert.equal(bad.status, 400);
  const post = await call(handle, {
    url: '/api/kr/lookup/breaches',
    method: 'POST',
    body: '{"email":"bad"}',
  });
  assert.equal(post.status, 400);
});
