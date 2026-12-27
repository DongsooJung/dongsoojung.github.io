import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { handleSubscribe, validateSubscription, normalizeEmail, SUBSCRIBE_STORE_NAME } from '../cloudflare/subscribe.mjs';
import { subscribeNewsletter, countNewsletterSubscribers, buildNewsletterReport, koreaDayStart } from '../cloudflare/newsletter-store.mjs';
import { handleRequest } from '../cloudflare/routes.mjs';

const siteOrigin = 'https://stargateedu.co.kr';
const workerOrigin = 'https://stargate.stargate8225.workers.dev';

// VisitorAnalytics Durable Object의 SqlStorage(exec)와 같은 모양으로 node:sqlite를 감싼다.
function sqlAdapter(db) {
  return {
    exec(query, ...params) {
      const verb = query.trim().split(/\s+/)[0].toUpperCase();
      if (verb === 'SELECT') {
        const rows = db.prepare(query).all(...params);
        return { rowsWritten: 0, toArray: () => rows, one: () => rows[0] };
      }
      const result = db.prepare(query).run(...params);
      return { rowsWritten: Number(result.changes || 0), toArray: () => [], one: () => undefined };
    }
  };
}

function createEnv({ allow = true } = {}) {
  const db = new DatabaseSync(':memory:');
  const sql = sqlAdapter(db);
  const calls = [];
  const limits = [];
  const state = { allow };
  const stub = {
    newsletterSubscribe: async payload => { calls.push(['subscribe', payload]); return subscribeNewsletter(sql, payload); },
    newsletterCount: async () => { calls.push(['count']); return countNewsletterSubscribers(sql); },
    newsletterAdmin: async options => { calls.push(['admin', options]); return buildNewsletterReport(sql, options); },
    inquiryLimit: async (bucket, max, windowMs) => {
      limits.push({ bucket, max, windowMs });
      return state.allow;
    }
  };
  const env = {
    VISITOR_ANALYTICS: {
      idFromName: name => { calls.push(['idFromName', name]); return name; },
      get: () => stub
    }
  };
  return { db, sql, env, calls, limits, state };
}

function post(path, body, { origin = siteOrigin, headers = {}, raw } = {}) {
  const init = { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } };
  if (origin) init.headers.Origin = origin;
  init.body = raw !== undefined ? raw : JSON.stringify(body);
  return new Request(`${workerOrigin}${path}`, init);
}

function validPayload(overrides = {}) {
  return {
    email: 'Reader@Example.com ',
    source: '/#subscribe',
    consent: true,
    consent_at: '2026-12-27T04:00:00.000Z',
    website: '',
    ...overrides
  };
}

test('validateSubscription normalizes the email and consent fields', () => {
  const now = Date.parse('2026-12-27T04:00:10.000Z');
  assert.equal(normalizeEmail('  Reader@Example.COM '), 'reader@example.com');
  const result = validateSubscription(validPayload({ source: '  /a\u0000b  ' }), now);
  assert.equal(result.email, 'reader@example.com');
  assert.equal(result.source, '/a b');
  assert.equal(result.consent_at, '2026-12-27T04:00:00.000Z');
  assert.equal(validateSubscription(validPayload({ consent_at: 'not-a-date' }), now).consent_at, '2026-12-27T04:00:10.000Z');
  assert.equal(validateSubscription(validPayload({ consent_at: '2026-12-20T00:00:00.000Z' }), now).consent_at, '2026-12-27T04:00:10.000Z');
  assert.equal(validateSubscription(validPayload({ source: 'x'.repeat(300) }), now).source.length, 200);
  assert.throws(() => validateSubscription(validPayload({ email: 'not-an-email' }), now), /이메일 주소를 확인해 주세요/);
  assert.throws(() => validateSubscription(validPayload({ consent: false }), now), /개인정보 수집·이용에 동의해 주세요/);
  assert.throws(() => validateSubscription(validPayload({ email: '' }), now), /이메일 주소를 입력해 주세요/);
  assert.throws(() => validateSubscription(validPayload({ website: 'spam.example' }), now), /요청을 처리할 수 없습니다/);
});

