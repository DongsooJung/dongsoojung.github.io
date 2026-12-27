// 대표와의 전화상담 신청 — Firestore `stargatePhoneConsults`에 접수 내용을 저장하고
// 솔라피(Solapi) 메시지 API로 대표 번호에 접수 알림 문자를 보낸다.
// 문자 발송이 실패해도 접수 내용은 저장되며, 발송 결과(성공/실패/미설정)를 문서에 기록한다.
import { firebaseAccessToken } from './board.mjs';
import { solapi } from '../server/sms/service.mjs';

export const PHONE_CONSULT_COLLECTION = 'stargatePhoneConsults';
export const CONSULT_TOPICS = ['수업·수강 상담', 'KOI·정보올림피아드', '영재학교·수학', 'AI·개발 용역', '교재·도서', '기타'];
export const CONSULT_SLOTS = ['10:00-12:00', '12:00-14:00', '14:00-16:00', '16:00-18:00', '18:00-20:00', '아무 때나'];
export const DEFAULT_NOTIFY_PHONE = '01042668224'; // 대표 전화상담 접수 알림 수신 번호(대표 휴대폰)
export const DEFAULT_SENDER = '01095878225'; // 솔라피 활성 발신번호
// 2026-12-17에 만료된 번호. 대표 수신번호(to)로는 쓰지만 발신번호(from)로는 절대 쓰지 않는다.
export const EXPIRED_SENDERS = Object.freeze(['01042668224']);
const SOLAPI_SEND_PATH = '/messages/v4/send-many/detail';
const RELAY_TIMEOUT_MS = 25000;

const TOPICS = new Set(CONSULT_TOPICS);
const SLOTS = new Set(CONSULT_SLOTS);
const ALLOWED_ORIGINS = new Set([
  'https://stargateedu.co.kr',
  'https://www.stargateedu.co.kr',
  'https://stargate.stargate8225.workers.dev'
]);
const PHONE_RE = /^01(?:0\d{8}|[16789]\d{7,8})$/;
const MAX_PAYLOAD = 32768;
const LIST_SCAN_PAGES = 3;
const LIST_SCAN_SIZE = 200;
const ADMIN_LIMIT = 100;
const enc = new TextEncoder();

class PhoneConsultError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new PhoneConsultError(status, message); };
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

function corsResponse(request, response) {
  const origin = request.headers.get('origin');
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return response;
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Vary', 'Origin');
  return new Response(response.body, { status: response.status, headers });
}

export function phoneConsultReady(env) {
  return Boolean(env.FIREBASE_PROJECT_ID && env.FIREBASE_SERVICE_ACCOUNT && env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY);
}

const normalizePhone = value => String(value || '').replace(/\D/g, '');
const formatPhone = digits => {
  const value = normalizePhone(digits);
  if (value.length === 11) return `${value.slice(0, 3)}-${value.slice(3, 7)}-${value.slice(7)}`;
  if (value.length === 10) return `${value.slice(0, 3)}-${value.slice(3, 6)}-${value.slice(6)}`;
  return value;
};
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
export function koreanDateLabel(date) {
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return `${parsed.getUTCMonth() + 1}월 ${parsed.getUTCDate()}일(${WEEKDAYS[parsed.getUTCDay()]})`;
}
const slotLabel = slot => slot === '아무 때나' ? '시간 무관(10~20시)' : slot.replace('-', '~');

/* ---------------------------------------------------------------- 입력값 */

