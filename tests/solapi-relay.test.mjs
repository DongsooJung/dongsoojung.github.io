import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { handlePhoneConsult, buildConsultMessages, notificationMode, notificationReady, relayConfig, EXPIRED_SENDERS } from '../cloudflare/phone-consult.mjs';
import { createRelayServer, validateRelayPayload, bearerMatches, configFromEnv, EXPIRED_SENDERS as RELAY_EXPIRED } from '../server/sms/relay-server.mjs';

/* ------------------------------------------------------- Worker 테스트용 모의 서버 */

const origin = 'https://stargate.stargate8225.workers.dev';
const RELAY_URL = 'https://relay.stargateedu.co.kr/send';
const RELAY_TOKEN = 'relay-token-4f1c2b3a9d8e7f60a1b2c3d4e5f60718';
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pem = '-----BEGIN PRIVATE KEY-----\n' + Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64') + '\n-----END PRIVATE KEY-----';
const kstDate = offsetDays => new Date(Date.now() + 9 * 3600 * 1000 + offsetDays * 86400000).toISOString().slice(0, 10);

function fieldsOf(values) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, typeof value === 'boolean' ? { booleanValue: value } : typeof value === 'number' ? { integerValue: String(value) } : { stringValue: String(value) }]));
}

function mockWorkerFetch(options = {}) {
  const calls = [];
  const docs = new Map();
  let created = 0;
  const fetchFn = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    calls.push({ url, method, init });
    if (url.startsWith('https://relay.')) {
      if (options.relayError) return Response.json({ error: options.relayError, errorMessage: options.relayError }, { status: options.relayStatus || 502 });
      if (options.relayAuthError) return Response.json({ error: '중계 서버 인증에 실패했습니다.' }, { status: 401 });
      const body = JSON.parse(init.body);
      const failedMessageList = options.relayPartial ? [{ statusCode: '3000', statusMessage: '수신 거부' }] : [];
      return Response.json({ groupInfo: { groupId: 'G-' + body.messages.length }, failedMessageList, messageList: body.messages.map(() => ({ messageId: 'M', statusCode: '2000' })) });
    }
    if (url.includes('oauth2.googleapis.com/token')) return Response.json({ access_token: 'server-token', expires_in: 3600 });
    if (url.includes('challenges.cloudflare.com')) return Response.json({ success: true, hostname: new URL(origin).hostname, action: 'phone_consult' });
    if (url.includes('api.solapi.com')) {
      const body = JSON.parse(init.body);
      return Response.json({ groupInfo: { groupId: 'D-' + body.messages.length }, failedMessageList: [], messageList: body.messages });
    }
    if (!url.includes('firestore.googleapis.com')) throw new Error('unexpected fetch ' + method + ' ' + url);
    const clean = url.split('?')[0];
    const id = clean.split('/').pop();
    if (method === 'POST') {
      created += 1;
      const body = JSON.parse(init.body);
      const newId = `new${created}`;
      const doc = { name: `projects/demo/databases/(default)/documents/stargatePhoneConsults/${newId}`, fields: body.fields, updateTime: '2026-12-27T00:00:01.000001Z' };
      docs.set(newId, doc);
      return Response.json(structuredClone(doc));
    }
    if (method === 'PATCH') {
      const body = JSON.parse(init.body);
      const existing = docs.get(id);
      const updated = { ...existing, fields: body.fields, updateTime: '2026-12-27T00:05:00.000001Z' };
      docs.set(id, updated);
      return Response.json(structuredClone(updated));
    }
    throw new Error('unexpected method ' + method);
  };
  return { fetchFn, calls, docs };
}

