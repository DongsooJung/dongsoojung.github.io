#!/usr/bin/env node
// 솔라피 고정 IP 중계 서버 — Cloudflare Worker(전화상담 접수 알림)의 문자 발송을 대신한다.
// 솔라피 2026-11 문자 전송자격인증제는 문자 발송 권한이 있는 API Key 호출을 직접 지정한
// 고정 공인 IP로만 허용한다. Cloudflare Worker의 아웃바운드 IP는 공유·가변이므로,
// 고정 공인 IP를 가진 서버(홈 서버·VPS)에서 이 파일을 실행하고 Worker의 SOLAPI_RELAY_URL이
// 이 서버의 POST /send 를 가리키게 한다. 실제 솔라피 호출은 server/sms/service.mjs의 solapi()를 재사용한다.
//
// Node 18+ 내장 모듈만 쓴다(설치할 패키지 없음).
//
// 환경변수:
//   SOLAPI_API_KEY / SOLAPI_API_SECRET  솔라피 API Key. 이 서버의 공인 IP를 솔라피 콘솔 'API Key 관리'에 등록해야 한다.
//   SOLAPI_RELAY_TOKEN                  Worker와 공유하는 Bearer 토큰(무작위 32바이트 이상 권장). 없으면 실행하지 않는다.
//   SOLAPI_RELAY_HOST                   바인드 주소(기본 127.0.0.1 — 앞단 TLS 리버스 프록시 뒤에 둔다)
//   SOLAPI_RELAY_PORT                   포트(기본 8788)
//   SOLAPI_RELAY_RATE_PER_MIN           클라이언트 IP당 분당 허용 요청 수(기본 30)
//   SOLAPI_RELAY_GLOBAL_PER_MIN         전체 분당 허용 요청 수(기본 120)
//
// 엔드포인트:
//   GET  /health  → { ok, configured, time } (인증 없음)
//   POST /send    → Authorization: Bearer <SOLAPI_RELAY_TOKEN>, JSON { timestamp, messages[] }
//                   응답: { groupInfo: { groupId }, failedMessageList: [{ statusCode, statusMessage }], messageList: [{ messageId, statusCode }] }
import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { solapi } from './service.mjs';

export const MAX_BODY_BYTES = 64 * 1024;
export const MAX_MESSAGES = 20;
export const TIMESTAMP_WINDOW_MS = 5 * 60 * 1000;
export const EXPIRED_SENDERS = Object.freeze(['01042668224']); // 2026-12-17 만료된 발신번호 — from으로 쓰지 않는다
const SENDER_RE = /^0\d{8,10}$/;
const RECIPIENT_RE = /^01(?:0\d{8}|[16789]\d{7,8})$/;
const SEND_PATH = '/messages/v4/send-many/detail';

class RelayError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const digits = value => String(value ?? '').replace(/\D/g, '');
const positiveInt = (value, fallback) => {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

/* ---------------------------------------------------------------- 설정 */

export function configFromEnv(env = process.env) {
  const token = String(env.SOLAPI_RELAY_TOKEN || '');
  const missing = [];
  if (!env.SOLAPI_API_KEY) missing.push('SOLAPI_API_KEY');
  if (!env.SOLAPI_API_SECRET) missing.push('SOLAPI_API_SECRET');
  if (!token) missing.push('SOLAPI_RELAY_TOKEN');
  return {
    token,
    configured: missing.length === 0,
    missing,
    ratePerMinute: positiveInt(env.SOLAPI_RELAY_RATE_PER_MIN, 30),
    globalPerMinute: positiveInt(env.SOLAPI_RELAY_GLOBAL_PER_MIN, 120)
  };
}

/* ---------------------------------------------------------------- 인증·제한 */

export function bearerMatches(header, token) {
  if (!token || typeof header !== 'string') return false;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) return false;
  // 길이가 달라도 같은 시간에 비교하도록 해시한 뒤 비교한다.
  const given = createHash('sha256').update(match[1]).digest();
  const expected = createHash('sha256').update(token).digest();
  return timingSafeEqual(given, expected);
}