export function validatePhoneConsult(value, now = Date.now()) {
  const result = {};
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  if (name.length < 2 || name.length > 40) fail(400, '이름은 2~40자로 입력해 주세요.');
  result.name = name;
  const phone = normalizePhone(value.phone);
  if (!PHONE_RE.test(phone)) fail(400, '휴대전화번호를 확인해 주세요.');
  result.phone = phone;
  const date = typeof value.preferredDate === 'string' ? value.preferredDate.trim() : '';
  const parsedDate = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
    fail(400, '통화 희망 날짜를 선택해 주세요.');
  }
  const kstToday = new Date(now + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const lastDay = new Date(Date.parse(`${kstToday}T00:00:00Z`) + 30 * 86400000).toISOString().slice(0, 10);
  if (date < kstToday || date > lastDay) fail(400, '통화 희망 날짜는 오늘부터 30일 안에서 선택해 주세요.');
  result.preferredDate = date;
  if (!SLOTS.has(value.preferredSlot)) fail(400, '통화 희망 시간대를 선택해 주세요.');
  result.preferredSlot = value.preferredSlot;
  if (!TOPICS.has(value.topic)) fail(400, '상담 주제를 선택해 주세요.');
  result.topic = value.topic;
  const message = typeof value.message === 'string' ? value.message.trim() : '';
  if (message.length > 500) fail(400, '상담 내용은 500자 이내로 입력해 주세요.');
  result.message = message;
  if (value.consent !== true) fail(400, '개인정보 수집·이용에 동의해 주세요.');
  result.consent = true;
  result.source = typeof value.source === 'string' ? value.source.trim().slice(0, 200) : '';
  return result;
}

/* ---------------------------------------------------------------- 요청 본문 */

async function payload(request, limit = MAX_PAYLOAD) {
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

function assertSameOrigin(request, url) {
  if (request.headers.get('origin') !== url.origin) fail(403, '관리자 화면에서 다시 시도해 주세요.');
  if (request.headers.get('sec-fetch-site') === 'cross-site') fail(403, '관리자 화면에서 다시 시도해 주세요.');
}

async function verifyTurnstile(value, request, env, fetchFn, expectedHost) {
  if (typeof value.turnstileToken !== 'string' || !value.turnstileToken || value.turnstileToken.length > 2048) fail(400, '스팸 방지 확인을 완료해 주세요.');
  const response = await fetchFn('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: value.turnstileToken }),
    signal: AbortSignal.timeout(10000)
  });
  const data = await response.json();
  const hosts = new Set([new URL(request.url).hostname, expectedHost].filter(Boolean));
  if (!response.ok || !data.success || !hosts.has(data.hostname) || data.action !== 'phone_consult') {
    fail(403, '스팸 방지 확인을 다시 진행해 주세요.');
  }
}

async function sha256Hex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

/* ---------------------------------------------------------- Firestore REST */

