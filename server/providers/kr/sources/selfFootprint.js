/**
 * Self digital-footprint checks (plan option ①, 2026-12-18): for the
 * operator's own accounts only. Nothing here looks up faces, real names or
 * locations, and no result is stored.
 *   - checkBreaches(email)   XposedOrNot: which known breaches list the address
 *   - pwnedRange(prefix)     HIBP Pwned Passwords k-anonymity range; the
 *                            password and its full hash never leave the browser
 *   - checkUsername(name)    whether a handle is taken on a few developer sites
 */

import { readCappedResponseText } from '../../common/http.js';
import { providerUserAgent } from '../../common/userAgent.js';

const UA = providerUserAgent('kr-self-check');
const MAX_BYTES = 4_000_000;
const EMAIL_RE = /^[^\s@/?#]{1,64}@[^\s@/?#]{1,255}\.[a-z]{2,}$/i;
const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,38}$/;
const PREFIX_RE = /^[0-9A-F]{5}$/;
const DAY_MS = 86_400_000;

export class LookupInputError extends Error {}

async function getText(fetchImpl, url, signal) {
  const res = await fetchImpl(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json, text/plain' },
    redirect: 'manual',
    signal,
  });
  const { tooLarge, text } = await readCappedResponseText(res, MAX_BYTES);
  if (tooLarge) throw new Error(`upstream too large: ${url}`);
  return { status: res.status, text };
}

/** Breach metadata catalog, fetched at most once a day (free tier: 50/h). */
export function createBreachCatalog({
  fetchImpl = fetch,
  now = Date.now,
} = {}) {
  let cache = null;
  return async function lookup(signal) {
    if (cache && now() - cache.at < DAY_MS) return cache.byName;
    const { status, text } = await getText(
      fetchImpl,
      'https://api.xposedornot.com/v1/breaches',
      signal,
    );
    if (status !== 200) return cache?.byName ?? new Map();
    const byName = new Map();
    for (const b of JSON.parse(text).exposedBreaches || [])
      if (b?.breachID)
        byName.set(String(b.breachID).toLowerCase(), {
          domain: b.domain || null,
          breachedDate: b.breachedDate || null,
          exposedData: Array.isArray(b.exposedData) ? b.exposedData : [],
          records: Number(b.exposedRecords) || null,
          verified: b.verified ?? null,
        });
    cache = { at: now(), byName };
    return byName;
  };
}

/** @returns {Promise<{found: boolean, breaches: Array<object>}>} */
export async function checkBreaches(
  email,
  { fetchImpl = fetch, catalog, signal } = {},
) {
  email = String(email || '').trim();
  if (!EMAIL_RE.test(email))
    throw new LookupInputError('이메일 형식이 아닙니다');
  const { status, text } = await getText(
    fetchImpl,
    `https://api.xposedornot.com/v1/check-email/${encodeURIComponent(email)}`,
    signal,
  );
  if (status === 429) throw new Error('XposedOrNot rate limit (25/h, 100/day)');
  const body = text ? JSON.parse(text) : {};
  if (status === 404 || body.Error) return { found: false, breaches: [] };
  if (status !== 200) throw new Error(`XposedOrNot HTTP ${status}`);
  const names = (body.breaches || []).flat().filter(Boolean).map(String);
  const meta = catalog
    ? await catalog(signal).catch(() => new Map())
    : new Map();
  return {
    found: names.length > 0,
    breaches: names.map((name) => ({
      name,
      ...(meta.get(name.toLowerCase()) || {}),
    })),
  };
}

/** HIBP range lines `SUFFIX:COUNT` for a 5-hex SHA-1 prefix; padding dropped. */
export async function pwnedRange(prefix, { fetchImpl = fetch, signal } = {}) {
  prefix = String(prefix || '').toUpperCase();
  if (!PREFIX_RE.test(prefix))
    throw new LookupInputError('SHA-1 앞 5자리(16진수)만 받습니다');
  const { status, text } = await getText(
    fetchImpl,
    `https://api.pwnedpasswords.com/range/${prefix}`,
    signal,
  );
  if (status !== 200) throw new Error(`Pwned Passwords HTTP ${status}`);
  return text
    .split(/\r?\n/)
    .map((line) => line.split(':'))
    .filter(([s, c]) => /^[0-9A-F]{35}$/i.test(s) && Number(c) > 0)
    .map(([suffix, count]) => ({
      suffix: suffix.toUpperCase(),
      count: Number(count),
    }));
}

/**
 * Sites with an unauthenticated endpoint that answers 200/404 (or an empty
 * list) for a handle. `exists(status, text)` returns true, false or null.
 */
export const USERNAME_SITES = [
  {
    site: 'GitHub',
    api: (u) => `https://api.github.com/users/${u}`,
    profile: (u) => `https://github.com/${u}`,
  },
  {
    site: 'GitLab',
    api: (u) => `https://gitlab.com/api/v4/users?username=${u}`,
    profile: (u) => `https://gitlab.com/${u}`,
    exists: (status, text) =>
      status === 200 ? JSON.parse(text).length > 0 : null,
  },
  {
    site: 'Docker Hub',
    api: (u) => `https://hub.docker.com/v2/users/${u}/`,
    profile: (u) => `https://hub.docker.com/u/${u}`,
  },
  {
    site: 'PyPI',
    api: (u) => `https://pypi.org/user/${u}/`,
    profile: (u) => `https://pypi.org/user/${u}/`,
  },
  {
    site: 'DEV',
    api: (u) => `https://dev.to/api/users/by_username?url=${u}`,
    profile: (u) => `https://dev.to/${u}`,
  },
];

const byStatus = (status) =>
  status === 200 ? true : status === 404 ? false : null;

/** @returns {Promise<Array<{site, url, found: boolean|null}>>} */
export async function checkUsername(
  username,
  { fetchImpl = fetch, sites = USERNAME_SITES, signal } = {},
) {
  username = String(username || '').trim();
  if (!USERNAME_RE.test(username))
    throw new LookupInputError('아이디는 영문·숫자·._- 39자까지입니다');
  return Promise.all(
    sites.map(async ({ site, api, profile, exists = byStatus }) => {
      let found = null;
      try {
        const { status, text } = await getText(
          fetchImpl,
          api(username),
          signal,
        );
        found = exists(status, text);
      } catch {
        found = null;
      }
      return { site, url: profile(username), found };
    }),
  );
}
