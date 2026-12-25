import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { retryWithBackoff, loadExistingData, validateData } from '../.github/lib/collector-utils.mjs';

const ENDPOINT = 'https://apis.data.go.kr/B552735/kisedKstartupService01/getAnnouncementInformation01';
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
// Node 내장 fetch(undici)의 기본 TCP connectTimeout(10초) 하드캡을 피하기 위해
// 표준 node:https 요청을 쓰고 연결/응답 타임아웃을 명시적으로 30초로 둔다.
const REQUEST_TIMEOUT_MS = 30000;
const REQUEST_HEADERS = {
  Accept: 'application/json',
  'User-Agent': 'stargate-kstartup-daily/1.0',
};
const serviceKey = String(process.env.DATA_GO_KR_API_KEY || '').trim();

function createRequestError(message, code, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

export function errorCodeOf(error) {
  return error?.cause?.code || error?.code || 'UNKNOWN';
}

/**
 * 표준 node:https GET 헬퍼.
 * - IPv4 강제(family: 4)
 * - 연결/응답 타임아웃 timeoutMs (소켓 비활성 타임아웃 + 절대 마감 타이머)
 * - 비-2xx 응답은 `K-Startup HTTP <status>` 에러, JSON 파싱 실패는 별도 코드로 구분
 */
export function requestKStartupJson(url, { headers = REQUEST_HEADERS, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const target = url instanceof URL ? url : new URL(String(url));
    const transport = target.protocol === 'http:' ? http : https;
    let settled = false;
    let phase = 'connect';
    let deadline = null;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      fn(value);
    };

    const req = transport.get(target, { family: 4, headers, timeout: timeoutMs }, (res) => {
      phase = 'response';
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const status = res.statusCode ?? 0;
        const body = Buffer.concat(chunks).toString('utf8');
        if (status < 200 || status >= 300) {
          finish(reject, createRequestError(`K-Startup HTTP ${status}`, `KSTARTUP_HTTP_${status}`, {
            statusCode: status,
            bodyPreview: body.slice(0, 200),
          }));
          return;
        }
        try {
          finish(resolve, JSON.parse(body));
        } catch (cause) {
          finish(reject, createRequestError(`K-Startup JSON 파싱 실패 (HTTP ${status}): ${cause.message}`, 'KSTARTUP_INVALID_JSON', {
            cause,
            statusCode: status,
            bodyPreview: body.slice(0, 200),
          }));
        }
      });
      res.on('error', (error) => finish(reject, error));
    });

    deadline = setTimeout(() => {
      const error = createRequestError(`K-Startup ${phase} 타임아웃 (${timeoutMs}ms)`, 'KSTARTUP_TIMEOUT', { phase });
      req.destroy(error);
      finish(reject, error);
    }, timeoutMs);

    req.on('timeout', () => {
      const error = createRequestError(`K-Startup ${phase} 소켓 타임아웃 (${timeoutMs}ms)`, 'KSTARTUP_TIMEOUT', { phase });
      req.destroy(error);
      finish(reject, error);
    });
    req.on('error', (error) => finish(reject, error));
  });
}

