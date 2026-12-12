#!/usr/bin/env python3
"""멤버십 Pro 엑셀 13종을 만든다.

저장소에 이미 있는 공개 데이터만 표로 옮긴다(새 수치를 만들지 않는다).
결과물: cloudflare/members/files/*.xlsx + manifest.json
실행: python3 scripts/build-pro-excel-2026-12.py
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "cloudflare" / "members" / "files"

HEAD_FILL = PatternFill("solid", fgColor="EEF1FA")
HEAD_FONT = Font(bold=True, color="1B2A6B")


def write_sheet(ws, headers, rows, widths=None):
    ws.append(list(headers))
    for cell in ws[1]:
        cell.fill = HEAD_FILL
        cell.font = HEAD_FONT
        cell.alignment = Alignment(vertical="center", wrap_text=True)
    for row in rows:
        ws.append(list(row))
    ws.freeze_panes = "A2"
    for idx, header in enumerate(headers, start=1):
        width = (widths or {}).get(header)
        if width is None:
            samples = [str(header)] + [str(r[idx - 1]) for r in rows[:200] if idx - 1 < len(r)]
            width = min(60, max(10, max(len(s) for s in samples) + 2))
        ws.column_dimensions[get_column_letter(idx)].width = width


def new_book(title: str, source: str):
    wb = Workbook()
    ws = wb.active
    ws.title = title[:31]
    return wb, ws


def save(wb, name: str):
    path = OUT / name
    wb.save(path)
    return path


def load_json(rel: str):
    return json.loads((ROOT / rel).read_text(encoding="utf-8"))


def catalog_book(rel: str, sheet: str, source: str, name: str):
    data = load_json(rel)
    groups = {g["id"]: g["title"] for g in data.get("groups", [])}
    rows = []
    for card in data.get("cards", []):
        rows.append(
            [
                card.get("index", 0) + 1,
                groups.get(card.get("group"), card.get("group", "")),
                card.get("title", ""),
                card.get("summary", ""),
                " · ".join(card.get("tags", []) or []),
                " · ".join(card.get("badges", []) or []),
                "https://stargateedu.co.kr" + card.get("href", "") if card.get("href", "").startswith("/") else card.get("href", ""),
            ]
        )
    wb, ws = new_book(sheet, source)
    write_sheet(ws, ["번호", "구분", "제목", "요약", "태그", "배지", "링크"], rows, {"요약": 70})
    meta = wb.create_sheet("출처")
    write_sheet(
        meta,
        ["항목", "값"],
        [
            ["카탈로그", data.get("title", "")],
            ["원본", "https://stargateedu.co.kr" + data.get("source", "")],
            ["카드 수", data.get("count", len(rows))],
            ["생성 시각", data.get("generated_at", "")],
            ["내려받은 날짜", "2026-12-12"],
        ],
    )
    return save(wb, name)


def ai_financials():
    data = load_json("strategy/ai-financials/data.json")
    rows = []
    for company in data.get("companies", []):
        base = company.get("name") or ""
        for period in company.get("quarters", []) or []:
            rows.append(
                [
                    base,
                    company.get("service", ""),
                    "상장" if company.get("isPublic") else "비상장",
                    period.get("quarter", ""),
                    period.get("status", ""),
                    period.get("revenue"),
                    period.get("operatingIncome"),
                    period.get("netIncome"),
                    period.get("operatingCashFlow"),
                    period.get("cash") or period.get("cashAndEquivalents"),
                    period.get("totalAssets"),
                    period.get("equity") or period.get("totalEquity"),
                    period.get("capex"),
                    period.get("notes", ""),
                ]
            )
    wb, ws = new_book("AI기업재무", "strategy/ai-financials")
    write_sheet(
        ws,
        ["회사", "서비스", "구분", "분기", "공시 상태", "매출", "영업이익", "순이익", "영업현금흐름", "현금성자산", "자산총계", "자본총계", "설비투자", "비고"],
        rows,
        {"회사": 22, "서비스": 16, "비고": 40},
    )
    meta = wb.create_sheet("기준·출처")
    write_sheet(
        meta,
        ["항목", "값"],
        [
            ["기준일", data.get("asOf", "")],
            ["단위", data.get("unit", "")],
            ["방법론", "\n".join(data.get("methodology", []))],
            ["출처", "https://stargateedu.co.kr/strategy/ai-financials/"],
        ],
        {"값": 110},
    )
    return save(wb, "03-ai-financials.xlsx")


def bestsellers():
    data = load_json("strategy/bestseller-2026/data.json")
    rows = [[r.get("s"), r.get("m"), r.get("r"), r.get("t"), r.get("a"), r.get("p"), r.get("o"), r.get("c")] for r in data.get("rows", [])]
    wb, ws = new_book("베스트셀러", "strategy/bestseller-2026")
    write_sheet(ws, ["서점", "기준월", "순위", "제목", "저자", "출판사", "분류(원본)", "분류(정규화)"], rows, {"제목": 46, "저자": 24})
    meta = wb.create_sheet("기준")
    write_sheet(meta, ["항목", "값"], [["갱신", data.get("updated", "")], ["교보 기준월", data.get("kyobo_last", "")], ["영풍 기준월", data.get("yp_last", "")], ["출처", "https://stargateedu.co.kr/strategy/bestseller-2026/"]])
    return save(wb, "04-bestseller-2026.xlsx")


def startups():
    data = load_json("research/startup-industries/data.json")
    wb = Workbook()
    first = True
    for key, label in (("corporation", "법인"), ("soleProprietor", "개인사업자")):
        rows = data.get("datasets", {}).get(key) or []
        ws = wb.active if first else wb.create_sheet()
        ws.title = label
        months = [f"{i}월" for i in range(1, 10)]
        headers = ["순위", "업종", "상반기", "3분기", *months, "1~9월 합계", "2025 연간", "2025 상반기", "KSIC"]
        table = []
        for r in rows:
            table.append([
                r.get("rank"), r.get("name"), r.get("h1"), r.get("q3"),
                *(r.get("months") or [None] * 9),
                r.get("sum"), r.get("year2025"), r.get("h12025"), r.get("ksic"),
            ])
        write_sheet(ws, headers, table, {"업종": 30})
        first = False
    meta = wb.create_sheet("기준·출처")
    write_sheet(meta, ["항목", "값"], [["기준일", data.get("asOf", "")], ["출처", data.get("source", "")], ["화면", "https://stargateedu.co.kr/research/startup-industries/"]])
    return save(wb, "05-startup-industries.xlsx")


def crime():
    data = load_json("research/crime-statistics/data/분기 통계.json")
    rows = []
    for quarter in data.get("quarters", []):
        for record in data.get("records", {}).get(quarter, []):
            rows.append([quarter] + list(record))
    wb, ws = new_book("범죄통계", "research/crime-statistics")
    write_sheet(ws, ["분기"] + data.get("columns", []), rows, {"죄종": 22})
    meta = wb.create_sheet("기준·출처")
    write_sheet(meta, ["항목", "값"], [["분기", ", ".join(data.get("quarters", []))], ["출처", "https://stargateedu.co.kr/research/crime-statistics/"]])
    return save(wb, "06-crime-statistics.xlsx")


def airport():
    data = load_json("research/airport-congestion/data/latest.json")
    wb = Workbook()
    ws = wb.active
    ws.title = "탑승객 예측"
    rows = []
    for day in ("today", "tomorrow"):
        for slot in data.get("forecast", {}).get(day, []):
            rows.append([day, slot.get("atime"), slot.get("t1sumset1"), slot.get("t1sumset2"), slot.get("t2sumset1"), slot.get("t2sumset2")])
    write_sheet(ws, ["구분", "시간대", "T1 입국장", "T1 출국장", "T2 입국장", "T2 출국장"], rows)
    ws2 = wb.create_sheet("출국장 대기")
    waiting = []
    for row in data.get("waiting", []):
        waiting.append([row.get("terminal"), row.get("gate") or row.get("zone"), row.get("wait_minutes") or row.get("waiting"), row.get("updated_at") or row.get("time")])
    write_sheet(ws2, ["터미널", "게이트/구역", "대기(분)", "기준 시각"], waiting)
    meta = wb.create_sheet("기준·출처")
    write_sheet(meta, ["항목", "값"], [["생성 시각(KST)", data.get("generated_at_kst", "")], ["출처", data.get("source", "")], ["화면", "https://stargateedu.co.kr/research/airport-congestion/"]])
    return save(wb, "07-airport-congestion.xlsx")


def marriages():
    data = load_json("research/monthly-marriages/data.json")
    rows = [[r.get("ym"), r.get("marriages"), r.get("yoyPct"), r.get("status")] for r in data.get("series", [])]
    wb, ws = new_book("혼인통계", "research/monthly-marriages")
    write_sheet(ws, ["연월", "혼인 건수", "전년동월비(%)", "확정 여부"], rows)
    meta = wb.create_sheet("기준·출처")
    write_sheet(meta, ["항목", "값"], [["기준월", data.get("dataPeriod", "")], ["공표일", data.get("sourcePublishedAt", "")], ["단위", data.get("unit", "")], ["기준", data.get("basis", "")], ["출처", data.get("sourceUrl", "")]], {"값": 90})
    return save(wb, "08-monthly-marriages.xlsx")


def household():
    data = load_json("research/korea-challenges/household-data.json")
    rows = []
    for metric in data.get("metrics", []):
        for point in metric.get("values", []) or []:
            rows.append([
                metric.get("label"),
                metric.get("unit"),
                metric.get("denominator"),
                point.get("surveyYear"),
                point.get("period"),
                point.get("value"),
                point.get("raw"),
            ])
    wb, ws = new_book("가계금융복지", "research/korea-challenges")
    write_sheet(ws, ["지표", "단위", "대상", "조사연도", "기준 시점", "값", "원값"], rows, {"지표": 34, "대상": 22})
    meta = wb.create_sheet("기준·출처")
    write_sheet(meta, ["항목", "값"], [["공표일", data.get("publishedOn", "")], ["자산·부채 기준일", data.get("assetsDebtsAsOf", "")], ["화면", "https://stargateedu.co.kr/research/korea-challenges/"]])
    return save(wb, "09-household-finance.xlsx")


def copy_existing(rel: str, name: str):
    src = ROOT / rel
    dst = OUT / name
    shutil.copyfile(src, dst)
    return dst


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    files: list[dict] = []

    def add(path: Path, title: str, note: str):
        files.append({"file": path.name, "title": title, "note": note, "bytes": path.stat().st_size})

    add(catalog_book("assets/data/strategy-catalog.json", "전략 카탈로그", "strategy/index.html", "01-strategy-catalog.xlsx"), "전략 카탈로그 44", "전략 인사이트 44개 카드의 제목·요약·태그·링크")
    add(catalog_book("assets/data/research-catalog.json", "연구 카탈로그", "research/index.html", "02-research-catalog.xlsx"), "연구 카탈로그 69", "연구 대시보드 69개 카드의 제목·요약·태그·링크")
    add(ai_financials(), "AI 기업 재무", "AI 운영사 10곳의 분기 매출·이익·현금흐름 스냅샷")
    add(bestsellers(), "베스트셀러 2026", "교보·영풍 월별 20위 400행")
    add(startups(), "창업 산업 구조", "법인·개인사업자 업종별 월별 창업 수")
    add(crime(), "범죄 통계", "2025Q3~2026Q3 대분류·죄종별 발생·검거")
    add(airport(), "공항 혼잡", "인천공항 시간대별 탑승객 예측과 출국장 대기")
    add(marriages(), "월별 혼인 통계", "29개월 혼인 건수와 전년동월비")
    add(household(), "가계금융복지", "2026 가계금융복지조사 핵심 지표")
    add(copy_existing("court-auction/output/법원경매_주택_2026.xlsx", "10-court-auction-house.xlsx"), "법원경매 주택 2026", "법원경매 주택 물건 목록(사이트 수집분)")
    add(copy_existing("court-auction/output/법원경매_상업용_2026.xlsx", "11-court-auction-commercial.xlsx"), "법원경매 상업용 2026", "법원경매 상업용 물건 목록")
    add(copy_existing("research/startup-industries/downloads/sole-proprietors-2026-jan-sep.xlsx", "12-startup-sole-proprietors.xlsx"), "창업 개인사업자 원표", "중소벤처기업부 개인사업자 창업 원표(2026 1~9월)")
    add(copy_existing("research/startup-industries/downloads/corporations-2026-jan-sep.xlsx", "13-startup-corporations.xlsx"), "창업 법인 원표", "중소벤처기업부 법인 창업 원표(2026 1~9월)")

    manifest = {
        "version": "2026-12-12",
        "label": "Pro 엑셀 13종",
        "generated_by": "scripts/build-pro-excel-2026-12.py",
        "files": files,
    }
    (OUT / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    total = sum(f["bytes"] for f in files)
    print(f"{len(files)} files, {total/1024:.0f} KB")


if __name__ == "__main__":
    main()
