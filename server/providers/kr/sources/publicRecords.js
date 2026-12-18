/**
 * Public officials and corporate officers (plan option ②, 2026-12-18): only
 * what the official APIs publish, trimmed to duty-related fields. Birth dates,
 * sex, phone, e-mail, careers and family relations are dropped on purpose.
 *   - searchAssembly({name, party, district})  열린국회정보 국회의원 인적사항
 *   - createCorpDirectory().search(name)        Open DART 고유번호 목록
 *   - corpOfficers(corpCode, year)              Open DART 임원 현황 (사업보고서)
 */

import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { readZipEntry } from '../../common/zip.js';
import { readCappedResponseText, writeJsonAtomic } from '../../common/http.js';
import { providerUserAgent } from '../../common/userAgent.js';
import { LookupInputError } from './selfFootprint.js';

const UA = providerUserAgent('kr-public-records');
const WEEK_MS = 7 * 86_400_000;
const ASSEMBLY_URL =
  'https://open.assembly.go.kr/portal/openapi/nwvrqwxyaytdsfvhu';
const CURRENT_ASSEMBLY = '100022'; // 22대 국회
const DART = 'https://opendart.fss.or.kr/api';

export class NoKeyError extends Error {}

const clean = (v, max = 40) =>
  String(v ?? '')
    .trim()
    .slice(0, max);

/** Rows of an Open Assembly response; INFO-200 (no data) is an empty list. */
export function assemblyRows(body) {
  // No-data and error answers come as a bare {RESULT: {CODE, MESSAGE}}.
  const [head, rows] = body?.RESULT ? [] : Object.values(body || {})[0] || [];
  const code = head?.head?.[1]?.RESULT?.CODE ?? body?.RESULT?.CODE;
  if (code === 'INFO-200') return [];
  if (code && code !== 'INFO-000')
    throw new Error(`열린국회정보 ${code}: ${body?.RESULT?.MESSAGE ?? ''}`);
  const row = rows?.row ?? [];
  return Array.isArray(row) ? row : [row];
}

export const memberCard = (r) => ({
  name: r.HG_NM ?? null,
  party: r.POLY_NM ?? null,
  district: r.ORIG_NM ?? null,
  committees: r.CMITS ?? r.CMIT_NM ?? null,
  reelection: r.REELE_GBN_NM ?? null,
  units: r.UNITS ?? null,
  homepage: /^https?:\/\//.test(r.HOMEPAGE || '') ? r.HOMEPAGE : null,
});

export async function searchAssembly(
  { name, party, district } = {},
  { key, fetchImpl = fetch, signal } = {},
) {
  if (!key) throw new NoKeyError('ASSEMBLY_API_KEY');
  const filters = {
    HG_NM: clean(name),
    POLY_NM: clean(party),
    ORIG_NM: clean(district),
  };
  if (!Object.values(filters).some(Boolean))
    throw new LookupInputError('이름·정당·선거구 중 하나는 입력해야 합니다');
  const url = new URL(ASSEMBLY_URL);
  url.search = new URLSearchParams({
    KEY: key,
    Type: 'json',
    pIndex: '1',
    pSize: '100',
    UNIT_CD: CURRENT_ASSEMBLY,
    ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)),
  });
  const res = await fetchImpl(url, { headers: { 'User-Agent': UA }, signal });
  if (!res.ok) throw new Error(`열린국회정보 HTTP ${res.status}`);
  return {
    source: '열린국회정보 국회의원 인적사항 (22대)',
    members: assemblyRows(await res.json()).map(memberCard),
  };
}

/** `<list><corp_code>…</corp_code><corp_name>…</corp_name><stock_code>…` */
export function parseCorpCodes(xml) {
  const corps = [];
  for (const [, item] of xml.matchAll(/<list>([\s\S]*?)<\/list>/g)) {
    const tag = (t) =>
      new RegExp(`<${t}>\\s*([^<]*?)\\s*</${t}>`).exec(item)?.[1] ?? '';
    const code = tag('corp_code');
    if (/^\d{8}$/.test(code))
      corps.push({
        code,
        name: tag('corp_name'),
        stock: tag('stock_code') || null,
      });
  }
  return corps;
}

