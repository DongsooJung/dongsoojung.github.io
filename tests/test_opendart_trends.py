"""Offline unit tests for the OpenDART listed-company trend analyzer.

모의 응답만 사용한다. 실제 OpenDART API 나 비밀키는 쓰지 않는다.
"""
from __future__ import annotations

import csv
import json
import runpy
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
M = runpy.run_path(str(ROOT / "scripts" / "analyze-opendart-trends.py"), run_name="trend_tests")
YEARS = [2023, 2024, 2025]


def make_company(code, name, stock, market, rev, op):
    """rev/op: {year: value or None}"""
    return {
        "corp_code": code,
        "corp_name": name,
        "stock_code": stock,
        "market": market,
        "years": {
            str(year): {
                "fs_div": "CFS" if rev.get(year) is not None or op.get(year) is not None else None,
                "revenue": rev.get(year),
                "operating_profit": op.get(year),
            }
            for year in YEARS
        },
    }


def with_comparisons(companies):
    for company in companies:
        company["comparisons"] = M["company_comparisons"](company, YEARS)
    return companies


class AmountParsingTests(unittest.TestCase):
    def test_parse_amount_variants(self):
        parse = M["parse_amount"]
        self.assertEqual(parse("1,234,567"), 1234567)
        self.assertEqual(parse("-6,916,333,493"), -6916333493)
        self.assertEqual(parse("(12,000)"), -12000)
        self.assertEqual(parse(" 100 "), 100)
        self.assertIsNone(parse("-"))
        self.assertIsNone(parse(""))
        self.assertIsNone(parse(None))
        self.assertIsNone(parse("not a number"))

    def test_choose_row_prefers_exact_account_and_skips_non_operating(self):
        rows = [
            {"fs_div": "CFS", "sj_div": "IS", "account_nm": "영업외수익", "thstrm_amount": "900", "ord": "1"},
            {"fs_div": "CFS", "sj_div": "IS", "account_nm": "매출액", "thstrm_amount": "100", "ord": "2"},
            {"fs_div": "CFS", "sj_div": "IS", "account_nm": "영업이익", "thstrm_amount": "10", "ord": "3"},
            {"fs_div": "CFS", "sj_div": "BS", "account_nm": "매출액", "thstrm_amount": "999", "ord": "4"},
            {"fs_div": "OFS", "sj_div": "IS", "account_nm": "매출액", "thstrm_amount": "50", "ord": "5"},
        ]
        revenue = M["choose_row"](rows, "revenue", "CFS")
        operating = M["choose_row"](rows, "operating_profit", "CFS")
        self.assertEqual(M["metric_amount"](revenue), 100)
        self.assertEqual(M["metric_amount"](operating), 10)
        self.assertIsNone(M["choose_row"](rows, "operating_profit", "OFS"))

    def test_cumulative_amount_preferred_over_current(self):
        row = {"fs_div": "CFS", "sj_div": "IS", "account_nm": "매출액",
               "thstrm_amount": "10", "thstrm_add_amount": "100", "ord": "1"}
        self.assertEqual(M["metric_amount"](row), 100)

    def test_select_year_metrics_prefers_cfs_then_ofs(self):
        cfs_rows = [
            {"fs_div": "CFS", "sj_div": "CIS", "account_nm": "매출액", "thstrm_add_amount": "1,000", "ord": "1"},
            {"fs_div": "CFS", "sj_div": "CIS", "account_nm": "영업이익", "thstrm_add_amount": "-50", "ord": "2"},
            {"fs_div": "OFS", "sj_div": "IS", "account_nm": "매출액", "thstrm_add_amount": "700", "ord": "1"},
        ]
        selected = M["select_year_metrics"](cfs_rows)
        self.assertEqual(selected, {"fs_div": "CFS", "revenue": 1000, "operating_profit": -50})

        ofs_only = [row for row in cfs_rows if row["fs_div"] == "OFS"]
        selected = M["select_year_metrics"](ofs_only)
        self.assertEqual(selected, {"fs_div": "OFS", "revenue": 700, "operating_profit": None})

        # CFS 행이 있어도 손익 항목이 없으면 OFS 로 내려가야 한다.
        bs_only = [{"fs_div": "CFS", "sj_div": "BS", "account_nm": "자산총계", "thstrm_amount": "10"}] + ofs_only
        selected = M["select_year_metrics"](bs_only)
        self.assertEqual(selected["fs_div"], "OFS")

    def test_select_year_metrics_empty(self):
        selected = M["select_year_metrics"]([])
        self.assertEqual(selected, {"fs_div": None, "revenue": None, "operating_profit": None})


