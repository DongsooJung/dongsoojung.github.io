import test from 'node:test';
import assert from 'node:assert/strict';
import { airportFetch, __test } from '../scripts/update-airport-congestion.mjs';

function withFetch(handler) {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    return handler(String(url), init, calls.length);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = originalFetch;
    }
  };
}

function socketError() {
  const error = new TypeError('fetch failed');
  error.cause = Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' });
  return error;
}

test('airportFetch retries socket errors and returns the response', async () => {
  const mock = withFetch((_url, _init, call) => {
    if (call < 3) throw socketError();
    return new Response('ok', { status: 200 });
  });
  try {
    const response = await airportFetch('/ap_ko/883/subview.do', { selTm: 'T1' }, { backoffMs: 0 });
    assert.equal(await response.text(), 'ok');
    assert.equal(mock.calls.length, 3);
  } finally {
    mock.restore();
  }
});

test('airportFetch retries 5xx responses but not 404', async () => {
  const transient = withFetch((_url, _init, call) => {
    if (call === 1) return new Response('busy', { status: 503 });
    return new Response('ok', { status: 200 });
  });
  try {
    const response = await airportFetch('/pgn/ap_ko/passengerNoticeApiData.do', { tmnlId: '1' }, { backoffMs: 0 });
    assert.equal(response.status, 200);
    assert.equal(transient.calls.length, 2);
  } finally {
    transient.restore();
  }

  const missing = withFetch(() => new Response('missing', { status: 404 }));
  try {
    await assert.rejects(
      () => airportFetch('/ap_ko/883/subview.do', {}, { backoffMs: 0 }),
      /404/
    );
    assert.equal(missing.calls.length, 1);
  } finally {
    missing.restore();
  }
});

test('airportFetch gives up after the configured attempts', async () => {
  const mock = withFetch(() => {
    throw socketError();
  });
  try {
    await assert.rejects(
      () => airportFetch('/ap_ko/883/subview.do', {}, { attempts: 3, backoffMs: 0 }),
      /3회 모두 실패.*UND_ERR_SOCKET/
    );
    assert.equal(mock.calls.length, 3);
  } finally {
    mock.restore();
  }
});

test('retry helpers classify status codes', () => {
  assert.equal(__test.isRetryableStatus(429), true);
  assert.equal(__test.isRetryableStatus(500), true);
  assert.equal(__test.isRetryableStatus(404), false);
  assert.match(__test.describeError(socketError()), /UND_ERR_SOCKET/);
});