/** Company list from a weekly file cache, so the big zip is rarely fetched. */
export function createCorpDirectory({
  key,
  cacheFile,
  fetchImpl = fetch,
  now = Date.now,
} = {}) {
  let memo = null;
  async function load(signal) {
    if (memo && now() - memo.at < WEEK_MS) return memo.corps;
    if (cacheFile) {
      const saved = await readFile(cacheFile, 'utf8').then(
        JSON.parse,
        () => null,
      );
      const at = Date.parse(saved?.fetchedAt);
      if (Array.isArray(saved?.corps) && now() - at < WEEK_MS) {
        memo = { at, corps: saved.corps };
        return memo.corps;
      }
    }
    if (!key) throw new NoKeyError('DART_API_KEY');
    const res = await fetchImpl(
      `${DART}/corpCode.xml?crtfc_key=${encodeURIComponent(key)}`,
      { headers: { 'User-Agent': UA }, signal },
    );
    if (!res.ok) throw new Error(`Open DART HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const xml = new TextDecoder().decode(
      await readZipEntry(bytes, { maxBytes: 64_000_000, name: 'CORPCODE.xml' }),
    );
    const corps = parseCorpCodes(xml);
    if (!corps.length)
      throw new Error('Open DART 고유번호 목록이 비어 있습니다');
    memo = { at: now(), corps };
    if (cacheFile) {
      await mkdir(dirname(cacheFile), { recursive: true });
      await writeJsonAtomic(cacheFile, {
        fetchedAt: new Date(memo.at).toISOString(),
        corps,
      });
    }
    return corps;
  }
  return {
    /** Up to 20 matches, exact names and listed companies first. */
    async search(name, signal) {
      const q = clean(name).toLowerCase();
      if (!q) throw new LookupInputError('회사 이름을 입력해야 합니다');
      const score = (c) =>
        (c.name.toLowerCase() === q ? 0 : 2) + (c.stock ? 0 : 1);
      return (await load(signal))
        .filter((c) => c.name.toLowerCase().includes(q))
        .sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name))
        .slice(0, 20);
    },
  };
}

export const officerCard = (r) => ({
  name: r.nm ?? null,
  position: r.ofcps ?? null,
  registered: r.rgist_exctv_at ?? null,
  fullTime: r.fte_at ?? null,
  duty: r.chrg_job ?? null,
  tenure: r.hffc_pd ?? null,
  tenureEnds: r.tenure_end_on ?? null,
});

/** 임원 현황 from the annual report (reprt_code 11011) of `year`. */
export async function corpOfficers(
  corpCode,
  year,
  { key, fetchImpl = fetch, signal } = {},
) {
  if (!key) throw new NoKeyError('DART_API_KEY');
  if (!/^\d{8}$/.test(String(corpCode)))
    throw new LookupInputError('DART 고유번호는 8자리 숫자입니다');
  if (!/^20\d{2}$/.test(String(year)))
    throw new LookupInputError('사업연도는 4자리 연도입니다');
  const url = new URL(`${DART}/exctvSttus.json`);
  url.search = new URLSearchParams({
    crtfc_key: key,
    corp_code: String(corpCode),
    bsns_year: String(year),
    reprt_code: '11011',
  });
  const res = await fetchImpl(url, { headers: { 'User-Agent': UA }, signal });
  if (!res.ok) throw new Error(`Open DART HTTP ${res.status}`);
  const body = await readCappedResponseText(res, 4_000_000);
  if (body.tooLarge) throw new Error('Open DART response too large');
  const json = JSON.parse(body.text);
  const source = `Open DART 임원 현황 (${year} 사업보고서)`;
  if (json.status === '013') return { source, corpName: null, officers: [] };
  if (json.status !== '000')
    throw new Error(`Open DART ${json.status}: ${json.message ?? ''}`);
  const list = json.list || [];
  return {
    source,
    corpName: list[0]?.corp_name ?? null,
    officers: list.map(officerCard),
  };
}
