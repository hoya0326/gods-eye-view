"""collector.py + api.py 테스트 (표준 라이브러리만): python3 -m unittest discover honeypot/tests"""

import json
import os
import shutil
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timezone
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import api  # noqa: E402
import collector  # noqa: E402

FIXTURE = os.path.join(os.path.dirname(__file__), 'fixtures', 'cowrie-sample.json')
NOW = datetime(2026, 12, 18, 12, 0, tzinfo=timezone.utc).timestamp()
# 문서용 예약 IP(RFC 5737)에 가짜 위치를 붙인다.
GEO = {
    '203.0.113.10': {'country': 'China', 'country_code': 'CN', 'city': 'Beijing', 'lat': 39.9042, 'lon': 116.4074},
    '203.0.113.11': {'country': 'China', 'country_code': 'CN', 'city': 'Beijing', 'lat': 39.9042, 'lon': 116.4074},
    '198.51.100.7': {'country': 'Brazil', 'country_code': 'BR', 'city': 'São Paulo', 'lat': -23.5505, 'lon': -46.6333},
}
HONEYPOT = {'lat': 37.57, 'lon': 126.98, 'label': 'test'}
TOKEN = 'x' * 40


class CollectorApiTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.log = os.path.join(self.dir, 'cowrie.json')
        self.db = os.path.join(self.dir, 'attacks.sqlite')
        shutil.copy(FIXTURE, self.log)

    def tearDown(self):
        shutil.rmtree(self.dir)

    def collect(self, retention=30):
        return collector.run_once(self.log, self.db, GEO.get, retention, now=NOW)

    def test_ingests_known_events_once(self):
        # 13줄 중 client.version과 깨진 줄은 버림 → 11행
        self.assertEqual(self.collect(), 11)
        self.assertEqual(self.collect(), 0)  # 읽은 위치를 기억한다

    def test_partial_line_waits_and_rotation_restarts(self):
        self.collect()
        line = json.dumps({'eventid': 'cowrie.session.connect', 'src_ip': '198.51.100.7',
                           'timestamp': '2026-12-18T11:59:00Z'})
        with open(self.log, 'a') as f:
            f.write(line)  # 아직 개행 없음
        self.assertEqual(self.collect(), 0)
        with open(self.log, 'a') as f:
            f.write('\n')
        self.assertEqual(self.collect(), 1)
        rotated = os.path.join(self.dir, 'new.json')
        with open(rotated, 'w') as f:
            f.write(line + '\n')
        os.replace(rotated, self.log)  # 로테이션: 새 inode, 더 작은 파일
        self.assertEqual(self.collect(), 1)

    def test_prune_drops_old_raw_rows(self):
        self.collect(retention=7)
        body = api.aggregate(self.db, api.MAX_HOURS, HONEYPOT, now=NOW)
        self.assertEqual(body['totals']['events'], 10)

    def test_aggregate_groups_by_city_without_ips(self):
        self.collect()
        body = api.aggregate(self.db, 24, HONEYPOT, now=NOW)
        self.assertEqual(body['totals'], {'events': 10, 'uniqueSources': 4, 'unlocated': 1})
        beijing, sao_paulo = body['origins']
        self.assertEqual(
            {k: beijing[k] for k in ('countryCode', 'city', 'lat', 'lon', 'connects', 'loginFailures',
                                     'loginSuccesses', 'commands', 'downloads', 'total', 'uniqueSources')},
            {'countryCode': 'CN', 'city': 'Beijing', 'lat': 39.9, 'lon': 116.41, 'connects': 2,
             'loginFailures': 2, 'loginSuccesses': 1, 'commands': 1, 'downloads': 1, 'total': 7,
             'uniqueSources': 2},
        )
        self.assertEqual(beijing['lastSeen'], '2026-12-18T10:05:03Z')
        self.assertEqual(sao_paulo['total'], 2)
        text = json.dumps(body)
        for ip in list(GEO) + ['192.0.2.99', '198.51.100.200']:
            self.assertNotIn(ip, text)

    def test_http_requires_token(self):
        self.collect()
        server = ThreadingHTTPServer(('127.0.0.1', 0), api.make_handler(self.db, TOKEN, HONEYPOT))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f'http://127.0.0.1:{server.server_port}'

        def get(path, token=None):
            req = urllib.request.Request(base + path)
            if token:
                req.add_header('Authorization', f'Bearer {token}')
            try:
                with urllib.request.urlopen(req) as res:
                    return res.status, json.load(res)
            except urllib.error.HTTPError as err:
                return err.code, json.load(err)

        try:
            self.assertEqual(get('/v1/attacks')[0], 401)
            self.assertEqual(get('/v1/attacks', 'wrong')[0], 401)
            self.assertEqual(get('/v1/attacks?hours=0', TOKEN)[0], 400)
            self.assertEqual(get('/v1/attacks?hours=abc', TOKEN)[0], 400)
            self.assertEqual(get('/nope', TOKEN)[0], 404)
            status, body = get('/v1/attacks?hours=168', TOKEN)
            self.assertEqual(status, 200)
            self.assertEqual(body['honeypot'], HONEYPOT)
            self.assertTrue(body['origins'])
        finally:
            server.shutdown()
            server.server_close()


if __name__ == '__main__':
    unittest.main()