function stripHtml(value) {
  return String(value ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeUrl(value) {
  let raw = String(value ?? '').trim();
  if (!raw) return '';
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw.replace(/^\/+/, '')}`;
  try {
    const url = new URL(raw);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function normalizeItem(item) {
  const normalized = {};
  for (const [key, value] of Object.entries(item || {})) {
    if (value == null) normalized[key] = '';
    else if (/url$/i.test(key)) normalized[key] = normalizeUrl(value);
    else if (key === 'pbanc_ctnt') normalized[key] = stripHtml(value).slice(0, 4000);
    else normalized[key] = typeof value === 'string' ? value.trim() : value;
  }
  return normalized;
}

function dateDigits(value) {
  const digits = String(value ?? '').replace(/[^0-9]/g, '').slice(0, 8);
  return digits.length === 8 ? digits : '';
}

function kstTodayDigits() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  return `${values.year}${values.month}${values.day}`;
}

function uniqueValues(items, field, split = false) {
  const values = new Set();
  for (const item of items) {
    const parts = split ? String(item[field] || '').split(',') : [String(item[field] || '')];
    for (const part of parts) if (part.trim()) values.add(part.trim());
  }
  return [...values].sort((a, b) => a.localeCompare(b, 'ko'));
}

async function fetchPage(page) {
  return retryWithBackoff(
    async () => {
      try {
        const url = new URL(ENDPOINT);
        url.searchParams.set('ServiceKey', /%[0-9A-Fa-f]{2}/.test(serviceKey) ? decodeURIComponent(serviceKey) : serviceKey);
        url.searchParams.set('returnType', 'json');
        url.searchParams.set('page', String(page));
        url.searchParams.set('perPage', String(PAGE_SIZE));
        url.searchParams.set('cond[rcrt_prgs_yn::EQ]', 'Y');
        const payload = await requestKStartupJson(url, { headers: REQUEST_HEADERS, timeoutMs: REQUEST_TIMEOUT_MS });
        if (!payload || typeof payload !== 'object') {
          throw createRequestError(`K-Startup 응답 형식 오류 (type=${typeof payload})`, 'KSTARTUP_INVALID_PAYLOAD');
        }
        return {
          items: Array.isArray(payload.data) ? payload.data.map(normalizeItem) : [],
          matchCount: payload.matchCount != null ? Number(payload.matchCount) : null,
          totalCount: Number(payload.totalCount || 0),
        };
      } catch (error) {
        console.warn(`K-Startup page ${page} 오류 코드: ${errorCodeOf(error)} (${error.message})`);
        throw error;
      }
    },
    { maxAttempts: 5, baseDelayMs: 3000, maxDelayMs: 20000, label: `K-Startup page ${page}` }
  );
}

async function main() {
  if (!serviceKey) throw new Error('DATA_GO_KR_API_KEY is required');

  const first = await fetchPage(1);
  const matchingCount = first.matchCount ?? first.totalCount;
  const pageCount = Math.max(1, Math.ceil(matchingCount / PAGE_SIZE));
  if (pageCount > MAX_PAGES) throw new Error(`Filtered result requires ${pageCount} pages; raise MAX_PAGES deliberately`);

  const pages = [first];
  for (let start = 2; start <= pageCount; start += 3) {
    const batch = [];
    for (let page = start; page < start + 3 && page <= pageCount; page += 1) batch.push(fetchPage(page));
    pages.push(...(await Promise.all(batch)));
  }

  const today = kstTodayDigits();
  const seen = new Set();
  const rawItems = pages.flatMap((page) => page.items).filter((item) => {
    const key = String(item.id || item.pbanc_sn || item.detl_pg_url || JSON.stringify(item));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (rawItems.length !== matchingCount) {
    throw new Error(`Incomplete upstream result: expected ${matchingCount}, received ${rawItems.length} unique rows`);
  }

  const items = rawItems
    .filter((item) => String(item.rcrt_prgs_yn || '').toUpperCase() === 'Y')
    .filter((item) => !dateDigits(item.pbanc_rcpt_end_dt) || dateDigits(item.pbanc_rcpt_end_dt) >= today)
    .sort((a, b) => (dateDigits(a.pbanc_rcpt_end_dt) || '99999999').localeCompare(dateDigits(b.pbanc_rcpt_end_dt) || '99999999'));

  const output = {
    ok: true,
    source: '창업진흥원 K-Startup 조회서비스',
    fetchedAt: new Date().toISOString(),
    upstreamMatchCount: matchingCount,
    poolCount: items.length,
    facets: {
      regions: uniqueValues(items, 'supt_regin'),
      categories: uniqueValues(items, 'supt_biz_clsfc'),
      stages: uniqueValues(items, 'biz_enyy', true),
    },
    items,
  };

  const here = path.dirname(fileURLToPath(import.meta.url));
  const outputPath = path.resolve(here, '../data/kstartup/latest.json');
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  const isValid = validateData(output, (data) => {
    return data.ok && Array.isArray(data.items) && data.items.length > 0;
  });

  if (!isValid) {
    console.warn('수집된 데이터가 유효하지 않습니다. 기존 파일을 유지합니다.');
    const existing = await loadExistingData(outputPath);
    if (existing) {
      console.log('기존 데이터 유지됨:', outputPath);
      return;
    }
    throw new Error('유효하지 않은 데이터이며 기존 파일도 없습니다.');
  }

  await fs.writeFile(outputPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  console.log(`Wrote ${items.length} active notices to ${outputPath}`);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch((error) => {
    console.error(`K-Startup 수집 최종 실패: ${error.message} (code=${errorCodeOf(error)})`);
    if (error.cause) {
      console.error(`K-Startup 최종 원인: ${error.cause.message} (code=${error.cause.code || errorCodeOf(error.cause)})`);
    }
    process.exitCode = 1;
  });
}
