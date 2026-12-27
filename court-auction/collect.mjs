#!/usr/bin/env node

import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import sourceStatus from "./source-status.cjs";
import {
  CourtAuctionHttpClient,
  getSaleNoticeDetail,
  searchSaleNotices,
} from "court-auction-notice-search";

const here = path.dirname(fileURLToPath(import.meta.url));
const NOTICE_ATTEMPTS = 3;
const NOTICE_RETRY_DELAY_MS = 5_000;
const DETAIL_ATTEMPTS = 2;
const DETAIL_RETRY_DELAY_MS = 4_000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function flushStreams() {
  const done = (stream) => new Promise((resolve) => stream.write("", resolve));
  return Promise.all([done(process.stdout), done(process.stderr)]);
}

// IP 차단·호출 예산 초과는 다시 시도해도 풀리지 않으므로 재시도하지 않는다.
export function isRetryable(error) {
  return !error || !["BLOCKED", "BUDGET_EXCEEDED"].includes(error.code);
}

export async function searchNoticesWithRetry(month, options = {}) {
  const {
    client,
    courtCode = "",
    attempts = NOTICE_ATTEMPTS,
    baseDelayMs = NOTICE_RETRY_DELAY_MS,
    wait = sleep,
    search = searchSaleNotices,
  } = options;
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const result = await search({ date: month, courtCode, bidType: "date", client });
      if (result && Array.isArray(result.items) && result.items.length) return result;
      lastError = null;
      console.warn(`::warning::${month} 매각공고 0건 (시도 ${attempt}/${attempts})`);
    } catch (error) {
      if (!isRetryable(error)) throw error;
      lastError = error;
      console.warn(`::warning::매각공고 목록 조회 실패 (시도 ${attempt}/${attempts}): ${error.message}`);
    }
    if (attempt < attempts) {
      await wait(baseDelayMs * attempt);
      client.resetSession();
    }
  }
  if (lastError) throw lastError;
  return { items: [] };
}

export async function getDetailWithRetry(notice, options = {}) {
  const {
    client,
    attempts = DETAIL_ATTEMPTS,
    baseDelayMs = DETAIL_RETRY_DELAY_MS,
    wait = sleep,
    detail: fetchDetail = getSaleNoticeDetail,
  } = options;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fetchDetail(notice, { client });
    } catch (error) {
      if (attempt >= attempts || !isRetryable(error)) throw error;
      console.warn(
        `::warning::공고 상세 조회 실패 (시도 ${attempt}/${attempts}) ${notice.courtName} ${notice.saleDate}: ${error.message}`,
      );
      await wait(baseDelayMs * attempt);
      client.resetSession();
    }
  }
  throw new Error("공고 상세 조회 재시도에 도달할 수 없습니다.");
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const now = new Date();
  const month =
    !args.month || args.month === "current"
      ? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`
      : normalizeMonth(args.month);

  const client = new CourtAuctionHttpClient({
    timeoutMs: 30_000,
    minDelayMs: 2_500,
    jitterMs: 1_000,
    maxCallsPerSession: 40,
  });
  const changes = {withdrawn: new Set(), corrections: new Map()};
  const postJson = client.postJson.bind(client);
  client.postJson = async (...request) => {
    const raw = await postJson(...request);
    if (request[0] === "noticeDetail") {
      const status = sourceStatus.readChanges(raw);
      for (const key of status.withdrawn) changes.withdrawn.add(key);
      for (const [key, note] of status.corrections) changes.corrections.set(key, note);
    }
    return raw;
  };

  console.log(`[1/3] ${month} 대한민국법원 매각공고 목록 조회`);
  const notices = await searchNoticesWithRetry(month, { client, courtCode: args.court || "" });
  if (!notices.items.length) {
    console.warn(
      `::warning::${month}에 조회된 매각공고가 없습니다. 기존 court-auction 데이터를 유지하고 종료합니다. ` +
        "(월 마지막 주처럼 남은 매각기일 공고가 없을 때 정상적으로 나타날 수 있습니다.)",
    );
    await flushStreams();
    return 0;
  }

  console.log(`[2/3] 공고 ${notices.items.length}건의 물건 상세 파싱`);
  const rawItems = [];
  for (let index = 0; index < notices.items.length; index += 1) {
    const notice = notices.items[index];
    const detail = await getDetailWithRetry(notice, { client });
    for (const item of detail.items) rawItems.push({ notice, item });
    console.log(
      `  ${index + 1}/${notices.items.length} ${notice.courtName} ${notice.saleDate} · ${detail.items.length}건`,
    );
  }

  const seen = new Set();
  const parsedRecords = rawItems
    .map(({ notice, item }) => normalizeRecord(notice, item))
    .filter((record) => {
      const key = `${record.법원코드}:${record.사건번호}:${record.물건번호}:${record.매각기일}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return record.구분 !== "기타";
    });
  const reconciled = sourceStatus.applyChanges(parsedRecords, changes);
  const records = reconciled.records;

  const generatedAt = new Date().toISOString();
  const commonMeta = {
    generated_at: generatedAt,
    source: "대한민국법원 법원경매정보 매각공고·상세 파싱",
    parser: "court-auction-notice-search@0.3.3",
    requested_month: month,
    basis: "매각기일",
    notice_count: notices.items.length,
    is_sample: false,
    withdrawnExcluded: reconciled.excluded,
    correctedNoticeItems: reconciled.corrected,
  };

  for (const category of ["주택", "상업용"]) {
    const categoryRecords = records
      .filter((record) => record.구분 === category)
      .sort((a, b) => b.매각기일.localeCompare(a.매각기일));
    const payload = {
      meta: {
        ...commonMeta,
        source_url: "https://www.courtauction.go.kr/pgj/index.on",
        courts: [...new Set(categoryRecords.map(record => record.법원))].sort(),
        coverage: "반환된 공고의 물건만 포함. 전국·월 전수 미확인.",
        partial: true,
        category,
        count: categoryRecords.length,
        months: [...new Set(categoryRecords.map((record) => record.매각기일.slice(0, 7)))].sort(),
      },
      records: categoryRecords,
    };
    const filename = category === "주택" ? "data.json" : "data_commercial.json";
    await writeFile(path.join(here, filename), JSON.stringify(payload, null, 2), "utf8");
    console.log(`  ${filename}: 실제 ${category} ${categoryRecords.length}건`);
  }

  console.log(`[3/3] 완료 · 총 ${records.length}건 · 생성 ${generatedAt}`);
  return 0;
}