function collectionUrl(env) {
  return `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${PHONE_CONSULT_COLLECTION}`;
}
async function firestore(env, fetchFn, url, { method = 'GET', body } = {}) {
  const response = await fetchFn(url, {
    method,
    headers: { Authorization: `Bearer ${await firebaseAccessToken(env, fetchFn)}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000)
  });
  if (response.status === 404) fail(404, '전화상담 신청을 찾을 수 없습니다.');
  if (response.status === 409 || response.status === 412) fail(409, '신청 내용이 변경되었습니다. 새로고침 후 다시 시도해 주세요.');
  if (!response.ok) fail(503, '전화상담 저장소에 연결할 수 없습니다.');
  return response.status === 204 ? {} : response.json();
}
const getDoc = (env, fetchFn, id) => firestore(env, fetchFn, `${collectionUrl(env)}/${id}`);

async function recentDocs(env, fetchFn) {
  const docs = [];
  let pageToken = '';
  for (let page = 0; page < LIST_SCAN_PAGES; page += 1) {
    const url = `${collectionUrl(env)}?pageSize=${LIST_SCAN_SIZE}&orderBy=createdAt%20desc${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const data = await firestore(env, fetchFn, url);
    docs.push(...(data.documents || []));
    pageToken = data.nextPageToken || '';
    if (!pageToken) break;
  }
  return docs;
}

const text = (doc, key) => doc?.fields?.[key]?.stringValue ?? '';
const integer = (doc, key) => {
  const value = doc?.fields?.[key]?.integerValue;
  return value === undefined || value === null ? 0 : Number(value);
};
const idOf = doc => (doc?.name || '').split('/').at(-1) || '';
const sortKey = doc => `${text(doc, 'createdAt')}|${idOf(doc)}`;
const statusOf = doc => text(doc, 'status') === 'done' ? 'done' : 'new';

function publicReceipt(doc) {
  return {
    id: idOf(doc),
    number: integer(doc, 'number'),
    preferredDate: text(doc, 'preferredDate'),
    preferredSlot: text(doc, 'preferredSlot'),
    topic: text(doc, 'topic'),
    status: statusOf(doc),
    createdAt: text(doc, 'createdAt')
  };
}
function adminConsult(doc) {
  return {
    ...publicReceipt(doc),
    name: text(doc, 'name'),
    phone: text(doc, 'phone'),
    message: text(doc, 'message'),
    source: text(doc, 'source'),
    notifyStatus: text(doc, 'notifyStatus'),
    notifyError: text(doc, 'notifyError'),
    notifyAccepted: integer(doc, 'notifyAccepted'),
    adminNote: text(doc, 'adminNote'),
    updatedAt: text(doc, 'updatedAt'),
    notifiedAt: text(doc, 'notifiedAt')
  };
}

/* ---------------------------------------------------------------- 솔라피 알림 */

export function resolveConsultSender(env) {
  let sender = normalizePhone(env.PHONE_CONSULT_SENDER || env.SOLAPI_SENDER_NUMBER || DEFAULT_SENDER);
  if (EXPIRED_SENDERS.includes(sender)) {
    console.warn('Phone consult sender is the expired number; using the active sender instead');
    sender = DEFAULT_SENDER;
  }
  return sender;
}

// 솔라피 2026-11 문자 전송자격인증제로 API Key 호출은 고정 공인 IP에서만 허용된다.
// SOLAPI_RELAY_URL·SOLAPI_RELAY_TOKEN이 설정되면 고정 IP 중계 서버(server/sms/relay-server.mjs)로
// 발송을 넘기고, SOLAPI_RELAY_URL이 비어 있으면 기존처럼 api.solapi.com을 직접 호출한다.
export function relayConfig(env) {
  const url = String(env.SOLAPI_RELAY_URL || '').trim();
  const token = String(env.SOLAPI_RELAY_TOKEN || '').trim();
  if (!url) return { url: '', token: '', invalid: '' };
  if (!token) return { url: '', token: '', invalid: 'missing_token' };
  let parsed;
  try { parsed = new URL(url); } catch { return { url: '', token: '', invalid: 'invalid_url' }; }
  const local = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !local) return { url: '', token: '', invalid: 'insecure_url' };
  return { url: parsed.toString(), token, invalid: '' };
}

export function notificationMode(env) {
  const relay = relayConfig(env);
  if (relay.invalid) return 'invalid';
  if (relay.url) return 'relay';
  return env.SOLAPI_API_KEY && env.SOLAPI_API_SECRET ? 'direct' : 'none';
}

export function notificationReady(env) {
  const mode = notificationMode(env);
  return mode === 'relay' || mode === 'direct';
}

export function buildConsultMessages(data, number, env) {
  const sender = resolveConsultSender(env);
  const notifyPhone = normalizePhone(env.PHONE_CONSULT_NOTIFY_PHONE || DEFAULT_NOTIFY_PHONE);
  const when = `${koreanDateLabel(data.preferredDate)} ${slotLabel(data.preferredSlot)}`;
  const lines = [
    '[스타게이트에듀] 대표 전화상담 신청',
    `접수번호 #${number}`,
    `${data.name} ${formatPhone(data.phone)}`,
    `희망 ${when}`,
    `주제 ${data.topic}`
  ];
  if (data.message) lines.push(`내용 ${data.message.slice(0, 300)}`);
  const messages = [{ to: notifyPhone, from: sender, text: lines.join('\n'), country: '82', autoTypeDetect: true }];
  const ackValue = String(env.PHONE_CONSULT_ACK ?? '').toLowerCase();
  const ackEnabled = !['0', 'false', 'off', 'no'].includes(ackValue);
  if (ackEnabled && data.phone !== notifyPhone) {
    messages.push({
      to: data.phone,
      from: sender,
      text: `[스타게이트에듀] ${data.name}님, 대표 전화상담 신청이 접수되었습니다. 접수번호 #${number}. 희망하신 ${when}에 대표가 직접 전화드립니다.`,
      country: '82',
      autoTypeDetect: true
    });
  }
  return messages;
}

async function sendViaRelay(relay, messages, fetchFn) {
  const response = await fetchFn(relay.url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${relay.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ timestamp: new Date().toISOString(), strict: true, allowDuplicates: false, showMessageList: true, messages }),
    signal: AbortSignal.timeout(RELAY_TIMEOUT_MS)
  });
  let data = {};
  try { data = await response.json(); } catch { data = {}; }
  if (!response.ok) {
    const reason = [data?.errorMessage, data?.error].find(value => typeof value === 'string' && value.trim());
    throw new Error(String(reason || `고정 IP 중계 서버가 발송을 거절했습니다(HTTP ${response.status}).`).slice(0, 200));
  }
  return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
}

