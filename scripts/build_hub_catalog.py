#!/usr/bin/env python3
"""허브 카드 카탈로그(JSON) 생성기.

`/strategy/`, `/research/`, 홈(`/`)의 카드 마크업에서 데이터를 뽑아
`assets/data/*-catalog.json`을 만든다. 이 JSON은 사이트의 실시간 탐색
패널(`assets/hub-live.js`)이 읽어 지표·차트·통합 검색·상세 보기를
렌더링하는 데이터 계층이다(추후 인증/백엔드 분리 시 그대로 API 응답으로
쓸 수 있게 카드 단위로 정규화한다).

사용법
    python3 scripts/build_hub_catalog.py            # JSON 갱신
    python3 scripts/build_hub_catalog.py --check     # HTML과 JSON이 어긋나면 종료코드 1
"""

from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import re
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "assets" / "data"

TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")


def text(fragment: str) -> str:
    """태그를 걷어내고 공백을 정리한 순수 텍스트."""
    if not fragment:
        return ""
    plain = TAG_RE.sub(" ", fragment)
    plain = html.unescape(plain)
    return WS_RE.sub(" ", plain).strip()


def attr(opening_tag: str, name: str) -> str:
    match = re.search(r"\b%s\s*=\s*\"([^\"]*)\"" % re.escape(name), opening_tag)
    return html.unescape(match.group(1)) if match else ""


def slugify(value: str) -> str:
    value = unicodedata.normalize("NFKC", value).strip().lower()
    value = re.sub(r"^https?://[^/]+", "", value)
    value = re.sub(r"[?#].*$", "", value)
    value = value.strip("/")
    value = re.sub(r"[^0-9a-z가-힣]+", "-", value)
    return re.sub(r"-{2,}", "-", value).strip("-") or "index"


def first(match, group: int = 1) -> str:
    return text(match.group(group)) if match else ""


# ---------------------------------------------------------------- hub pages
HUB_PAGES = [
    {
        "hub": "strategy",
        "title": "전략 인사이트",
        "source": "strategy/index.html",
        "card_re": r"<a class=\"project[^\"]*\"[^>]*\bdata-card\b[^>]*>.*?</a>",
    },
    {
        "hub": "research",
        "title": "연구 대시보드",
        "source": "research/index.html",
        "card_re": r"<a class=\"project[^\"]*\"[^>]*\bdata-card\b[^>]*>.*?</a>",
    },
]

GROUP_RE = re.compile(
    r"<details[^>]*\bdata-card-group\b[^>]*\bid=\"([^\"]+)\"[^>]*>(.*?)</summary>",
    re.S,
)


def parse_groups(source_html: str) -> list[dict]:
    groups = []
    for match in GROUP_RE.finditer(source_html):
        opening = source_html[match.start(): source_html.find(">", match.start()) + 1]
        body = match.group(2)
        title_m = re.search(r"<strong>(.*?)</strong>", body, re.S)
        desc_m = re.search(r"</strong>\s*<span>(.*?)</span>", body, re.S)
        groups.append(
            {
                "id": match.group(1),
                "title": text(title_m.group(1)) if title_m else match.group(1),
                "description": text(desc_m.group(1)) if desc_m else "",
                "lane": attr(opening, "data-lane"),
                "start": match.start(),
            }
        )
    return groups


def group_for(groups: list[dict], position: int) -> dict | None:
    found = None
    for group in groups:
        if group["start"] < position:
            found = group
        else:
            break
    return found


def parse_hub_card(block: str, opening: str, index: int, hub: str, group: dict | None) -> dict:
    visual_m = re.search(r"<div class=\"visual\"[^>]*style=\"([^\"]*)\"[^>]*>(.*?)</div>", block, re.S)
    meta_m = re.search(r"<div class=\"meta\">(.*?)</div>", block, re.S)
    title_m = re.search(r"<h3>(.*?)</h3>", block, re.S)
    summary_m = re.search(r"<p>(.*?)</p>", block, re.S)
    footer_m = re.search(r"<div class=\"project-footer\">\s*<span>(.*?)</span>\s*<b>(.*?)</b>", block, re.S)
    href = attr(opening, "href")
    badges = [text(p) for p in re.findall(r"<span class=\"pill[^\"]*\">(.*?)</span>", meta_m.group(1), re.S)] if meta_m else []
    categories = attr(opening, "data-category").split()
    primary = attr(opening, "data-primary")
    return {
        "id": slugify(href),
        "index": index,
        "href": href,
        "external": bool(attr(opening, "target") == "_blank" or re.match(r"^https?://", href)),
        "title": first(title_m),
        "summary": first(summary_m),
        "badges": [b for b in badges if b],
        "tags": [t for t in [first(footer_m, 1)] if t],
        "action": first(footer_m, 2),
        "emoji": text(visual_m.group(2)) if visual_m else "",
        "visual": html.unescape(visual_m.group(1)) if visual_m else "",
        "categories": categories,
        "primary": primary,
        "group": group["id"] if group else "",
        "group_title": group["title"] if group else "",
        "lane": group["lane"] if group else "",
    }


