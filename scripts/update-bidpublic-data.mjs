import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Agent, setGlobalDispatcher } from 'undici';
import { OPERATIONS, buildUrl, kstYmdHm, newestNotices, normalize, parsePayload } from './bidpublic-lib.mjs';
import { retryWithBackoff, loadExistingData, validateData } from '../.github/lib/collector-utils.mjs';

setGlobalDispatcher(new Agent({ connect: { timeout: 30000 } }));

const key = String(process.env.PPS_BIDPUBLIC_API_KEY || process.env.PPS_SCSBID_API_KEY || process.env.DATA_GO_KR_API_KEY || '').trim();
if (!key) throw new Error('PPS_BIDPUBLIC_API_KEY 또는 공통 조달청 인증키가 필요합니다.');

const now = new Date(); const start = new Date(now.getTime() - 30 * 86400000); const outputDir = resolve('data/bidpublic');
// 나라장터 입찰공고 API는 한 번에 5일을 넘는 조회구간을 거부한다(오류 07 입력범위값 초과).
// 2026-12-13 확인: 5일 구간은 정상, 6일 이상과 미래 시각 종료는 오류 07. numOfRows 최소값은 10.
const MAX_WINDOW_MS = 5 * 86400000;
const PAGE_SIZE = 100;
await mkdir(outputDir, { recursive: true });

let anyFailed = false;

async function fetchPage(config, pageNo, numOfRows, bgn, end) {
  return retryWithBackoff(
    async () => {
      const url = buildUrl(config.path, { pageNo, numOfRows, type: 'json', inqryDiv: 1, inqryBgnDt: kstYmdHm(bgn), inqryEndDt: kstYmdHm(end) }, key);
      const response = await fetch(url, { 
        headers: { Accept: 'application/json, text/xml, */*', 'User-Agent': 'stargate-bidpilot-collector/1.0' },
        signal: AbortSignal.timeout(45000),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`${config.label} 입찰공고 HTTP ${response.status}`);
      return parsePayload(text);
    },
    { maxAttempts: 4, baseDelayMs: 3000, label: `조달청 입찰공고 ${config.label} page ${pageNo}` }
  );
}

for (const [kind, config] of Object.entries(OPERATIONS)) {
  const outputPath = resolve(outputDir, `${kind}.json`);
  
  try {
    // 최근 30일을 5일 구간으로 나눠 최신 구간부터 조회해 최신 100건이 모이면 멈춘다.
    const normalized = [];
    let sourceTotalCount = 0;
    let chunkEnd = new Date(now);
    const chunkCount = Math.ceil((now - start) / MAX_WINDOW_MS);
    while (chunkEnd > start && normalized.length < PAGE_SIZE) {
      const chunkStart = new Date(Math.max(start.getTime(), chunkEnd.getTime() - MAX_WINDOW_MS));
      const probe = await fetchPage(config, 1, 10, chunkStart, chunkEnd);
      const chunkTotal = probe.totalCount || probe.items.length;
      sourceTotalCount += chunkTotal;
      if (chunkTotal > 0) {
        const lastPage = Math.max(1, Math.ceil(chunkTotal / PAGE_SIZE));
        for (let pageNo = lastPage; pageNo >= 1 && normalized.length < PAGE_SIZE; pageNo -= 1) {
          const page = await fetchPage(config, pageNo, PAGE_SIZE, chunkStart, chunkEnd);
          normalized.push(...page.items.map((row) => normalize(row, kind)));
        }
      }
      chunkEnd = new Date(chunkStart.getTime() - 60000);
    }
    const items = newestNotices(normalized, 100);
    if (!items.length) throw new Error(`${config.label}: 최신 100건이 비어 있음 — 기존 파일을 유지합니다`);
    const payload = { ok: true, kind, kindLabel: config.label, days: 30, snapshotLimit: 100, chunkDays: 5, chunkCount, rowCount: items.length, sourceTotalCount, sort: 'noticeAt-desc', items, source: '조달청 나라장터 입찰공고정보서비스', updatedAt: now.toISOString() };
    
    const isValid = validateData(payload, (data) => data.ok && Array.isArray(data.items));
    
    if (!isValid) {
      console.warn(`${config.label}: 유효하지 않은 데이터, 기존 파일 유지`);
      const existing = await loadExistingData(outputPath);
      if (existing) {
        console.log(`${config.label}: 기존 데이터 유지됨`);
        continue;
      } else {
        throw new Error(`${config.label}: 유효하지 않은 데이터이며 기존 파일도 없음`);
      }
    }
    
    await writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    console.log(`${config.label}: ${items.length}건`);
  } catch (error) {
    console.error(`${config.label} 수집 실패:`, error.message);
    anyFailed = true;
    const existing = await loadExistingData(outputPath);
    if (existing) {
      console.log(`${config.label}: 기존 데이터 유지됨 (수집 실패)`);
    } else {
      throw error;
    }
  }
}

if (anyFailed) {
  console.error('일부 카테고리 수집 실패 - 실패 알림을 위해 non-zero exit');
  process.exit(1);
}