test('SQLite store counts unique subscribers and reports KST daily totals', () => {
  const db = new DatabaseSync(':memory:');
  const sql = sqlAdapter(db);
  assert.deepEqual(countNewsletterSubscribers(sql), { count: 0, updated_at: null });

  const first = subscribeNewsletter(sql, { email: 'a@example.com', source: '/#subscribe', consent_at: '2026-12-26T15:30:00.000Z', received_at: '2026-12-26T15:30:00.000Z' });
  assert.deepEqual(first, { status: 'subscribed', already: false, total: 1, updated_at: '2026-12-26T15:30:00.000Z' });

  // 같은 이메일이 다시 들어오면 새 행을 만들지 않고 최신 유입 경로와 수정 시각만 갱신한다.
  const again = subscribeNewsletter(sql, { email: 'a@example.com', source: '/research/', consent_at: '2026-12-27T03:00:00.000Z', received_at: '2026-12-27T03:00:00.000Z' });
  assert.deepEqual(again, { status: 'already_subscribed', already: true, total: 1, updated_at: '2026-12-27T03:00:00.000Z' });

  subscribeNewsletter(sql, { email: 'b@example.com', source: '/', consent_at: '2026-12-26T14:30:00.000Z', received_at: '2026-12-26T14:30:00.000Z' });
  subscribeNewsletter(sql, { email: 'c@example.com', source: '/', consent_at: '2026-12-01T03:00:00.000Z', received_at: '2026-12-01T03:00:00.000Z' });
  subscribeNewsletter(sql, { email: 'd@example.com', source: '/', consent_at: '2026-10-01T03:00:00.000Z', received_at: '2026-10-01T03:00:00.000Z' });

  assert.deepEqual(countNewsletterSubscribers(sql), { count: 4, updated_at: '2026-12-27T03:00:00.000Z' });

  const now = Date.parse('2026-12-27T04:00:00.000Z'); // KST 2026-12-27 13:00
  assert.equal(koreaDayStart(now), Date.parse('2026-12-26T15:00:00.000Z'));
  assert.equal(koreaDayStart(Date.parse('2026-12-26T15:00:00.000Z')), Date.parse('2026-12-26T15:00:00.000Z'));

  const report = buildNewsletterReport(sql, { now, limit: 3 });
  assert.equal(report.total, 4);
  assert.equal(report.today, 1, 'KST 자정 이후(15:30Z)만 오늘로 센다');
  assert.equal(report.last7days, 2);
  assert.equal(report.last30days, 3);
  assert.equal(report.subscribers.length, 3);
  assert.deepEqual(report.subscribers.map(row => row.email), ['a@example.com', 'b@example.com', 'c@example.com']);
  assert.equal(report.subscribers[0].source, '/research/');
  assert.equal(report.subscribers[0].created_at, '2026-12-26T15:30:00.000Z');
  assert.equal(report.daily.find(row => row.date === '2026-12-27').count, 1);
  assert.equal(report.daily.find(row => row.date === '2026-12-26').count, 1);
  assert.equal(report.daily.some(row => row.date === '2026-12-01'), false, '최근 14일 밖의 구독은 daily에 들어가지 않는다');
});

