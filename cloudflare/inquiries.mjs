// 1:1 문의 게시판 — Firestore `stargateInquiries` 컬렉션을 이 Worker를 통해서만 읽고 쓴다.
// (같은 Firebase 프로젝트의 다른 앱 컬렉션과 섞이지 않도록 게시판 전용 이름을 쓴다.)
// 비밀글 본문·답변·연락처는 비밀번호 확인, 작성자 로그인 세션, 관리자 인증을 통과한 요청에만 돌려준다.
import { firebaseAccessToken } from './board.mjs';

export const INQUIRY_COLLECTION = 'stargateInquiries';

export const INQUIRY_TYPES = ['수업/과외', '기업/B2B', '결제/환불', '기술/기타'];
const TYPES = new Set(INQUIRY_TYPES);
const PUBLIC_PAGE_SIZE = 10;
const ADMIN_PAGE_SIZE = 20;
const LIST_SCAN_PAGES = 3;
const LIST_SCAN_SIZE = 300;
const MAX_PAYLOAD = 32768;
const PBKDF2_ITERATIONS = 100000;
const CURSOR = /^\d{4}-\d{2}-\d{2}T[0-9:.+\-Z]{1,40}\|[A-Za-z0-9_-]{1,128}$/;
const PROVIDERS = new Set(['kakao', 'naver', 'google']);
// 공개 글쓰기·설정 조회는 stargateedu.co.kr(정적 페이지)에서 Worker API를 CORS로 호출하므로
// Origin 허용목록으로 막는다. 관리자 경로(/api/admin/inquiries)는 기존처럼 Worker 호스트와 같은 출처만 허용한다.
const ALLOWED_ORIGINS = new Set([
  'https://stargateedu.co.kr',
  'https://www.stargateedu.co.kr',
  'https://stargate.stargate8225.workers.dev'
]);
const PREFLIGHT_HEADERS = 'Content-Type';
const enc = new TextEncoder();

class InquiryError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new InquiryError(status, message); };
const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

function corsResponse(request, response) {
  const origin = request.headers.get('origin');
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return response;
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Vary', 'Origin');
  return new Response(response.body, { status: response.status, headers });
}

export function inquiryReady(env) {
  return Boolean(env.FIREBASE_PROJECT_ID && env.FIREBASE_SERVICE_ACCOUNT && env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY);
}

/* ---------------------------------------------------------------- 입력값 */

export function validateInquiry(value) {
  const result = {};
  const labels = { title: '제목', body: '문의 내용', authorName: '작성자' };
  for (const [key, min, max] of [['title', 2, 100], ['body', 5, 5000], ['authorName', 2, 30]]) {
    if (typeof value[key] !== 'string') fail(400, '제목, 작성자, 문의 내용을 입력해 주세요.');
    result[key] = value[key].trim();
    if (result[key].length < min || result[key].length > max) fail(400, `${labels[key]}은(는) ${min}~${max}자로 입력해 주세요.`);
  }
  if (!TYPES.has(value.type)) fail(400, '문의 유형을 선택해 주세요.');
  result.type = value.type;
  const contact = typeof value.contact === 'string' ? value.contact.trim() : '';
  if (contact) {
    if (contact.length > 100) fail(400, '연락처는 100자 이내로 입력해 주세요.');
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(contact);
    const digits = contact.replace(/\D/g, '');
    const phone = /^\+?[0-9()\-\s]{9,20}$/.test(contact) && digits.length >= 9 && digits.length <= 15;
    if (!email && !phone) fail(400, '연락처는 이메일 또는 전화번호 형식으로 입력해 주세요.');
  }
  result.contact = contact;
  result.secret = value.secret === true;
  if (result.secret) {
    const password = typeof value.password === 'string' ? value.password : '';
    if (password.length < 4 || password.length > 64) fail(400, '비밀번호는 4자 이상 64자 이하로 입력해 주세요.');
    if (/\s/.test(password)) fail(400, '비밀번호에는 공백을 넣을 수 없습니다.');
    result.password = password;
  }
  return result;
}

