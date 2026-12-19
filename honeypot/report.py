#!/usr/bin/env python3
"""허니팟 주간 보고서: 지난 한 주(월~일, 한국 시간)를 HTML 한 장으로 정리한다.

collector.py가 쌓은 SQLite를 읽기 전용으로 열어, 종류별 건수, 지난주 대비 증감,
날짜별 막대그래프, 공격이 많이 온 나라 5곳을 담는다. IP 원본은 넣지 않는다.
외부 파일 없이 열리는 HTML이라 그대로 발표 자료에 넣거나 브라우저에서 PDF로 저장하면 된다.

    python3 report.py                  # 지난주 → $REPORT_DIR/2026-W51.html
    python3 report.py --week 2026-W51  # 특정 주 (원시 행 보관 기간 RAW_RETENTION_DAYS 안에서만)

환경 변수: HONEYPOT_DB, REPORT_DIR, HONEYPOT_LABEL (README 참고).
"""

import argparse
import html
import os
import sqlite3
import sys
import time
from datetime import date, datetime, timedelta, timezone

KST = timezone(timedelta(hours=9))  # 한국은 서머타임이 없다
DAY = 86400
WEEKDAYS = '월화수목금토일'
# (집계 종류, 보고서 이름). collector.EVENT_KINDS의 값과 같아야 한다.
KINDS = [
    ('connect', '접속 시도'),
    ('login_failed', '로그인 실패'),
    ('login_success', '로그인 성공'),
    ('command', '명령 입력'),
    ('download', '파일 내려받기'),
]
TOP_COUNTRIES = 5


def week_start(iso_week):
    """'2026-W51' → 그 주 월요일 00:00 KST의 epoch 초."""
    year, week = iso_week.split('-W')
    monday = date.fromisocalendar(int(year), int(week), 1)
    return int(datetime(monday.year, monday.month, monday.day, tzinfo=KST).timestamp())


def last_week(now):
    """now(epoch 초) 기준으로 이미 끝난 가장 최근 주의 'YYYY-Www'."""
    d = datetime.fromtimestamp(now, KST).date() - timedelta(days=7)
    y, w, _ = d.isocalendar()
    return f'{y}-W{w:02d}'


def summarize(db_path, iso_week):
    start = week_start(iso_week)
    end = start + 7 * DAY
    db = sqlite3.connect(f'file:{db_path}?mode=ro', uri=True)
    try:
        def counts(since, until):
            row = db.execute(
                'SELECT COUNT(*), COUNT(DISTINCT ip), '
                + ', '.join(f"COALESCE(SUM(kind = '{k}'), 0)" for k, _ in KINDS)
                + ' FROM events WHERE ts >= ? AND ts < ?',
                (since, until),
            ).fetchone()
            return {'total': row[0], 'sources': row[1], **{k: n for (k, _), n in zip(KINDS, row[2:])}}

        # start가 월요일 00:00 KST라서, 거기서부터 하루씩 자르면 한국 날짜가 된다.
        daily = dict(db.execute(
            'SELECT (ts - ?) / 86400, COUNT(*) FROM events WHERE ts >= ? AND ts < ? GROUP BY 1',
            (start, start, end),
        ).fetchall())
        countries = db.execute(
            """
            SELECT COALESCE(MAX(country), '위치 모름'), country_code, COUNT(*), COUNT(DISTINCT ip)
            FROM events WHERE ts >= ? AND ts < ?
            GROUP BY country_code ORDER BY COUNT(*) DESC LIMIT ?
            """,
            (start, end, TOP_COUNTRIES),
        ).fetchall()
        oldest = db.execute('SELECT MIN(ts) FROM events').fetchone()[0]
        this_week = counts(start, end)
        prev_week = counts(start - 7 * DAY, start)
    finally:
        db.close()
    return {
        'week': iso_week,
        'start': start,
        'this': this_week,
        # 원시 행이 지난주 시작보다 늦게부터 있으면 비교가 거짓이 된다.
        'prev': prev_week if oldest is not None and oldest <= start - 7 * DAY else None,
        'daily': [daily.get(i, 0) for i in range(7)],
        'countries': [
            {'name': r[0], 'code': r[1], 'count': r[2], 'sources': r[3]} for r in countries
        ],
    }