function workerEnv({ relay = true, solapiKeys = false, extra = {} } = {}) {
  let sequence = 0;
  const env = {
    FIREBASE_PROJECT_ID: 'demo',
    FIREBASE_API_KEY: 'web-key',
    FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ project_id: 'demo', client_email: 'phone@demo.iam.gserviceaccount.com', private_key_id: 'relay-test-key', private_key: pem }),
    TURNSTILE_SITE_KEY: 'site',
    TURNSTILE_SECRET_KEY: 'secret',
    VISITOR_ANALYTICS: {
      idFromName: name => name,
      get: () => ({
        phoneConsultSequence: async () => { sequence += 1; return sequence; },
        inquiryLimit: async () => true
      })
    },
    ...extra
  };
  if (relay) { env.SOLAPI_RELAY_URL = RELAY_URL; env.SOLAPI_RELAY_TOKEN = RELAY_TOKEN; }
  if (solapiKeys) { env.SOLAPI_API_KEY = 'solapi-key'; env.SOLAPI_API_SECRET = 'solapi-secret'; }
  return env;
}

function consultRequest() {
  const body = {
    name: '홍길동',
    phone: '010-1111-2222',
    preferredDate: kstDate(1),
    preferredSlot: '14:00-16:00',
    topic: 'KOI·정보올림피아드',
    message: '중2 KOI 1차 준비 중입니다.',
    consent: true,
    source: 'stargateedu.co.kr/callback',
    turnstileToken: 'token'
  };
  return new Request(origin + '/api/phone-consult', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify(body)
  });
}

/* ------------------------------------------------------- Worker: 중계 모드 */

test('relay mode sends the consult notification through SOLAPI_RELAY_URL with a Bearer token instead of api.solapi.com', async () => {
  const m = mockWorkerFetch();
  const env = workerEnv({ relay: true, solapiKeys: false });
  assert.equal(notificationMode(env), 'relay');
  assert.equal(notificationReady(env), true);

  const response = await handlePhoneConsult(consultRequest(), env, { fetchFn: m.fetchFn });
  assert.equal(response.status, 201);
  const value = await response.json();
  assert.equal(value.notification.status, 'sent');
  assert.equal(value.notification.sent, true);

  assert.ok(!m.calls.some(call => call.url.includes('api.solapi.com')), 'relay mode must not call api.solapi.com directly');
  const relayCall = m.calls.find(call => call.url === RELAY_URL);
  assert.ok(relayCall, 'relay endpoint was called');
  assert.equal(relayCall.method, 'POST');
  assert.equal(relayCall.init.headers.Authorization, `Bearer ${RELAY_TOKEN}`);
  assert.match(relayCall.init.headers['Content-Type'], /application\/json/);
  const payload = JSON.parse(relayCall.init.body);
  assert.ok(Math.abs(Date.now() - Date.parse(payload.timestamp)) < 60_000, 'timestamp is fresh ISO time');
  assert.equal(payload.strict, true);
  assert.equal(payload.allowDuplicates, false);
  assert.equal(payload.messages.length, 2);
  assert.equal(payload.messages[0].to, '01042668224');
  assert.equal(payload.messages[0].from, '01095878225');
  assert.equal(payload.messages[1].to, '01011112222');

  const patch = m.calls.find(call => call.method === 'PATCH' && call.url.includes('firestore'));
  const patched = JSON.parse(patch.init.body).fields;
  assert.equal(patched.notifyStatus.stringValue, 'sent');
  assert.equal(patched.notifyAccepted.integerValue, '2');
  assert.equal(patched.notifyGroupId.stringValue, 'G-2');
  assert.ok(!JSON.stringify(value).includes(RELAY_TOKEN));

  const config = await handlePhoneConsult(new Request(origin + '/api/phone-consult/config'), env).then(r => r.json());
  assert.equal(config.notificationConfigured, true);
});

test('without SOLAPI_RELAY_URL the existing direct Solapi call stays unchanged', async () => {
  const m = mockWorkerFetch();
  const env = workerEnv({ relay: false, solapiKeys: true });
  assert.equal(notificationMode(env), 'direct');
  assert.equal(notificationReady(env), true);

  const response = await handlePhoneConsult(consultRequest(), env, { fetchFn: m.fetchFn });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).notification.status, 'sent');

  const solapiCall = m.calls.find(call => call.url.includes('api.solapi.com'));
  assert.equal(solapiCall.url, 'https://api.solapi.com/messages/v4/send-many/detail');
  assert.match(solapiCall.init.headers.Authorization, /^HMAC-SHA256 apiKey=solapi-key, date=/);
  assert.ok(!m.calls.some(call => call.url.startsWith('https://relay.')));
  assert.equal(relayConfig(env).url, '');
});