export function maskName(name) {
  const chars = Array.from(String(name || '').trim());
  if (!chars.length) return '익명';
  if (chars.length === 1) return '*';
  if (chars.length === 2) return chars[0] + '*';
  if (chars.length <= 4) return chars[0] + '*'.repeat(chars.length - 2) + chars[chars.length - 1];
  return chars.slice(0, 2).join('') + '***' + chars[chars.length - 1];
}

/* ---------------------------------------------------------- 비밀번호 해시 */

export async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' }, key, 256);
  return new Uint8Array(bits);
}
const toBase64 = bytes => btoa(String.fromCharCode(...bytes));
const fromBase64 = text => Uint8Array.from(atob(text), char => char.charCodeAt(0));
async function makePassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await hashPassword(password, salt);
  return { salt: toBase64(salt), hash: toBase64(hash) };
}
async function matchPassword(password, saltText, hashText) {
  if (!saltText || !hashText) return false;
  let expected;
  try { expected = fromBase64(hashText); } catch { return false; }
  let salt;
  try { salt = fromBase64(saltText); } catch { return false; }
  const actual = await hashPassword(password, salt);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i += 1) diff |= actual[i] ^ expected[i];
  return diff === 0;
}
async function sha256Hex(value) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

/* --------------------------------------------------------- Firestore 문서 */

const text = (doc, key) => doc?.fields?.[key]?.stringValue ?? '';
const integer = (doc, key) => {
  const value = doc?.fields?.[key]?.integerValue;
  return value === undefined || value === null ? 0 : Number(value);
};
const flag = (doc, key) => doc?.fields?.[key]?.booleanValue === true;
const idOf = doc => (doc?.name || '').split('/').at(-1) || '';
const authorKeyOf = doc => text(doc, 'authorKey');
const statusOf = doc => text(doc, 'answer').trim() ? 'answered' : 'pending';
const sortKey = doc => `${text(doc, 'createdAt')}|${idOf(doc)}`;

function publicMeta(doc, mine = false, reveal = mine) {
  const secret = flag(doc, 'secret');
  return {
    id: idOf(doc),
    number: integer(doc, 'number'),
    type: text(doc, 'type'),
    status: statusOf(doc),
    secret,
    mine,
    title: secret && !reveal ? '' : text(doc, 'title'),
    authorName: reveal ? text(doc, 'authorName') : maskName(text(doc, 'authorName')),
    createdAt: text(doc, 'createdAt'),
    updatedAt: text(doc, 'updatedAt'),
    answeredAt: text(doc, 'answeredAt')
  };
}
function publicDetail(doc, mine = false, reveal = mine) {
  return { ...publicMeta(doc, mine, reveal), body: text(doc, 'body'), answer: text(doc, 'answer') };
}
function adminMeta(doc) {
  return {
    id: idOf(doc),
    number: integer(doc, 'number'),
    type: text(doc, 'type'),
    status: statusOf(doc),
    secret: flag(doc, 'secret'),
    title: text(doc, 'title'),
    authorName: text(doc, 'authorName'),
    contact: text(doc, 'contact'),
    createdAt: text(doc, 'createdAt'),
    updatedAt: text(doc, 'updatedAt'),
    answeredAt: text(doc, 'answeredAt'),
    answer: text(doc, 'answer'),
    hasAuthor: Boolean(authorKeyOf(doc))
  };
}
function adminDetail(doc) {
  return { ...adminMeta(doc), body: text(doc, 'body') };
}

/* ---------------------------------------------------------- 로그인 세션 */

