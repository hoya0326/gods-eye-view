#!/usr/bin/env python3
"""Cowrie JSON 로그를 읽어 GeoIP 위치를 붙이고 SQLite에 쌓는다.

허니팟 VM 안에서만 돈다. 공격자 IP 원본은 이 DB에만 남고 api.py는 국가·도시
집계만 내보낸다 (계획서 7.4, 3.4-7). 원시 행은 RAW_RETENTION_DAYS가 지나면 지운다.

    python3 collector.py --once            # systemd 타이머로 1분마다
    python3 collector.py --interval 60     # 직접 반복

환경 변수: COWRIE_LOG, HONEYPOT_DB, GEOIP_DB, RAW_RETENTION_DAYS (README 참고).
"""

import argparse
import json
import os
import sqlite3
import sys
import time
from datetime import datetime, timezone

# Cowrie eventid → 집계 종류. 나머지 이벤트(키 교환, 터미널 크기 등)는 버린다.
EVENT_KINDS = {
    'cowrie.session.connect': 'connect',
    'cowrie.login.failed': 'login_failed',
    'cowrie.login.success': 'login_success',
    'cowrie.command.input': 'command',
    'cowrie.command.failed': 'command',
    # 공격자가 내려받은 파일은 Cowrie가 격리 폴더에 두고 shasum만 기록한다.
    # 여기서는 건수만 센다. 파일은 절대 실행하지 않는다.
    'cowrie.session.file_download': 'download',
    'cowrie.session.file_upload': 'download',
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS events (
  ts INTEGER NOT NULL,
  ip TEXT NOT NULL,
  kind TEXT NOT NULL,
  country TEXT,
  country_code TEXT,
  city TEXT,
  lat REAL,
  lon REAL
);
CREATE INDEX IF NOT EXISTS events_ts ON events (ts);
CREATE TABLE IF NOT EXISTS state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"""


def open_db(path):
    db = sqlite3.connect(path)
    db.executescript(SCHEMA)
    return db


def parse_timestamp(value):
    """Cowrie의 ISO 시각(…Z)을 epoch 초로. 읽을 수 없으면 None."""
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return int(parsed.timestamp())


def maxmind_lookup(db_path):
    """GeoLite2-City.mmdb로 ip → 위치 함수를 만든다. 파일이 없으면 늘 None."""
    if not db_path or not os.path.exists(db_path):
        print(f'[collector] GeoIP DB 없음: {db_path!r} (위치 없이 기록)', file=sys.stderr)
        return lambda ip: None
    import geoip2.database  # 허니팟 VM에서만 필요: pip install geoip2
    import geoip2.errors

    reader = geoip2.database.Reader(db_path)

    def lookup(ip):
        try:
            r = reader.city(ip)
        except (geoip2.errors.AddressNotFoundError, ValueError):
            return None
        if r.location.latitude is None or r.location.longitude is None:
            return None
        return {
            'country': r.country.names.get('en') or r.country.name,
            'country_code': r.country.iso_code,
            'city': r.city.names.get('en') or r.city.name,
            'lat': r.location.latitude,
            'lon': r.location.longitude,
        }

    return lookup


def read_new_lines(db, log_path):
    """지난번 위치 이후의 줄만 읽는다. 로그가 교체(로테이션)되면 처음부터."""
    try:
        st = os.stat(log_path)
    except FileNotFoundError:
        return []
    row = dict(db.execute("SELECT key, value FROM state WHERE key IN ('inode','offset')"))
    offset = int(row.get('offset', 0))
    if row.get('inode') != str(st.st_ino) or st.st_size < offset:
        offset = 0
    with open(log_path, 'rb') as f:
        f.seek(offset)
        data = f.read()
    # 쓰는 중인 마지막 줄(개행 없음)은 다음 번에 읽는다.
    end = data.rfind(b'\n') + 1
    db.executemany(
        'INSERT OR REPLACE INTO state (key, value) VALUES (?, ?)',
        [('inode', str(st.st_ino)), ('offset', str(offset + end))],
    )
    return data[:end].decode('utf-8', errors='replace').splitlines()


def ingest(db, lines, lookup):
    """로그 줄들을 events 행으로. 넣은 행 수를 돌려준다."""
    cache = {}
    rows = []
    for line in lines:
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(event, dict):
            continue
        kind = EVENT_KINDS.get(event.get('eventid'))
        ip = event.get('src_ip')
        ts = parse_timestamp(event.get('timestamp'))
        if not kind or not isinstance(ip, str) or ts is None:
            continue
        if ip not in cache:
            cache[ip] = lookup(ip)
        geo = cache[ip] or {}
        rows.append((
            ts, ip, kind,
            geo.get('country'), geo.get('country_code'), geo.get('city'),
            geo.get('lat'), geo.get('lon'),
        ))
    db.executemany('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?)', rows)
    return len(rows)


def prune(db, retention_days, now=None):
    cutoff = int((now or time.time()) - retention_days * 86400)
    return db.execute('DELETE FROM events WHERE ts < ?', (cutoff,)).rowcount


def run_once(log_path, db_path, lookup, retention_days, now=None):
    db = open_db(db_path)
    try:
        with db:  # 읽은 위치와 행을 한 트랜잭션으로: 중간에 죽어도 중복·누락이 없다
            added = ingest(db, read_new_lines(db, log_path), lookup)
            removed = prune(db, retention_days, now)
    finally:
        db.close()
    print(f'[collector] +{added} events, -{removed} expired', file=sys.stderr)
    return added


def main(argv=None):
    parser = argparse.ArgumentParser(description='Cowrie 로그 → GeoIP → SQLite')
    parser.add_argument('--once', action='store_true', help='한 번만 읽고 끝낸다')
    parser.add_argument('--interval', type=int, default=60, help='반복 주기(초)')
    args = parser.parse_args(argv)
    log_path = os.environ.get('COWRIE_LOG', '/home/cowrie/cowrie/var/log/cowrie/cowrie.json')
    db_path = os.environ.get('HONEYPOT_DB', '/var/lib/gev-honeypot/attacks.sqlite')
    retention = int(os.environ.get('RAW_RETENTION_DAYS', '30'))
    lookup = maxmind_lookup(os.environ.get('GEOIP_DB', '/var/lib/gev-honeypot/GeoLite2-City.mmdb'))
    while True:
        run_once(log_path, db_path, lookup, retention)
        if args.once:
            return
        time.sleep(max(10, args.interval))


if __name__ == '__main__':
    main()
