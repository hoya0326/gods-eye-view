"""report.py 테스트 (표준 라이브러리만): python3 -m unittest discover -s honeypot/tests"""

import os
import shutil
import sys
import tempfile
import unittest
from datetime import datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..'))
import collector  # noqa: E402
import report  # noqa: E402


def utc(*args):
    return int(datetime(*args, tzinfo=timezone.utc).timestamp())


# 2026-W51 = 12/14(월) 00:00 KST = 12/13 15:00 UTC 부터 7일
ROWS = [
    (utc(2026, 12, 13, 14, 59, 59), '203.0.113.10', 'connect', 'China', 'CN'),  # 일요일 23:59 KST → 지난주
    (utc(2026, 12, 13, 15, 0), '203.0.113.10', 'connect', 'China', 'CN'),        # 월요일 00:00 KST
    (utc(2026, 12, 13, 15, 1), '203.0.113.10', 'login_failed', 'China', 'CN'),
    (utc(2026, 12, 15, 3, 0), '203.0.113.11', 'login_success', 'China', 'CN'),
    (utc(2026, 12, 16, 3, 0), '198.51.100.7', 'command', 'Brazil', 'BR'),
    (utc(2026, 12, 20, 14, 59), '192.0.2.99', 'download', None, None),            # 일요일 23:59 KST
    (utc(2026, 12, 20, 15, 0), '192.0.2.99', 'connect', None, None),              # 다음 주
]


class ReportTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.db = os.path.join(self.dir, 'attacks.sqlite')
        db = collector.open_db(self.db)
        with db:
            db.executemany('INSERT INTO events (ts, ip, kind, country, country_code) VALUES (?, ?, ?, ?, ?)', ROWS)
        db.close()

    def tearDown(self):
        shutil.rmtree(self.dir)

    def test_last_week_is_previous_iso_week_in_kst(self):
        # 12/20 일요일 23:00 KST는 아직 W51 → 지난주는 W50. 한 시간 뒤(월요일)면 W51.
        self.assertEqual(report.last_week(utc(2026, 12, 20, 14, 0)), '2026-W50')
        self.assertEqual(report.last_week(utc(2026, 12, 20, 15, 0)), '2026-W51')
        self.assertEqual(report.last_week(utc(2026, 1, 5, 15, 0)), '2026-W01')

    def test_summary_cuts_week_at_kst_midnight(self):
        s = report.summarize(self.db, '2026-W51')
        self.assertEqual(s['this'], {'total': 5, 'sources': 4, 'connect': 1, 'login_failed': 1,
                                     'login_success': 1, 'command': 1, 'download': 1})
        self.assertEqual(s['daily'], [2, 1, 1, 0, 0, 0, 1])
        self.assertEqual([(c['code'], c['count'], c['sources']) for c in s['countries']],
                         [('CN', 3, 2), ('BR', 1, 1), (None, 1, 1)])
        # 원시 행이 지난주 월요일보다 늦게 시작하므로 비교하지 않는다
        self.assertIsNone(s['prev'])

    def test_html_has_numbers_but_no_ips(self):
        out = os.path.join(self.dir, 'r', 'w.html')
        os.environ['HONEYPOT_DB'] = self.db
        try:
            report.main(['--week', '2026-W51', '--out', out], now=utc(2026, 12, 21, 0, 0))
        finally:
            del os.environ['HONEYPOT_DB']
        with open(out, encoding='utf-8') as f:
            page = f.read()
        self.assertIn('허니팟 주간 보고서 · 2026-W51', page)
        self.assertIn('2026.12.14 (월) – 12.20 (일)', page)
        self.assertIn('China (CN)', page)
        self.assertIn('60.0%', page)
        self.assertIn('위치 모름', page)
        self.assertIn('GeoLite2', page)
        for ip in {r[1] for r in ROWS}:
            self.assertNotIn(ip, page)

    def test_bad_week_is_rejected(self):
        with self.assertRaises(SystemExit):
            report.main(['--week', '2026-51'])


if __name__ == '__main__':
    unittest.main()
