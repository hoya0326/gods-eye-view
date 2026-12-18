/** The /kr/lookup page: plain HTML, results written with textContent only. */
export const LOOKUP_PAGE = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>공개 정보 조회</title>
<style>
  body{font:15px/1.5 system-ui,sans-serif;background:#0b0f14;color:#dde3ea;margin:0;padding:24px;max-width:860px}
  h1{font-size:20px} h2{font-size:16px;margin:28px 0 4px}
  p.note{color:#8a96a3;font-size:13px;margin:0 0 8px}
  form{display:flex;gap:6px;flex-wrap:wrap}
  input{background:#121a23;color:inherit;border:1px solid #2a3846;border-radius:6px;padding:6px 8px}
  button{background:#1f6feb;color:#fff;border:0;border-radius:6px;padding:6px 12px;cursor:pointer}
  .cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:8px;margin-top:8px}
  .card{background:#121a23;border:1px solid #2a3846;border-radius:8px;padding:10px}
  .card b{display:block} .card small{color:#8a96a3;display:block}
  .ok{border-color:#2e7d32} .bad{border-color:#c62828} .unk{border-color:#8a6d00}
  .src{color:#8a96a3;font-size:12px;margin-top:6px}
  a{color:#58a6ff}
</style></head><body>
<h1>공개 정보 조회</h1>
<p class="note">이 컴퓨터에서만 열립니다. 조회 결과는 저장하지 않습니다. 얼굴 검색이나 일반인 실명 검색은 하지 않습니다.</p>

<h2>① 본인 디지털 발자국 점검</h2>
<p class="note">본인 계정만 점검하세요. 다른 사람의 정보를 조회하면 개인정보보호법 위반이 될 수 있습니다.</p>
<form id="f-email"><input name="email" type="email" placeholder="내 이메일" required size="28"><button>유출 확인</button></form>
<div id="r-email"></div>
<form id="f-pass"><input name="pw" type="password" placeholder="내 비밀번호 (이 브라우저 밖으로 안 나감)" required size="36" autocomplete="off"><button>비밀번호 유출 확인</button></form>
<div id="r-pass"></div>
<form id="f-user"><input name="u" placeholder="내 아이디" required pattern="[A-Za-z0-9][A-Za-z0-9._\\-]{0,38}"><button>사용처 확인</button></form>
<div id="r-user"></div>

<h2>② 공인·조직 공개 정보</h2>
<p class="note">공식 API가 공개한 직무 정보만 보여 줍니다. 생년월일·연락처·경력은 표시하지 않습니다.</p>
<form id="f-asm"><input name="name" placeholder="국회의원 이름"><input name="party" placeholder="정당"><input name="district" placeholder="선거구"><button>국회의원 조회</button></form>
<div id="r-asm"></div>
<form id="f-corp"><input name="name" placeholder="회사 이름" required><button>회사 찾기 (DART)</button></form>
<div id="r-corp"></div>
<div id="r-off"></div>

<script type="module">
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = String(text); return n; };
const safeHref = (u) => /^https:\\/\\//.test(u || '') ? u : null;
function card(title, lines, cls = '', href) {
  const c = el('div', 'card ' + cls);
  const t = el('b', '', title); c.append(t);
  for (const l of lines) if (l) c.append(el('small', '', l));
  if (safeHref(href)) { const a = el('a', '', '바로가기'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; c.append(a); }
  return c;
}
function show(box, body, cards, source) {
  box.replaceChildren();
  if (body.status === 'no_key') return box.append(el('p', 'note', '.env에 ' + body.setting + ' 를 넣어야 합니다 (무료 발급).'));
  if (body.status !== 'ok') return box.append(el('p', 'note', '오류: ' + (body.error || body.status)));
  const grid = el('div', 'cards'); grid.append(...cards); box.append(grid);
  if (source) box.append(el('div', 'src', '출처: ' + source));
}
async function api(path, init) { const r = await fetch('/api/kr/lookup/' + path, init); return r.json(); }

$('f-email').onsubmit = async (e) => {
  e.preventDefault();
  const body = await api('breaches', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: e.target.email.value }) });
  const cards = body.found ? body.breaches.map((b) => card(b.name, [b.domain, b.breachedDate && '유출 시점 ' + b.breachedDate.slice(0, 10), b.exposedData?.length && '유출 항목: ' + b.exposedData.join(', ')], 'bad'))
    : [card('알려진 유출 사고에 없음', [], 'ok')];
  show($('r-email'), body, cards, 'XposedOrNot');
};
$('f-pass').onsubmit = async (e) => {
  e.preventDefault();
  const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(e.target.pw.value));
  e.target.pw.value = '';
  const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const body = await api('pwned/' + hex.slice(0, 5));
  const hit = body.matches?.find((m) => m.suffix === hex.slice(5));
  show($('r-pass'), body, [hit ? card('유출된 비밀번호입니다', [hit.count.toLocaleString() + '번 발견됨. 바꾸세요.'], 'bad') : card('알려진 유출 목록에 없음', [], 'ok')], 'Have I Been Pwned Pwned Passwords (앞 5자리만 전송)');
};
$('f-user').onsubmit = async (e) => {
  e.preventDefault();
  const body = await api('username?u=' + encodeURIComponent(e.target.u.value));
  const label = (f) => f === true ? '있음' : f === false ? '없음' : '확인 못 함';
  show($('r-user'), body, (body.results || []).map((r) => card(r.site, [label(r.found)], r.found === true ? 'bad' : r.found === false ? 'ok' : 'unk', r.found ? r.url : null)), '각 사이트 공개 API');
};
$('f-asm').onsubmit = async (e) => {
  e.preventDefault();
  const q = new URLSearchParams(new FormData(e.target));
  const body = await api('assembly?' + q);
  show($('r-asm'), body, (body.members || []).map((m) => card(m.name, [m.party, m.district, m.committees, m.reelection], '', m.homepage)), body.source);
};
$('f-corp').onsubmit = async (e) => {
  e.preventDefault();
  const body = await api('corps?name=' + encodeURIComponent(e.target.name.value));
  const cards = (body.corps || []).map((c) => {
    const k = card(c.name, [c.stock ? '상장 ' + c.stock : '비상장', '고유번호 ' + c.code]);
    const b = el('button', '', '임원 현황'); b.type = 'button';
    b.onclick = async () => {
      const o = await api('officers?corp=' + c.code);
      show($('r-off'), o, (o.officers || []).map((x) => card(x.name, [x.position, x.duty, x.registered, x.fullTime, x.tenure && '재직 ' + x.tenure])), o.source);
    };
    k.append(b); return k;
  });
  show($('r-corp'), body, cards, body.source);
};
</script></body></html>`;
