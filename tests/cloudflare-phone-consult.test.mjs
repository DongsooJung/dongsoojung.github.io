import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePhoneConsult, validatePhoneConsult, koreanDateLabel, buildConsultMessages, phoneConsultReady } from '../cloudflare/phone-consult.mjs';
import { handleRequest } from '../cloudflare/routes.mjs';

const origin = 'https://stargate.stargate8225.workers.dev';
const siteOrigin = 'https://stargateedu.co.kr';
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pem = '-----BEGIN PRIVATE KEY-----\n' + Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64') + '\n-----END PRIVATE KEY-----';

const kstDate = offsetDays => new Date(Date.now() + 9 * 3600 * 1000 + offsetDays * 86400000).toISOString().slice(0, 10);

function fieldsOf(values) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => {
    if (typeof value === 'boolean') return [key, { booleanValue: value }];
    if (typeof value === 'number') return [key, { integerValue: String(value) }];
    return [key, { stringValue: String(value) }];
  }));
}
function docOf(id, values) {
  return { name: `projects/demo/databases/(default)/documents/stargatePhoneConsults/${id}`, fields: fieldsOf(values), updateTime: '2026-12-19T00:00:00.000001Z' };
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
      return Response.json({
        success: options.challenge !== false,
        hostname: options.challengeHostname || new URL(origin).hostname,
        action: options.action || 'phone_consult'
      });
    }
    if (url.includes('api.solapi.com')) {
      if (options.solapiError) return Response.json({ errorCode: 'InvalidIp', errorMessage: '허용되지 않은 IP(172.68.175.85)로 접근하고 있습니다.' }, { status: 403 });
      const body = JSON.parse(init.body);
      return Response.json({ groupInfo: { groupId: 'G-' + body.messages.length }, failedMessageList: [], messageList: body.messages });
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
      const doc = { name: `projects/demo/databases/(default)/documents/stargatePhoneConsults/${newId}`, fields: body.fields, updateTime: '2026-12-19T00:00:01.000001Z' };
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

function envFor({ docs, options, limit = true, sequence = 0, noSolapi = false } = {}) {
  const m = mock(docs, options);
  let next = sequence;
  const env = {
    FIREBASE_PROJECT_ID: 'demo',
    FIREBASE_API_KEY: 'web-key',
    FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: 'demo', client_email: 'phone@demo.iam.gserviceaccount.com', private_key_id: 'phone-consult-test-key', private_key: pem }),
    TURNSTILE_SITE_KEY: 'site',
    TURNSTILE_SECRET_KEY: 'secret',
    VISITOR_ANALYTICS: {
      idFromName: name => name,
      get: () => ({
        phoneConsultSequence: async () => { next += 1; return next; },
        inquiryLimit: async () => limit
      })
    }
  };
  if (!noSolapi) { env.SOLAPI_API_KEY = 'solapi-key'; env.SOLAPI_API_SECRET = 'solapi-secret'; }
  return { env, ...m };
}