export function createRateLimiter({ windowMs = 60_000, max = 30 } = {}) {
  const hits = new Map();
  return function allow(key, now = Date.now()) {
    const recent = (hits.get(key) || []).filter(stamp => now - stamp < windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 2000) {
      for (const [entry, stamps] of hits) {
        if (!stamps.length || now - stamps[stamps.length - 1] >= windowMs) hits.delete(entry);
      }
    }
    return true;
  };
}

/* ---------------------------------------------------------------- 본문 검증 */

export function validateRelayPayload(value, now = Date.now()) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new RelayError(400, '요청 본문이 올바르지 않습니다.');
  const timestamp = typeof value.timestamp === 'string' ? Date.parse(value.timestamp) : Number(value.timestamp);
  if (!Number.isFinite(timestamp)) throw new RelayError(400, '요청 시각(timestamp)이 필요합니다.');
  if (Math.abs(now - timestamp) > TIMESTAMP_WINDOW_MS) throw new RelayError(400, '요청 시각이 허용 범위(±5분)를 벗어났습니다. 서버 시계를 확인해 주세요.');
  if (!Array.isArray(value.messages) || value.messages.length < 1 || value.messages.length > MAX_MESSAGES) {
    throw new RelayError(400, `문자 메시지는 1~${MAX_MESSAGES}건이어야 합니다.`);
  }
  const messages = value.messages.map((item, index) => {
    const label = `messages[${index}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new RelayError(400, `${label} 형식이 올바르지 않습니다.`);
    const to = digits(item.to);
    if (!RECIPIENT_RE.test(to)) throw new RelayError(400, `${label}.to 휴대전화번호를 확인해 주세요.`);
    const from = digits(item.from);
    if (!SENDER_RE.test(from)) throw new RelayError(400, `${label}.from 발신번호를 확인해 주세요.`);
    if (EXPIRED_SENDERS.includes(from)) throw new RelayError(400, `${label}.from 은 만료된 발신번호입니다. 활성 발신번호 01095878225를 사용해 주세요.`);
    if (typeof item.text !== 'string' || !item.text.trim() || Buffer.byteLength(item.text, 'utf8') > 2000) {
      throw new RelayError(400, `${label}.text 는 1~2000바이트여야 합니다.`);
    }
    return { to, from, text: item.text, country: '82', autoTypeDetect: true };
  });
  return { messages };
}

/* ---------------------------------------------------------------- HTTP */

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders
  });
  res.end(body);
}

async function readJsonBody(req, limit = MAX_BODY_BYTES) {
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    throw new RelayError(415, 'JSON 요청이 필요합니다.');
  }
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      // 남은 본문을 버리다가 응답을 쓸 수 없게 되므로, 한참 넘으면 연결을 끊고 그 전에는 읽어서 버린다.
      if (size > limit * 8) { req.destroy(); break; }
      tooLarge = true;
      continue;
    }
    chunks.push(chunk);
  }
  if (tooLarge) throw new RelayError(413, '요청 본문이 너무 큽니다.');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RelayError(400, '요청 본문을 읽을 수 없습니다.');
  }
}

const redact = (message, env) => {
  let value = String(message ?? '');
  for (const secret of [env.SOLAPI_API_KEY, env.SOLAPI_API_SECRET, env.SOLAPI_RELAY_TOKEN]) {
    if (secret) value = value.replaceAll(secret, '[비공개]');
  }
  return value.slice(0, 200);
};

const isTimeout = error => error?.name === 'TimeoutError' || error?.name === 'AbortError';

export function createRelayServer({ env = process.env, fetcher = fetch, now = () => Date.now(), log = console } = {}) {
  const settings = configFromEnv(env);
  const allowPerClient = createRateLimiter({ max: settings.ratePerMinute });
  const allowGlobal = createRateLimiter({ max: settings.globalPerMinute });

  const server = http.createServer(async (req, res) => {
    const started = now();
    const url = new URL(req.url || '/', 'http://relay.local');

    try {
      if (url.pathname === '/health') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { error: '지원하지 않는 요청입니다.' }, { Allow: 'GET, HEAD' });
          return;
        }
        sendJson(res, settings.configured ? 200 : 503, {
          ok: settings.configured,
          service: 'stargate-solapi-relay',
          configured: settings.configured,
          time: new Date(now()).toISOString()
        });
        return;
      }

      if (url.pathname !== '/send' && url.pathname !== '/') {
        sendJson(res, 404, { error: '찾을 수 없습니다.' });
        return;
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: '지원하지 않는 요청입니다.' }, { Allow: 'POST' });
        return;
      }
      if (!settings.configured) {
        sendJson(res, 503, { error: '중계 서버 환경변수 설정이 필요합니다.' });
        return;
      }
      if (!bearerMatches(req.headers.authorization, settings.token)) {
        log.warn?.(JSON.stringify({ event: 'relay_auth_failed', at: new Date(now()).toISOString() }));
        sendJson(res, 401, { error: '중계 서버 인증에 실패했습니다.' });
        return;
      }

      const clientKey = req.socket.remoteAddress || 'unknown';
      if (!allowGlobal(now()) || !allowPerClient(clientKey, now())) {
        log.warn?.(JSON.stringify({ event: 'relay_rate_limited', at: new Date(now()).toISOString() }));
        sendJson(res, 429, { error: '중계 서버 요청 한도를 넘었습니다. 잠시 후 다시 시도해 주세요.' }, { 'Retry-After': '60' });
        return;
      }

      const body = await readJsonBody(req);
      const { messages } = validateRelayPayload(body, now());

      const data = await solapi(env, SEND_PATH, { messages, strict: true, allowDuplicates: false, showMessageList: true }, fetcher);
      const failedMessageList = (Array.isArray(data?.failedMessageList) ? data.failedMessageList : []).map(item => ({
        statusCode: item?.statusCode ?? '',
        statusMessage: String(item?.statusMessage || '발송 거절').slice(0, 200)
      }));
      const messageList = (Array.isArray(data?.messageList) ? data.messageList : []).map(item => ({
        messageId: item?.messageId || '',
        statusCode: item?.statusCode ?? ''
      }));
      const result = {
        groupInfo: { groupId: data?.groupInfo?.groupId || data?.groupId || '' },
        failedMessageList,
        messageList
      };
      log.log?.(JSON.stringify({
        event: 'relay_send',
        requested: messages.length,
        accepted: messages.length - failedMessageList.length,
        failed: failedMessageList.length,
        groupId: result.groupInfo.groupId,
        ms: now() - started
      }));
      sendJson(res, 200, result);
    } catch (error) {
      if (error instanceof RelayError) {
        sendJson(res, error.status, { error: error.message });
        return;
      }
      const message = redact(error?.message || '솔라피 요청을 완료하지 못했습니다.', env);
      const status = isTimeout(error) ? 504 : 502;
      log.error?.(JSON.stringify({ event: 'relay_upstream_error', status, message, ms: now() - started }));
      sendJson(res, status, { error: message, errorMessage: message });
    }
  });

  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  return server;
}

/* ---------------------------------------------------------------- 실행 */

function main() {
  const env = process.env;
  const settings = configFromEnv(env);
  if (!settings.configured) {
    console.error(`[relay] 설정이 필요합니다: ${settings.missing.join(', ')}`);
    process.exit(1);
  }
  const port = positiveInt(env.SOLAPI_RELAY_PORT || env.PORT, 8788);
  const host = env.SOLAPI_RELAY_HOST || '127.0.0.1';
  const server = createRelayServer({ env });
  server.listen(port, host, () => {
    console.log(`[relay] listening on http://${host}:${port} (고정 공인 IP를 솔라피 콘솔에 등록하고 /health 로 확인하세요)`);
  });
  server.on('error', error => {
    console.error(`[relay] 서버 오류: ${error?.message || error}`);
    process.exit(1);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

function isEntryPoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isEntryPoint()) main();