def change_text(now, before):
    if before is None:
        return '지난주 자료 없음'
    if before == 0:
        return '지난주 0건' if now == 0 else '지난주 0건에서 새로 발생'
    pct = round((now - before) / before * 100)
    return f'지난주 {before:,}건 대비 {"+" if pct > 0 else ""}{pct}%'


def bar_chart(daily, start):
    """7일 막대그래프 SVG. 막대 위에 건수를 적어 인쇄해도 읽힌다."""
    w, h, top, bottom, gap = 640, 220, 24, 36, 16
    bw = (w - gap * 8) / 7
    peak = max(daily) or 1
    parts = [f'<svg viewBox="0 0 {w} {h}" role="img" aria-label="날짜별 이벤트 건수">',
             f'<line x1="0" y1="{h - bottom}" x2="{w}" y2="{h - bottom}" class="axis"/>']
    for i, n in enumerate(daily):
        day = datetime.fromtimestamp(start + i * DAY, KST)
        label = f'{day.month}/{day.day} ({WEEKDAYS[i]})'
        x = gap + i * (bw + gap)
        bh = (h - top - bottom) * n / peak
        y = h - bottom - bh
        if n:
            r = min(4, bh)  # 위쪽 모서리만 둥글게, 바닥은 축에 붙인다
            parts.append(f'<path class="bar" d="M{x:.1f},{h - bottom} V{y + r:.1f} Q{x:.1f},{y:.1f} {x + r:.1f},{y:.1f} '
                         f'H{x + bw - r:.1f} Q{x + bw:.1f},{y:.1f} {x + bw:.1f},{y + r:.1f} V{h - bottom} Z">'
                         f'<title>{label}: {n:,}건</title></path>')
        parts.append(f'<text x="{x + bw / 2:.1f}" y="{y - 6:.1f}" class="value">{n:,}</text>')
        parts.append(f'<text x="{x + bw / 2:.1f}" y="{h - bottom + 20}" class="tick">{label}</text>')
    parts.append('</svg>')
    return ''.join(parts)