class ClassificationTests(unittest.TestCase):
    def test_direction_up_down_flat_and_missing(self):
        classify = M["classify_direction"]
        self.assertEqual(classify(100, 120), "up")
        self.assertEqual(classify(100, 80), "down")
        self.assertEqual(classify(100, 100), "flat")
        self.assertEqual(classify(0, 0), "flat")
        self.assertIsNone(classify(None, 100))
        self.assertIsNone(classify(100, None))

    def test_profit_regime_transitions(self):
        classify = M["classify_profit_regime"]
        self.assertEqual(classify(10, 20), "profit_to_profit")
        self.assertEqual(classify(-10, 20), "loss_to_profit")
        self.assertEqual(classify(10, -20), "profit_to_loss")
        self.assertEqual(classify(-10, -5), "loss_to_loss")
        self.assertEqual(classify(0, 10), "break_even")
        self.assertIsNone(classify(None, 10))
        self.assertIsNone(classify(10, None))


class SummaryTests(unittest.TestCase):
    def build(self):
        companies = [
            # KOSPI: 매출 2023→2024 상승, 2024→2025 하락, 2023→2025 보합. 영업이익 흑자 지속.
            make_company("00000001", "가나전자", "000001", "KOSPI",
                         {2023: 100, 2024: 120, 2025: 100},
                         {2023: 10, 2024: 15, 2025: 12}),
            # KOSPI: 매출 상승·상승. 영업이익 적자→흑자 전환.
            make_company("00000002", "다라화학", "000002", "KOSPI",
                         {2023: 50, 2024: 60, 2025: 90},
                         {2023: -5, 2024: -1, 2025: 8}),
            # KOSDAQ: 매출 하락. 영업이익 흑자→적자 전환.
            make_company("00000003", "마바바이오", "000003", "KOSDAQ",
                         {2023: 200, 2024: 150, 2025: 140},
                         {2023: 20, 2024: 10, 2025: -30}),
            # KOSDAQ: 2025 매출 결측 → 2023→2024 비교만 표본에 들어간다. 적자 지속.
            make_company("00000004", "사아소재", "000004", "KOSDAQ",
                         {2023: 40, 2024: 40, 2025: None},
                         {2023: -10, 2024: -20, 2025: None}),
        ]
        return with_comparisons(companies)

    def test_company_comparisons(self):
        companies = self.build()
        first = companies[0]["comparisons"]
        self.assertEqual(first["2023->2024"], {"revenue": "up", "operating_profit": "up", "profit_regime": "profit_to_profit"})
        self.assertEqual(first["2024->2025"], {"revenue": "down", "operating_profit": "down", "profit_regime": "profit_to_profit"})
        self.assertEqual(first["2023->2025"], {"revenue": "flat", "operating_profit": "up", "profit_regime": "profit_to_profit"})
        self.assertEqual(companies[1]["comparisons"]["2023->2025"]["profit_regime"], "loss_to_profit")
        self.assertEqual(companies[2]["comparisons"]["2024->2025"]["profit_regime"], "profit_to_loss")
        self.assertEqual(companies[3]["comparisons"]["2023->2024"]["profit_regime"], "loss_to_loss")
        self.assertIsNone(companies[3]["comparisons"]["2024->2025"]["revenue"])
        self.assertIsNone(companies[3]["comparisons"]["2023->2025"]["profit_regime"])

    def test_summary_counts_and_ratios(self):
        summary = M["compute_summary"](self.build(), YEARS)

        self.assertEqual(summary["ALL"]["company_count"], 4)
        self.assertEqual(summary["KOSPI"]["company_count"], 2)
        self.assertEqual(summary["KOSDAQ"]["company_count"], 2)

        # 2023→2024 매출: 상승 2(가나, 다라), 하락 1(마바), 보합 1(사아) · 전체 4
        rev_2324 = summary["ALL"]["comparisons"]["2023->2024"]["revenue"]
        self.assertEqual(rev_2324["counts"], {"up": 2, "down": 1, "flat": 1})
        self.assertEqual(rev_2324["total"], 4)
        self.assertEqual(rev_2324["pct"], {"up": 50.0, "down": 25.0, "flat": 25.0})

        # 2024→2025 매출: 사아 결측 제외 → 표본 3 (상승 1, 하락 2)
        rev_2425 = summary["ALL"]["comparisons"]["2024->2025"]["revenue"]
        self.assertEqual(rev_2425["counts"], {"up": 1, "down": 2, "flat": 0})
        self.assertEqual(rev_2425["total"], 3)
        self.assertEqual(rev_2425["pct"]["up"], 33.3)

        # 코스피 2023→2025 영업이익: 가나 up, 다라 up → 상승 100%
        kospi = summary["KOSPI"]["comparisons"]["2023->2025"]["operating_profit"]
        self.assertEqual(kospi["counts"], {"up": 2, "down": 0, "flat": 0})
        self.assertEqual(kospi["pct"]["up"], 100.0)

        # 코스닥 2024→2025 영업이익: 마바만 값 있음(적자 전환), 사아 결측 제외
        kosdaq_regime = summary["KOSDAQ"]["comparisons"]["2024->2025"]["profit_regime"]
        self.assertEqual(kosdaq_regime["total"], 1)
        self.assertEqual(kosdaq_regime["counts"]["profit_to_loss"], 1)
        self.assertEqual(kosdaq_regime["pct"]["profit_to_loss"], 100.0)

        # 전체 2023→2025 흑자·적자 전이: 사아는 2025 결측이라 빠져 표본 3
        regime = summary["ALL"]["comparisons"]["2023->2025"]["profit_regime"]
        self.assertEqual(regime["total"], 3)
        self.assertEqual(regime["counts"], {
            "profit_to_profit": 1, "loss_to_profit": 1, "profit_to_loss": 1, "loss_to_loss": 0,
        })
        self.assertEqual(regime["pct"]["profit_to_profit"], 33.3)
        self.assertEqual(regime["break_even"], 0)

        # 전체 2023→2024 흑자·적자 전이: 4개사 모두 값 있음 (적자 지속 1)
        regime_2324 = summary["ALL"]["comparisons"]["2023->2024"]["profit_regime"]
        self.assertEqual(regime_2324["total"], 4)
        self.assertEqual(regime_2324["counts"]["profit_to_profit"], 2)
        self.assertEqual(regime_2324["counts"]["loss_to_loss"], 2)
        self.assertEqual(regime_2324["pct"]["loss_to_loss"], 50.0)

    def test_break_even_is_split_out_of_regime_denominator(self):
        companies = with_comparisons([
            make_company("00000009", "제로사", "000009", "KOSDAQ",
                         {2023: 10, 2024: 20, 2025: 30},
                         {2023: 0, 2024: 5, 2025: 5}),
        ])
        regime = M["compute_summary"](companies, YEARS)["ALL"]["comparisons"]["2023->2024"]["profit_regime"]
        self.assertEqual(regime["break_even"], 1)
        self.assertEqual(regime["total"], 0)
        self.assertIsNone(regime["pct"]["profit_to_profit"])

    def test_empty_group_has_null_ratios(self):
        companies = with_comparisons([
            make_company("00000001", "가나전자", "000001", "KOSPI",
                         {2023: 1, 2024: 2, 2025: 3}, {2023: 1, 2024: 1, 2025: 1}),
        ])
        summary = M["compute_summary"](companies, YEARS)
        self.assertEqual(summary["KOSDAQ"]["company_count"], 0)
        block = summary["KOSDAQ"]["comparisons"]["2023->2024"]["revenue"]
        self.assertEqual(block["total"], 0)
        self.assertIsNone(block["pct"]["up"])


