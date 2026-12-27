import test from "node:test";
import assert from "node:assert/strict";
import {
  getDetailWithRetry,
  isRetryable,
  searchNoticesWithRetry,
} from "./collect.mjs";

function fakeClient() {
  const client = { resets: 0, resetSession() { client.resets += 1; } };
  return client;
}

test("isRetryable rejects blocked and budget errors only", () => {
  assert.equal(isRetryable(new Error("network")), true);
  assert.equal(isRetryable(Object.assign(new Error("blocked"), { code: "BLOCKED" })), false);
  assert.equal(isRetryable(Object.assign(new Error("budget"), { code: "BUDGET_EXCEEDED" })), false);
});

test("searchNoticesWithRetry waits and resets the session after a network error", async () => {
  const client = fakeClient();
  const waits = [];
  let calls = 0;
  const search = async () => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error("fetch failed"), { code: "NETWORK_ERROR" });
    return { items: [{ courtName: "서울중앙지방법원" }] };
  };
  const result = await searchNoticesWithRetry("2026-12", {
    client,
    search,
    attempts: 3,
    baseDelayMs: 10,
    wait: async (ms) => waits.push(ms),
  });
  assert.equal(result.items.length, 1);
  assert.equal(calls, 2);
  assert.deepEqual(waits, [10]);
  assert.equal(client.resets, 1);
});

test("searchNoticesWithRetry returns an empty list when every attempt is empty", async () => {
  const client = fakeClient();
  const waits = [];
  let calls = 0;
  const search = async () => {
    calls += 1;
    return { items: [] };
  };
  const result = await searchNoticesWithRetry("2026-12", {
    client,
    search,
    attempts: 3,
    baseDelayMs: 5,
    wait: async (ms) => waits.push(ms),
  });
  assert.deepEqual(result, { items: [] });
  assert.equal(calls, 3);
  assert.deepEqual(waits, [5, 10]);
  assert.equal(client.resets, 2);
});

test("searchNoticesWithRetry does not retry a blocked response", async () => {
  const client = fakeClient();
  let calls = 0;
  const search = async () => {
    calls += 1;
    throw Object.assign(new Error("blocked"), { code: "BLOCKED" });
  };
  await assert.rejects(
    () => searchNoticesWithRetry("2026-12", { client, search, wait: async () => {} }),
    /blocked/,
  );
  assert.equal(calls, 1);
  assert.equal(client.resets, 0);
});

test("getDetailWithRetry retries a transient detail failure once", async () => {
  const client = fakeClient();
  const waits = [];
  let calls = 0;
  const detail = async () => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error("timeout"), { code: "NETWORK_ERROR" });
    return { items: [{ itemSeq: 1 }] };
  };
  const result = await getDetailWithRetry(
    { courtName: "서울중앙지방법원", saleDate: "2026-12-24" },
    { client, detail, baseDelayMs: 7, wait: async (ms) => waits.push(ms) },
  );
  assert.equal(result.items.length, 1);
  assert.equal(calls, 2);
  assert.deepEqual(waits, [7]);
  assert.equal(client.resets, 1);
});

test("getDetailWithRetry rethrows after the last attempt", async () => {
  const client = fakeClient();
  let calls = 0;
  const detail = async () => {
    calls += 1;
    throw Object.assign(new Error("still down"), { code: "NETWORK_ERROR" });
  };
  await assert.rejects(
    () =>
      getDetailWithRetry(
        { courtName: "서울중앙지방법원", saleDate: "2026-12-24" },
        { client, detail, wait: async () => {} },
      ),
    /still down/,
  );
  assert.equal(calls, 2);
});