function parseArgs(tokens) {
  const result = {};
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token.startsWith("--")) continue;
    const [rawKey, inlineValue] = token.slice(2).split("=", 2);
    const value =
      inlineValue ??
      (tokens[index + 1] && !tokens[index + 1].startsWith("--")
        ? tokens[++index]
        : true);
    result[rawKey] = value;
  }
  return result;
}

function normalizeMonth(value) {
  const compact = String(value).replace(/\D/g, "");
  if (!/^\d{6}$/.test(compact)) {
    throw new Error("--month는 YYYY-MM 형식이어야 합니다.");
  }
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

function normalizeRecord(notice, item) {
  const address = cleanAddress(item.address);
  const appraisal = Number(item.appraisedPrice) || 0;
  const minimum = Number(item.minimumSalePrice) || 0;
  return {
    구분: classifyUsage(item.usage),
    사건번호: cleanText(item.caseNumber),
    법원: notice.courtName || "",
    법원코드: notice.courtCode || "",
    담당계: notice.judgeDeptName || "",
    물건번호: String(item.itemSeq || ""),
    용도: cleanText(item.usage),
    시도: address.split(/\s+/)[0] || "",
    소재지: address,
    감정가: appraisal,
    최저매각가: minimum,
    최저가율: appraisal > 0 ? Number(((minimum / appraisal) * 100).toFixed(1)) : 0,
    매각기일: notice.saleDate || "",
    매각장소: notice.salePlace || "",
    입찰시간: notice.saleTimes?.join(", ") || "",
    비고: cleanText(item.remarks),
    실거래조회지역: extractLegalDong(address),
  };
}

function cleanText(value) {
  return String(value || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanAddress(value) {
  return cleanText(value).split("[상세내역]")[0].trim();
}

function extractLegalDong(address) {
  const tokens = address.replaceAll(",", " ").split(/\s+/).filter(Boolean);
  const placeIndex = tokens.findIndex((token) => /[읍면동리]$/.test(token));
  if (placeIndex < 0) return "";
  return tokens.slice(0, placeIndex + 1).join(" ");
}

function classifyUsage(usage) {
  const text = cleanText(usage);
  if (/(아파트|다세대|연립|빌라|단독|다가구|주택)/.test(text)) return "주택";
  if (/(근린|상가|점포|사무|업무|판매|숙박|오피스텔|목욕)/.test(text)) return "상업용";
  return "기타";
}

const isEntryPoint = process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntryPoint) {
  process.exitCode = await main();
}
