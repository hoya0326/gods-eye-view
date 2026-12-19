import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  countByCountry,
  defang,
  parseKev,
  parseKisaRss,
  parseThreatFox,
} from './sources/threatFeeds.js';
import { threatFeedProxy } from './threatFeed.js';

const fixture = (name) =>
  fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const KEV = fixture('cisa-kev.json');
const KISA = fixture('kisa-notices.rss');
const THREATFOX = fixture('threatfox-recent.json');

test('defang: URLs and IPs never stay clickable', () => {
  assert.equal(
    defang('https://evil.example.com/a.php'),
    'hxxps://evil[.]example[.]com/a[.]php',
  );
  assert.equal(defang('203.0.113.7:4444'), '203[.]0[.]113[.]7:4444');
});

test('KEV: newest first, NVD link, no location', () => {
  const items = parseKev(KEV);
  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((i) => i.time),
    [...items.map((i) => i.time)].sort().reverse(),
  );
  const [first] = items;
  assert.match(first.id, /^CVE-\d{4}-\d+$/);
  assert.equal(first.lat, null);
  assert.equal(first.props.url, `https://nvd.nist.gov/vuln/detail/${first.id}`);
  assert.throws(() => parseKev('{"title":"x"}'), /no vulnerabilities/);
});

test('KISA RSS: title, date, link only; non-KISA links dropped', () => {
  const items = parseKisaRss(KISA);
  assert.equal(items.length, 3);
  assert.deepEqual(items[0].props, {
    title: 'Apple 제품 보안 업데이트 권고',
    url: 'https://www.boho.or.kr/kr/bbs/view.do?bbsId=B0000133&nttId=71900',
  });
  assert.equal(items[0].time, '2026-12-18T01:00:00.000Z');
  assert.equal(items[1].props.title, 'Ivanti 제품 보안 업데이트 & 조치 권고');
  assert.equal(items[2].props.url, null, 'javascript: link is not kept');
  assert.throws(() => parseKisaRss('<html></html>'), /not RSS/);
});

test('ThreatFox: defanged IOCs, country only for IPs, counts per country', () => {
  const lookup = (ip) => (ip === '203.0.113.7' ? 'KR' : null);
  const items = parseThreatFox(THREATFOX, lookup);
  assert.equal(items.length, 3);
  assert.deepEqual(items[0].props, {
    ioc: '203[.]0[.]113[.]7:4444',
    iocType: 'ip:port',
    threatType: 'botnet_cc',
    malware: 'Cobalt Strike',
    confidence: 100,
    country: 'KR',
  });
  assert.equal(items[0].time, '2026-12-21T08:10:00.000Z');
  assert.equal(items[1].props.ioc, 'hxxp://evil[.]example[.]com/gate[.]php');
  assert.equal(items[1].props.country, null, 'URLs need DNS: unknown');
  assert.deepEqual(countByCountry(items), { KR: 1, unknown: 2 });
  assert.deepEqual(parseThreatFox('{"query_status":"no_result"}'), []);
  assert.throws(
    () => parseThreatFox('{"query_status":"unknown_auth_key"}'),
    /unknown_auth_key/,
  );
});

function fakeRes() {
  return {
    status: 0,
    body: '',
    writeHead(status) {
      this.status = status;
    },
    end(body) {
      this.body = body;
    },
  };
}
const get = (plugin, url, method = 'GET') => {
  const res = fakeRes();
  let passed = false;
  plugin.api.handle({ url, method }, res, () => (passed = true));
  return passed ? null : { status: res.status, body: JSON.parse(res.body) };
};

test('plugin: no key means no_key and no ThreatFox call; others serve', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const body = String(url).includes('kev') ? KEV : KISA;
    return new Response(body, { status: 200 });
  };
  const plugin = threatFeedProxy({ env: {}, fetchImpl, autoStart: false });
  const { kev, kisa, iocs } = plugin.api.pollers;
  await Promise.all([kev.pollOnce(), kisa.pollOnce(), iocs.pollOnce()]);
  assert.equal(calls.length, 2);
  assert.ok(!calls.some((c) => c.url.includes('threatfox')));
  assert.equal(get(plugin, '/kr/threat/kev').body.status, 'ok');
  assert.equal(get(plugin, '/kr/threat/kisa').body.count, 3);
  assert.equal(get(plugin, '/kr/threat/iocs').body.status, 'no_key');
  assert.deepEqual(get(plugin, '/kr/threat/countries?x=1').body.counts, {});
  assert.equal(get(plugin, '/kr/threat/kev', 'POST').status, 405);
  assert.equal(get(plugin, '/kr/threat/constructor'), null);
  assert.equal(get(plugin, '/kr/gwangju-bus'), null);
});

test('plugin: key goes in the Auth-Key header only; a refusal keeps old items', async () => {
  const calls = [];
  let answer = new Response(THREATFOX, { status: 200 });
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return answer;
  };
  const plugin = threatFeedProxy({
    env: { ABUSE_CH_AUTH_KEY: 'secret-key' },
    fetchImpl,
    lookupCountry: () => 'CN',
    autoStart: false,
  });
  await plugin.api.pollers.iocs.pollOnce();
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['Auth-Key'], 'secret-key');
  assert.ok(!calls[0].url.includes('secret-key'));
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    query: 'get_iocs',
    days: 1,
  });
  assert.deepEqual(get(plugin, '/kr/threat/countries').body.counts, {
    CN: 2,
    unknown: 1,
  });
  answer = new Response('{}', { status: 401 });
  const entry = await plugin.api.pollers.iocs.pollOnce();
  assert.equal(entry.status, 'error');
  assert.equal(entry.count, 3, 'last good items stay');
  assert.ok(!JSON.stringify(entry).includes('secret-key'));
});