async function notifyConsult(env, data, number, fetchFn) {
  const mode = notificationMode(env);
  if (mode === 'none') {
    return { status: 'not_configured', sent: false, accepted: 0, failed: 0, groupId: '', error: '' };
  }
  const messages = buildConsultMessages(data, number, env);
  try {
    let result;
    if (mode === 'invalid') {
      const invalid = relayConfig(env).invalid;
      throw new Error(invalid === 'missing_token'
        ? 'SOLAPI_RELAY_TOKEN이 없어 고정 IP 중계로 보낼 수 없습니다.'
        : 'SOLAPI_RELAY_URL은 https 주소여야 합니다.');
    }
    if (mode === 'relay') {
      result = await sendViaRelay(relayConfig(env), messages, fetchFn);
    } else {
      result = await solapi(env, SOLAPI_SEND_PATH, { messages, strict: true, allowDuplicates: false, showMessageList: true }, fetchFn);
    }
    const failedList = Array.isArray(result.failedMessageList) ? result.failedMessageList : [];
    const failed = failedList.length;
    const accepted = messages.length - failed;
    const groupId = result.groupInfo?.groupId || result.groupId || '';
    if (accepted > 0 && failed === 0) return { status: 'sent', sent: true, accepted, failed, groupId, error: '' };
    if (accepted > 0) {
      return { status: 'partial', sent: true, accepted, failed, groupId, error: String(failedList[0]?.statusMessage || '일부 발송 거절').slice(0, 200) };
    }
    return { status: 'failed', sent: false, accepted: 0, failed, groupId, error: String(failedList[0]?.statusMessage || '발송 거절').slice(0, 200) };
  } catch (error) {
    const fallback = mode === 'relay' ? '고정 IP 중계 서버 연결 실패' : '솔라피 연결 실패';
    let detail = String(error?.message || fallback).slice(0, 200);
    for (const secret of [env.SOLAPI_API_KEY, env.SOLAPI_API_SECRET, env.SOLAPI_RELAY_TOKEN]) if (secret) detail = detail.replaceAll(secret, '[비공개]');
    return { status: 'failed', sent: false, accepted: 0, failed: messages.length, groupId: '', error: detail };
  }
}

/* ---------------------------------------------------------------- 핸들러 */