test('relay rejection and auth errors are recorded as failed notifications without losing the consultation', async () => {
  for (const [options, expected] of [
    [{ relayError: '허용되지 않은 IP(203.0.113.9)로 접근하고 있습니다.', relayStatus: 502 }, /허용되지 않은 IP/],
    [{ relayAuthError: true }, /중계 서버 인증에 실패했습니다/]
  ]) {
    const m = mockWorkerFetch(options);
    const response = await handlePhoneConsult(consultRequest(), workerEnv(), { fetchFn: m.fetchFn });
    assert.equal(response.status, 201);
    const value = await response.json();
    assert.equal(value.notification.sent, false);
    assert.equal(value.notification.status, 'failed');
    const patch = m.calls.find(call => call.method === 'PATCH' && call.url.includes('firestore'));
    const patched = JSON.parse(patch.init.body).fields;
    assert.equal(patched.notifyStatus.stringValue, 'failed');
    assert.match(patched.notifyError.stringValue, expected);
    assert.ok(!JSON.stringify(value).includes(RELAY_TOKEN));
    assert.ok(!patched.notifyError.stringValue.includes(RELAY_TOKEN));
  }
});

test('a partial relay result is recorded as partial with the relay failure reason', async () => {
  const m = mockWorkerFetch({ relayPartial: true });
  const response = await handlePhoneConsult(consultRequest(), workerEnv(), { fetchFn: m.fetchFn });
  const value = await response.json();
  assert.equal(value.notification.status, 'partial');
  assert.equal(value.notification.sent, true);
  const patch = m.calls.find(call => call.method === 'PATCH' && call.url.includes('firestore'));
  const patched = JSON.parse(patch.init.body).fields;
  assert.equal(patched.notifyStatus.stringValue, 'partial');
  assert.equal(patched.notifyAccepted.integerValue, '1');
  assert.match(patched.notifyError.stringValue, /수신 거부/);
});

test('relay misconfiguration (missing token or non-https URL) fails clearly instead of falling back to api.solapi.com', async () => {
  const m = mockWorkerFetch();
  const env = workerEnv({ relay: false, solapiKeys: true, extra: { SOLAPI_RELAY_URL: RELAY_URL } });
  assert.equal(notificationMode(env), 'invalid');
  assert.equal(notificationReady(env), false);
  const config = await handlePhoneConsult(new Request(origin + '/api/phone-consult/config'), env).then(r => r.json());
  assert.equal(config.notificationConfigured, false);

  const response = await handlePhoneConsult(consultRequest(), env, { fetchFn: m.fetchFn });
  assert.equal(response.status, 201);
  const value = await response.json();
  assert.equal(value.notification.status, 'failed');
  assert.ok(!m.calls.some(call => call.url.includes('api.solapi.com')));
  assert.ok(!m.calls.some(call => call.url.startsWith('https://relay.')));
  const patch = m.calls.find(call => call.method === 'PATCH' && call.url.includes('firestore'));
  assert.match(JSON.parse(patch.init.body).fields.notifyError.stringValue, /SOLAPI_RELAY_TOKEN/);

  const insecure = relayConfig({ SOLAPI_RELAY_URL: 'http://relay.example.com/send', SOLAPI_RELAY_TOKEN: 't' });
  assert.equal(insecure.invalid, 'insecure_url');
  assert.equal(relayConfig({ SOLAPI_RELAY_URL: 'https://relay.stargateedu.co.kr/send', SOLAPI_RELAY_TOKEN: 't' }).url, 'https://relay.stargateedu.co.kr/send');
  assert.equal(relayConfig({ SOLAPI_RELAY_URL: 'https://127.0.0.1:8788/send', SOLAPI_RELAY_TOKEN: 't' }).url, 'https://127.0.0.1:8788/send');
  assert.equal(relayConfig({ SOLAPI_RELAY_URL: 'http://127.0.0.1:8788/send', SOLAPI_RELAY_TOKEN: 't' }).url, 'http://127.0.0.1:8788/send');
  assert.equal(relayConfig({ SOLAPI_RELAY_URL: 'not a url', SOLAPI_RELAY_TOKEN: 't' }).invalid, 'invalid_url');
});

