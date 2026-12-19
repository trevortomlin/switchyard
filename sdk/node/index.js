import { EventEmitter } from "node:events";
import { createHmac } from "node:crypto";
import { evaluate } from "../../engine/evaluate.js";
import { canonicalKey } from "../shared/context.js";
import { EventProcessor } from "../shared/events.js";
import { connectSSE } from "./sse.js";
import { applyStreamMessage, emptyStore } from "./store.js";

/**
 * Create a server-side client. It streams every flag's rules into memory and evaluates locally,
 * so `variation()` makes no network call and keeps working on the last known rules.
 *
 *   baseUri         flag service or relay proxy URL
 *   eventsUri       where analytics events go (defaults to baseUri)
 *   stream          false to poll instead of streaming
 *   pollIntervalMs  poll interval when not streaming
 *   sendEvents      false to send no analytics events
 *   logger          defaults to console
 */
export function init(sdkKey, options = {}) {
  return new FlagsClient(sdkKey, options);
}

export class FlagsClient extends EventEmitter {
  #sdkKey;
  #store = emptyStore();
  #initialized = false;
  #markReady;
  #ready;
  #stream;
  #pollTimer;
  #events;
  #options;

  constructor(sdkKey, { baseUri, eventsUri, stream = true, pollIntervalMs = 30_000, sendEvents = true, logger = console } = {}) {
    super();
    if (!baseUri) throw new Error("baseUri is required");
    this.#sdkKey = sdkKey;
    this.#options = { baseUri, logger };
    this.#ready = new Promise((resolve) => (this.#markReady = resolve));
    const headers = { Authorization: sdkKey };

    if (stream) {
      this.#stream = connectSSE(`${baseUri}/sdk/stream`, {
        headers,
        onEvent: (event, data) => this.#apply(event, JSON.parse(data)),
        onError: (err) => {
          logger.warn(`[switchyard] stream error: ${err.message}; polling once while it reconnects`);
          this.#poll();
        },
      });
    } else {
      this.#poll();
      this.#pollTimer = setInterval(() => this.#poll(), pollIntervalMs);
      this.#pollTimer.unref();
    }

    this.#events = new EventProcessor({
      enabled: sendEvents,
      send: async (batch) => {
        const res = await fetch(`${eventsUri ?? baseUri}/events/bulk`, {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify(batch),
        });
        if (!res.ok) logger.warn(`[switchyard] events rejected: HTTP ${res.status}`);
      },
    });
  }

  /** Resolves with the client once flags have loaded. Rejects after `timeout` seconds. */
  waitForInitialization({ timeout = 10 } = {}) {
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`flags not loaded after ${timeout}s`)), timeout * 1000);
    });
    return Promise.race([this.#ready, timeoutPromise]).finally(() => clearTimeout(timer));
  }

  initialized() {
    return this.#initialized;
  }

  /** The flag's value for `context`, or `fallback` if the flag can't be evaluated. */
  variation(key, context, fallback) {
    return this.variationDetail(key, context, fallback).value;
  }

  /** `{ value, variation, reason }`. Records an analytics event. */
  variationDetail(key, context, fallback) {
    const flag = this.#store.flags[key];
    let detail;
    if (!this.#initialized) {
      detail = { value: fallback, variation: null, reason: { kind: "ERROR", errorKind: "CLIENT_NOT_READY" } };
    } else {
      detail = evaluate(flag, context, this.#store);
      if (detail.variation === null) detail = { ...detail, value: fallback };
    }
    this.#events.recordEvaluation({ flagKey: key, flag: flag?.deleted ? undefined : flag, context, detail, fallback });
    return detail;
  }

  /**
   * Every flag's value for `context`, for bootstrapping a browser SDK so its first render
   * already has real values. With `clientSideOnly`, only flags marked for client-side SDKs.
   * Call `.toJSON()` and send the result to the page.
   */
  allFlagsState(context, { clientSideOnly = false } = {}) {
    const values = {};
    const meta = {};
    for (const flag of Object.values(this.#store.flags)) {
      if (flag.deleted || (clientSideOnly && !flag.clientSide)) continue;
      const detail = evaluate(flag, context, this.#store);
      values[flag.key] = detail.value;
      meta[flag.key] = { variation: detail.variation, version: flag.version, trackEvents: flag.trackEvents, reason: detail.reason };
    }
    return { toJSON: () => ({ ...values, $flagsState: meta, $valid: this.#initialized }) };
  }

  /** The hash a browser needs when its environment has secure mode on. */
  secureModeHash(context) {
    return createHmac("sha256", this.#sdkKey).update(canonicalKey(context)).digest("hex");
  }

  /** Record a custom event, like a purchase. Used as a metric by experiments and rollout guards. */
  track(key, context, data, metricValue) {
    this.#events.recordCustom({ key, context, data, metricValue });
  }

  /** Tell the service about a context without evaluating a flag. */
  identify(context) {
    this.#events.recordIdentify(context);
  }

  /** Send queued analytics events now. */
  flush() {
    return this.#events.flush();
  }

  /** Stop streaming or polling and send the last events. */
  async close() {
    this.#stream?.close();
    clearInterval(this.#pollTimer);
    await this.#events.close();
  }

  #apply(event, message) {
    const changed = applyStreamMessage(this.#store, event, message);
    for (const { kind, key } of changed) {
      this.emit("update", { kind, key });
      if (kind === "flags") this.emit(`update:${key}`);
    }
    if (event === "put" && !this.#initialized) {
      this.#initialized = true;
      this.#markReady(this);
      this.emit("ready");
    }
  }

  async #poll() {
    try {
      const res = await fetch(`${this.#options.baseUri}/sdk/latest-all`, { headers: { Authorization: this.#sdkKey } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.#apply("put", { path: "/", data: await res.json() });
    } catch (err) {
      this.#options.logger.warn(`[switchyard] poll failed: ${err.message}`);
    }
  }
}