// 사이트 로그인 게이트가 발급한 Worker 세션 토큰(sg_...)만 확인한다. KV `PRO_USERS`의 `sess:` 항목.
export async function resolveInquiryMember(request, env) {
  const header = request.headers.get('authorization') || '';
  const match = /^Bearer\s+(sg_[A-Za-z0-9]+)$/i.exec(header.trim());
  if (!match || !env.PRO_USERS) return null;
  let raw;
  try { raw = await env.PRO_USERS.get(`sess:${match[1]}`); } catch { return null; }
  if (!raw) return null;
  let session;
  try { session = JSON.parse(raw); } catch { return null; }
  if (Number(session.exp) && Number(session.exp) < Date.now()) return null;
  if (!session.id) return null;
  const provider = PROVIDERS.has(session.provider) ? session.provider : 'kakao';
  return { provider, id: String(session.id), nickname: session.nickname || '', key: `${provider}:${session.id}` };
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
  if (request.headers.get('origin') !== url.origin) fail(403, '홈페이지에서 다시 시도해 주세요.');
  if (request.headers.get('sec-fetch-site') === 'cross-site') fail(403, '홈페이지에서 다시 시도해 주세요.');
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
  if (!response.ok || !data.success || !hosts.has(data.hostname) || data.action !== 'inquiry_write') fail(403, '스팸 방지 확인을 다시 진행해 주세요.');
}

/* ---------------------------------------------------------- Firestore REST */