test('the expired sender number can never become the message sender', () => {
  const data = { name: '홍길동', phone: '01011112222', preferredDate: '2026-12-28', preferredSlot: '14:00-16:00', topic: '수업·수강 상담', message: '' };
  assert.ok(EXPIRED_SENDERS.includes('01042668224'));
  assert.deepEqual(RELAY_EXPIRED, ['01042668224']);
  for (const env of [{ PHONE_CONSULT_SENDER: '010-4266-8224' }, { SOLAPI_SENDER_NUMBER: '01042668224' }, { PHONE_CONSULT_SENDER: '01042668224', SOLAPI_SENDER_NUMBER: '01095878225' }]) {
    const messages = buildConsultMessages(data, 1, env);
    assert.ok(messages.every(message => message.from === '01095878225'), 'falls back to the active sender');
  }
  const normal = buildConsultMessages(data, 1, { PHONE_CONSULT_SENDER: '010-9587-8225' });
  assert.equal(normal[0].from, '01095878225');
});

/* ------------------------------------------------------- 중계 서버 */

async function startRelay(options = {}) {
  const solapiCalls = [];
  const env = {
    SOLAPI_API_KEY: 'relay-solapi-key',
    SOLAPI_API_SECRET: 'relay-solapi-secret',
    SOLAPI_RELAY_TOKEN: RELAY_TOKEN,
    ...options.env
  };
  const fetcher = options.fetcher || (async (url, init) => {
    solapiCalls.push({ url, init });
    const body = JSON.parse(init.body);
    return Response.json({ groupInfo: { groupId: 'RG-' + body.messages.length }, failedMessageList: [], messageList: body.messages.map(() => ({ messageId: 'RM-1', statusCode: '2000' })) });
  });
  const server = createRelayServer({ env, fetcher, log: { log() {}, warn() {}, error() {} } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const close = () => new Promise(resolve => server.close(resolve));
  return { base, close, solapiCalls, env };
}

const relayBody = (overrides = {}) => ({
  timestamp: new Date().toISOString(),
  strict: true,
  allowDuplicates: false,
  showMessageList: true,
  messages: [{ to: '01042668224', from: '01095878225', text: '[스타게이트에듀] 대표 전화상담 신청', country: '82', autoTypeDetect: true }],
  ...overrides
});

test('relay server health check and bearer authentication', async () => {
  const relay = await startRelay();
  try {
    const health = await fetch(relay.base + '/health');
    assert.equal(health.status, 200);
    const healthBody = await health.json();
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.configured, true);
    assert.ok(!JSON.stringify(healthBody).includes(RELAY_TOKEN));
    assert.ok(!JSON.stringify(healthBody).includes('relay-solapi-secret'));

    assert.equal((await fetch(relay.base + '/unknown')).status, 404);
    assert.equal((await fetch(relay.base + '/send', { method: 'GET' })).status, 405);

    const post = (body, token, headers = {}) => fetch(relay.base + '/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: JSON.stringify(body)
    });

    assert.equal((await post(relayBody(), null)).status, 401);
    assert.equal((await post(relayBody(), 'wrong-token')).status, 401);
    assert.equal((await post(relayBody(), RELAY_TOKEN + 'x')).status, 401);
    assert.equal(relay.solapiCalls.length, 0);

    const plain = await fetch(relay.base + '/send', { method: 'POST', headers: { Authorization: `Bearer ${RELAY_TOKEN}`, 'Content-Type': 'text/plain' }, body: '{}' });
    assert.equal(plain.status, 415);
    const oversized = await post(relayBody({ messages: [{ to: '01042668224', from: '01095878225', text: 'a'.repeat(70000) }] }), RELAY_TOKEN);
    assert.ok([400, 413].includes(oversized.status));
    assert.equal(relay.solapiCalls.length, 0);
  } finally {
    await relay.close();
  }
});

