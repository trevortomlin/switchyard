import { canonicalKey, contextKeys, validateContext } from "./context.js";

const MAX_SEEN_CONTEXTS = 1000;
// The service refuses larger batches.
const MAX_BATCH = 1000;

/**
 * Batches analytics events and sends them every `flushIntervalMs`:
 *
 *   index    once per context, so the service can list contexts
 *   summary  evaluation counters per flag, variation and version
 *   feature  one per evaluation, only for flags with trackEvents (experiments, guards)
 *   custom   from track()
 *
 * `send(batch)` must return a promise. Batches are split into requests of at most 1000 events;
 * a failed request drops its events.
 */
export class EventProcessor {
  constructor({ send, flushIntervalMs = 5000, enabled = true, maxQueue = 10_000 }) {
    this.send = send;
    this.enabled = enabled;
    this.maxQueue = maxQueue;
    this.queue = [];
    this.counters = new Map();
    this.summaryStart = null;
    this.seenContexts = new Set();
    if (enabled) {
      this.timer = setInterval(() => this.flush(), flushIntervalMs);
      this.timer.unref?.();
    }
  }

  recordEvaluation({ flagKey, flag, context, detail, fallback }) {
    if (!this.enabled || validateContext(context)) return;
    const now = Date.now();
    this.#noticeContext(context, now);

    this.summaryStart ??= now;
    const counterKey = `${flagKey}\u0000${detail.variation}\u0000${flag?.version}`;
    let counter = this.counters.get(counterKey);
    if (!counter) {
      counter = { key: flagKey, variation: detail.variation, version: flag?.version, value: detail.value, default: fallback, count: 0 };
      this.counters.set(counterKey, counter);
    }
    counter.count++;

    if (flag?.trackEvents) {
      this.#push({
        kind: "feature",
        creationDate: now,
        key: flagKey,
        version: flag.version,
        variation: detail.variation,
        value: detail.value,
        default: fallback,
        reason: detail.reason,
        contextKeys: contextKeys(context),
      });
    }
  }

  recordCustom({ key, context, data, metricValue }) {
    if (!this.enabled || validateContext(context)) return;
    const now = Date.now();
    this.#noticeContext(context, now);
    this.#push({ kind: "custom", creationDate: now, key, contextKeys: contextKeys(context), data, metricValue });
  }

  recordIdentify(context) {
    if (!this.enabled || validateContext(context)) return;
    this.#noticeContext(context, Date.now());
  }

  async flush() {
    if (!this.enabled) return;
    const batch = this.queue;
    this.queue = [];
    if (this.counters.size > 0) {
      batch.push(this.#summaryEvent());
      this.counters = new Map();
      this.summaryStart = null;
    }
    for (let i = 0; i < batch.length; i += MAX_BATCH) {
      try {
        await this.send(batch.slice(i, i + MAX_BATCH));
      } catch {
        // Analytics must never break the host application.
      }
    }
  }

  async close() {
    clearInterval(this.timer);
    await this.flush();
  }

  #noticeContext(context, now) {
    const key = canonicalKey(context);
    if (this.seenContexts.has(key)) return;
    if (this.seenContexts.size >= MAX_SEEN_CONTEXTS) this.seenContexts.clear();
    this.seenContexts.add(key);
    this.#push({ kind: "index", creationDate: now, context });
  }

  #push(event) {
    if (this.queue.length < this.maxQueue) this.queue.push(event);
  }

  #summaryEvent() {
    const features = {};
    for (const { key, variation, version, value, count, default: fallback } of this.counters.values()) {
      features[key] ??= { default: fallback, counters: [] };
      features[key].counters.push({ variation, version, value, count });
    }
    return { kind: "summary", startDate: this.summaryStart, endDate: Date.now(), features };
  }
}
