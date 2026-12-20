import test from 'node:test';
import assert from 'node:assert/strict';
import { handleInquiry, validateInquiry, maskName, hashPassword, inquiryReady } from '../cloudflare/inquiries.mjs';
import { handleRequest } from '../cloudflare/routes.mjs';

const origin = 'https://stargate.stargate8225.workers.dev';
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pem = '-----BEGIN PRIVATE KEY-----\n' + Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64') + '\n-----END PRIVATE KEY-----';

function fieldsOf(values) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => {
    if (typeof value === 'boolean') return [key, { booleanValue: value }];
    if (typeof value === 'number') return [key, { integerValue: String(value) }];
    return [key, { stringValue: String(value) }];
  }));
}
function docOf(id, values) {
  return { name: `projects/demo/databases/(default)/documents/stargateInquiries/${id}`, fields: fieldsOf(values), updateTime: '2026-12-19T00:00:00.000001Z' };
}
function mock(docs = [], options = {}) {
  const calls = [];
  const state = new Map(docs.map(doc => [doc.name.split('/').at(-1), structuredClone(doc)]));
  let created = 0;
  const fetchFn = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    calls.push({ url, method, init });
    if (url.includes('oauth2.googleapis.com/token')) return Response.json({ access_token: 'server-token', expires_in: 3600 });
    if (url.includes('challenges.cloudflare.com')) {
      return Response.json({ success: options.challenge !== false, hostname: options.hostname || new URL(origin).hostname, action: options.action || 'inquiry_write' });
    }
    if (!url.includes('firestore.googleapis.com')) throw new Error('unexpected fetch ' + method + ' ' + url);
    const clean = url.split('?')[0];
    const id = clean.split('/').pop();
    const query = url.includes('?') ? url.slice(url.indexOf('?')) : '';
    if (method === 'GET' && query.includes('pageSize')) return Response.json({ documents: [...state.values()].map(doc => structuredClone(doc)) });
    if (method === 'GET') {
      const doc = state.get(id);
      if (!doc) return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
      return Response.json(structuredClone(doc));
    }
    if (method === 'POST') {
      created += 1;
      const body = JSON.parse(init.body);
      const newId = options.newId || `new${created}`;
      const doc = { name: `projects/demo/databases/(default)/documents/stargateInquiries/${newId}`, fields: body.fields, updateTime: '2026-12-19T00:00:01.000001Z' };
      state.set(newId, doc);
      return Response.json(structuredClone(doc));
    }
    if (method === 'PATCH') {
      const body = JSON.parse(init.body);
      const existing = state.get(id);
      if (!existing) return new Response('{}', { status: 404 });
      const updated = { ...existing, fields: body.fields, updateTime: '2026-12-19T00:05:00.000001Z' };
      state.set(id, updated);
      return Response.json(structuredClone(updated));
    }
    if (method === 'DELETE') { state.delete(id); return Response.json({}); }
    throw new Error('unexpected method ' + method);
  };
  return { fetchFn, calls, state };
}

function envFor({ docs, options, member, limit = true, sequence = 0 } = {}) {
  const kv = new Map();
  if (member) kv.set(`sess:${member.token}`, JSON.stringify({ provider: member.provider || 'google', id: member.id, nickname: member.nickname || '', email: 'member@example.com', exp: Date.now() + 3600000 }));
  const m = mock(docs, options);
  let next = sequence;
  const env = {
    FIREBASE_PROJECT_ID: 'demo',
    FIREBASE_API_KEY: 'web-key',
    FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: 'demo', client_email: 'inquiry@demo.iam.gserviceaccount.com', private_key_id: 'inquiry-test-key', private_key: pem }),
    TURNSTILE_SITE_KEY: 'site',
    TURNSTILE_SECRET_KEY: 'secret',
    PRO_USERS: { get: async key => kv.get(key) ?? null },
    VISITOR_ANALYTICS: {
      idFromName: name => name,
      get: () => ({
        inquirySequence: async () => { next += 1; return next; },
        inquiryLimit: async () => limit
      })
    }
  };
  return { env, ...m, kv };
}