test('relay server validates timestamp, phone numbers and the expired sender, then forwards through solapi()', async () => {
  const relay = await startRelay();
  const post = (body, token = RELAY_TOKEN) => fetch(relay.base + '/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  });
  try {
    const stale = await post(relayBody({ timestamp: new Date(Date.now() - 10 * 60 * 1000).toISOString() }));
    assert.equal(stale.status, 400);
    assert.match((await stale.json()).error, /요청 시각/);

    const future = await post(relayBody({ timestamp: new Date(Date.now() + 10 * 60 * 1000).toISOString() }));
    assert.equal(future.status, 400);

    assert.equal((await post(relayBody({ timestamp: undefined }))).status, 400);
    assert.equal((await post(relayBody({ messages: [] }))).status, 400);
    assert.equal((await post(relayBody({ messages: Array.from({ length: 21 }, () => relayBody().messages[0]) }))).status, 400);
    assert.equal((await post(relayBody({ messages: [{ to: '02-1234-5678', from: '01095878225', text: 'x' }] }))).status, 400);
    assert.equal((await post(relayBody({ messages: [{ to: '01042668224', from: '010-4266-8224', text: 'x' }] }))).status, 400);
    assert.equal((await post(relayBody({ messages: [{ to: '01042668224', from: '01095878225', text: '   ' }] }))).status, 400);
    assert.equal(relay.solapiCalls.length, 0, 'invalid requests never reach Solapi');

    const ok = await post(relayBody());
    assert.equal(ok.status, 200);
    const result = await ok.json();
    assert.equal(result.groupInfo.groupId, 'RG-1');
    assert.deepEqual(result.failedMessageList, []);
    assert.ok(!JSON.stringify(result).includes('01042668224'), 'recipient numbers are not echoed back');

    assert.equal(relay.solapiCalls.length, 1);
    const upstream = relay.solapiCalls[0];
    assert.equal(upstream.url, 'https://api.solapi.com/messages/v4/send-many/detail');
    assert.match(upstream.init.headers.Authorization, /^HMAC-SHA256 apiKey=relay-solapi-key, date=.+, salt=.+, signature=[a-f0-9]{64}$/);
    const sent = JSON.parse(upstream.init.body);
    assert.equal(sent.strict, true);
    assert.equal(sent.allowDuplicates, false);
    assert.equal(sent.showMessageList, true);
    assert.deepEqual(sent.messages, [{ to: '01042668224', from: '01095878225', text: '[스타게이트에듀] 대표 전화상담 신청', country: '82', autoTypeDetect: true }]);
  } finally {
    await relay.close();
  }
});

test('relay server rate limits per client and reports Solapi failures without leaking secrets', async () => {
  const limited = await startRelay({ env: { SOLAPI_RELAY_RATE_PER_MIN: '2' } });
  const post = (base, body = relayBody()) => fetch(base + '/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${RELAY_TOKEN}` },
    body: JSON.stringify(body)
  });
  try {
    assert.equal((await post(limited.base)).status, 200);
    assert.equal((await post(limited.base)).status, 200);
    const blocked = await post(limited.base);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('retry-after'), '60');
    assert.equal(limited.solapiCalls.length, 2);
  } finally {
    await limited.close();
  }

  const failing = await startRelay({
    fetcher: async () => { throw new Error('허용되지 않은 IP(198.51.100.7)로 접근하고 있습니다. relay-solapi-secret'); }
  });
  try {
    const response = await post(failing.base);
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.match(body.errorMessage, /허용되지 않은 IP/);
    assert.ok(!JSON.stringify(body).includes('relay-solapi-secret'));
    assert.match(body.errorMessage, /\[비공개\]/);
  } finally {
    await failing.close();
  }

  const partial = await startRelay({
    fetcher: async (url, init) => {
      const body = JSON.parse(init.body);
      return Response.json({ groupInfo: { groupId: 'RG-P' }, failedMessageList: [{ to: body.messages[1].to, statusCode: '3011', statusMessage: '수신거부' }], messageList: [] });
    }
  });
  try {
    const response = await post(partial.base, relayBody({ messages: [
      { to: '01042668224', from: '01095878225', text: '알림' },
      { to: '01011112222', from: '01095878225', text: '안내' }
    ] }));
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.groupInfo.groupId, 'RG-P');
    assert.deepEqual(body.failedMessageList, [{ statusCode: '3011', statusMessage: '수신거부' }]);
    assert.ok(!JSON.stringify(body).includes('01011112222'));
  } finally {
    await partial.close();
  }
});