class OutputTests(unittest.TestCase):
    def result(self):
        companies = with_comparisons([
            make_company("00000001", "가나전자", "000001", "KOSPI",
                         {2023: 100, 2024: 120, 2025: 100}, {2023: 10, 2024: 15, 2025: 12}),
            make_company("00000003", "마바바이오", "000003", "KOSDAQ",
                         {2023: 200, 2024: 150, 2025: 140}, {2023: 20, 2024: 10, 2025: -30}),
        ])
        return {
            "meta": {
                "source": "OpenDART",
                "generated_at": "2026-12-27T14:00:00+09:00",
                "business_years": YEARS,
                "report_code": "11011",
                "fs_priority": ["CFS", "OFS"],
                "unit": "KRW",
                "universe_rule": "test universe",
                "max_companies": 0,
                "counts": {
                    "corp_code_listed_candidates": 2,
                    "with_financials_any_year": 2,
                    "excluded_market": {},
                    "aggregated": {"ALL": 2, "KOSPI": 1, "KOSDAQ": 1},
                },
                "api_calls": {"corpCode.xml": 1, "fnlttMultiAcnt.json": 2, "company.json": 2, "total": 5},
                "notes": [],
            },
            "summary": M["compute_summary"](companies, YEARS),
            "companies": companies,
        }

    def test_render_markdown_tables(self):
        text = M["render_markdown"](self.result())
        self.assertIn("# OpenDART 코스피·코스닥 매출·영업이익 추이 (2023→2025)", text)
        self.assertIn("## 1. 매출액 상승 vs 하락", text)
        self.assertIn("## 2. 영업이익 상승 vs 하락", text)
        self.assertIn("## 3. 영업이익 흑자·적자 전환", text)
        # 전체 2023→2024 매출: 상승 1 / 하락 1 / 보합 0 → 50.0% (1)
        self.assertIn("| 전체 | 2023→2024 | 50.0% (1) | 50.0% (1) | 0.0% (0) | 2 |", text)
        self.assertIn("흑자 지속", text)

    def test_write_outputs_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            M["write_outputs"](self.result(), out)
            for name in ("result.json", "report.md", "summary.csv", "companies.csv"):
                self.assertTrue((out / name).is_file(), name)

            data = json.loads((out / "result.json").read_text(encoding="utf-8"))
            self.assertEqual(data["summary"]["ALL"]["company_count"], 2)

            with (out / "summary.csv").open(encoding="utf-8") as handle:
                summary_rows = list(csv.DictReader(handle))
            revenue_row = next(
                row for row in summary_rows
                if row["group"] == "ALL" and row["comparison"] == "2023→2024"
                and row["metric"] == "revenue" and row["direction"] == "up"
            )
            self.assertEqual(revenue_row["count"], "1")
            self.assertEqual(revenue_row["total"], "2")
            self.assertEqual(revenue_row["pct"], "50.0")

            with (out / "companies.csv").open(encoding="utf-8") as handle:
                company_rows = list(csv.DictReader(handle))
            self.assertEqual(len(company_rows), 2)
            first = next(row for row in company_rows if row["stock_code"] == "000001")
            self.assertEqual(first["revenue_2024"], "120")
            self.assertEqual(first["revenue_2023_2025"], "flat")
            self.assertEqual(first["profit_regime_2024_2025"], "profit_to_profit")