function request(path = '', { method = 'GET', body, token, origin: reqOrigin = origin, admin = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (reqOrigin) headers.Origin = reqOrigin;
  if (token) headers.Authorization = 'Bearer ' + token;
  return new Request(`${origin}${admin ? '/api/admin/inquiries' : '/api/inquiries'}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

const valid = { type: '수업/과외', title: 'KOI 중등반 문의', authorName: '홍길동', contact: 'hong@example.com', body: '겨울방학 중등반 일정이 궁금합니다.', secret: true, password: '1234', turnstileToken: 'token' };

test('config exposes readiness and the public turnstile key only', async () => {
  const response = await handleInquiry(new Request(origin + '/api/inquiries/config'), envFor().env);
  assert.equal(response.status, 200);
  const value = await response.json();
  assert.equal(value.ready, true);
  assert.equal(value.turnstileSiteKey, 'site');
  assert.ok(!JSON.stringify(value).includes('private_key'));
  assert.equal(inquiryReady({ TURNSTILE_SECRET_KEY: undefined }), false);
  assert.equal((await handleInquiry(new Request(origin + '/api/inquiries/config'), { ...envFor().env, TURNSTILE_SECRET_KEY: undefined }).then(r => r.json())).ready, false);
  assert.equal((await handleInquiry(request(''), { ...envFor().env, FIREBASE_SERVICE_ACCOUNT: undefined })).status, 503);
});

test('inquiry validation, name masking and password hashing', async () => {
  const cleaned = validateInquiry({ ...valid, title: '  제목  ' });
  assert.equal(cleaned.title, '제목');
  assert.equal(cleaned.secret, true);
  assert.throws(() => validateInquiry({ ...valid, type: '기타' }), /문의 유형/);
  assert.throws(() => validateInquiry({ ...valid, title: 'x' }), /제목/);
  assert.throws(() => validateInquiry({ ...valid, body: '짧음' }), /문의 내용/);
  assert.throws(() => validateInquiry({ ...valid, contact: 'not-a-contact' }), /연락처/);
  assert.throws(() => validateInquiry({ ...valid, password: '123' }), /비밀번호/);
  assert.throws(() => validateInquiry({ ...valid, password: '12 34' }), /공백/);
  assert.equal(validateInquiry({ ...valid, secret: false, password: '' }).password, undefined);
  assert.equal(validateInquiry({ ...valid, contact: '010-1234-5678' }).contact, '010-1234-5678');
  assert.equal(validateInquiry({ ...valid, contact: '' }).contact, '');

  assert.equal(maskName('홍길동'), '홍*동');
  assert.equal(maskName('김철'), '김*');
  assert.equal(maskName('홍길동님'), '홍**님');
  assert.equal(maskName('Alexander'), 'Al***r');
  assert.equal(maskName(''), '익명');

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const first = await hashPassword('1234', salt);
  const second = await hashPassword('1234', salt);
  const wrong = await hashPassword('1235', salt);
  assert.equal(first.length, 32);
  assert.deepEqual(first, second);
  assert.notDeepEqual(first, wrong);
});

test('creating an inquiry hashes the password and never returns it', async () => {
  const { env, calls, state, fetchFn } = envFor({ member: { token: 'sg_abc123', id: 'g1', nickname: '홍길동', provider: 'google' }, sequence: 0 });
  const response = await handleInquiry(request('', { method: 'POST', body: valid, token: 'sg_abc123' }), env, { fetchFn });
  assert.equal(response.status, 201);
  const { inquiry } = await response.json();
  assert.equal(inquiry.title, valid.title);
  assert.equal(inquiry.body, valid.body);
  assert.equal(inquiry.secret, true);
  assert.equal(inquiry.mine, true);
  assert.equal(inquiry.number, 1);
  assert.equal(inquiry.status, 'pending');
  assert.ok(!JSON.stringify(inquiry).includes('1234'));
  assert.ok(!JSON.stringify(inquiry).includes('password'));

  const write = calls.find(call => call.method === 'POST' && call.url.includes('firestore'));
  assert.ok(write, 'Firestore write expected');
  const written = JSON.parse(write.init.body).fields;
  assert.equal(written.authorKey.stringValue, 'google:g1');
  assert.equal(written.number.integerValue, '1');
  assert.equal(written.secret.booleanValue, true);
  assert.equal(written.passwordHash.stringValue.length > 0, true);
  assert.notEqual(written.passwordHash.stringValue, '1234');
  assert.ok(written.passwordSalt.stringValue.length > 0);
  assert.equal(written.answer.stringValue, '');
  const stored = JSON.parse(JSON.stringify([...state.values()][0].fields));
  assert.ok(!JSON.stringify(stored).includes('"1234"'));
  assert.ok(calls.some(call => call.url.includes('siteverify')));

  const verify = calls.find(call => call.url.includes('siteverify'));
  assert.match(String(verify.init.body), /response=token/);
});

test('create rejects bad input, cross-origin, failed challenges and rate limits before storage', async () => {
  const bad = envFor();
  assert.equal((await handleInquiry(request('', { method: 'POST', body: { ...valid, type: '기타' } }), bad.env, { fetchFn: bad.fetchFn })).status, 400);
  assert.ok(!bad.calls.some(call => call.url.includes('firestore')));

  const cross = envFor();
  assert.equal((await handleInquiry(request('', { method: 'POST', body: valid, origin: 'https://evil.invalid' }), cross.env, { fetchFn: cross.fetchFn })).status, 403);
  assert.ok(!cross.calls.some(call => call.url.includes('firestore')));

  for (const options of [{ challenge: false }, { action: 'board_write' }]) {
    const m = envFor({ options });
    assert.equal((await handleInquiry(request('', { method: 'POST', body: valid }), m.env, { fetchFn: m.fetchFn })).status, 403);
    assert.ok(!m.calls.some(call => call.url.includes('firestore')));
  }

  const limited = envFor({ limit: false });
  assert.equal((await handleInquiry(request('', { method: 'POST', body: valid }), limited.env, { fetchFn: limited.fetchFn })).status, 429);
  assert.ok(!limited.calls.some(call => call.url.includes('firestore')));

  const missing = envFor();
  assert.equal((await handleInquiry(request('', { method: 'POST', body: { ...valid, turnstileToken: '' } }), missing.env, { fetchFn: missing.fetchFn })).status, 400);
  assert.equal((await handleInquiry(request('', { method: 'POST', body: { ...valid, body: 'a'.repeat(40000) } }), missing.env, { fetchFn: missing.fetchFn })).status, 413);
  assert.equal((await handleInquiry(new Request(origin + '/api/inquiries', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'text/plain' }, body: JSON.stringify(valid) }), missing.env, { fetchFn: missing.fetchFn })).status, 415);
});

test('create accepts public static pages over CORS from the allowlisted origins only', async () => {
  const siteOrigin = 'https://stargateedu.co.kr';
  const m = envFor({ options: { hostname: 'stargateedu.co.kr' } });
  const response = await handleInquiry(request('', { method: 'POST', body: valid, origin: siteOrigin }), m.env, { fetchFn: m.fetchFn });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('access-control-allow-origin'), siteOrigin);
  assert.match(String(response.headers.get('vary')), /Origin/i);
  const { inquiry } = await response.json();
  assert.equal(inquiry.title, valid.title);
  assert.ok(m.calls.some(call => call.method === 'POST' && call.url.includes('firestore')));

  for (const allowed of ['https://www.stargateedu.co.kr', origin]) {
    const ok = envFor({ options: { hostname: new URL(allowed).hostname } });
    const created = await handleInquiry(request('', { method: 'POST', body: valid, origin: allowed }), ok.env, { fetchFn: ok.fetchFn });
    assert.equal(created.status, 201);
    assert.equal(created.headers.get('access-control-allow-origin'), allowed);
  }

  for (const blocked of ['https://evil.invalid', 'http://stargateedu.co.kr', 'null']) {
    const bad = envFor();
    const denied = await handleInquiry(request('', { method: 'POST', body: valid, origin: blocked }), bad.env, { fetchFn: bad.fetchFn });
    assert.equal(denied.status, 403, `origin ${blocked}`);
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
    assert.ok(!bad.calls.some(call => call.url.includes('firestore')));
  }
  const missingOrigin = envFor();
  const noOrigin = await handleInquiry(new Request(origin + '/api/inquiries', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(valid) }), missingOrigin.env, { fetchFn: missingOrigin.fetchFn });
  assert.equal(noOrigin.status, 403);
  assert.ok(!missingOrigin.calls.some(call => call.url.includes('firestore')));

  const foreignChallenge = envFor({ options: { hostname: 'evil.invalid' } });
  assert.equal((await handleInquiry(request('', { method: 'POST', body: valid, origin: siteOrigin }), foreignChallenge.env, { fetchFn: foreignChallenge.fetchFn })).status, 403);
  assert.ok(!foreignChallenge.calls.some(call => call.url.includes('firestore')));
});

test('public config and preflight answer CORS for the static site origins', async () => {
  const siteOrigin = 'https://stargateedu.co.kr';
  const m = envFor();
  const config = await handleInquiry(new Request(origin + '/api/inquiries/config', { headers: { Origin: siteOrigin } }), m.env, { fetchFn: m.fetchFn });
  assert.equal(config.status, 200);
  assert.equal(config.headers.get('access-control-allow-origin'), siteOrigin);
  assert.equal((await config.json()).turnstileSiteKey, 'site');

  const preflight = await handleInquiry(new Request(origin + '/api/inquiries', {
    method: 'OPTIONS',
    headers: { Origin: siteOrigin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }
  }), m.env, { fetchFn: m.fetchFn });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), siteOrigin);
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Content-Type');

  for (const headers of [
    { Origin: 'https://evil.invalid', 'Access-Control-Request-Method': 'POST' },
    { Origin: siteOrigin, 'Access-Control-Request-Method': 'DELETE' },
    { Origin: siteOrigin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization' }
  ]) {
    const rejected = await handleInquiry(new Request(origin + '/api/inquiries', { method: 'OPTIONS', headers }), m.env, { fetchFn: m.fetchFn });
    assert.equal(rejected.status, 403);
    assert.equal(rejected.headers.get('access-control-allow-origin'), null);
  }
});

function fixtureDocs() {
  return [
    docOf('secA', { number: 3, type: '수업/과외', title: '비밀 제목', body: '비밀 본문', authorName: '홍길동', contact: 'hong@example.com', secret: true, answer: '관리자 답변입니다.', answeredAt: '2026-12-19T10:00:00.000Z', authorKey: '', passwordSalt: 'c2FsdA==', passwordHash: 'aGFzaA==', createdAt: '2026-12-19T09:00:00.000Z', updatedAt: '2026-12-19T10:00:00.000Z' }),
    docOf('pubB', { number: 2, type: '기업/B2B', title: '공개 문의', body: '공개 본문', authorName: '김철수', contact: '010-1234-5678', secret: false, answer: '답변입니다.', answeredAt: '2026-12-18T12:00:00.000Z', authorKey: '', createdAt: '2026-12-18T09:00:00.000Z', updatedAt: '2026-12-18T12:00:00.000Z' }),
    docOf('mineC', { number: 1, type: '기술/기타', title: '내 비밀 문의', body: '내가 쓴 비밀 본문', authorName: '홍길동', contact: 'hong@example.com', secret: true, answer: '', answeredAt: '', authorKey: 'google:g1', passwordSalt: 'c2FsdA==', passwordHash: 'aGFzaA==', createdAt: '2026-12-17T09:00:00.000Z', updatedAt: '2026-12-17T09:00:00.000Z' })
  ];
}

test('public listing masks authors and never exposes secret content or contact', async () => {
  const m = envFor({ docs: fixtureDocs() });
  const response = await handleInquiry(request(''), m.env, { fetchFn: m.fetchFn });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const value = await response.json();
  assert.equal(value.total, 3);
  assert.deepEqual(value.inquiries.map(item => item.number), [3, 2, 1]);
  const [secret, open, other] = value.inquiries;
  assert.equal(secret.secret, true);
  assert.equal(secret.title, '');
  assert.equal(secret.authorName, '홍*동');
  assert.equal(secret.status, 'answered');
  assert.equal(secret.mine, false);
  assert.equal(open.title, '공개 문의');
  assert.equal(open.authorName, '김*수');
  assert.equal(open.status, 'answered');
  assert.equal(other.title, '');
  assert.equal(other.status, 'pending');
  const raw = JSON.stringify(value);
  for (const leaked of ['비밀 제목', '비밀 본문', 'hong@example.com', '010-1234-5678', 'passwordHash', 'passwordSalt', '관리자 답변입니다.', '내 비밀 문의']) {
    assert.ok(!raw.includes(leaked), `leaked ${leaked}`);
  }
});

test('logged-in writers see their own secret inquiry in the list', async () => {
  const m = envFor({ docs: fixtureDocs(), member: { token: 'sg_abc123', id: 'g1' } });
  const value = await handleInquiry(request('', { token: 'sg_abc123' }), m.env, { fetchFn: m.fetchFn }).then(r => r.json());
  const mine = value.inquiries.find(item => item.id === 'mineC');
  const secret = value.inquiries.find(item => item.id === 'secA');
  assert.equal(mine.mine, true);
  assert.equal(mine.title, '내 비밀 문의');
  assert.equal(mine.authorName, '홍길동');
  assert.equal(secret.mine, false);
  assert.equal(secret.title, '');
});

test('filters and search work without leaking secret posts', async () => {
  const m = envFor({ docs: fixtureDocs() });
  const list = query => handleInquiry(request(query), m.env, { fetchFn: m.fetchFn }).then(r => r.json());
  assert.deepEqual((await list('?type=' + encodeURIComponent('기업/B2B'))).inquiries.map(i => i.id), ['pubB']);
  assert.deepEqual((await list('?status=pending')).inquiries.map(i => i.id), ['mineC']);
  assert.deepEqual((await list('?status=answered')).inquiries.map(i => i.id), ['secA', 'pubB']);
  assert.deepEqual((await list('?q=' + encodeURIComponent('공개'))).inquiries.map(i => i.id), ['pubB']);
  assert.equal((await list('?q=' + encodeURIComponent('비밀 제목'))).total, 0);
  assert.equal((await list('?q=' + encodeURIComponent('비밀 본문'))).total, 0);
  assert.deepEqual((await list('?q=2')).inquiries.map(i => i.id), ['pubB']);
  assert.deepEqual((await list('?q=' + encodeURIComponent('홍'))).inquiries.map(i => i.id), ['secA', 'mineC']);
  assert.equal((await handleInquiry(request('?type=unknown'), m.env, { fetchFn: m.fetchFn })).status, 400);
  assert.equal((await handleInquiry(request('?cursor=bad'), m.env, { fetchFn: m.fetchFn })).status, 400);
});

test('listing paginates with a createdAt cursor', async () => {
  const docs = Array.from({ length: 12 }, (_, index) => docOf(`doc${String(index).padStart(2, '0')}`, {
    number: 12 - index, type: '기술/기타', title: `문의 ${index}`, body: '본문입니다.', authorName: '테스터', contact: '', secret: false, answer: '', authorKey: '',
    createdAt: `2026-12-19T${String(23 - index).padStart(2, '0')}:00:00.000Z`, updatedAt: '2026-12-19T00:00:00.000Z'
  }));
  const m = envFor({ docs });
  const first = await handleInquiry(request(''), m.env, { fetchFn: m.fetchFn }).then(r => r.json());
  assert.equal(first.inquiries.length, 10);
  assert.equal(first.total, 12);
  assert.ok(first.nextCursor);
  const second = await handleInquiry(request('?cursor=' + encodeURIComponent(first.nextCursor)), m.env, { fetchFn: m.fetchFn }).then(r => r.json());
  assert.equal(second.inquiries.length, 2);
  assert.equal(second.nextCursor, null);
  const ids = [...first.inquiries, ...second.inquiries].map(item => item.id);
  assert.equal(new Set(ids).size, 12);
});

test('detail returns body and answer for public posts, but locks secret posts until the owner or password is verified', async () => {
  const m = envFor({ docs: fixtureDocs(), member: { token: 'sg_abc123', id: 'g1' } });
  const open = await handleInquiry(request('/pubB'), m.env, { fetchFn: m.fetchFn }).then(r => r.json());
  assert.equal(open.locked, false);
  assert.equal(open.inquiry.body, '공개 본문');
  assert.equal(open.inquiry.answer, '답변입니다.');

  const lockedResponse = await handleInquiry(request('/secA'), m.env, { fetchFn: m.fetchFn });
  assert.equal(lockedResponse.status, 200);
  const locked = await lockedResponse.json();
  assert.equal(locked.locked, true);
  assert.equal(locked.inquiry.title, '');
  assert.equal(locked.inquiry.body, undefined);
  assert.equal(locked.inquiry.answer, undefined);
  assert.ok(!JSON.stringify(locked).includes('비밀 본문'));
  assert.ok(!JSON.stringify(locked).includes('관리자 답변입니다.'));

  const own = await handleInquiry(request('/mineC', { token: 'sg_abc123' }), m.env, { fetchFn: m.fetchFn }).then(r => r.json());
  assert.equal(own.locked, false);
  assert.equal(own.inquiry.mine, true);
  assert.equal(own.inquiry.body, '내가 쓴 비밀 본문');

  const notOwn = await handleInquiry(request('/secA', { token: 'sg_abc123' }), m.env, { fetchFn: m.fetchFn }).then(r => r.json());
  assert.equal(notOwn.locked, true);

  assert.equal((await handleInquiry(request('/missing'), m.env, { fetchFn: m.fetchFn })).status, 404);
});

test('secret view checks the password hash, is throttled and rejects cross-origin attempts', async () => {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await hashPassword('1234', salt);
  const b64 = bytes => Buffer.from(bytes).toString('base64');
  const docs = [docOf('secA', { number: 1, type: '수업/과외', title: '비밀 제목', body: '비밀 본문', authorName: '홍길동', contact: '', secret: true, answer: '답변', answeredAt: '2026-12-19T10:00:00.000Z', authorKey: '', passwordSalt: b64(salt), passwordHash: b64(hash), createdAt: '2026-12-19T09:00:00.000Z', updatedAt: '2026-12-19T09:00:00.000Z' })];
  const m = envFor({ docs });
  const wrong = await handleInquiry(request('/secA/view', { method: 'POST', body: { password: '9999' } }), m.env, { fetchFn: m.fetchFn });
  assert.equal(wrong.status, 403);
  assert.equal((await wrong.json()).error, '비밀번호가 맞지 않습니다.');
  const correct = await handleInquiry(request('/secA/view', { method: 'POST', body: { password: '1234' } }), m.env, { fetchFn: m.fetchFn });
  assert.equal(correct.status, 200);
  const value = await correct.json();
  assert.equal(value.locked, false);
  assert.equal(value.inquiry.title, '비밀 제목');
  assert.equal(value.inquiry.authorName, '홍길동');
  assert.equal(value.inquiry.mine, false);
  assert.equal(value.inquiry.body, '비밀 본문');
  assert.equal(value.inquiry.answer, '답변');
  assert.equal((await handleInquiry(request('/secA/view', { method: 'POST', body: { password: '1234' }, origin: 'https://evil.invalid' }), m.env, { fetchFn: m.fetchFn })).status, 403);

  const throttled = envFor({ docs, limit: false });
  assert.equal((await handleInquiry(request('/secA/view', { method: 'POST', body: { password: '1234' } }), throttled.env, { fetchFn: throttled.fetchFn })).status, 429);
  assert.equal((await handleInquiry(request('/secA/view', { method: 'GET' }), m.env, { fetchFn: m.fetchFn })).status, 405);
});

test('admin endpoints stay behind Cloudflare Access and can list, answer and delete inquiries', async () => {
  assert.equal((await handleRequest(new Request(origin + '/api/admin/inquiries'), {})).status, 401);
  assert.equal((await handleRequest(new Request(origin + '/api/admin/inquiries/abc'), {})).status, 401);

  const m = envFor({ docs: fixtureDocs() });
  const listed = await handleInquiry(request('', { admin: true }), m.env, { admin: true, fetchFn: m.fetchFn }).then(r => r.json());
  assert.equal(listed.total, 3);
  const secret = listed.inquiries.find(item => item.id === 'secA');
  assert.equal(secret.title, '비밀 제목');
  assert.equal(secret.contact, 'hong@example.com');
  assert.equal(secret.authorName, '홍길동');
  assert.equal(secret.body, undefined);

  const detail = await handleInquiry(request('/secA', { admin: true }), m.env, { admin: true, fetchFn: m.fetchFn }).then(r => r.json());
  assert.equal(detail.inquiry.body, '비밀 본문');

  const answered = await handleInquiry(request('/pubB', { method: 'PATCH', admin: true, body: { answer: '추가 답변입니다.' } }), m.env, { admin: true, fetchFn: m.fetchFn });
  assert.equal(answered.status, 200);
  const updated = await answered.json();
  assert.equal(updated.inquiry.answer, '추가 답변입니다.');
  assert.equal(updated.inquiry.status, 'answered');
  assert.ok(updated.inquiry.answeredAt);
  const patch = m.calls.find(call => call.method === 'PATCH');
  assert.match(patch.url, /currentDocument\.updateTime=/);
  assert.equal(new Set(Object.keys(JSON.parse(patch.init.body).fields)).has('body'), true);

  const cleared = await handleInquiry(request('/pubB', { method: 'PATCH', admin: true, body: { answer: '   ' } }), m.env, { admin: true, fetchFn: m.fetchFn }).then(r => r.json());
  assert.equal(cleared.inquiry.status, 'pending');
  assert.equal(cleared.inquiry.answeredAt, '');

  const invalid = await handleInquiry(request('/pubB', { method: 'PATCH', admin: true, body: { answer: 3 } }), m.env, { admin: true, fetchFn: m.fetchFn });
  assert.equal(invalid.status, 400);
  const tooLong = await handleInquiry(request('/pubB', { method: 'PATCH', admin: true, body: { answer: 'a'.repeat(5001) } }), m.env, { admin: true, fetchFn: m.fetchFn });
  assert.equal(tooLong.status, 400);

  const removed = await handleInquiry(request('/pubB', { method: 'DELETE', admin: true }), m.env, { admin: true, fetchFn: m.fetchFn });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).deleted, true);
  assert.equal(m.state.has('pubB'), false);

  assert.equal((await handleInquiry(request('/secA', { method: 'PATCH', admin: true, body: { answer: '답' }, origin: 'https://evil.invalid' }), m.env, { admin: true, fetchFn: m.fetchFn })).status, 403);
});
