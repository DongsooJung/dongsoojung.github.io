// 이메일 뉴스레터 구독 — 홈페이지(stargateedu.co.kr)가 CORS로 호출하는 공개 API와
// Cloudflare Access 뒤의 관리자 API를 처리한다.
// 저장은 새 외부 서비스 없이 기존 VisitorAnalytics Durable Object('stargate-visitors-v1')의
// SQLite 테이블(newsletter_subscribers)에 한다. 시크릿·테이블 사전 생성·수동 배포는 필요 없다.
import { subscribeNewsletter, countNewsletterSubscribers, buildNewsletterReport } from './newsletter-store.mjs';

export const SUBSCRIBE_ORIGINS = new Set([
  'https://stargateedu.co.kr',
  'https://www.stargateedu.co.kr',
  'https://stargate.stargate8225.workers.dev'
]);
export const SUBSCRIBE_STORE_NAME = 'stargate-visitors-v1';
export const RATE_LIMIT_MAX = 20;
export const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const MAX_PAYLOAD = 4096;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const enc = new TextEncoder();

class SubscribeError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new SubscribeError(status, message); };

const json = (data, status = 200, headers = {}) => Response.json(data, {
  status,
  headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }
});

function corsResponse(request, response) {
  const origin = request.headers.get('origin');
  const headers = new Headers(response.headers);
  headers.set('Vary', 'Origin');
  if (origin && SUBSCRIBE_ORIGINS.has(origin)) headers.set('Access-Control-Allow-Origin', origin);
  return new Response(response.body, { status: response.status, headers });
}

/* ---------------------------------------------------------------- 입력값 */

export function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function validateSubscription(value, now = Date.now()) {
  if (typeof value.website === 'string' && value.website.trim()) fail(400, '요청을 처리할 수 없습니다.');
  const email = normalizeEmail(value.email);
  if (!email) fail(400, '이메일 주소를 입력해 주세요.');
  if (email.length > 254 || !EMAIL_RE.test(email)) fail(400, '이메일 주소를 확인해 주세요.');
  if (value.consent !== true) fail(400, '개인정보 수집·이용에 동의해 주세요.');
  const source = typeof value.source === 'string'
    ? value.source.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200)
    : '';
  const rawConsentAt = typeof value.consent_at === 'string' ? value.consent_at.trim() : '';
  const parsedConsentAt = rawConsentAt ? Date.parse(rawConsentAt) : NaN;
  // 동의 시각은 클라이언트 값을 쓰되, 형식이 이상하거나 서버 시각과 하루 이상 벌어지면 서버 시각으로 기록한다.
  const consent_at = Number.isFinite(parsedConsentAt) && Math.abs(parsedConsentAt - now) <= 24 * 60 * 60 * 1000
    ? new Date(parsedConsentAt).toISOString()
    : new Date(now).toISOString();
  return { email, source, consent_at };
}

async function readJson(request, limit = MAX_PAYLOAD) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) fail(415, 'JSON 요청이 필요합니다.');
  const reader = request.body?.getReader();
  if (!reader) fail(400, '입력 내용을 확인해 주세요.');
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); fail(413, '입력 내용이 너무 깁니다.'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of chunks) { bytes.set(part, offset); offset += part.length; }
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    if (!value || Array.isArray(value) || typeof value !== 'object') throw Error();
    return value;
  } catch { fail(400, '입력 내용을 확인해 주세요.'); }
}

function store(env) {
  if (!env?.VISITOR_ANALYTICS || typeof env.VISITOR_ANALYTICS.idFromName !== 'function') {
    fail(503, '구독 저장소를 준비하고 있습니다. 잠시 후 다시 시도해 주세요.');
  }
  return env.VISITOR_ANALYTICS.get(env.VISITOR_ANALYTICS.idFromName(SUBSCRIBE_STORE_NAME));
}

// 요청자 IP는 저장하지 않고, 요청 제한 버킷 이름을 만들 때만 SHA-256 앞부분으로 바꿔 쓴다.
async function rateBucket(request) {
  const ip = request.headers.get('cf-connecting-ip') || '';
  if (!ip) return 'unknown';
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(ip)));
  return Array.from(digest.slice(0, 12), byte => byte.toString(16).padStart(2, '0')).join('');
}