async function create(request, env, fetchFn, url) {
  // 공개 화면은 stargateedu.co.kr(정적 페이지)에서 Worker API를 CORS로 호출하므로
  // Origin 허용목록으로 막고, sec-fetch-site의 cross-site 값은 거부하지 않는다.
  const origin = request.headers.get('origin') || '';
  if (!ALLOWED_ORIGINS.has(origin)) fail(403, '홈페이지에서 다시 시도해 주세요.');
  const value = await payload(request);
  const data = validatePhoneConsult(value);
  await verifyTurnstile(value, request, env, fetchFn, new URL(origin).hostname);

  const ipHash = await sha256Hex(`phone-consult:ip:${request.headers.get('cf-connecting-ip') || 'unknown'}`);
  const phoneHash = await sha256Hex(`phone-consult:phone:${data.phone}`);
  if (env.VISITOR_ANALYTICS) {
    const guard = env.VISITOR_ANALYTICS.get(env.VISITOR_ANALYTICS.idFromName('inquiry-guard'));
    if (typeof guard.inquiryLimit === 'function') {
      if (!await guard.inquiryLimit(`phone-consult:create:${ipHash}`, 1, 20000)) fail(429, '전화상담 신청은 20초 후에 다시 시도해 주세요.');
      if (!await guard.inquiryLimit(`phone-consult:same-phone:${phoneHash}`, 3, 1800000)) fail(429, '같은 번호로는 30분에 3건까지 신청할 수 있습니다.');
    }
  }

  let number = 0;
  if (env.VISITOR_ANALYTICS) {
    const sequence = env.VISITOR_ANALYTICS.get(env.VISITOR_ANALYTICS.idFromName('phone-consult-sequence'));
    if (typeof sequence.phoneConsultSequence === 'function') number = await sequence.phoneConsultSequence();
  }
  if (!number) number = Date.now();

  const now = new Date().toISOString();
  const fields = {
    number: { integerValue: String(number) },
    name: { stringValue: data.name },
    phone: { stringValue: data.phone },
    preferredDate: { stringValue: data.preferredDate },
    preferredSlot: { stringValue: data.preferredSlot },
    topic: { stringValue: data.topic },
    message: { stringValue: data.message },
    consent: { booleanValue: true },
    source: { stringValue: data.source },
    status: { stringValue: 'new' },
    notifyStatus: { stringValue: 'pending' },
    notifyError: { stringValue: '' },
    notifyAccepted: { integerValue: '0' },
    notifyGroupId: { stringValue: '' },
    adminNote: { stringValue: '' },
    createdAt: { stringValue: now },
    updatedAt: { stringValue: now }
  };
  const doc = await firestore(env, fetchFn, collectionUrl(env), { method: 'POST', body: { fields } });
  const id = idOf(doc);
  const notification = await notifyConsult(env, data, number, fetchFn);

  const updatedFields = {
    ...fields,
    notifyStatus: { stringValue: notification.status },
    notifyError: { stringValue: notification.error || '' },
    notifyAccepted: { integerValue: String(notification.accepted || 0) },
    notifyGroupId: { stringValue: notification.groupId || '' },
    notifiedAt: { stringValue: new Date().toISOString() },
    updatedAt: { stringValue: new Date().toISOString() }
  };
  let finalDoc = { ...doc, fields: updatedFields };
  try {
    finalDoc = await firestore(env, fetchFn, `${collectionUrl(env)}/${id}?currentDocument.updateTime=${encodeURIComponent(doc.updateTime)}`, { method: 'PATCH', body: { fields: updatedFields } });
  } catch (error) {
    console.error('Phone consult notification result was not saved', error?.message || error);
  }
  return { ok: true, consultation: publicReceipt(finalDoc), notification: { status: notification.status, sent: Boolean(notification.sent) } };
}

async function listAdmin(request, env, fetchFn, url) {
  const status = url.searchParams.get('status') || '';
  if (status && !['new', 'done'].includes(status)) fail(400, '처리 상태를 확인해 주세요.');
  const q = (url.searchParams.get('q') || '').trim();
  if (q.length > 50) fail(400, '검색어는 50자 이내로 입력해 주세요.');
  const docs = (await recentDocs(env, fetchFn)).filter(doc => {
    if (status && statusOf(doc) !== status) return false;
    if (!q) return true;
    if (/^\d{1,12}$/.test(q) && integer(doc, 'number') === Number(q)) return true;
    const needle = q.toLowerCase();
    return [text(doc, 'name'), text(doc, 'phone'), formatPhone(text(doc, 'phone')), text(doc, 'topic'), text(doc, 'preferredDate'), text(doc, 'message'), text(doc, 'adminNote')]
      .some(item => item.toLowerCase().includes(needle));
  }).sort((a, b) => sortKey(b).localeCompare(sortKey(a)));
  return { consultations: docs.slice(0, ADMIN_LIMIT).map(adminConsult), total: docs.length };
}

