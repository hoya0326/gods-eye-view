#!/usr/bin/env python3
"""허니팟 집계 API: 최근 N시간 공격을 국가·도시별로 센다. IP 원본은 내보내지 않는다.

VM 안에서 127.0.0.1에만 열고, 로컬 개발 서버는 SSH 터널로 가져온다 (README).

    GET /v1/attacks?hours=24
    Authorization: Bearer $HONEYPOT_API_TOKEN

환경 변수: HONEYPOT_DB, HONEYPOT_API_TOKEN(32자 이상), HONEYPOT_API_PORT,
HONEYPOT_LAT, HONEYPOT_LON, HONEYPOT_LABEL.
"""

import hmac
import json
import os
import sqlite3
import sys
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

MAX_HOURS = 168
MAX_ORIGINS = 500


def iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).isoformat().replace('+00:00', 'Z')


def aggregate(db_path, hours, honeypot, now=None):
    """국가·도시별 집계. 응답에 IP는 없고, 서로 다른 IP 수(uniqueSources)만 있다."""
    now = int(now or time.time())
    since = now - hours * 3600
    db = sqlite3.connect(f'file:{db_path}?mode=ro', uri=True)
    try:
        rows = db.execute(
            """
            SELECT country, country_code, city, ROUND(lat, 2), ROUND(lon, 2),
                   SUM(kind = 'connect'), SUM(kind = 'login_failed'),
                   SUM(kind = 'login_success'), SUM(kind = 'command'),
                   SUM(kind = 'download'), COUNT(*), COUNT(DISTINCT ip), MAX(ts)
            FROM events
            WHERE ts >= ? AND lat IS NOT NULL AND lon IS NOT NULL
            GROUP BY country_code, city, ROUND(lat, 2), ROUND(lon, 2)
            ORDER BY COUNT(*) DESC
            LIMIT ?
            """,
            (since, MAX_ORIGINS),
        ).fetchall()
        total, sources, unlocated = db.execute(
            'SELECT COUNT(*), COUNT(DISTINCT ip), COALESCE(SUM(lat IS NULL), 0) '
            'FROM events WHERE ts >= ?',
            (since,),
        ).fetchone()
    finally:
        db.close()
    origins = [
        {
            'country': r[0], 'countryCode': r[1], 'city': r[2],
            'lat': r[3], 'lon': r[4],
            'connects': r[5], 'loginFailures': r[6], 'loginSuccesses': r[7],
            'commands': r[8], 'downloads': r[9], 'total': r[10],
            'uniqueSources': r[11], 'lastSeen': iso(r[12]),
        }
        for r in rows
    ]
    return {
        'generatedAt': iso(now),
        'windowHours': hours,
        'honeypot': honeypot,
        'totals': {'events': total, 'uniqueSources': sources, 'unlocated': unlocated},
        'origins': origins,
    }


def make_handler(db_path, token, honeypot):
    expected = f'Bearer {token}'.encode()

    class Handler(BaseHTTPRequestHandler):
        server_version = 'gev-honeypot'
        sys_version = ''

        def send_json(self, status, body):
            data = json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            given = self.headers.get('Authorization', '').encode()
            if not hmac.compare_digest(given, expected):
                return self.send_json(401, {'error': 'unauthorized'})
            url = urlparse(self.path)
            if url.path != '/v1/attacks':
                return self.send_json(404, {'error': 'not_found'})
            try:
                hours = int(parse_qs(url.query).get('hours', ['24'])[0])
            except ValueError:
                return self.send_json(400, {'error': 'bad_hours'})
            if not 1 <= hours <= MAX_HOURS:
                return self.send_json(400, {'error': 'bad_hours'})
            try:
                body = aggregate(db_path, hours, honeypot)
            except sqlite3.Error:
                return self.send_json(503, {'error': 'db_unavailable'})
            self.send_json(200, body)

        def log_message(self, fmt, *args):
            # 요청 줄만 남긴다. 토큰이 든 헤더는 기록하지 않는다.
            sys.stderr.write(f'[api] {self.command} {self.path.split("?")[0]} {args[1] if len(args) > 1 else ""}\n')

    return Handler


def main():
    token = os.environ.get('HONEYPOT_API_TOKEN', '')
    if len(token) < 32:
        sys.exit('HONEYPOT_API_TOKEN must be at least 32 characters (README: openssl rand -hex 32)')
    honeypot = {
        'lat': float(os.environ.get('HONEYPOT_LAT', '37.57')),
        'lon': float(os.environ.get('HONEYPOT_LON', '126.98')),
        'label': os.environ.get('HONEYPOT_LABEL', 'honeypot'),
    }
    db_path = os.environ.get('HONEYPOT_DB', '/var/lib/gev-honeypot/attacks.sqlite')
    port = int(os.environ.get('HONEYPOT_API_PORT', '8022'))
    # 127.0.0.1 고정: 인터넷에 열지 않고 SSH 터널로만 닿게 한다.
    server = ThreadingHTTPServer(('127.0.0.1', port), make_handler(db_path, token, honeypot))
    print(f'[api] listening on 127.0.0.1:{port}', file=sys.stderr)
    server.serve_forever()


if __name__ == '__main__':
    main()
