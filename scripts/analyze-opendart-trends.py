#!/usr/bin/env python3
"""OpenDART 코스피·코스닥 상장사 매출·영업이익 추이 집계.

요청: "OpenDART 데이터로 코스피·코스닥 1,000개사(가능한 최대치)의 최근 3개
사업연도 매출·영업이익 상승 vs 하락 비율을 계산".

동작
1. `corpCode.xml`에서 종목코드(6자리)를 가진 상장 법인 목록을 받는다.
2. `fnlttMultiAcnt.json`을 100개사씩 배치로 호출해 최근 3개 사업연도의
   사업보고서(11011) 매출액·영업이익을 모은다. 연결재무제표(CFS)를 우선하고
   그 해에 CFS에 매출액·영업이익이 하나도 없으면 별도(OFS)를 쓴다.
3. `company.json`(기업개황)의 `corp_cls`로 시장을 가른다.
   Y=코스피, K=코스닥만 집계하고 코넥스(N)·기타(E)는 제외한다.
4. 시장별(전체·코스피·코스닥)로 비교기간 3개(`Y-2→Y-1`, `Y-1→Y`, `Y-2→Y`)의
   매출·영업이익 상승/하락/보합 비율과 영업이익 흑자·적자 전환 비율을 낸다.
5. 결과를 JSON·CSV·Markdown으로 `--out-dir`에 쓰고, 저장소는 커밋하지 않는다
   (GitHub Actions 아티팩트 + Step Summary 전용).

환경변수
- OPENDART_API_KEY 또는 DART_API_KEY (필수, 값은 로그·출력에 남기지 않는다)
- DART_BASE_YEAR: 마지막 사업연도 (기본: 전년도 확정 사업보고서 기준 자동)
- DART_MAX_COMPANIES: 0이면 코스피·코스닥 전수, N>0이면 종목코드 오름차순 상위 N
- OUTPUT_DIR: 결과 폴더 (기본 `opendart-trends-report`)

집계 정의
- 상승: after > before, 하락: after < before, 보합: after == before (원 단위 정확히 같음)
- 흑자: 영업이익 > 0, 적자: 영업이익 < 0. 어느 해라도 0이면 `break_even`으로 따로 센다.
- 표본(분모)은 두 해 모두 값이 있는 기업만. 결측은 그 비교에서 제외한다.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import zipfile
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, NoReturn
from xml.etree import ElementTree

API_BASE = "https://opendart.fss.or.kr/api"
API_BATCH_SIZE = 100
API_MAX_WORKERS = 8
API_RETRIES = 3
REPORT_CODE_ANNUAL = "11011"
KST = timezone(timedelta(hours=9))
USER_AGENT = "stargate-opendart-trends/1.0"

# corp_cls(법인구분) → 시장. Y=유가증권(코스피), K=코스닥, N=코넥스, E=기타.
MARKET_BY_CORP_CLS = {"Y": "KOSPI", "K": "KOSDAQ"}
EXCLUDED_CORP_CLS = {"N": "KONEX", "E": "기타"}
MARKET_LABELS = {"ALL": "전체", "KOSPI": "코스피", "KOSDAQ": "코스닥"}
DIRECTION_KEYS = ("up", "down", "flat")
DIRECTION_LABELS = {"up": "상승", "down": "하락", "flat": "보합"}
REGIME_KEYS = ("profit_to_profit", "loss_to_profit", "profit_to_loss", "loss_to_loss")
REGIME_LABELS = {
    "profit_to_profit": "흑자 지속",
    "loss_to_profit": "흑자 전환",
    "profit_to_loss": "적자 전환",
    "loss_to_loss": "적자 지속",
}
BREAK_EVEN = "break_even"

# `dart-top100/fetch_opendart_top100.py`와 같은 계정 매칭 규칙을 쓴다.
REVENUE_EXACT = (
    "매출액",
    "수익매출액",
    "영업수익",
    "영업수익매출액",
    "총영업수익",
    "순영업수익",
    "영업수익합계",
    "보험영업수익",
    "수익",
)
OPERATING_PROFIT_EXACT = (
    "영업이익",
    "영업이익손실",
    "영업손익",
    "영업손익손실",
)


class ApiError(Exception):
    pass


def fail(message: str) -> NoReturn:
    print(f"error: {message}", file=sys.stderr)
    raise SystemExit(1)


# ---------------------------------------------------------------------------
# OpenDART 호출
# ---------------------------------------------------------------------------


def api_key() -> str:
    key = (os.environ.get("OPENDART_API_KEY") or os.environ.get("DART_API_KEY") or "").strip()
    if not key:
        fail("OPENDART_API_KEY (or DART_API_KEY) secret is not configured")
    if not re.fullmatch(r"[0-9A-Za-z]{40}", key):
        fail("OpenDART API key must be a 40-character value")
    return key


def request_bytes(endpoint: str, params: dict[str, str], *, timeout: int = 90) -> bytes:
    """OpenDART GET 요청. 인증키가 들어간 URL은 예외 메시지에 절대 남기지 않는다."""
    query = urllib.parse.urlencode(params)
    request = urllib.request.Request(
        f"{API_BASE}/{endpoint}?{query}",
        headers={"User-Agent": USER_AGENT},
    )
    last_error: Exception | None = None
    for attempt in range(1, API_RETRIES + 1):
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return response.read()
        except Exception as exc:  # URL 은 의도적으로 생략해 키가 새지 않게 한다.
            last_error = exc
            if attempt < API_RETRIES:
                time.sleep(1.5 * attempt)
    raise ApiError(f"OpenDART request failed for {endpoint}: {last_error.__class__.__name__}")


def request_json(endpoint: str, params: dict[str, str], *, timeout: int = 90) -> dict[str, Any]:
    raw = request_bytes(endpoint, params, timeout=timeout)
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ApiError(f"OpenDART returned an invalid JSON response for {endpoint}") from None
    status = str(payload.get("status", ""))
    if status not in {"000", "013"}:
        message = str(payload.get("message", "unknown error"))
        raise ApiError(f"OpenDART {endpoint} failed with status {status}: {message}")
    return payload


# ---------------------------------------------------------------------------
# 금액·계정 해석
# ---------------------------------------------------------------------------


def parse_amount(value: Any) -> int | None:
    if value is None:
        return None
    text = str(value).strip().replace(",", "")
    if text in {"", "-", "--"}:
        return None
    negative = text.startswith("(") and text.endswith(")")
    if negative:
        text = text[1:-1].strip()
    try:
        number = int(text)
    except ValueError:
        try:
            number = int(float(text))
        except ValueError:
            return None
    return -number if negative else number


def normalize_account(value: str) -> str:
    return re.sub(r"[^0-9A-Z가-힣]", "", value.strip().upper())


def account_score(account_name: str, metric: str) -> int | None:
    name = normalize_account(account_name)
    exact = REVENUE_EXACT if metric == "revenue" else OPERATING_PROFIT_EXACT
    if name in exact:
        return exact.index(name)

    if metric == "revenue":
        if "영업외수익" in name or "금융수익" in name or "기타영업수익" in name:
            return None
        if "매출액" in name:
            return 20
        if name.endswith("영업수익"):
            return 25
    else:
        if "영업외" in name:
            return None
        if "영업이익" in name or "영업손익" in name:
            return 20
    return None


def metric_amount(row: dict[str, Any] | None) -> int | None:
    if not row:
        return None
    amount = parse_amount(row.get("thstrm_add_amount"))
    if amount is None:
        amount = parse_amount(row.get("thstrm_amount"))
    return amount


def choose_row(rows: list[dict[str, Any]], metric: str, fs_div: str) -> dict[str, Any] | None:
    """손익계산서(IS·CIS) 행 중 계정명·정렬순서·금액 크기로 대표 행 하나를 고른다."""
    choices: list[tuple[int, int, int, int, dict[str, Any]]] = []
    for index, row in enumerate(rows):
        if row.get("fs_div") != fs_div or row.get("sj_div") not in {"IS", "CIS"}:
            continue
        score = account_score(str(row.get("account_nm", "")), metric)
        if score is None:
            continue
        amount = metric_amount(row)
        magnitude = abs(amount or 0)
        try:
            order = int(str(row.get("ord", "999999")).replace(",", ""))
        except ValueError:
            order = 999999
        choices.append((score, order, -magnitude, index, row))
    return min(choices, default=(0, 0, 0, 0, None))[-1]


def select_year_metrics(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """한 기업의 한 사업연도 행에서 매출액·영업이익을 고른다. CFS 우선, 없으면 OFS."""
    for fs_div in ("CFS", "OFS"):
        revenue_row = choose_row(rows, "revenue", fs_div)
        operating_row = choose_row(rows, "operating_profit", fs_div)
        if revenue_row is not None or operating_row is not None:
            return {
                "fs_div": fs_div,
                "revenue": metric_amount(revenue_row),
                "operating_profit": metric_amount(operating_row),
            }
    return {"fs_div": None, "revenue": None, "operating_profit": None}


# ---------------------------------------------------------------------------
# 상장 법인 목록·시장 구분
# ---------------------------------------------------------------------------


def parse_corp_code_xml(xml_bytes: bytes) -> list[dict[str, str]]:
    root = ElementTree.fromstring(xml_bytes)
    corporations: list[dict[str, str]] = []
    for item in root.findall("list"):
        row = {child.tag: (child.text or "").strip() for child in item}
        if row.get("corp_code") and row.get("corp_name"):
            corporations.append(row)
    return corporations


def listed_corporations(corporations: list[dict[str, str]]) -> list[dict[str, str]]:
    """종목코드 6자리가 있는 법인만, corp_code 중복은 최신 modify_date 로 정리."""
    listed: dict[str, dict[str, str]] = {}
    for corporation in corporations:
        stock_code = corporation.get("stock_code", "").strip()
        corp_code = corporation.get("corp_code", "").strip()
        if not re.fullmatch(r"\d{6}", stock_code) or not re.fullmatch(r"\d{8}", corp_code):
            continue
        candidate = {
            "corp_code": corp_code,
            "corp_name": corporation.get("corp_name", "").strip(),
            "stock_code": stock_code,
            "modify_date": corporation.get("modify_date", ""),
        }
        previous = listed.get(corp_code)
        if previous is None or candidate["modify_date"] > previous["modify_date"]:
            listed[corp_code] = candidate
    return sorted(listed.values(), key=lambda row: (row["stock_code"], row["corp_code"]))


def load_corporations(key: str) -> list[dict[str, str]]:
    archive = request_bytes("corpCode.xml", {"crtfc_key": key})
    try:
        with zipfile.ZipFile(io.BytesIO(archive)) as zipped:
            xml_name = next(name for name in zipped.namelist() if name.lower().endswith(".xml"))
            xml_bytes = zipped.read(xml_name)
    except (zipfile.BadZipFile, StopIteration, KeyError):
        raise ApiError("OpenDART corpCode.xml did not return the expected ZIP/XML file") from None
    return parse_corp_code_xml(xml_bytes)


def fetch_company_overview(key: str, corp_code: str) -> dict[str, str] | None:
    """기업개황(company.json). corp_cls(Y/K/N/E)로 시장을 가른다."""
    payload = request_json("company.json", {"crtfc_key": key, "corp_code": corp_code})
    if str(payload.get("status", "")) == "013":
        return None
    corp_cls = str(payload.get("corp_cls", "")).strip()
    if not corp_cls:
        return None
    return {
        "corp_cls": corp_cls,
        "stock_name": str(payload.get("stock_name", "")).strip(),
        "stock_code": str(payload.get("stock_code", "")).strip(),
    }


def collect_market_map(
    key: str,
    corp_codes: list[str],
    *,
    workers: int = API_MAX_WORKERS,
) -> tuple[dict[str, dict[str, str]], list[str]]:
    """corp_code → 기업개황(corp_cls 등).

    응답이 없는 코드(013)는 missing 으로 따로 돌려준다. 요청 자체가 실패한 건수는
    일부러 숨기지 않는다: 전체의 1%를 넘거나 20건을 넘으면 ApiError 로 멈춘다.
    """
    overviews: dict[str, dict[str, str]] = {}
    missing: list[str] = []
    errors: list[str] = []

    def fetch_one(corp_code: str) -> tuple[str, dict[str, str] | None]:
        return corp_code, fetch_company_overview(key, corp_code)

    completed = 0
    with ThreadPoolExecutor(max_workers=workers) as executor:
        futures = [executor.submit(fetch_one, code) for code in corp_codes]
        for future in as_completed(futures):
            completed += 1
            try:
                corp_code, overview = future.result()
            except Exception as exc:  # 개별 실패는 모아서 마지막에 판정한다.
                errors.append(f"{exc.__class__.__name__}: {exc}")
                continue
            if overview is None:
                missing.append(corp_code)
                continue
            overviews[corp_code] = overview
            if completed % 250 == 0 or completed == len(corp_codes):
                print(f"company.json {completed}/{len(corp_codes)}", flush=True)
    if errors:
        print(f"company.json 오류 {len(errors)}건: {errors[0]}", file=sys.stderr, flush=True)
        if len(errors) > max(20, len(corp_codes) // 100):
            raise ApiError(
                f"company.json failed for {len(errors)}/{len(corp_codes)} companies: {errors[0]}"
            )
    return overviews, missing


# ---------------------------------------------------------------------------
# 재무 수집
# ---------------------------------------------------------------------------


def build_batches(corp_codes: list[str], size: int = API_BATCH_SIZE) -> list[list[str]]:
    return [corp_codes[offset:offset + size] for offset in range(0, len(corp_codes), size)]


def fetch_multi_account_batch(key: str, year: int, batch: list[str]) -> dict[str, list[dict[str, Any]]]:
    payload = request_json(
        "fnlttMultiAcnt.json",
        {
            "crtfc_key": key,
            "corp_code": ",".join(batch),
            "bsns_year": str(year),
            "reprt_code": REPORT_CODE_ANNUAL,
        },
    )
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in payload.get("list") or []:
        grouped[str(row.get("corp_code", ""))].append(row)
    return grouped


def collect_year_metrics(
    key: str,
    year: int,
    corp_codes: list[str],
    *,
    workers: int = API_MAX_WORKERS,
) -> tuple[dict[str, dict[str, Any]], int]:
    """한 사업연도의 기업별 매출액·영업이익. (metrics, 성공 배치 수) 반환."""
    batches = build_batches(corp_codes)
    batches_ok = 0
    failures: list[str] = []
    grouped_all: dict[str, list[dict[str, Any]]] = {}
    with ThreadPoolExecutor(max_workers=workers) as executor:
        futures = [executor.submit(fetch_multi_account_batch, key, year, batch) for batch in batches]
        for future in as_completed(futures):
            try:
                grouped = future.result()
            except Exception as exc:
                failures.append(f"{exc.__class__.__name__}: {exc}")
                continue
            batches_ok += 1
            grouped_all.update(grouped)
            print(
                f"fnlttMultiAcnt {year}: {batches_ok}/{len(batches)} batches",
                flush=True,
            )
    if failures:
        raise ApiError(
            f"fnlttMultiAcnt {year} failed for {len(failures)}/{len(batches)} batches: {failures[0]}"
        )
    metrics = {corp_code: select_year_metrics(rows) for corp_code, rows in grouped_all.items()}
    return metrics, batches_ok


# ---------------------------------------------------------------------------
# 추이 분류·집계
# ---------------------------------------------------------------------------


def default_base_year(now: datetime) -> int:
    """사업보고서 제출 기한(3월 31일)이 지난 뒤에는 전년도가 최신 확정 사업연도."""
    return now.year - 1 if (now.month, now.day) >= (4, 1) else now.year - 2


def comparison_pairs(years: list[int]) -> list[tuple[int, int]]:
    first, middle, last = years
    return [(first, middle), (middle, last), (first, last)]


def comparison_key(before: int, after: int) -> str:
    return f"{before}->{after}"


def comparison_label(before: int, after: int) -> str:
    return f"{before}→{after}"


def classify_direction(before: int | None, after: int | None) -> str | None:
    if before is None or after is None:
        return None
    if after > before:
        return "up"
    if after < before:
        return "down"
    return "flat"


def classify_profit_regime(before: int | None, after: int | None) -> str | None:
    """영업이익 부호 전이. 0이 섞이면 break_even, 값이 없으면 None."""
    if before is None or after is None:
        return None
    if before == 0 or after == 0:
        return BREAK_EVEN
    if before > 0 and after > 0:
        return "profit_to_profit"
    if before < 0 and after > 0:
        return "loss_to_profit"
    if before > 0 and after < 0:
        return "profit_to_loss"
    return "loss_to_loss"


def percentage(count: int, total: int) -> float | None:
    if total <= 0:
        return None
    return round(count / total * 100, 1)


def company_comparisons(company: dict[str, Any], years: list[int]) -> dict[str, dict[str, str | None]]:
    result: dict[str, dict[str, str | None]] = {}
    company_years = company.get("years", {})
    for before, after in comparison_pairs(years):
        before_metrics = company_years.get(str(before), {})
        after_metrics = company_years.get(str(after), {})
        result[comparison_key(before, after)] = {
            "revenue": classify_direction(
                before_metrics.get("revenue"), after_metrics.get("revenue")
            ),
            "operating_profit": classify_direction(
                before_metrics.get("operating_profit"), after_metrics.get("operating_profit")
            ),
            "profit_regime": classify_profit_regime(
                before_metrics.get("operating_profit"), after_metrics.get("operating_profit")
            ),
        }
    return result


def build_direction_block(counts: dict[str, int]) -> dict[str, Any]:
    total = sum(counts.get(key, 0) for key in DIRECTION_KEYS)
    return {
        "total": total,
        "counts": {key: counts.get(key, 0) for key in DIRECTION_KEYS},
        "pct": {key: percentage(counts.get(key, 0), total) for key in DIRECTION_KEYS},
    }


def build_regime_block(counts: dict[str, int]) -> dict[str, Any]:
    break_even = counts.get(BREAK_EVEN, 0)
    total = sum(counts.get(key, 0) for key in REGIME_KEYS)
    return {
        "total": total,
        "counts": {key: counts.get(key, 0) for key in REGIME_KEYS},
        "pct": {key: percentage(counts.get(key, 0), total) for key in REGIME_KEYS},
        "break_even": break_even,
    }


def compute_summary(companies: list[dict[str, Any]], years: list[int]) -> dict[str, Any]:
    """전체·코스피·코스닥 그룹별 비교기간 3개의 상승/하락/보합·흑자적자 전이 비율."""
    summary: dict[str, Any] = {}
    for group in ("ALL", "KOSPI", "KOSDAQ"):
        members = companies if group == "ALL" else [c for c in companies if c.get("market") == group]
        comparisons: dict[str, Any] = {}
        for before, after in comparison_pairs(years):
            key = comparison_key(before, after)
            revenue_counts: dict[str, int] = defaultdict(int)
            operating_counts: dict[str, int] = defaultdict(int)
            regime_counts: dict[str, int] = defaultdict(int)
            for company in members:
                comparison = company["comparisons"][key]
                if comparison.get("revenue") is not None:
                    revenue_counts[comparison["revenue"]] += 1
                if comparison.get("operating_profit") is not None:
                    operating_counts[comparison["operating_profit"]] += 1
                if comparison.get("profit_regime") is not None:
                    regime_counts[comparison["profit_regime"]] += 1
            comparisons[key] = {
                "before": before,
                "after": after,
                "revenue": build_direction_block(revenue_counts),
                "operating_profit": build_direction_block(operating_counts),
                "profit_regime": build_regime_block(regime_counts),
            }
        summary[group] = {"company_count": len(members), "comparisons": comparisons}
    return summary


# ---------------------------------------------------------------------------
# 결과 파일
# ---------------------------------------------------------------------------


def format_pct(pct: float | None) -> str:
    return "—" if pct is None else f"{pct:.1f}%"


def format_cell(pct: float | None, count: int) -> str:
    if pct is None:
        return "—"
    return f"{pct:.1f}% ({count:,})"


def render_markdown(result: dict[str, Any]) -> str:
    meta = result["meta"]
    years = meta["business_years"]
    summary = result["summary"]
    groups = ("ALL", "KOSPI", "KOSDAQ")
    lines: list[str] = []

    lines.append(
        f"# OpenDART 코스피·코스닥 매출·영업이익 추이 ({years[0]}→{years[-1]})"
    )
    lines.append("")
    counts = meta["counts"]
    lines.append(
        f"- 생성: {meta['generated_at']} (KST) · 출처: OpenDART "
        f"corpCode.xml + fnlttMultiAcnt.json(사업보고서 {meta['report_code']}) + company.json"
    )
    lines.append(
        f"- 대상: 코스피 {counts['aggregated']['KOSPI']:,}개사 · 코스닥 {counts['aggregated']['KOSDAQ']:,}개사"
        f" · 전체 {counts['aggregated']['ALL']:,}개사"
        + (f" (종목코드 오름차순 상위 {meta['max_companies']:,}개사)" if meta.get("max_companies") else " (전수)")
    )
    lines.append(
        "- 재무 기준: 사업보고서(11011), 연결재무제표(CFS) 우선 · CFS에 해당 연도 값이 없으면 별도(OFS)"
    )
    lines.append(
        "- 비율의 분모(표본)는 비교기간 두 해 모두 값이 있는 기업. 결측 기업은 그 비교에서만 빠진다."
    )
    mixed = counts.get("fs_div_mixed", 0)
    if mixed:
        lines.append(
            f"- 사업연도별로 연결(CFS)·별도(OFS) 구분이 바뀐 기업: {mixed:,}개사"
            " (해마다 그 해에 값이 있는 구분을 사용)"
        )
    lines.append("")

    lines.append("## 1. 매출액 상승 vs 하락")
    lines.append("")
    lines.append("| 구분 | 비교기간 | 상승 | 하락 | 보합 | 표본 |")
    lines.append("|---|---|---:|---:|---:|---:|")
    for group in groups:
        comparisons = summary[group]["comparisons"]
        for before, after in comparison_pairs(years):
            block = comparisons[comparison_key(before, after)]["revenue"]
            lines.append(
                f"| {MARKET_LABELS[group]} | {comparison_label(before, after)} "
                f"| {format_cell(block['pct']['up'], block['counts']['up'])} "
                f"| {format_cell(block['pct']['down'], block['counts']['down'])} "
                f"| {format_cell(block['pct']['flat'], block['counts']['flat'])} "
                f"| {block['total']:,} |"
            )
    lines.append("")

    lines.append("## 2. 영업이익 상승 vs 하락")
    lines.append("")
    lines.append("| 구분 | 비교기간 | 상승 | 하락 | 보합 | 표본 |")
    lines.append("|---|---|---:|---:|---:|---:|")
    for group in groups:
        comparisons = summary[group]["comparisons"]
        for before, after in comparison_pairs(years):
            block = comparisons[comparison_key(before, after)]["operating_profit"]
            lines.append(
                f"| {MARKET_LABELS[group]} | {comparison_label(before, after)} "
                f"| {format_cell(block['pct']['up'], block['counts']['up'])} "
                f"| {format_cell(block['pct']['down'], block['counts']['down'])} "
                f"| {format_cell(block['pct']['flat'], block['counts']['flat'])} "
                f"| {block['total']:,} |"
            )
    lines.append("")

    lines.append("## 3. 영업이익 흑자·적자 전환")
    lines.append("")
    lines.append("| 구분 | 비교기간 | 흑자 지속 | 흑자 전환 | 적자 전환 | 적자 지속 | 표본 |")
    lines.append("|---|---|---:|---:|---:|---:|---:|")
    for group in groups:
        comparisons = summary[group]["comparisons"]
        for before, after in comparison_pairs(years):
            block = comparisons[comparison_key(before, after)]["profit_regime"]
            cells = " | ".join(
                format_cell(block["pct"][key], block["counts"][key]) for key in REGIME_KEYS
            )
            lines.append(
                f"| {MARKET_LABELS[group]} | {comparison_label(before, after)} | {cells} "
                f"| {block['total']:,} |"
            )
    lines.append("")

    lines.append("## 집계 정의")
    lines.append("")
    lines.append("- 상승: 비교기간 종료 연도 값 > 시작 연도 값 · 하락: < · 보합: 원 단위로 정확히 같음")
    lines.append("- 흑자: 영업이익 > 0 · 적자: 영업이익 < 0. 어느 해라도 영업이익이 0이면 전환 분류에서 따로 셈")
    lines.append(
        "- 대상: corpCode.xml의 종목코드(6자리) 보유 법인 중 company.json corp_cls가 "
        "Y(코스피)·K(코스닥)인 기업. 코넥스(N)·기타(E) 제외"
    )
    lines.append("- 연결(CFS) 우선, CFS에 매출액·영업이익이 모두 없으면 별도(OFS) 사용. 연도별로 선택")
    lines.append("- 스팩(기업인수목적회사)·매출 0원 기업도 상장사이므로 그대로 포함")
    lines.append("")
    lines.append(
        f"API 호출: corpCode.xml 1회 · fnlttMultiAcnt.json {meta['api_calls']['fnlttMultiAcnt.json']}회"
        f" · company.json {meta['api_calls']['company.json']}회 (총 {meta['api_calls']['total']}회)"
    )
    lines.append("")
    return "\n".join(lines)


def write_outputs(result: dict[str, Any], out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "result.json").write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (out_dir / "report.md").write_text(render_markdown(result), encoding="utf-8")

    years = result["meta"]["business_years"]
    pairs = comparison_pairs(years)

    with (out_dir / "summary.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(["group", "comparison", "metric", "direction", "count", "total", "pct"])
        for group in ("ALL", "KOSPI", "KOSDAQ"):
            comparisons = result["summary"][group]["comparisons"]
            for before, after in pairs:
                block = comparisons[comparison_key(before, after)]
                for metric in ("revenue", "operating_profit"):
                    for direction in DIRECTION_KEYS:
                        writer.writerow([
                            group,
                            comparison_label(before, after),
                            metric,
                            direction,
                            block[metric]["counts"][direction],
                            block[metric]["total"],
                            "" if block[metric]["pct"][direction] is None else block[metric]["pct"][direction],
                        ])
                for regime in REGIME_KEYS:
                    writer.writerow([
                        group,
                        comparison_label(before, after),
                        "profit_regime",
                        regime,
                        block["profit_regime"]["counts"][regime],
                        block["profit_regime"]["total"],
                        "" if block["profit_regime"]["pct"][regime] is None else block["profit_regime"]["pct"][regime],
                    ])

    with (out_dir / "companies.csv").open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        header = ["corp_code", "corp_name", "stock_code", "market"]
        for year in years:
            header += [f"fs_div_{year}", f"revenue_{year}", f"operating_profit_{year}"]
        for before, after in pairs:
            header += [
                f"revenue_{before}_{after}",
                f"operating_profit_{before}_{after}",
                f"profit_regime_{before}_{after}",
            ]
        writer.writerow(header)
        for company in result["companies"]:
            row = [company["corp_code"], company["corp_name"], company["stock_code"], company["market"]]
            for year in years:
                metrics = company["years"].get(str(year), {})
                row += [
                    metrics.get("fs_div") or "",
                    "" if metrics.get("revenue") is None else metrics["revenue"],
                    "" if metrics.get("operating_profit") is None else metrics["operating_profit"],
                ]
            for before, after in pairs:
                comparison = company["comparisons"][comparison_key(before, after)]
                row += [
                    comparison.get("revenue") or "",
                    comparison.get("operating_profit") or "",
                    comparison.get("profit_regime") or "",
                ]
            writer.writerow(row)


# ---------------------------------------------------------------------------
# 메인
# ---------------------------------------------------------------------------


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="OpenDART 상장사 매출·영업이익 추이 집계")
    parser.add_argument("--base-year", default=os.environ.get("DART_BASE_YEAR", ""))
    parser.add_argument("--max-companies", default=os.environ.get("DART_MAX_COMPANIES", "0"))
    parser.add_argument("--out-dir", default=os.environ.get("OUTPUT_DIR", "opendart-trends-report"))
    parser.add_argument("--workers", default=os.environ.get("DART_WORKERS", str(API_MAX_WORKERS)))
    return parser.parse_args(argv)


def run(
    key: str,
    years: list[int],
    max_companies: int,
    out_dir: Path,
    workers: int,
) -> dict[str, Any]:
    print("1/4 corpCode.xml 에서 상장 법인 목록 수집", flush=True)
    corporations = load_corporations(key)
    candidates = listed_corporations(corporations)
    if not candidates:
        fail("no listed companies were found in OpenDART corpCode.xml")

    print(f"2/4 fnlttMultiAcnt.json 배치 수집: 후보 {len(candidates):,}개사 × {len(years)}개 사업연도", flush=True)
    metrics_by_year: dict[int, dict[str, dict[str, Any]]] = {}
    fnltt_calls = 0
    for year in years:
        metrics, batches_ok = collect_year_metrics(key, year, [c["corp_code"] for c in candidates], workers=workers)
        metrics_by_year[year] = metrics
        fnltt_calls += batches_ok

    def has_any_value(corp_code: str) -> bool:
        for year in years:
            m = metrics_by_year[year].get(corp_code) or {}
            if m.get("revenue") is not None or m.get("operating_profit") is not None:
                return True
        return False

    with_data = [c for c in candidates if has_any_value(c["corp_code"])]
    print(f"   재무값이 있는 상장 법인: {len(with_data):,}개사", flush=True)

    print(f"3/4 company.json 으로 시장 구분(corp_cls) 확인: {len(with_data):,}개사", flush=True)
    overviews, _missing = collect_market_map(key, [c["corp_code"] for c in with_data], workers=workers)

    excluded_market: dict[str, int] = defaultdict(int)
    products: list[dict[str, Any]] = []
    for corporation in with_data:
        corp_code = corporation["corp_code"]
        overview = overviews.get(corp_code)
        if overview is None:
            excluded_market["unclassified"] += 1
            continue
        market = MARKET_BY_CORP_CLS.get(overview["corp_cls"])
        if market is None:
            excluded_market[EXCLUDED_CORP_CLS.get(overview["corp_cls"], overview["corp_cls"])] += 1
            continue
        company_years: dict[str, dict[str, Any]] = {}
        for year in years:
            metrics = metrics_by_year[year].get(corp_code) or {
                "fs_div": None,
                "revenue": None,
                "operating_profit": None,
            }
            company_years[str(year)] = metrics
        products.append({
            "corp_code": corp_code,
            "corp_name": corporation["corp_name"],
            "stock_code": corporation["stock_code"],
            "market": market,
            "years": company_years,
        })

    products.sort(key=lambda row: (row["stock_code"], row["corp_code"]))
    if max_companies > 0:
        products = products[:max_companies]

    for company in products:
        company["comparisons"] = company_comparisons(company, years)

    print("4/4 집계 및 리포트 작성", flush=True)
    summary = compute_summary(products, years)
    generated_at = datetime.now(KST).isoformat(timespec="seconds")
    aggregated = {
        "ALL": len(products),
        "KOSPI": sum(1 for c in products if c["market"] == "KOSPI"),
        "KOSDAQ": sum(1 for c in products if c["market"] == "KOSDAQ"),
    }
    fs_div_mixed = sum(
        1
        for company in products
        if len({m["fs_div"] for m in company["years"].values() if m.get("fs_div")}) > 1
    )
    result: dict[str, Any] = {
        "meta": {
            "source": "OpenDART",
            "generated_at": generated_at,
            "business_years": years,
            "report_code": REPORT_CODE_ANNUAL,
            "fs_priority": ["CFS", "OFS"],
            "unit": "KRW",
            "universe_rule": (
                "corpCode.xml 종목코드(6자리) 보유 법인 중 company.json corp_cls Y(코스피)·K(코스닥), "
                "최근 3개 사업연도 사업보고서에 매출액 또는 영업이익이 하나 이상 있는 기업 전수"
                + (
                    f". max_companies={max_companies}이므로 종목코드 오름차순 상위 {max_companies}개사만 집계"
                    if max_companies > 0
                    else ""
                )
            ),
            "max_companies": max_companies,
            "counts": {
                "corp_code_listed_candidates": len(candidates),
                "with_financials_any_year": len(with_data),
                "excluded_market": dict(excluded_market),
                "aggregated": aggregated,
                "fs_div_mixed": fs_div_mixed,
            },
            "api_calls": {
                "corpCode.xml": 1,
                "fnlttMultiAcnt.json": fnltt_calls,
                "company.json": len(with_data),
                "total": 1 + fnltt_calls + len(with_data),
            },
            "notes": [
                "상승: after > before, 하락: after < before, 보합: after == before (원 단위 정확 비교)",
                "흑자: 영업이익 > 0, 적자: 영업이익 < 0. 어느 해라도 0이면 break_even으로 따로 셈",
                "CFS 우선, CFS에 해당 연도 매출액·영업이익이 모두 없으면 OFS 사용 (연도별 선택)",
                "결측 연도는 해당 비교기간 표본에서 제외",
                "스팩(기업인수목적회사)·매출 0원 기업 포함",
            ],
        },
        "summary": summary,
        "companies": products,
    }
    write_outputs(result, out_dir)

    print(
        f"완료: 코스피 {aggregated['KOSPI']:,} · 코스닥 {aggregated['KOSDAQ']:,} · "
        f"전체 {aggregated['ALL']:,}개사 → {out_dir}",
        flush=True,
    )
    return result


def main() -> int:
    args = parse_args()
    key = api_key()
    now = datetime.now(KST)
    base_year = (
        int(args.base_year) if str(args.base_year).strip() else default_base_year(now)
    )
    if not 2017 <= base_year <= now.year:
        fail("base year is outside OpenDART's supported range (2015년 이후 자료 제공, 3개 연도 필요)")
    years = [base_year - 2, base_year - 1, base_year]
    try:
        max_companies = int(str(args.max_companies).strip() or "0")
    except ValueError:
        fail("max_companies must be an integer")
    if max_companies < 0:
        fail("max_companies must be >= 0")
    try:
        workers = max(1, int(args.workers))
    except ValueError:
        fail("workers must be an integer")

    try:
        run(key, years, max_companies, Path(args.out_dir), workers)
    except ApiError as exc:
        fail(str(exc))
    return 0


if __name__ == "__main__":
    sys.exit(main())