def render(s, label, generated_at):
    e = html.escape
    t = s['this']
    start = datetime.fromtimestamp(s['start'], KST)
    end = start + timedelta(days=6)
    period = f'{start:%Y.%m.%d} (월) – {end:%m.%d} (일), 한국 시간'
    prev = s['prev'] or {}
    tiles = [('전체 이벤트', t['total'], change_text(t['total'], prev.get('total'))),
             ('공격한 IP 수', t['sources'], change_text(t['sources'], prev.get('sources')))]
    tiles += [(name, t[k], change_text(t[k], prev.get(k))) for k, name in KINDS]
    tile_html = ''.join(
        f'<div class="tile"><div class="name">{e(n)}</div><div class="num">{v:,}</div>'
        f'<div class="delta">{e(d)}</div></div>' for n, v, d in tiles)
    rows = ''.join(
        f'<tr><td>{i}</td><td>{e(c["name"])}{" (" + e(c["code"]) + ")" if c["code"] else ""}</td>'
        f'<td class="r">{c["count"]:,}</td>'
        f'<td class="r">{c["count"] / t["total"] * 100:.1f}%</td>'
        f'<td class="r">{c["sources"]:,}</td></tr>'
        for i, c in enumerate(s['countries'], 1)) or '<tr><td colspan="5">이번 주 기록 없음</td></tr>'
    return f"""<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8">
<title>허니팟 주간 보고서 {e(s['week'])}</title>
<style>
@page {{ size: A4; margin: 14mm; }}
:root {{ --ink: #191919; --muted: #666; --line: #e3e3e3; --bar: #257de0; }}
* {{ box-sizing: border-box; }}
body {{ font-family: "Pretendard", "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans CJK KR", sans-serif;
       color: var(--ink); background: #fff; max-width: 760px; margin: 24px auto; padding: 0 16px; }}
h1 {{ font-size: 22px; margin: 0 0 4px; }}
h2 {{ font-size: 15px; margin: 24px 0 8px; }}
.sub {{ color: var(--muted); font-size: 13px; }}
.tiles {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 16px; }}
.tile {{ border: 1px solid var(--line); border-radius: 8px; padding: 10px; }}
.tile .name, .tile .delta {{ color: var(--muted); font-size: 12px; }}
.tile .num {{ font-size: 22px; font-weight: 700; margin: 2px 0; font-variant-numeric: tabular-nums; }}
svg {{ width: 100%; height: auto; }}
svg .axis {{ stroke: #c8c8c8; }}
svg .bar {{ fill: var(--bar); }}
svg text {{ text-anchor: middle; font-size: 12px; fill: var(--muted); }}
svg text.value {{ fill: var(--ink); font-weight: 600; }}
table {{ width: 100%; border-collapse: collapse; font-size: 13px; }}
th, td {{ padding: 6px 8px; border-bottom: 1px solid var(--line); text-align: left; }}
th {{ color: var(--muted); font-weight: 500; }}
.r {{ text-align: right; font-variant-numeric: tabular-nums; }}
footer {{ margin-top: 24px; color: var(--muted); font-size: 11px; line-height: 1.5; }}
</style></head><body>
<h1>허니팟 주간 보고서 · {e(s['week'])}</h1>
<div class="sub">{e(period)} · 허니팟 위치: {e(label)}</div>
<div class="tiles">{tile_html}</div>
<h2>날짜별 이벤트</h2>
{bar_chart(s['daily'], s['start'])}
<h2>공격이 많이 온 나라 {TOP_COUNTRIES}곳</h2>
<table><thead><tr><th>순위</th><th>나라</th><th class="r">이벤트</th><th class="r">비율</th><th class="r">IP 수</th></tr></thead>
<tbody>{rows}</tbody></table>
<footer>
만든 시각 {generated_at:%Y-%m-%d %H:%M} KST. 이벤트는 Cowrie SSH/Telnet 허니팟 기록이고, 나라는 공격 IP의 GeoIP 위치입니다
(VPN이나 해킹된 서버를 거치므로 실제 공격자의 나라와 다를 수 있습니다). 개인 식별을 막기 위해 IP 원본은 싣지 않았습니다.<br>
This product includes GeoLite2 data created by MaxMind, available from https://www.maxmind.com.
</footer>
</body></html>
"""


def main(argv=None, now=None):
    parser = argparse.ArgumentParser(description='허니팟 주간 보고서 (HTML 한 장)')
    parser.add_argument('--week', help='예: 2026-W51. 빼면 지난주')
    parser.add_argument('--out', help='출력 파일. 빼면 $REPORT_DIR/<주>.html')
    args = parser.parse_args(argv)
    now = now or time.time()
    week = args.week or last_week(now)
    try:
        week_start(week)
    except ValueError:
        parser.error(f'--week 형식이 틀렸습니다: {week!r} (예: 2026-W51)')
    db_path = os.environ.get('HONEYPOT_DB', '/var/lib/gev-honeypot/attacks.sqlite')
    out = args.out or os.path.join(os.environ.get('REPORT_DIR', '/var/lib/gev-honeypot/reports'), f'{week}.html')
    page = render(summarize(db_path, week), os.environ.get('HONEYPOT_LABEL', '허니팟'),
                  datetime.fromtimestamp(now, KST))
    os.makedirs(os.path.dirname(out) or '.', exist_ok=True)
    with open(out, 'w', encoding='utf-8') as f:
        f.write(page)
    print(f'[report] {out}', file=sys.stderr)
    return out


if __name__ == '__main__':
    main()