function request(path = '', { method = 'GET', body, origin: reqOrigin = origin, admin = false, headers: extraHeaders = {} } = {}) {
  const headers = { ...extraHeaders };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (reqOrigin) headers.Origin = reqOrigin;
  return new Request(`${origin}${admin ? '/api/admin/phone-consult' : '/api/phone-consult'}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

function validInput(overrides = {}) {
  return {
    name: '홍길동',
    phone: '010-1111-2222',
    preferredDate: kstDate(1),
    preferredSlot: '14:00-16:00',
    topic: 'KOI·정보올림피아드',
    message: '중2 KOI 1차 준비 중입니다.',
    consent: true,
    source: 'stargateedu.co.kr/callback?from=home',
    turnstileToken: 'token',
    ...overrides
  };
}

test('config exposes readiness and the public turnstile key only', async () => {
  const { env } = envFor();
  const response = await handlePhoneConsult(new Request(origin + '/api/phone-consult/config'), env);
  assert.equal(response.status, 200);
  const value = await response.json();
  assert.equal(value.ready, true);
  assert.equal(value.turnstileSiteKey, 'site');
  assert.equal(value.notificationConfigured, true);
  assert.ok(!JSON.stringify(value).includes('private_key'));
  assert.equal(phoneConsultReady({ TURNSTILE_SECRET_KEY: undefined }), false);
  assert.equal((await handlePhoneConsult(new Request(origin + '/api/phone-consult/config'), { ...env, TURNSTILE_SECRET_KEY: undefined }).then(r => r.json())).ready, false);
  assert.equal((await handlePhoneConsult(request('', { method: 'POST', body: validInput() }), { ...env, FIREBASE_SERVICE_ACCOUNT: undefined })).status, 503);
  assert.equal((await handleRequest(new Request(origin + '/api/phone-consult/config'), env)).status, 200);
});

test('phone consult validation, date labels and message building', () => {
  const cleaned = validatePhoneConsult(validInput({ name: '  홍길동  ', phone: '010-1111-2222' }));
  assert.equal(cleaned.name, '홍길동');
  assert.equal(cleaned.phone, '01011112222');
  assert.equal(cleaned.consent, true);
  assert.equal(cleaned.bookingMethod, 'phone');
  assert.throws(() => validatePhoneConsult(validInput({ bookingMethod: 'other' })), /상담 방식/);
  for (const bookingMethod of ['visit', 'zoom']) {
    const booking = validatePhoneConsult(validInput({ bookingMethod, preferredDate: kstDate(13) }));
    assert.equal(booking.bookingMethod, bookingMethod);
    const notifications = buildConsultMessages(booking, 7, {});
    assert.match(notifications[0].text, bookingMethod === 'visit' ? /대치동 방문/ : /ZOOM/);
    assert.match(notifications[1].text, /확정/);
  }
  assert.throws(() => validatePhoneConsult(validInput({ name: '홍' })), /이름/);
  assert.throws(() => validatePhoneConsult(validInput({ phone: '02-123-4567' })), /휴대전화번호/);
  assert.throws(() => validatePhoneConsult(validInput({ preferredDate: '2026-13-40' })), /통화 희망 날짜/);
  assert.throws(() => validatePhoneConsult(validInput({ preferredDate: kstDate(-1) })), /30일/);
  assert.throws(() => validatePhoneConsult(validInput({ preferredDate: kstDate(40) })), /30일/);
  assert.throws(() => validatePhoneConsult(validInput({ preferredSlot: '08:00-09:00' })), /시간대/);
  assert.throws(() => validatePhoneConsult(validInput({ topic: '동아리' })), /상담 주제/);
  assert.throws(() => validatePhoneConsult(validInput({ message: 'a'.repeat(501) })), /500자/);
  assert.throws(() => validatePhoneConsult(validInput({ consent: false })), /동의/);
  assert.equal(koreanDateLabel('2026-12-20'), '12월 20일(일)');

  const messages = buildConsultMessages(cleaned, 7, { SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's' });
  assert.equal(messages.length, 2);
  assert.equal(messages[0].to, '01042668224');
  assert.equal(messages[0].from, '01095878225');
  assert.match(messages[0].text, /대표 전화상담 신청/);
  assert.match(messages[0].text, /#7/);
  assert.match(messages[0].text, /홍길동 010-1111-2222/);
  assert.match(messages[0].text, /KOI·정보올림피아드/);
  assert.match(messages[0].text, /중2 KOI 1차 준비 중입니다/);
  assert.equal(messages[1].to, '01011112222');
  assert.match(messages[1].text, /접수되었습니다/);
  const same = buildConsultMessages({ ...cleaned, phone: '01042668224' }, 8, {});
  assert.equal(same.length, 1);
  const off = buildConsultMessages(cleaned, 9, { PHONE_CONSULT_ACK: 'off' });
  assert.equal(off.length, 1);
});

test('creating a phone consult saves to Firestore and sends the Solapi notification', async () => {
  const m = envFor({ sequence: 0 });
  const response = await handlePhoneConsult(request('', { method: 'POST', body: validInput() }), m.env, { fetchFn: m.fetchFn });
  assert.equal(response.status, 201);
  const value = await response.json();
  assert.equal(value.ok, true);
  assert.equal(value.consultation.number, 1);
  assert.equal(value.consultation.status, 'new');
  assert.equal(value.notification.sent, true);
  assert.equal(value.notification.status, 'sent');
  assert.ok(!JSON.stringify(value).includes('01011112222'));
  assert.ok(!JSON.stringify(value).includes('solapi-secret'));

  const write = m.calls.find(call => call.method === 'POST' && call.url.includes('firestore'));
  const written = JSON.parse(write.init.body).fields;
  assert.equal(written.number.integerValue, '1');
  assert.equal(written.name.stringValue, '홍길동');
  assert.equal(written.phone.stringValue, '01011112222');
  assert.equal(written.consent.booleanValue, true);
  assert.equal(written.status.stringValue, 'new');

  const patch = m.calls.find(call => call.method === 'PATCH' && call.url.includes('firestore'));
  assert.match(patch.url, /currentDocument\.updateTime=/);
  const patched = JSON.parse(patch.init.body).fields;
  assert.equal(patched.notifyStatus.stringValue, 'sent');
  assert.equal(patched.notifyAccepted.integerValue, '2');

  const verify = m.calls.find(call => call.url.includes('siteverify'));
  assert.match(String(verify.init.body), /response=token/);
  assert.match(String(verify.init.body), /secret=secret/);

  const solapiCall = m.calls.find(call => call.url.includes('api.solapi.com'));
  assert.equal(solapiCall.url, 'https://api.solapi.com/messages/v4/send-many/detail');
  assert.match(solapiCall.init.headers.Authorization, /^HMAC-SHA256 apiKey=solapi-key, date=/);
  const solapiBody = JSON.parse(solapiCall.init.body);
  assert.equal(solapiBody.strict, true);
  assert.equal(solapiBody.messages.length, 2);
  assert.equal(solapiBody.messages[0].to, '01042668224');
  assert.equal(solapiBody.messages[0].from, '01095878225');
  assert.equal(solapiBody.messages[0].country, '82');
  assert.match(solapiBody.messages[0].text, /홍길동/);
  assert.equal(solapiBody.messages[1].to, '01011112222');
});

test('visit and Zoom booking requests persist the selected method and acknowledge pending confirmation', async () => {
  for (const bookingMethod of ['visit', 'zoom']) {
    const m = envFor({ sequence: 0 });
    const response = await handlePhoneConsult(request('', { method: 'POST', body: validInput({ bookingMethod }) }), m.env, { fetchFn: m.fetchFn });
    assert.equal(response.status, 201);
    const value = await response.json();
    assert.equal(value.consultation.bookingMethod, bookingMethod);
    const write = m.calls.find(call => call.method === 'POST' && call.url.includes('firestore'));
    assert.equal(JSON.parse(write.init.body).fields.bookingMethod.stringValue, bookingMethod);
    const solapiCall = m.calls.find(call => call.url.includes('api.solapi.com'));
    const messages = JSON.parse(solapiCall.init.body).messages;
    assert.match(messages[1].text, /일정은 그때 확정/);
  }
});

test('phone consult accepts the stargateedu.co.kr origin with CORS and Turnstile hostname', async () => {
  const m = envFor({ options: { challengeHostname: 'stargateedu.co.kr' } });
  // 정적 페이지(stargateedu.co.kr)에서 Worker로 가는 실제 브라우저 요청은 Sec-Fetch-Site: cross-site를 보낸다.
  const response = await handlePhoneConsult(request('', { method: 'POST', body: validInput(), origin: siteOrigin, headers: { 'Sec-Fetch-Site': 'cross-site' } }), m.env, { fetchFn: m.fetchFn });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('access-control-allow-origin'), siteOrigin);
  assert.equal(response.headers.get('vary'), 'Origin');

  const preflight = await handlePhoneConsult(new Request(origin + '/api/phone-consult', {
    method: 'OPTIONS',
    headers: { Origin: siteOrigin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }
  }), m.env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), siteOrigin);

  const config = await handlePhoneConsult(new Request(origin + '/api/phone-consult/config', { headers: { Origin: siteOrigin } }), m.env);
  assert.equal(config.headers.get('access-control-allow-origin'), siteOrigin);

  const badPreflight = await handlePhoneConsult(new Request(origin + '/api/phone-consult', {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.invalid', 'Access-Control-Request-Method': 'POST' }
  }), m.env);
  assert.equal(badPreflight.status, 403);

  const wrongHost = envFor({ options: { challengeHostname: 'evil.invalid' } });
  assert.equal((await handlePhoneConsult(request('', { method: 'POST', body: validInput(), origin: siteOrigin }), wrongHost.env, { fetchFn: wrongHost.fetchFn })).status, 403);
});

test('create rejects bad input, cross-origin, failed challenges and rate limits before storage', async () => {
  const bad = envFor();
  assert.equal((await handlePhoneConsult(request('', { method: 'POST', body: validInput({ topic: '동아리' }) }), bad.env, { fetchFn: bad.fetchFn })).status, 400);
  assert.ok(!bad.calls.some(call => call.url.includes('firestore')));

  const cross = envFor();
  assert.equal((await handlePhoneConsult(request('', { method: 'POST', body: validInput(), origin: 'https://evil.invalid' }), cross.env, { fetchFn: cross.fetchFn })).status, 403);
  assert.ok(!cross.calls.some(call => call.url.includes('firestore')));

  for (const options of [{ challenge: false }, { action: 'inquiry_write' }]) {
    const m = envFor({ options });
    assert.equal((await handlePhoneConsult(request('', { method: 'POST', body: validInput() }), m.env, { fetchFn: m.fetchFn })).status, 403);
    assert.ok(!m.calls.some(call => call.url.includes('firestore')));
  }

  const limited = envFor({ limit: false });
  assert.equal((await handlePhoneConsult(request('', { method: 'POST', body: validInput() }), limited.env, { fetchFn: limited.fetchFn })).status, 429);
  assert.ok(!limited.calls.some(call => call.url.includes('firestore')));

  const missing = envFor();
  assert.equal((await handlePhoneConsult(request('', { method: 'POST', body: validInput({ turnstileToken: '' }) }), missing.env, { fetchFn: missing.fetchFn })).status, 400);
  assert.equal((await handlePhoneConsult(request('', { method: 'POST', body: validInput({ message: 'a'.repeat(40000) }) }), missing.env, { fetchFn: missing.fetchFn })).status, 413);
  assert.equal((await handlePhoneConsult(new Request(origin + '/api/phone-consult', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'text/plain' }, body: JSON.stringify(validInput()) }), missing.env, { fetchFn: missing.fetchFn })).status, 415);
});

test('a Solapi failure is recorded on the saved consultation without losing the request', async () => {
  const m = envFor({ options: { solapiError: true } });
  const response = await handlePhoneConsult(request('', { method: 'POST', body: validInput() }), m.env, { fetchFn: m.fetchFn });
  assert.equal(response.status, 201);
  const value = await response.json();
  assert.equal(value.notification.sent, false);
  assert.equal(value.notification.status, 'failed');
  assert.equal(value.consultation.number, 1);
  const patch = m.calls.find(call => call.method === 'PATCH' && call.url.includes('firestore'));
  const patched = JSON.parse(patch.init.body).fields;
  assert.equal(patched.notifyStatus.stringValue, 'failed');
  assert.match(patched.notifyError.stringValue, /허용되지 않은 IP/);
  assert.ok(!JSON.stringify(value).includes('172.68.175.85'));

  const noSolapi = envFor({ noSolapi: true });
  const saved = await handlePhoneConsult(request('', { method: 'POST', body: validInput() }), noSolapi.env, { fetchFn: noSolapi.fetchFn });
  assert.equal(saved.status, 201);
  const savedValue = await saved.json();
  assert.equal(savedValue.notification.status, 'not_configured');
  assert.equal(savedValue.notification.sent, false);
  assert.ok(!noSolapi.calls.some(call => call.url.includes('api.solapi.com')));
});

function fixtureDocs() {
  return [
    docOf('cA', { number: 2, name: '김철수', phone: '01022223333', preferredDate: '2026-12-20', preferredSlot: '10:00-12:00', topic: '수업·수강 상담', message: '겨울반 문의', consent: true, source: 'home', status: 'new', notifyStatus: 'failed', notifyError: '허용되지 않은 IP', notifyAccepted: 0, adminNote: '', createdAt: '2026-12-19T02:00:00.000Z', updatedAt: '2026-12-19T02:00:00.000Z' }),
    docOf('cB', { number: 1, name: '홍길동', phone: '01011112222', preferredDate: '2026-12-21', preferredSlot: '14:00-16:00', topic: 'KOI·정보올림피아드', message: 'KOI 상담', consent: true, source: 'callback', status: 'done', notifyStatus: 'sent', notifyError: '', notifyAccepted: 1, adminNote: '통화 완료', createdAt: '2026-12-18T02:00:00.000Z', updatedAt: '2026-12-18T03:00:00.000Z' })
  ];
}

test('admin endpoints stay behind Cloudflare Access and can list, update and delete consultations', async () => {
  assert.equal((await handleRequest(new Request(origin + '/api/admin/phone-consult'), {})).status, 401);
  assert.equal((await handleRequest(new Request(origin + '/api/admin/phone-consult/abc'), {})).status, 401);

  const m = envFor({ docs: fixtureDocs() });
  const listed = await handlePhoneConsult(request('', { admin: true }), m.env, { admin: true, fetchFn: m.fetchFn }).then(r => r.json());
  assert.equal(listed.total, 2);
  assert.deepEqual(listed.consultations.map(item => item.id), ['cA', 'cB']);
  assert.equal(listed.consultations[0].phone, '01022223333');
  assert.equal(listed.consultations[0].notifyError, '허용되지 않은 IP');

  const filtered = await handlePhoneConsult(request('?status=done', { admin: true }), m.env, { admin: true, fetchFn: m.fetchFn }).then(r => r.json());
  assert.deepEqual(filtered.consultations.map(item => item.id), ['cB']);
  const searched = await handlePhoneConsult(request('?q=' + encodeURIComponent('KOI'), { admin: true }), m.env, { admin: true, fetchFn: m.fetchFn }).then(r => r.json());
  assert.deepEqual(searched.consultations.map(item => item.id), ['cB']);
  assert.equal((await handlePhoneConsult(request('?status=unknown', { admin: true }), m.env, { admin: true, fetchFn: m.fetchFn })).status, 400);
  assert.equal((await handlePhoneConsult(request('?q=' + 'a'.repeat(51), { admin: true }), m.env, { admin: true, fetchFn: m.fetchFn })).status, 400);

  const detail = await handlePhoneConsult(request('/cA', { admin: true }), m.env, { admin: true, fetchFn: m.fetchFn }).then(r => r.json());
  assert.equal(detail.consultation.message, '겨울반 문의');

  const updatedResponse = await handlePhoneConsult(request('/cA', { method: 'PATCH', admin: true, body: { status: 'done', adminNote: '오후에 전화드림' } }), m.env, { admin: true, fetchFn: m.fetchFn });
  assert.equal(updatedResponse.status, 200);
  const updated = await updatedResponse.json();
  assert.equal(updated.consultation.status, 'done');
  assert.equal(updated.consultation.adminNote, '오후에 전화드림');
  const patch = m.calls.find(call => call.method === 'PATCH' && call.url.includes('firestore'));
  assert.match(patch.url, /currentDocument\.updateTime=/);
  assert.equal(new Set(Object.keys(JSON.parse(patch.init.body).fields)).has('name'), true);

  assert.equal((await handlePhoneConsult(request('/cA', { method: 'PATCH', admin: true, body: { status: 'invalid' } }), m.env, { admin: true, fetchFn: m.fetchFn })).status, 400);
  assert.equal((await handlePhoneConsult(request('/cA', { method: 'PATCH', admin: true, body: { status: 'done', adminNote: 'a'.repeat(1001) } }), m.env, { admin: true, fetchFn: m.fetchFn })).status, 400);
  assert.equal((await handlePhoneConsult(request('/cA', { method: 'PATCH', admin: true, body: { status: 'done' }, origin: 'https://evil.invalid' }), m.env, { admin: true, fetchFn: m.fetchFn })).status, 403);

  const removed = await handlePhoneConsult(request('/cA', { method: 'DELETE', admin: true }), m.env, { admin: true, fetchFn: m.fetchFn });
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).deleted, true);
  assert.equal(m.state.has('cA'), false);
  assert.equal((await handlePhoneConsult(request('/missing', { admin: true }), m.env, { admin: true, fetchFn: m.fetchFn })).status, 404);
});