test('GET /api/subscribe/count returns the stored count with cache and CORS headers', async () => {
  const { env } = createEnv();
  const response = await handleRequest(new Request(`${workerOrigin}/api/subscribe/count`, { headers: { Origin: siteOrigin } }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), siteOrigin);
  assert.match(response.headers.get('Vary'), /Origin/);
  assert.equal(response.headers.get('Cache-Control'), 'public, max-age=30, stale-while-revalidate=300');
  assert.deepEqual(await response.json(), { count: 0, updated_at: null });

  const preflight = await handleRequest(new Request(`${workerOrigin}/api/subscribe`, {
    method: 'OPTIONS',
    headers: { Origin: siteOrigin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' }
  }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), siteOrigin);
  assert.equal(preflight.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS');
});

test('POST /api/subscribe stores a subscriber, reports duplicates, and updates the count', async () => {
  const { env, calls, limits } = createEnv();
  const first = await handleRequest(post('/api/subscribe', validPayload(), { headers: { 'cf-connecting-ip': '203.0.113.7' } }), env);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('Access-Control-Allow-Origin'), siteOrigin);
  const firstBody = await first.json();
  assert.equal(firstBody.ok, true);
  assert.equal(firstBody.status, 'subscribed');
  assert.equal(firstBody.already, false);
  assert.equal(firstBody.total, 1);
  assert.equal(typeof firstBody.updated_at, 'string');
  assert.equal(limits.length, 1);
  assert.match(limits[0].bucket, /^subscribe:[0-9a-f]{24}$/);
  assert.equal(limits[0].max, 20);
  assert.equal(limits[0].windowMs, 3600000);
  assert.ok(calls.some(([name, value]) => name === 'idFromName' && value === SUBSCRIBE_STORE_NAME));

  const duplicate = await handleRequest(post('/api/subscribe', validPayload({ email: '  reader@example.com ' })), env);
  assert.equal(duplicate.status, 200);
  const duplicateBody = await duplicate.json();
  assert.deepEqual([duplicateBody.status, duplicateBody.already, duplicateBody.total], ['already_subscribed', true, 1]);

  const other = await handleRequest(post('/api/subscribe', validPayload({ email: 'second@example.com', consent_at: new Date().toISOString() })), env);
  assert.equal((await other.json()).total, 2);

  const count = await handleRequest(new Request(`${workerOrigin}/api/subscribe/count`), env);
  const countBody = await count.json();
  assert.equal(countBody.count, 2);
  assert.equal(typeof countBody.updated_at, 'string');
});

test('POST /api/subscribe rejects invalid, cross-origin, oversized and rate-limited requests', async () => {
  const { env, state } = createEnv();
  const handled = async (request) => handleSubscribe(request, env);

  const invalid = await handled(post('/api/subscribe', validPayload({ email: 'nope' })));
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /이메일 주소를 확인해 주세요/);

  const noConsent = await handled(post('/api/subscribe', validPayload({ consent: false })));
  assert.equal(noConsent.status, 400);

  const foreign = await handled(post('/api/subscribe', validPayload(), { origin: 'https://evil.example' }));
  assert.equal(foreign.status, 403);
  assert.equal(foreign.headers.get('Access-Control-Allow-Origin'), null);
  const foreignOptions = await handled(new Request(`${workerOrigin}/api/subscribe`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } }));
  assert.equal(foreignOptions.status, 403);

  const wrongType = await handled(new Request(`${workerOrigin}/api/subscribe`, { method: 'POST', headers: { Origin: siteOrigin, 'Content-Type': 'text/plain' }, body: '{}' }));
  assert.equal(wrongType.status, 415);

  const oversized = await handled(post('/api/subscribe', validPayload(), { raw: JSON.stringify(validPayload({ source: 'x'.repeat(5000) })) }));
  assert.equal(oversized.status, 413);

  const method = await handled(new Request(`${workerOrigin}/api/subscribe`, { headers: { Origin: siteOrigin } }));
  assert.equal(method.status, 405);

  state.allow = false;
  const limited = await handled(post('/api/subscribe', validPayload({ email: 'limited@example.com' })));
  assert.equal(limited.status, 429);
  assert.match((await limited.json()).error, /잠시 제한/);

  const workerOwn = await handled(post('/api/subscribe', validPayload({ email: 'own@example.com' }), { origin: workerOrigin }));
  assert.equal(workerOwn.status, 429, '요청 제한 응답에도 Worker 출처 CORS 헤더를 붙인다');
  assert.equal(workerOwn.headers.get('Access-Control-Allow-Origin'), workerOrigin);
});

test('admin report and CSV are served only through the Access-guarded route', async () => {
  const { env } = createEnv();
  await handleSubscribe(post('/api/subscribe', validPayload()), env);

  // 일반 공개 경로로 관리자 API에 접근하면 Cloudflare Access 인증이 먼저 요구된다.
  const guarded = await handleRequest(new Request(`${workerOrigin}/api/admin/subscribe`), env);
  assert.equal(guarded.status, 401);

  const report = await handleSubscribe(new Request(`${workerOrigin}/api/admin/subscribe?limit=10`), env, { admin: true });
  assert.equal(report.status, 200);
  const reportBody = await report.json();
  assert.equal(reportBody.total, 1);
  assert.equal(reportBody.today, 1);
  assert.equal(reportBody.last7days, 1);
  assert.equal(reportBody.last30days, 1);
  assert.equal(reportBody.subscribers[0].email, 'reader@example.com');
  assert.equal(reportBody.subscribers[0].source, '/#subscribe');
  assert.equal(typeof reportBody.generated_at, 'string');

  const csv = await handleSubscribe(new Request(`${workerOrigin}/api/admin/subscribe?format=csv`), env, { admin: true });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('Content-Type'), /^text\/csv/);
  assert.match(csv.headers.get('Content-Disposition'), /attachment; filename="stargate-subscribers-\d{4}-\d{2}-\d{2}\.csv"/);
  const bytes = new Uint8Array(await csv.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 3)], [0xEF, 0xBB, 0xBF], 'UTF-8 BOM');
  const text = new TextDecoder().decode(bytes);
  assert.ok(text.startsWith('이메일,구독일(KST),동의 시각(KST),유입 경로\r\n'));
  assert.match(text, /reader@example\.com/);
  assert.match(text, /\/#subscribe/);

  const postAdmin = await handleSubscribe(new Request(`${workerOrigin}/api/admin/subscribe`, { method: 'POST', body: '{}' }), env, { admin: true });
  assert.equal(postAdmin.status, 405);
});
