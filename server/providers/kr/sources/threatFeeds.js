/**
 * Public threat feeds (plan v0.3 section 7.7 ①) as standard cache items.
 *
 *   CISA KEV     known exploited CVEs, JSON, no key (public domain, US gov)
 *   KISA 보호나라 보안공지 RSS, no key; only title, date and link are kept
 *   ThreatFox    recent IOCs (C2 etc.), free abuse.ch Auth-Key required
 *
 * None of these carry a location, so items have `lat`/`lon` null. Indicator
 * text is defanged here, on the server, so a malicious URL never reaches the
 * browser in a clickable form (plan section 3.2-1).
 */

import { SourceStatusError } from '../poller.js';

// cisagov/kev-data is CISA's own mirror of the catalog; cisa.gov itself often
// refuses non-browser clients. Override with KR_KEV_URL.
export const KEV_URL =
  'https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json';
// shortcut: 보호나라 보안공지 RSS address from memory, not yet confirmed against
// boho.or.kr (it was unreachable from the build sandbox); override with KR_KISA_RSS_URL.
export const KISA_RSS_URL = 'https://www.boho.or.kr/kr/rss.do?bbsId=B0000133';
export const THREATFOX_URL = 'https://threatfox-api.abuse.ch/api/v1/';
/** Newest KEV entries kept: the panel shows what was added recently. */
export const KEV_MAX_ITEMS = 50;
export const KISA_MAX_ITEMS = 30;
export const THREATFOX_MAX_ITEMS = 2000;

const text = (value) =>
  value === undefined || value === null || value === ''
    ? null
    : String(value).trim();

/** `http://evil.com/a` → `hxxp://evil[.]com/a`: readable, never a live link. */
export function defang(value) {
  return String(value ?? '')
    .replace(/^(h)tt(ps?)/i, '$1xx$2')
    .replace(/\./g, '[.]');
}

/** @param {string} bodyText CISA KEV catalog JSON. */
export function parseKev(bodyText) {
  const list = JSON.parse(bodyText)?.vulnerabilities;
  if (!Array.isArray(list))
    throw new Error('KEV catalog has no vulnerabilities');
  return list
    .filter((v) => /^CVE-\d{4}-\d+$/.test(v?.cveID ?? ''))
    .sort((a, b) => String(b.dateAdded).localeCompare(String(a.dateAdded)))
    .slice(0, KEV_MAX_ITEMS)
    .map((v) => ({
      id: v.cveID,
      lat: null,
      lon: null,
      time: text(v.dateAdded),
      props: {
        cveId: v.cveID,
        vendor: text(v.vendorProject),
        product: text(v.product),
        name: text(v.vulnerabilityName),
        description: text(v.shortDescription),
        dueDate: text(v.dueDate),
        ransomware: v.knownRansomwareCampaignUse === 'Known',
        url: `https://nvd.nist.gov/vuln/detail/${v.cveID}`,
      },
    }));
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function xmlText(raw) {
  if (raw === undefined) return null;
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
  const value = cdata
    ? cdata[1]
    : raw.replace(/&(#\d+|amp|lt|gt|quot|apos);/g, (_, e) =>
        e[0] === '#' ? String.fromCodePoint(Number(e.slice(1))) : ENTITIES[e],
      );
  return text(value);
}
const tag = (block, name) =>
  xmlText(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(block)?.[1]);

/** Only links back to KISA's own sites are kept; anything else is dropped. */
function kisaLink(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' &&
      /(^|\.)(boho|kisa)\.or\.kr$/.test(url.hostname)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

/** @param {string} bodyText RSS 2.0 XML. */
export function parseKisaRss(bodyText) {
  if (!/<rss[\s>]/.test(bodyText)) throw new Error('KISA feed is not RSS');
  const items = [];
  for (const [, block] of bodyText.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const title = tag(block, 'title');
    const link = kisaLink(tag(block, 'link'));
    const date = Date.parse(tag(block, 'pubDate') ?? '');
    if (!title) continue;
    items.push({
      id: link ?? title,
      lat: null,
      lon: null,
      time: Number.isFinite(date) ? new Date(date).toISOString() : null,
      props: { title, url: link },
    });
  }
  return items.slice(0, KISA_MAX_ITEMS);
}

const IPV4 = /^(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/;

/**
 * @param {string} bodyText ThreatFox `get_iocs` answer.
 * @param {(ip: string) => ?string} lookupCountry ISO code for an IP, or null.
 */
export function parseThreatFox(bodyText, lookupCountry = () => null) {
  const body = JSON.parse(bodyText);
  if (body?.query_status === 'no_result') return [];
  if (body?.query_status !== 'ok' || !Array.isArray(body.data))
    throw new Error(`ThreatFox: ${body?.query_status ?? 'bad answer'}`);
  return body.data.slice(0, THREATFOX_MAX_ITEMS).map((ioc) => {
    const ip = IPV4.exec(String(ioc.ioc ?? ''))?.[1] ?? null;
    const first = Date.parse(String(ioc.first_seen ?? '').replace(' UTC', 'Z'));
    return {
      id: String(ioc.id),
      lat: null,
      lon: null,
      time: Number.isFinite(first) ? new Date(first).toISOString() : null,
      props: {
        ioc: defang(ioc.ioc),
        iocType: text(ioc.ioc_type),
        threatType: text(ioc.threat_type),
        malware: text(ioc.malware_printable),
        confidence: Number(ioc.confidence_level) || null,
        // shortcut: only ip:port IOCs get a country; domains/URLs would need
        // DNS first, so they count as unknown until that is worth adding.
        country: ip ? (lookupCountry(ip) ?? null) : null,
      },
    };
  });
}

/** IOC counts per ISO country code; IOCs without one under `unknown`. */
export function countByCountry(items) {
  const counts = {};
  for (const item of items) {
    const key = item.props?.country || 'unknown';
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

async function getText(url, { fetchImpl, signal, ...init }, name) {
  const response = await fetchImpl(url, { signal, ...init });
  if (response.status === 429)
    throw new SourceStatusError('quota_exceeded', `${name} HTTP 429`);
  if (response.status === 401 || response.status === 403)
    throw new Error(`${name} refused the request (HTTP ${response.status})`);
  if (!response.ok) throw new Error(`${name} HTTP ${response.status}`);
  return response.text();
}

export async function fetchKev({ url = KEV_URL, ...options }) {
  return parseKev(await getText(url, options, 'KEV'));
}

export async function fetchKisa({ url = KISA_RSS_URL, ...options }) {
  return parseKisaRss(await getText(url, options, 'KISA'));
}

/** Last day of IOCs. The key goes in a header and never leaves the server. */
export async function fetchThreatFox({ authKey, lookupCountry, ...options }) {
  const body = await getText(
    THREATFOX_URL,
    {
      ...options,
      method: 'POST',
      headers: { 'Auth-Key': authKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'get_iocs', days: 1 }),
    },
    'ThreatFox',
  );
  return parseThreatFox(body, lookupCountry);
}
