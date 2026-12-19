import { canonicalKey } from "../shared/context.js";
import { EventProcessor } from "../shared/events.js";

/**
 * Create a browser client. Browsers never receive flag rules: the service evaluates flags for
 * this context and streams back only the values of client-side flags.
 *
 *   baseUrl    the flag service
 *   hash       secure mode hash from your backend (needed when secure mode is on)
 *   bootstrap  values your backend already computed (allFlagsState().toJSON()), so the first
 *              render has real values instead of waiting for the stream
 *   streaming  false to fetch once instead of keeping a stream open
 *   sendEvents false to send no analytics events
 */
export function createClient(clientSideId, context, options = {}) {
  return new BrowserFlagsClient(clientSideId, context, options);
}

class BrowserFlagsClient {
  #listeners = new Set();
  #version = 0;
  #source;
  #timeout;
  #identifyResolvers = [];

  constructor(clientSideId, context, { baseUrl, hash, bootstrap, streaming = true, sendEvents = true } = {}) {
    if (!baseUrl) throw new Error("baseUrl is required");
    this.clientSideId = clientSideId;
    this.baseUrl = baseUrl;
    this.streaming = streaming;
    this.status = "initializing";
    this.error = undefined;
    this.flags = {};
    this.events = new EventProcessor({
      enabled: sendEvents,
      // text/plain makes this a simple CORS request, so there is no preflight round trip.
      send: (batch) =>
        fetch(`${baseUrl}/events/bulk/${clientSideId}`, {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: JSON.stringify(batch),
          keepalive: true,
        }),
    });
    addEventListener("pagehide", () => this.events.flush());
    this.#start(context, hash, bootstrap);
  }

  // useSyncExternalStore needs these two as stable functions.
  subscribe = (listener) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getVersion = () => this.#version;

  /** `{ value, variation, reason }`. Records an analytics event. */
  variationDetail(key, fallback) {
    const flag = this.flags[key];
    const detail =
      flag && flag.variation !== null
        ? { value: flag.value, variation: flag.variation, reason: flag.reason }
        : { value: fallback, variation: null, reason: flag?.reason ?? { kind: "ERROR", errorKind: "FLAG_NOT_FOUND" } };
    this.events.recordEvaluation({ flagKey: key, flag, context: this.context, detail, fallback });
    return detail;
  }

  variation(key, fallback) {
    return this.variationDetail(key, fallback).value;
  }

  /** `{ flagKey: value }` for every flag this client can see. Records no events. */
  allFlags() {
    return Object.fromEntries(Object.entries(this.flags).map(([key, flag]) => [key, flag.value]));
  }

  /** Switch to a new context (for example after login). Resolves when its values arrive. */
  identify(context, hash) {
    return new Promise((resolve) => {
      this.#identifyResolvers.push(resolve);
      this.#start(context, hash);
    });
  }

  track(key, data, metricValue) {
    this.events.recordCustom({ key, context: this.context, data, metricValue });
  }

  flush() {
    return this.events.flush();
  }

  close() {
    this.#source?.close();
    this.events.close();
  }

  #start(context, hash, bootstrap) {
    this.context = context;
    this.hash = hash;
    this.events.recordIdentify(context);

    if (bootstrap) {
      this.#setFlags(fromBootstrap(bootstrap));
    } else {
      const cached = readCache(this.#cacheKey());
      if (cached) this.#setFlags(cached, { complete: false });
    }
    this.#connect();
  }

  #connect() {
    this.#source?.close();
    clearTimeout(this.#timeout);
    const encoded = toBase64Url(JSON.stringify(this.context));
    const query = `context=${encoded}${this.hash ? `&h=${encodeURIComponent(this.hash)}` : ""}`;

    if (!this.streaming) {
      fetch(`${this.baseUrl}/sdk/evalx/${this.clientSideId}?${query}`)
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
        .then((flags) => this.#setFlags(flags))
        .catch((err) => this.#fail(err));
      return;
    }

    const source = new EventSource(`${this.baseUrl}/sdk/eval/${this.clientSideId}?${query}`);
    this.#source = source;
    source.addEventListener("put", (event) => this.#setFlags(JSON.parse(event.data)));
    // EventSource reconnects by itself; it only ends up CLOSED when the server refuses it.
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) this.#fail(new Error("the flag service refused the connection"));
    };
    this.#timeout = setTimeout(() => {
      if (this.status === "initializing") this.#setStatus("timeout");
    }, 5000);
  }

  #setFlags(flags, { complete = true } = {}) {
    this.flags = flags;
    if (complete) {
      writeCache(this.#cacheKey(), flags);
      this.#setStatus("complete");
      for (const resolve of this.#identifyResolvers.splice(0)) resolve();
    } else {
      this.#notify();
    }
  }

  #fail(err) {
    this.error = err;
    this.#setStatus("failed");
  }

  #setStatus(status) {
    this.status = status;
    this.#notify();
  }

  #notify() {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }

  #cacheKey() {
    return `flags:${this.clientSideId}:${canonicalKey(this.context)}`;
  }
}

/** Turn allFlagsState().toJSON() into the same shape the stream sends. */
function fromBootstrap(bootstrap) {
  const flags = {};
  for (const [key, meta] of Object.entries(bootstrap.$flagsState ?? {})) {
    flags[key] = { value: bootstrap[key], ...meta };
  }
  return flags;
}

function readCache(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
}

function writeCache(key, flags) {
  try {
    localStorage.setItem(key, JSON.stringify(flags));
  } catch {
    // Caching is optional; storage may be full or disabled.
  }
}

function toBase64Url(text) {
  const bytes = new TextEncoder().encode(text);
  return btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