test('relay server refuses to start without its required settings', () => {
  assert.deepEqual(configFromEnv({}).missing, ['SOLAPI_API_KEY', 'SOLAPI_API_SECRET', 'SOLAPI_RELAY_TOKEN']);
  assert.equal(configFromEnv({}).configured, false);
  assert.equal(configFromEnv({ SOLAPI_API_KEY: 'k', SOLAPI_API_SECRET: 's', SOLAPI_RELAY_TOKEN: 't' }).configured, true);
  assert.equal(bearerMatches('Bearer abc', 'abc'), true);
  assert.equal(bearerMatches('bearer abc', 'abc'), true);
  assert.equal(bearerMatches('Basic abc', 'abc'), false);
  assert.equal(bearerMatches(undefined, 'abc'), false);
  assert.equal(bearerMatches('Bearer abc', ''), false);
  assert.throws(() => validateRelayPayload({ timestamp: new Date().toISOString(), messages: [{ to: '01042668224', from: '01042668224', text: 'x' }] }), /만료된 발신번호/);
});

/* ------------------------------------------------------- Worker → 중계 서버 실제 HTTP 통합 */

test('the Worker notification flows end to end through a locally running relay to Solapi', async () => {
  const relay = await startRelay();
  try {
    const m = mockWorkerFetch();
    const env = workerEnv({ relay: false, solapiKeys: false, extra: { SOLAPI_RELAY_URL: relay.base + '/send', SOLAPI_RELAY_TOKEN: RELAY_TOKEN } });
    assert.equal(notificationMode(env), 'relay');
    const fetchFn = async (url, init) => url.startsWith(relay.base) ? fetch(url, init) : m.fetchFn(url, init);
    const response = await handlePhoneConsult(consultRequest(), env, { fetchFn });
    assert.equal(response.status, 201);
    const value = await response.json();
    assert.equal(value.notification.status, 'sent');
    assert.equal(value.notification.sent, true);

    assert.equal(relay.solapiCalls.length, 1);
    const sent = JSON.parse(relay.solapiCalls[0].init.body);
    assert.equal(sent.messages.length, 2);
    assert.equal(sent.messages[0].to, '01042668224');
    assert.equal(sent.messages[0].from, '01095878225');
    assert.match(sent.messages[0].text, /대표 전화상담 신청/);
    assert.equal(sent.messages[1].to, '01011112222');

    const patch = m.calls.find(call => call.method === 'PATCH' && call.url.includes('firestore'));
    assert.equal(JSON.parse(patch.init.body).fields.notifyStatus.stringValue, 'sent');

    // 잘못된 토큰이면 중계 서버가 401을 돌려주고 Worker는 failed로 기록한다.
    const wrongTokenEnv = { ...env, SOLAPI_RELAY_TOKEN: 'wrong-token' };
    const failed = await handlePhoneConsult(consultRequest(), wrongTokenEnv, { fetchFn });
    assert.equal((await failed.json()).notification.status, 'failed');
    assert.equal(relay.solapiCalls.length, 1, 'no additional Solapi call on auth failure');
  } finally {
    await relay.close();
  }
});
