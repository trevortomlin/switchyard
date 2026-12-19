import { test } from "node:test";
import assert from "node:assert/strict";
import { EventProcessor } from "../sdk/shared/events.js";
import { applyStreamMessage, emptyStore } from "../sdk/node/store.js";

test("event batches are split into requests the service accepts", async () => {
  const sizes = [];
  const events = new EventProcessor({ send: async (batch) => sizes.push(batch.length), flushIntervalMs: 60_000 });
  for (let i = 0; i < 2500; i++) events.recordCustom({ key: "purchase", context: { key: `u${i}` } });
  await events.close();
  assert.ok(sizes.every((n) => n <= 1000));
  assert.equal(sizes.reduce((a, b) => a + b, 0), 5000, "2500 index events plus 2500 custom events");
});

test("summaries count evaluations per flag, variation and version", async () => {
  let sent;
  const events = new EventProcessor({ send: async (batch) => (sent = batch), flushIntervalMs: 60_000 });
  const flag = { version: 3, trackEvents: false };
  for (let i = 0; i < 5; i++) events.recordEvaluation({ flagKey: "f", flag, context: { key: "a" }, detail: { value: true, variation: 1 }, fallback: false });
  await events.close();
  assert.deepEqual(sent.map((e) => e.kind), ["index", "summary"]);
  assert.deepEqual(sent[1].features.f.counters, [{ variation: 1, version: 3, value: true, count: 5 }]);
});

test("the stream store ignores stale versions and keeps tombstones", () => {
  const store = emptyStore();
  applyStreamMessage(store, "put", { path: "/", data: { flags: { f: { key: "f", version: 2 } }, segments: {} } });
  assert.deepEqual(applyStreamMessage(store, "patch", { path: "/flags/f", data: { key: "f", version: 1 } }), []);
  applyStreamMessage(store, "delete", { path: "/flags/f", version: 3 });
  assert.deepEqual(applyStreamMessage(store, "patch", { path: "/flags/f", data: { key: "f", version: 2 } }), []);
  assert.equal(store.flags.f.deleted, true);
  assert.deepEqual(applyStreamMessage(store, "patch", { path: "/flags/__proto__", data: { polluted: true, version: 9 } }), []);
  assert.equal({}.polluted, undefined);
});
