"""Regression checks for source selection, raw-dollar sums and audited snapshots."""
import importlib.util
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def module(name, path):
    spec = importlib.util.spec_from_file_location(name, ROOT / path)
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


trade = module('trade_collector', 'trade/fetch_data.py')
tourism = module('tourism_importer', 'korea-tourism/import_kto_workbook.py')


def item(code, exp, imp, balance=None):
    return f'<item><statCd>{code}</statCd><statCdCntnKor1>{code}</statCdCntnKor1><expDlr>{exp}</expDlr><impDlr>{imp}</impDlr><balPayments>{exp-imp if balance is None else balance}</balPayments></item>'


def xml(rows, count=None):
    return f'<response><resultCode>00</resultCode><totalCount>{len(rows) if count is None else count}</totalCount><items>{"".join(rows)}</items></response>'


class Sources(unittest.TestCase):
    def test_sum_raw_dollars_before_rounding_and_top40(self):
        total, countries = trade.parse_month(xml([item(f'C{i}', 600000, 0) for i in range(41)]))
        self.assertEqual(total, {'exp': 25, 'imp': 0, 'bal': 25})
        self.assertEqual(len(countries), 40)
        self.assertEqual(sum(row['exp'] for row in countries), 40)

    def test_explicit_zero_and_declared_total(self):
        total, countries = trade.parse_month(xml([item('총계', 10000000, 10000000, 0), item('CN', 1000000, 1000000, 0)]))
        self.assertEqual(total['bal'], 0)
        self.assertEqual(total['exp'], 10)
        self.assertEqual(countries[0]['bal'], 0)

    def test_bad_rows_are_rejected(self):
        for rows, count in [([item('CN', 100, 10, 0)], None), ([item('CN', -10, 0)], None), ([item('CN', 100, 10)] * 2, None), ([item('CN', 100, 10)], 501)]:
            with self.subTest(rows=rows, count=count), self.assertRaises(ValueError):
                trade.parse_month(xml(rows, count))

    def test_latest_monthly_release_excludes_calendar(self):
        html = '<a href="/site/portal/ex/bbs/View.do?bcIdx=1">2026년 7월 한국관광통계 공표</a><a href="/site/portal/ex/bbs/View.do?bcIdx=2">2026년 8월 한국관광통계 공표</a><a href="/site/portal/ex/bbs/View.do?bcIdx=3">2026년 10월 공표 일정</a>'
        self.assertEqual(tourism.latest_announcement(html), ('2026-08', '/site/portal/ex/bbs/View.do?bcIdx=2'))

    def test_only_full_country_workbook_is_selected(self):
        html = '<a onclick="funDownload(\'1\', \'2\', \'aaa.xlsx\')">월보_202608.xlsx</a><a onclick="funDownload(\'1\', \'2\', \'bbb.xlsx\')">전체국가통계_202608.xlsx</a>'
        self.assertTrue(tourism.announcement_workbook(html).endswith('streFileNm=bbb.xlsx'))

    def test_published_values_and_audit_scope(self):
        t = json.loads((ROOT / 'trade/data.json').read_text(encoding='utf-8'))
        latest = t['series'][-1]
        self.assertEqual(latest['ym'], t['latestYm'])
        self.assertGreaterEqual(t['latestYm'], '2026-09')
        self.assertLessEqual(t['countryLatestYm'], t['latestYm'])
        self.assertTrue(t['countries'][t['countryLatestYm']])
        self.assertLessEqual(abs(latest['exp']-latest['imp']-latest['bal']), 1)
        tour = json.loads((ROOT / 'korea-tourism/data.json').read_text(encoding='utf-8'))
        self.assertEqual(next(x for x in tour['series'] if x['ym']=='2026-09'), {'ym':'2026-09', 'china':656944, 'taiwan':208113, 'vietnam':51291})
        self.assertGreaterEqual(tour['sourcePublishedAt'], '2026-10-28')
        if tour.get('nextPublication'):
            self.assertGreater(tour['nextPublication']['scheduledAt'], tour['sourcePublishedAt'])


class AuditMode(unittest.TestCase):
    def response(self, year="2026.11", count=3):
        rows=[item("총계",3000000,1000000),item("CN",2000000,1000000),item("US",1000000,0)]
        rows=[r.replace("</item>","<year>"+year+"</year></item>") for r in rows]
        return xml(rows,count)

    def run_audit(self, raw, key="CANARY-DO-NOT-STORE"):
        import tempfile
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);data=root/"dataset";data.mkdir();(data/"data.json").write_text("{}",encoding="utf-8");(data/"fallback-data.js").write_text("original",encoding="utf-8")
            with patch.object(trade,"DATA_PATH",data/"data.json"), patch.object(trade,"fetch_month_response",return_value=raw) as fetch, patch.object(trade,"write_data") as write:
                info=trade.audit_month(key,"2026-11",root/"audit")
                fetch.assert_called_once_with(key,"202611");write.assert_not_called()
                self.assertEqual((data/"fallback-data.js").read_text(),"original")
                self.assertNotIn(key,(root/"audit"/"audit.json").read_text())
                self.assertNotIn(key,(root/"audit"/"national-202611.xml").read_text())
                return info

    def test_one_request_and_zero_published_file_writes(self):
        info=self.run_audit(self.response())
        self.assertEqual((info["sourceRows"],info["countryRows"],info["requests"]),(3,2,1))
        self.assertTrue(info["repositoryFilesUnchanged"])
        self.assertEqual(info["totals"],{"exp":3,"imp":1,"bal":2})

    def test_nonpaged_response_does_not_invent_a_zero_count(self):
        info=self.run_audit(self.response().replace("<totalCount>3</totalCount>",""))
        self.assertIsNone(info["declaredCount"])
        self.assertFalse(info["countProvided"])
        self.assertTrue(info["scopeValidated"])

    def test_wrong_month_fails(self):
        with self.assertRaises(ValueError):self.run_audit(self.response("2026.10"))

    def test_pagination_mismatch_fails(self):
        with self.assertRaises(ValueError):self.run_audit(self.response(count=4))

    def test_credential_echo_is_never_saved(self):
        with self.assertRaises(ValueError):self.run_audit(self.response().replace("</response>","CANARY-DO-NOT-STORE</response>"))


if __name__ == '__main__':
    unittest.main()