async function adminItem(request, env, fetchFn, url, id) {
  if (request.method === 'GET') return { consultation: adminConsult(await getDoc(env, fetchFn, id)) };
  if (request.method === 'PATCH') {
    assertSameOrigin(request, url);
    const doc = await getDoc(env, fetchFn, id);
    const value = await payload(request, 4096);
    if (!['new', 'done'].includes(value.status)) fail(400, '처리 상태를 확인해 주세요.');
    const note = typeof value.adminNote === 'string' ? value.adminNote.trim() : text(doc, 'adminNote');
    if (note.length > 1000) fail(400, '관리 메모는 1000자 이내로 입력해 주세요.');
    const fields = {
      ...(doc.fields || {}),
      status: { stringValue: value.status },
      adminNote: { stringValue: note },
      updatedAt: { stringValue: new Date().toISOString() }
    };
    const updated = await firestore(env, fetchFn, `${collectionUrl(env)}/${id}?currentDocument.updateTime=${encodeURIComponent(doc.updateTime)}`, { method: 'PATCH', body: { fields } });
    return { consultation: adminConsult(updated) };
  }
  if (request.method === 'DELETE') {
    assertSameOrigin(request, url);
    const doc = await getDoc(env, fetchFn, id);
    await firestore(env, fetchFn, `${collectionUrl(env)}/${id}?currentDocument.updateTime=${encodeURIComponent(doc.updateTime)}`, { method: 'DELETE' });
    return { deleted: true };
  }
  fail(405, '지원하지 않는 요청입니다.');
}

export async function handlePhoneConsult(request, env, { admin = false, fetchFn = fetch } = {}) {
  const url = new URL(request.url);
  const base = admin ? '/api/admin/phone-consult' : '/api/phone-consult';
  const route = url.pathname.startsWith(base) ? url.pathname.slice(base.length) : '';
  const respond = (data, status = 200) => admin ? json(data, status) : corsResponse(request, json(data, status));

  if (!admin && request.method === 'OPTIONS') {
    const origin = request.headers.get('origin');
    const requested = (request.headers.get('access-control-request-headers') || '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
    if (!origin || !ALLOWED_ORIGINS.has(origin) || request.headers.get('access-control-request-method') !== 'POST' || requested.some(header => header !== 'content-type')) {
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
    if (!admin && route === '/config' && request.method === 'GET') {
      return respond({
        ready: phoneConsultReady(env),
        turnstileSiteKey: env.TURNSTILE_SITE_KEY || '',
        notificationConfigured: notificationReady(env)
      });
    }
    if (!phoneConsultReady(env)) fail(503, '전화상담 연결을 준비하고 있습니다. 잠시 후 다시 방문해 주세요.');

    if (!route) {
      if (admin) {
        if (request.method !== 'GET') fail(405, '지원하지 않는 요청입니다.');
        return respond(await listAdmin(request, env, fetchFn, url));
      }
      if (request.method === 'POST') return respond(await create(request, env, fetchFn, url), 201);
      fail(405, '지원하지 않는 요청입니다.');
    }
    if (!/^\/[A-Za-z0-9_-]{1,128}$/.test(route)) fail(404, '전화상담 신청을 찾을 수 없습니다.');
    if (!admin) fail(405, '지원하지 않는 요청입니다.');
    return respond(await adminItem(request, env, fetchFn, url, route.slice(1)));
  } catch (error) {
    if (error instanceof PhoneConsultError) return respond({ error: error.message }, error.status);
    console.error('Phone consult request failed', error?.message || error);
    return respond({ error: '전화상담 연결을 확인한 후 다시 시도해 주세요.' }, 503);
  }
}
