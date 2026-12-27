// Local Wrangler only: exercises the real Durable Object SQLite table for newsletter subscriptions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const base = process.env.ANALYTICS_TEST_URL;
if (base && !['127.0.0.1', 'localhost'].includes(new URL(base).hostname)) throw new Error('Synthetic subscribe tests require localhost');

const siteOrigin = 'https://stargateedu.co.kr';

test('local Durable Object stores unique subscribers and serves the count', { skip: !base, timeout: 60000 }, async () => {
  const getCount = async () => {
    const response = await fetch(`${base}/api/subscribe/count`, { headers: { Origin: siteOrigin }, signal: AbortSignal.timeout(10000) });
    return { status: response.status, data: await response.json(), headers: response.headers };
  };
  const post = async (body) => {
    const response = await fetch(`${base}/api/subscribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: siteOrigin,
        'cf-connecting-ip': `198.51.100.${Math.floor(Math.random() * 200) + 1}`
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000)
    });
    return { status: response.status, data: await response.json() };
  };

  const before = await getCount();
  assert.equal(before.status, 200);
  assert.equal(typeof before.data.count, 'number');
  assert.equal(before.headers.get('Access-Control-Allow-Origin'), siteOrigin);
  assert.match(before.headers.get('Cache-Control'), /public/);

  const email = `local-test-${randomUUID()}@example.com`;
  const payload = { email, source: '/local-test', consent: true, consent_at: new Date().toISOString(), website: '' };
  const first = await post(payload);
  assert.equal(first.status, 200);
  assert.equal(first.data.status, 'subscribed');
  assert.equal(first.data.already, false);
  assert.equal(first.data.total, before.data.count + 1);

  const duplicate = await post({ ...payload, email: email.toUpperCase() });
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.data.already, true);
  assert.equal(duplicate.data.total, before.data.count + 1);

  const after = await getCount();
  assert.equal(after.data.count, before.data.count + 1);
  assert.equal(typeof after.data.updated_at, 'string');

  assert.equal((await post({ ...payload, email: 'not-an-email' })).status, 400);
  assert.equal((await post({ ...payload, email: `other-${randomUUID()}@example.com`, consent: false })).status, 400);
  assert.equal((await fetch(`${base}/api/admin/subscribe`)).status, 401);
});