class UniverseTests(unittest.TestCase):
    SAMPLE_XML = """<?xml version="1.0" encoding="UTF-8"?>
    <result>
      <list><corp_code>00126380</corp_code><corp_name>삼성전자</corp_name><stock_code>005930</stock_code><modify_date>20250101</modify_date></list>
      <list><corp_code>00126380</corp_code><corp_name>삼성전자</corp_name><stock_code>005930</stock_code><modify_date>20260101</modify_date></list>
      <list><corp_code>00000002</corp_code><corp_name>비상장사</corp_name><stock_code> </stock_code><modify_date>20250101</modify_date></list>
      <list><corp_code>00000003</corp_code><corp_name>코스닥사</corp_name><stock_code>123456</stock_code><modify_date>20250101</modify_date></list>
    </result>"""

    def test_parse_and_filter_listed_corporations(self):
        parsed = M["parse_corp_code_xml"](self.SAMPLE_XML.encode("utf-8"))
        self.assertEqual(len(parsed), 4)
        listed = M["listed_corporations"](parsed)
        self.assertEqual([row["stock_code"] for row in listed], ["005930", "123456"])
        self.assertEqual(listed[0]["modify_date"], "20260101")

    def test_build_batches_keeps_api_limit(self):
        codes = [f"{index:08d}" for index in range(250)]
        batches = M["build_batches"](codes)
        self.assertEqual([len(batch) for batch in batches], [100, 100, 50])
        self.assertEqual(batches[0][0], codes[0])
        self.assertEqual(batches[-1][-1], codes[-1])

    def test_default_base_year(self):
        default_base_year = M["default_base_year"]
        self.assertEqual(default_base_year(datetime(2026, 12, 27)), 2025)
        self.assertEqual(default_base_year(datetime(2026, 4, 1)), 2025)
        self.assertEqual(default_base_year(datetime(2026, 3, 31)), 2024)

    def test_multi_account_batch_groups_by_corp_code(self):
        module_globals = M["fetch_multi_account_batch"].__globals__
        original = module_globals["request_json"]

        def fake_request_json(endpoint, params):
            self.assertEqual(endpoint, "fnlttMultiAcnt.json")
            self.assertEqual(params["bsns_year"], "2025")
            self.assertEqual(params["reprt_code"], "11011")
            return {
                "status": "000",
                "list": [
                    {"corp_code": "00000001", "fs_div": "CFS", "sj_div": "IS", "account_nm": "매출액",
                     "thstrm_add_amount": "100", "ord": "1"},
                    {"corp_code": "00000001", "fs_div": "CFS", "sj_div": "IS", "account_nm": "영업이익",
                     "thstrm_add_amount": "10", "ord": "2"},
                    {"corp_code": "00000002", "fs_div": "OFS", "sj_div": "IS", "account_nm": "매출액",
                     "thstrm_add_amount": "50", "ord": "1"},
                ],
            }

        module_globals["request_json"] = fake_request_json
        try:
            grouped = M["fetch_multi_account_batch"]("key", 2025, ["00000001", "00000002"])
        finally:
            module_globals["request_json"] = original
        self.assertEqual(set(grouped), {"00000001", "00000002"})
        self.assertEqual(len(grouped["00000001"]), 2)
        self.assertEqual(M["select_year_metrics"](grouped["00000001"])["revenue"], 100)

    def test_company_overview_maps_corp_cls(self):
        module_globals = M["fetch_company_overview"].__globals__
        original = module_globals["request_json"]
        payloads = {
            "00000001": {"status": "000", "corp_cls": "Y", "stock_name": "가나전자", "stock_code": "000001"},
            "00000002": {"status": "000", "corp_cls": "N", "stock_name": "코넥스사", "stock_code": "000002"},
            "00000003": {"status": "013", "message": "조회된 데이타가 없습니다."},
        }
        module_globals["request_json"] = lambda endpoint, params: payloads[params["corp_code"]]
        try:
            self.assertEqual(M["fetch_company_overview"]("key", "00000001")["corp_cls"], "Y")
            self.assertEqual(M["fetch_company_overview"]("key", "00000002")["corp_cls"], "N")
            self.assertIsNone(M["fetch_company_overview"]("key", "00000003"))
        finally:
            module_globals["request_json"] = original
        self.assertEqual(M["MARKET_BY_CORP_CLS"], {"Y": "KOSPI", "K": "KOSDAQ"})
        self.assertNotIn("N", M["MARKET_BY_CORP_CLS"])


if __name__ == "__main__":
    unittest.main()