def build_hub(page: dict) -> dict:
    path = ROOT / page["source"]
    source_html = path.read_text(encoding="utf-8")
    groups = parse_groups(source_html)
    cards = []
    for index, match in enumerate(re.finditer(page["card_re"], source_html, re.S)):
        block = match.group(0)
        opening = block[: block.find(">") + 1]
        group = group_for(groups, match.start())
        cards.append(parse_hub_card(block, opening, index, page["hub"], group))

    group_rows = []
    for group in groups:
        members = [card for card in cards if card["group"] == group["id"]]
        group_rows.append(
            {
                "id": group["id"],
                "title": group["title"],
                "description": group["description"],
                "lane": group["lane"],
                "count": len(members),
                "primary": sorted({card["primary"] for card in members if card["primary"]}),
            }
        )

    return {
        "$comment": "scripts/build_hub_catalog.py가 %s에서 생성합니다. 직접 고치지 말고 원본 마크업을 고친 뒤 스크립트를 실행하세요." % page["source"],
        "hub": page["hub"],
        "title": page["title"],
        "source": page["source"],
        "count": len(cards),
        "group_count": len([g for g in group_rows if g["count"]]),
        "groups": [g for g in group_rows if g["count"]],
        "cards": cards,
    }


# ------------------------------------------------------------------- portal
PROJ_RE = re.compile(r"<a class=\"proj\"[^>]*>.*?</a>", re.S)


def build_portal() -> dict:
    source_html = (ROOT / "index.html").read_text(encoding="utf-8")
    cards = []
    for index, match in enumerate(PROJ_RE.finditer(source_html)):
        block = match.group(0)
        opening = block[: block.find(">") + 1]
        title_m = re.search(r"<div class=\"ttl\">(.*?)</div>", block, re.S)
        sub_m = re.search(r"<div class=\"sub\">(.*?)</div>", block, re.S)
        badge_m = re.search(r"<div class=\"badge\">(.*?)</div>", block, re.S)
        tag_m = re.search(r"<span class=\"tag\">(.*?)</span>", block, re.S)
        go_m = re.search(r"<span class=\"go\">(.*?)</span>", block, re.S)
        emoji_m = re.search(r"<span class=\"emo\">(.*?)</span>", block, re.S)
        href = attr(opening, "href")
        category = attr(opening, "data-project-category")
        cards.append(
            {
                "id": slugify(href or first(title_m)),
                "index": index,
                "href": href,
                "external": bool(attr(opening, "target") == "_blank" or re.match(r"^https?://", href)),
                "title": first(title_m),
                "summary": first(sub_m),
                "badges": [b for b in [first(badge_m)] if b],
                "tags": [t for t in [first(tag_m)] if t],
                "action": first(go_m),
                "emoji": first(emoji_m),
                "categories": [category] if category else [],
                "primary": category,
                "group": slugify(category) if category else "portal",
                "group_title": category or "프로젝트",
                "lane": "",
            }
        )
    categories: dict[str, int] = {}
    for card in cards:
        for category in card["categories"]:
            categories[category] = categories.get(category, 0) + 1
    return {
        "$comment": "scripts/build_hub_catalog.py가 index.html에서 생성합니다.",
        "hub": "portal",
        "title": "스타게이트에듀 포털",
        "source": "index.html",
        "count": len(cards),
        "group_count": len(categories),
        "groups": [
            {"id": slugify(name), "title": name, "description": "", "lane": "", "count": count, "primary": []}
            for name, count in sorted(categories.items(), key=lambda item: -item[1])
        ],
        "cards": cards,
    }


def build_all() -> dict[str, dict]:
    catalogs = {page["hub"]: build_hub(page) for page in HUB_PAGES}
    catalogs["portal"] = build_portal()
    stamp = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    for catalog in catalogs.values():
        catalog["generated_at"] = stamp
    return catalogs


def serialize(catalog: dict) -> str:
    return json.dumps(catalog, ensure_ascii=False, indent=1) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="파일을 쓰지 않고 HTML과 JSON의 일치 여부만 검사합니다")
    args = parser.parse_args()

    catalogs = build_all()
    changed = []
    for hub, catalog in catalogs.items():
        target = DATA_DIR / ("%s-catalog.json" % hub)
        payload = serialize(catalog)
        previous = target.read_text(encoding="utf-8") if target.exists() else ""
        # generated_at만 다른 경우는 변경으로 보지 않는다.
        def strip_stamp(value: str) -> str:
            return re.sub(r"\"generated_at\": \"[^\"]*\"", "", value)

        if args.check:
            if strip_stamp(previous) != strip_stamp(payload):
                changed.append("%s (HTML %d cards)" % (target.relative_to(ROOT), catalog["count"]))
            continue
        if strip_stamp(previous) == strip_stamp(payload):
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(payload, encoding="utf-8")
        changed.append("%s (%d cards)" % (target.relative_to(ROOT), catalog["count"]))

    if args.check:
        if changed:
            print("카탈로그 JSON이 HTML과 다릅니다. `python3 scripts/build_hub_catalog.py`로 다시 만드세요:")
            for row in changed:
                print(" -", row)
            return 1
        print("카탈로그 JSON이 HTML과 일치합니다.")
        return 0

    if changed:
        print("갱신:")
        for row in changed:
            print(" -", row)
    else:
        print("변경 없음")
    return 0


if __name__ == "__main__":
    sys.exit(main())