function collectionUrl(env) {
  return `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/${INQUIRY_COLLECTION}`;
}
async function firestore(env, fetchFn, url, { method = 'GET', body } = {}) {
  const response = await fetchFn(url, {
    method,
    headers: { Authorization: `Bearer ${await firebaseAccessToken(env, fetchFn)}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10000)
  });
  if (response.status === 404) fail(404, '문의를 찾을 수 없습니다.');
  if (response.status === 409 || response.status === 412) fail(409, '문의가 변경되었습니다. 새로고침 후 다시 시도해 주세요.');
  if (!response.ok) fail(503, '문의 저장소에 연결할 수 없습니다.');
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

function matches(doc, { type, status, q, admin, member }) {
  if (type && text(doc, 'type') !== type) return false;
  if (status && statusOf(doc) !== status) return false;
  if (!q) return true;
  const mine = Boolean(member && authorKeyOf(doc) === member.key);
  const secret = flag(doc, 'secret');
  if (/^\d{1,12}$/.test(q) && integer(doc, 'number') === Number(q)) return true;
  const needle = q.toLowerCase();
  const haystack = [];
  if (!secret || mine || admin) haystack.push(text(doc, 'title'), text(doc, 'body'));
  if (admin) haystack.push(text(doc, 'authorName'), text(doc, 'contact'));
  else haystack.push(mine ? text(doc, 'authorName') : maskName(text(doc, 'authorName')));
  return haystack.some(value => value.toLowerCase().includes(needle));
}

function paginate(docs, cursor, size) {
  const ordered = docs.slice().sort((a, b) => sortKey(b).localeCompare(sortKey(a)));
  let start = 0;
  if (cursor) {
    start = ordered.findIndex(doc => sortKey(doc) < cursor);
    if (start < 0) start = ordered.length;
  }
  const items = ordered.slice(start, start + size);
  const more = start + size < ordered.length;
  return { items, nextCursor: more && items.length ? sortKey(items[items.length - 1]) : null, total: ordered.length };
}

/* ---------------------------------------------------------------- 핸들러 */

async function list(request, env, fetchFn, url, admin) {
  const member = admin ? null : await resolveInquiryMember(request, env);
  const type = url.searchParams.get('type') || '';
  if (type && !TYPES.has(type)) fail(400, '문의 유형을 확인해 주세요.');
  const status = url.searchParams.get('status') || '';
  if (status && !['pending', 'answered'].includes(status)) fail(400, '답변 상태를 확인해 주세요.');
  const q = (url.searchParams.get('q') || '').trim();
  if (q.length > 50) fail(400, '검색어는 50자 이내로 입력해 주세요.');
  const cursor = url.searchParams.get('cursor') || '';
  if (cursor && !CURSOR.test(cursor)) fail(400, '페이지 정보가 올바르지 않습니다.');
  const docs = (await recentDocs(env, fetchFn)).filter(doc => matches(doc, { type, status, q, admin, member }));
  const { items, nextCursor, total } = paginate(docs, cursor, admin ? ADMIN_PAGE_SIZE : PUBLIC_PAGE_SIZE);
  return {
    inquiries: items.map(doc => {
      if (admin) return adminMeta(doc);
      const mine = Boolean(member && authorKeyOf(doc) === member.key);
      return publicMeta(doc, mine);
    }),
    nextCursor,
    total
  };
}

async function create(request, env, fetchFn, url) {
  // 공개 화면은 stargateedu.co.kr(정적 페이지)에서 Worker API를 CORS로 호출하므로
  // Origin 허용목록으로 막고, sec-fetch-site의 cross-site 값은 거부하지 않는다.
  const origin = request.headers.get('origin') || '';
  if (!ALLOWED_ORIGINS.has(origin)) fail(403, '홈페이지에서 다시 시도해 주세요.');
  const value = await payload(request);
  const data = validateInquiry(value);
  await verifyTurnstile(value, request, env, fetchFn, new URL(origin).hostname);

  const ipHash = await sha256Hex(`inquiry-create:${request.headers.get('cf-connecting-ip') || 'unknown'}`);
  if (env.VISITOR_ANALYTICS) {
    const guard = env.VISITOR_ANALYTICS.get(env.VISITOR_ANALYTICS.idFromName('inquiry-guard'));
    if (typeof guard.inquiryLimit === 'function' && !await guard.inquiryLimit(`create:${ipHash}`, 1, 20000)) fail(429, '문의는 20초 후에 다시 작성해 주세요.');
  }

  let number = 0;
  if (env.VISITOR_ANALYTICS) {
    const sequence = env.VISITOR_ANALYTICS.get(env.VISITOR_ANALYTICS.idFromName('inquiry-sequence'));
    if (typeof sequence.inquirySequence === 'function') number = await sequence.inquirySequence();
  }
  if (!number) number = Date.now();

  const member = await resolveInquiryMember(request, env);
  const now = new Date().toISOString();
  const fields = {
    number: { integerValue: String(number) },
    type: { stringValue: data.type },
    title: { stringValue: data.title },
    body: { stringValue: data.body },
    authorName: { stringValue: data.authorName },
    contact: { stringValue: data.contact },
    secret: { booleanValue: data.secret },
    answer: { stringValue: '' },
    authorKey: { stringValue: member ? member.key : '' },
    createdAt: { stringValue: now },
    updatedAt: { stringValue: now }
  };
  if (data.secret) {
    const { salt, hash } = await makePassword(data.password);
    fields.passwordSalt = { stringValue: salt };
    fields.passwordHash = { stringValue: hash };
  }
  const doc = await firestore(env, fetchFn, collectionUrl(env), { method: 'POST', body: { fields } });
  return json({ inquiry: publicDetail(doc, true) }, 201);
}

async function getPublic(request, env, fetchFn, id) {
  const doc = await getDoc(env, fetchFn, id);
  const member = await resolveInquiryMember(request, env);
  const mine = Boolean(member && authorKeyOf(doc) === member.key);
  if (!flag(doc, 'secret') || mine) return json({ inquiry: publicDetail(doc, mine), locked: false });
  return json({ inquiry: publicMeta(doc), locked: true });
}

async function viewInquiry(request, env, fetchFn, url, id) {
  assertSameOrigin(request, url);
  const doc = await getDoc(env, fetchFn, id);
  const member = await resolveInquiryMember(request, env);
  const mine = Boolean(member && authorKeyOf(doc) === member.key);
  if (!flag(doc, 'secret') || mine) return json({ inquiry: publicDetail(doc, mine), locked: false });

  const ipHash = await sha256Hex(`inquiry-view:${request.headers.get('cf-connecting-ip') || 'unknown'}`);
  if (env.VISITOR_ANALYTICS) {
    const guard = env.VISITOR_ANALYTICS.get(env.VISITOR_ANALYTICS.idFromName('inquiry-guard'));
    if (typeof guard.inquiryLimit === 'function' && !await guard.inquiryLimit(`view:${id}:${ipHash}`, 10, 600000)) fail(429, '비밀번호를 여러 번 잘못 입력했습니다. 잠시 후 다시 시도해 주세요.');
  }
  const value = await payload(request, 2048);
  const password = typeof value.password === 'string' ? value.password : '';
  if (!password || password.length > 64) fail(400, '비밀번호를 입력해 주세요.');
  if (!await matchPassword(password, text(doc, 'passwordSalt'), text(doc, 'passwordHash'))) fail(403, '비밀번호가 맞지 않습니다.');
  // 비밀번호를 통과한 열람자에게는 원래 제목·작성자 이름까지 보여 준다(내 문의 표시는 하지 않는다).
  return json({ inquiry: publicDetail(doc, mine, true), locked: false });
}

async function adminItem(request, env, fetchFn, url, id) {
  if (request.method === 'GET') {
    return json({ inquiry: adminDetail(await getDoc(env, fetchFn, id)) });
  }
  if (request.method === 'PATCH') {
    assertSameOrigin(request, url);
    const doc = await getDoc(env, fetchFn, id);
    const value = await payload(request);
    if (typeof value.answer !== 'string') fail(400, '답변 내용을 입력해 주세요.');
    const answer = value.answer.trim();
    if (answer.length > 5000) fail(400, '답변은 5000자 이내로 입력해 주세요.');
    const now = new Date().toISOString();
    const fields = {
      ...(doc.fields || {}),
      answer: { stringValue: answer },
      answeredAt: { stringValue: answer ? now : '' },
      updatedAt: { stringValue: now }
    };
    const updated = await firestore(env, fetchFn, `${collectionUrl(env)}/${id}?currentDocument.updateTime=${encodeURIComponent(doc.updateTime)}`, { method: 'PATCH', body: { fields } });
    return json({ inquiry: adminDetail(updated) });
  }
  if (request.method === 'DELETE') {
    assertSameOrigin(request, url);
    const doc = await getDoc(env, fetchFn, id);
    await firestore(env, fetchFn, `${collectionUrl(env)}/${id}?currentDocument.updateTime=${encodeURIComponent(doc.updateTime)}`, { method: 'DELETE' });
    return json({ deleted: true });
  }
  fail(405, '지원하지 않는 요청입니다.');
}

export async function handleInquiry(request, env, { admin = false, fetchFn = fetch } = {}) {
  const respond = (data, status = 200) => {
    const response = json(data, status);
    return admin ? response : corsResponse(request, response);
  };
  const finalize = response => admin ? response : corsResponse(request, response);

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
        'Access-Control-Allow-Headers': PREFLIGHT_HEADERS,
        'Access-Control-Max-Age': '600',
        'Vary': 'Origin'
      }
    });
  }

  try {
    const url = new URL(request.url);
    const base = admin ? '/api/admin/inquiries' : '/api/inquiries';
    const route = url.pathname.startsWith(base) ? url.pathname.slice(base.length) : '';
    if (!admin && route === '/config' && request.method === 'GET') return respond({ ready: inquiryReady(env), turnstileSiteKey: env.TURNSTILE_SITE_KEY || '' });
    if (!inquiryReady(env)) fail(503, '문의 게시판 연결을 준비하고 있습니다. 잠시 후 다시 방문해 주세요.');

    if (!route) {
      if (request.method === 'GET') return respond(await list(request, env, fetchFn, url, admin));
      if (!admin && request.method === 'POST') return finalize(await create(request, env, fetchFn, url));
      fail(405, '지원하지 않는 요청입니다.');
    }
    if (!admin) {
      const view = /^\/([A-Za-z0-9_-]{1,128})\/view$/.exec(route);
      if (view) {
        if (request.method !== 'POST') fail(405, '지원하지 않는 요청입니다.');
        return finalize(await viewInquiry(request, env, fetchFn, url, view[1]));
      }
    }
    if (!/^\/[A-Za-z0-9_-]{1,128}$/.test(route)) fail(404, '문의를 찾을 수 없습니다.');
    const id = route.slice(1);
    if (admin) return await adminItem(request, env, fetchFn, url, id);
    if (request.method !== 'GET') fail(405, '지원하지 않는 요청입니다.');
    return finalize(await getPublic(request, env, fetchFn, id));
  } catch (error) {
    if (error instanceof InquiryError) return respond({ error: error.message }, error.status);
    console.error('Inquiry request failed', error?.message || error);
    return respond({ error: '문의 게시판 연결을 확인한 후 다시 시도해 주세요.' }, 503);
  }
}