function kstDateTime(value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(new Date(time));
  const get = type => parts.find(part => part.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

function csvCell(value) {
  let text = String(value ?? '');
  // 스프레드시트 수식으로 해석되지 않도록 =, +, -, @로 시작하는 칸은 앞에 작은따옴표를 붙인다.
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/* ---------------------------------------------------------------- 관리자 */

async function handleAdmin(request, env) {
  if (request.method !== 'GET') fail(405, 'Use GET for the subscriber report');
  const url = new URL(request.url);
  const format = url.searchParams.get('format');
  const requested = Number(url.searchParams.get('limit'));
  const limit = format === 'csv'
    ? 5000
    : (Number.isFinite(requested) && requested > 0 ? Math.min(Math.floor(requested), 5000) : 100);
  const report = await store(env).newsletterAdmin({ limit, now: Date.now() });
  if (format === 'csv') {
    const rows = [['이메일', '구독일(KST)', '동의 시각(KST)', '유입 경로']];
    for (const row of report.subscribers) rows.push([row.email, kstDateTime(row.created_at), kstDateTime(row.consent_at), row.source]);
    const csv = '\uFEFF' + rows.map(cells => cells.map(csvCell).join(',')).join('\r\n') + '\r\n';
    const date = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="stargate-subscribers-${date}.csv"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      }
    });
  }
  return json({ ...report, generated_at: new Date().toISOString() });
}

/* ---------------------------------------------------------------- 라우터 */

export async function handleSubscribe(request, env, { admin = false } = {}) {
  if (admin) {
    try { return await handleAdmin(request, env); }
    catch (error) {
      if (error instanceof SubscribeError) return json({ error: error.message }, error.status);
      console.error('Subscriber admin request failed', error?.message || error);
      return json({ error: '구독자 집계를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 503);
    }
  }

  const origin = request.headers.get('origin');
  if (origin && !SUBSCRIBE_ORIGINS.has(origin)) return json({ error: 'Cross-origin request rejected' }, 403);
  if (!origin && request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'Cross-origin request rejected' }, 403);

  if (request.method === 'OPTIONS') {
    const requested = (request.headers.get('access-control-request-headers') || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
    if (!origin || !SUBSCRIBE_ORIGINS.has(origin) || request.headers.get('access-control-request-method') !== 'POST' || requested.some(header => header !== 'content-type')) {
      return json({ error: 'Cross-origin request rejected' }, 403);
    }
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        'Vary': 'Origin'
      }
    });
  }

  try {
    const path = new URL(request.url).pathname;
    if (path === '/api/subscribe/count') {
      if (request.method !== 'GET') fail(405, 'Use GET for the subscription count');
      const result = await store(env).newsletterCount();
      const response = json(
        { count: Number(result.count) || 0, updated_at: result.updated_at || null },
        200,
        { 'Cache-Control': 'public, max-age=30, stale-while-revalidate=300' }
      );
      return corsResponse(request, response);
    }
    if (path === '/api/subscribe' || path === '/api/subscribe/') {
      if (request.method !== 'POST') fail(405, 'Use POST to subscribe');
      const payload = await readJson(request);
      const data = validateSubscription(payload, Date.now());
      const bucket = 'subscribe:' + await rateBucket(request);
      const allowed = await store(env).inquiryLimit(bucket, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS);
      if (!allowed) fail(429, '구독 신청이 잠시 제한되었습니다. 잠시 후 다시 시도해 주세요.');
      const result = await store(env).newsletterSubscribe({ ...data, received_at: new Date().toISOString() });
      const response = json({
        ok: true,
        status: result.status,
        already: result.already === true,
        total: Number(result.total) || 0,
        updated_at: result.updated_at || null
      });
      return corsResponse(request, response);
    }
    fail(404, '구독 API를 찾을 수 없습니다.');
  } catch (error) {
    if (error instanceof SubscribeError) return corsResponse(request, json({ error: error.message }, error.status));
    console.error('Subscription request failed', error?.message || error);
    return corsResponse(request, json({ error: '구독 신청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.' }, 503));
  }
}
