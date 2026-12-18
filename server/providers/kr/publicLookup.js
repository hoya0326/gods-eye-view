/**
 * 공개 정보 조회 (plan options ① and ②, approved by Hoyeong 2026-12-18).
 * Local-only: every route answers loopback peers alone, refuses cross-site
 * requests and is capped per minute, and nothing is stored except the DART
 * company list. No face search, no real-name search of private people.
 *
 *   GET  /kr/lookup                       the page
 *   POST /api/kr/lookup/breaches          {email}  본인 이메일 유출 확인
 *   GET  /api/kr/lookup/pwned/{5 hex}     본인 비밀번호 유출 확인 (k-익명성)
 *   GET  /api/kr/lookup/username?u=       본인 아이디 사용처
 *   GET  /api/kr/lookup/assembly?name=&party=&district=   국회의원 (직무 정보)
 *   GET  /api/kr/lookup/corps?name=       DART 회사 찾기
 *   GET  /api/kr/lookup/officers?corp=&year=              DART 임원 현황
 *
 * Settings (server-only, .env): ASSEMBLY_API_KEY (열린국회정보, free),
 * DART_API_KEY (Open DART, free), KR_LOOKUP_PER_MIN (default 20).
 */

import { join } from 'node:path';
import {
  clientKey,
  isLoopbackPeer,
  makeCostRateLimiter,
} from '../common/rate-limit.js';
import { readRequestBody } from '../common/request.js';
import { sameSiteGated } from '../common/same-site.js';
import {
  LookupInputError,
  checkBreaches,
  checkUsername,
  createBreachCatalog,
  pwnedRange,
} from './sources/selfFootprint.js';
import {
  NoKeyError,
  corpOfficers,
  createCorpDirectory,
  searchAssembly,
} from './sources/publicRecords.js';
import { LOOKUP_PAGE } from './publicLookupPage.js';

export function publicLookupProxy({
  env = process.env,
  fetchImpl = fetch,
  cacheDir = join(process.cwd(), '.cache', 'kr'),
  now = Date.now,
} = {}) {
  const setting = (name) => String(env[name] || '').trim();
  const allow = makeCostRateLimiter(env.KR_LOOKUP_PER_MIN, 20);
  const catalog = createBreachCatalog({ fetchImpl, now });
  let corps = null;
  const corpDirectory = () =>
    (corps ??= createCorpDirectory({
      key: setting('DART_API_KEY'),
      cacheFile: join(cacheDir, 'dart-corpcode.json'),
      fetchImpl,
      now,
    }));
  const lastYear = () => new Date(now()).getFullYear() - 1;

  const routes = {
    'POST breaches': async (_q, req) => {
      const body = JSON.parse((await readRequestBody(req, 4096)) || '{}');
      return checkBreaches(body.email, { fetchImpl, catalog });
    },
    'GET pwned': async (_q, _r, arg) => ({
      prefix: arg,
      matches: await pwnedRange(arg, { fetchImpl }),
    }),
    'GET username': async (q) => ({
      results: await checkUsername(q.get('u'), { fetchImpl }),
    }),
    'GET assembly': (q) =>
      searchAssembly(
        {
          name: q.get('name'),
          party: q.get('party'),
          district: q.get('district'),
        },
        { key: setting('ASSEMBLY_API_KEY'), fetchImpl },
      ),
    'GET corps': async (q) => ({
      source: 'Open DART 고유번호',
      corps: await corpDirectory().search(q.get('name')),
    }),
    'GET officers': (q) =>
      corpOfficers(q.get('corp'), q.get('year') || lastYear(), {
        key: setting('DART_API_KEY'),
        fetchImpl,
      }),
  };

  function send(res, status, body, type = 'application/json; charset=utf-8') {
    res.writeHead(status, {
      'Content-Type': type,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
  }

  async function handle(req, res, next) {
    const url = new URL(String(req.url || '/'), 'http://local');
    const page =
      url.pathname === '/kr/lookup' || url.pathname === '/kr/lookup/';
    const m = /^\/api\/kr\/lookup\/([a-z]+)(?:\/([0-9A-Fa-f]{5}))?\/?$/.exec(
      url.pathname,
    );
    if (!page && !m) return next();
    if (!isLoopbackPeer(clientKey(req)))
      return send(res, 403, { error: '이 기능은 이 컴퓨터에서만 씁니다' });
    if (page) return send(res, 200, LOOKUP_PAGE, 'text/html; charset=utf-8');
    const route = routes[`${req.method} ${m[1]}`];
    if (!route) return send(res, 404, { error: 'Not Found' });
    if (allow && !allow(clientKey(req)))
      return send(res, 429, { error: '잠시 후 다시 시도하세요' });
    try {
      send(res, 200, {
        status: 'ok',
        ...(await route(url.searchParams, req, m[2])),
      });
    } catch (error) {
      if (error instanceof LookupInputError || error instanceof SyntaxError)
        return send(res, 400, { status: 'bad_input', error: error.message });
      if (error instanceof NoKeyError)
        return send(res, 200, { status: 'no_key', setting: error.message });
      send(res, 502, {
        status: 'upstream_error',
        error: String(error.message),
      });
    }
  }

  const gated = sameSiteGated(handle);
  function install(server) {
    server.middlewares.use(gated);
  }
  return {
    name: 'kr-public-lookup',
    configureServer: install,
    configurePreviewServer: install,
    api: { handle: gated },
  };
}
