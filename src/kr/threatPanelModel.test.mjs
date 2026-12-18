import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ageText,
  fetchThreatPanel,
  kevRows,
  kisaRows,
  malwareCounts,
  safeLink,
  statusLine,
  topCounts,
} from './threatPanelModel.js';

test('statusLine tells no key, waiting and failure apart', () => {
  assert.equal(statusLine(null), '불러오는 중');
  assert.match(statusLine({ status: 'no_key' }), /ABUSE_CH_AUTH_KEY/);
  assert.equal(
    statusLine({ status: 'empty', fetchedAt: null }),
    '첫 수신 대기 중',
  );
  assert.equal(statusLine({ status: 'ok', fetchedAt: 'x' }), '');
  assert.match(statusLine({ status: 'error', fetchedAt: null }), /받지 못함/);
});

test('ageText counts minutes, hours, days', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  assert.equal(ageText('2026-12-18T11:57:00Z', now), '3분 전');
  assert.equal(ageText('2026-12-18T09:00:00Z', now), '3시간 전');
  assert.equal(ageText('2026-12-16T12:00:00Z', now), '2일 전');
  assert.equal(ageText(null, now), '');
});

test('links only to the expected https hosts', () => {
  assert.equal(safeLink('javascript:alert(1)', ['nvd.nist.gov']), null);
  assert.equal(safeLink('http://nvd.nist.gov/x', ['nvd.nist.gov']), null);
  assert.equal(safeLink('https://evil.com/x', ['nvd.nist.gov']), null);
  const kev = kevRows({
    items: [
      {
        id: 'CVE-2026-1',
        time: '2026-12-17',
        props: {
          vendor: 'Acme',
          product: 'Box',
          name: 'RCE',
          ransomware: true,
          url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-1',
        },
      },
    ],
  });
  assert.deepEqual(kev[0], {
    id: 'CVE-2026-1',
    title: 'Acme Box',
    name: 'RCE',
    date: '2026-12-17',
    ransomware: true,
    href: 'https://nvd.nist.gov/vuln/detail/CVE-2026-1',
  });
  const kisa = kisaRows({
    items: [
      {
        id: 'a',
        time: '2026-12-18T01:00:00.000Z',
        props: { title: 't', url: 'https://evil.example/' },
      },
    ],
  });
  assert.deepEqual(kisa[0], {
    id: 'a',
    title: 't',
    date: '2026-12-18',
    href: null,
  });
});

test('topCounts ranks and keeps unknown apart; malware names counted', () => {
  assert.deepEqual(topCounts({ unknown: 4, CN: 2, KR: 2, US: 5 }, 2), {
    rows: [
      { key: 'US', count: 5 },
      { key: 'CN', count: 2 },
    ],
    unknown: 4,
  });
  assert.deepEqual(
    malwareCounts({
      items: [
        { props: { malware: 'Mirai' } },
        { props: {} },
        { props: { malware: 'Mirai' } },
      ],
    }),
    { Mirai: 2, 미상: 1 },
  );
});

test('fetchThreatPanel: one failed endpoint leaves the others', async () => {
  const fetchImpl = async (url) =>
    url.endsWith('/kev')
      ? new Response('nope', { status: 500 })
      : Response.json({ status: 'ok', url });
  const result = await fetchThreatPanel({ fetchImpl });
  assert.equal(result.kev, null);
  assert.equal(result.kisa.url, '/api/kr/threat/kisa');
  assert.equal(result.countries.url, '/api/kr/threat/countries');
});
