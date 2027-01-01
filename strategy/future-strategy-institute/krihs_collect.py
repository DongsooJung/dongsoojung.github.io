"""Collect public KRIHS report metadata from the official catalogue."""
import argparse
import json
import re
import time
from datetime import date, datetime, timezone
from html import unescape
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen

SOURCE = "https://www.krihs.re.kr/krihsLibraryReport/reportList.es"
LIBRARY = "https://library.krihs.re.kr"
MID = "a10102000000"
OUTPUT = Path(__file__).resolve().with_name("krihs-reports.json")


def text(fragment):
    return " ".join(unescape(re.sub(r"<[^>]*>", "", fragment)).split())


def field(item, tag, css_class):
    match = re.search(
        rf'<{tag}\b[^>]*class="{css_class}"[^>]*>(.*?)</{tag}>',
        item, re.S
    )
    if not match:
        raise ValueError(f"Missing field: {css_class}")
    value = re.sub(r'<strong\b[^>]*class="label"[^>]*>.*?</strong>', "", match[1], flags=re.S)
    return text(value)


def parse_reports(html):
    listing = re.search(r'<ul\b[^>]*class="blog_list"[^>]*>(.*?)</ul>', html, re.S)
    if not listing:
        raise ValueError("Official report list markup not found")
    items = re.findall(r"<li\b[^>]*>(.*?)</li>", listing[1], re.S)
    if not items:
        raise ValueError("Empty report list: previous data preserved")
    reports = []
    for item in items:
        target = re.search(
            r"viewCntAdd\('RPT','kr-(\d+)','(/library/\d+/contents/\d+)'\)", item
        )
        title = re.search(r'<strong\b[^>]*class="title"[^>]*>(.*?)</strong>', item, re.S)
        if not target or not title:
            raise ValueError("Missing report ID or title")
        category = re.search(r'<span\b[^>]*class="icon\s+[^"]+"[^>]*>(.*?)</span>', title[1], re.S)
        title_text = text(re.sub(r'<span\b[^>]*class="icon\s+[^"]+"[^>]*>.*?</span>', "", title[1], flags=re.S))
        published = field(item, "span", "date")
        date.fromisoformat(published)
        authors = field(item, "p", "author")
        number = field(item, "span", "name")
        if not title_text or not authors or not number:
            raise ValueError("Missing mandatory metadata")
        if target[1] != target[2].rsplit("/", 1)[-1]:
            raise ValueError("Report ID does not match the detail URL")
        download = re.search(r'<a href="(https://library\.krihs\.re\.kr/library/api/media\?[^"]+)"[^>]*>다운로드', item)
        reports.append({
            "id": target[1],
            "title": title_text,
            "authors": authors,
            "report_number": number,
            "category": text(category[1]) if category else number.split()[0],
            "published_date": published,
            "url": LIBRARY + target[2],
            "download_url": unescape(download[1]) if download else None,
        })
    if len({report["id"] for report in reports}) != len(reports):
        raise ValueError("Duplicate report IDs in source page")
    return reports


def fetch_page(page):
    query = urlencode({"mid": MID, "list_cnt": 20, "pageIndex": page})
    request = Request(
        f"{SOURCE}?{query}",
        headers={"User-Agent": "STARGATE research catalogue/1.0 (support@stargateedu.co.kr)"}
    )
    with urlopen(request, timeout=30) as response:
        if response.status != 200:
            raise ValueError(f"Unexpected HTTP status {response.status}")
        return response.read().decode("utf-8")


def collect(previous, get_page, collected_at):
    previous_reports = {report["id"]: report for report in previous.get("reports", [])}
    observed = {}
    pages = 0
    # Scan at least two pages, extending when a burst of releases pushes our prior
    # snapshot off the first two pages. Keep the old archive on any fetch/parse error.
    for page in range(1, 11):
        reports = parse_reports(get_page(page))
        if any(report["id"] in observed for report in reports):
            raise ValueError("Repeated report IDs across pages; pagination failed")
        for report in reports:
            observed[report["id"]] = report
        pages = page
        if len(reports) < 20:
            break
        if page >= 2 and (not previous_reports or any(report_id in previous_reports for report_id in observed)):
            break
        time.sleep(0.5)
    if previous_reports and not (previous_reports.keys() & observed.keys()) and pages == 10:
        raise ValueError("No overlap with previous snapshot after 10 pages; manual backfill needed")
    combined = dict(previous_reports)
    for report_id, report in observed.items():
        first_seen = previous_reports.get(report_id, {}).get("first_seen", collected_at)
        combined[report_id] = {**report, "first_seen": first_seen}
    new_count = len(observed.keys() - previous_reports.keys())
    return {
        "source": SOURCE + "?mid=" + MID,
        "institution": "국토연구원",
        "collected_at": collected_at,
        "pages_scanned": pages,
        "observed_count": len(observed),
        "new_count": new_count,
        "total_count": len(combined),
        "reports": sorted(combined.values(), key=lambda r: (r["published_date"], r["first_seen"], int(r["id"])), reverse=True),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=OUTPUT)
    parser.add_argument("--fixture", type=Path, nargs="+", help="Use saved source pages for offline verification")
    args = parser.parse_args()
    previous = json.loads(args.output.read_text(encoding="utf-8")) if args.output.exists() else {}
    if args.fixture:
        def get_page(page):
            return args.fixture[page - 1].read_text(encoding="utf-8-sig")
    else:
        get_page = fetch_page
    collected_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    data = collect(previous, get_page, collected_at)
    temporary = args.output.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(args.output)
    print(f"Collected {data['observed_count']} records across {data['pages_scanned']} pages; {data['new_count']} new, {data['total_count']} archived")


if __name__ == "__main__":
    main()
