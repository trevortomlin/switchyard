import { contextParts, validateContext } from "../sdk/shared/context.js";
import { HttpError } from "./util.js";

export const CONTEXT_LIMITS = { kinds: 10, attributes: 50, keyLength: 256, stringLength: 1024, arrayLength: 100, encodedLength: 8192 };
const MAX_EVENTS_PER_BATCH = 1000;
const EVENT_KEY_PATTERN = /^[\w.:-]{1,100}$/;

/** Returns why a context from an untrusted client is unacceptable, or null. */
export function contextProblem(context) {
  const basic = validateContext(context);
  if (basic) return basic;
  const parts = contextParts(context);
  if (parts.length > CONTEXT_LIMITS.kinds) return `at most ${CONTEXT_LIMITS.kinds} context kinds`;
  for (const part of parts) {
    const entries = Object.entries(part);
    if (entries.length > CONTEXT_LIMITS.attributes) return `at most ${CONTEXT_LIMITS.attributes} attributes per kind`;
    if (part.key.length > CONTEXT_LIMITS.keyLength) return `keys can be at most ${CONTEXT_LIMITS.keyLength} characters`;
    for (const [name, value] of entries) {
      if (!acceptableValue(value, true)) return `attribute "${name}" must be a string, number, boolean, null or a short list of those`;
    }
  }
  return null;
}

function acceptableValue(value, allowArray) {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string") return value.length <= CONTEXT_LIMITS.stringLength;
  if (allowArray && Array.isArray(value)) {
    return value.length <= CONTEXT_LIMITS.arrayLength && value.every((v) => acceptableValue(v, false));
  }
  return false;
}

export function checkContext(context) {
  const problem = contextProblem(context);
  if (problem) throw new HttpError(400, problem);
}

/** Decode the base64url JSON context browsers put in the URL. */
export function decodeContextParam(encoded) {
  if (!encoded || encoded.length > CONTEXT_LIMITS.encodedLength) throw new HttpError(400, "missing or oversized context");
  let context;
  try {
    context = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    throw new HttpError(400, "context must be base64url-encoded JSON");
  }
  checkContext(context);
  return context;
}

const isCount = (n) => Number.isSafeInteger(n) && n > 0;
const isVariation = (v) => v === null || (Number.isInteger(v) && v >= 0);

function contextKeysOk(keys) {
  return (
    keys !== null &&
    typeof keys === "object" &&
    Object.keys(keys).length <= CONTEXT_LIMITS.kinds &&
    Object.values(keys).every((k) => typeof k === "string" && k.length <= CONTEXT_LIMITS.keyLength)
  );
}

/** Keep only well-formed analytics events; drop the rest without failing the batch. */
export function sanitizeEvents(events) {
  if (!Array.isArray(events)) throw new HttpError(400, "events must be a list");
  if (events.length > MAX_EVENTS_PER_BATCH) throw new HttpError(413, `at most ${MAX_EVENTS_PER_BATCH} events per batch`);
  return events.filter((e) => {
    if (!e || typeof e !== "object") return false;
    switch (e.kind) {
      case "index":
        return contextProblem(e.context) === null;
      case "feature":
        return typeof e.key === "string" && isVariation(e.variation) && contextKeysOk(e.contextKeys);
      case "custom":
        return typeof e.key === "string" && EVENT_KEY_PATTERN.test(e.key) && contextKeysOk(e.contextKeys);
      case "summary":
        return (
          e.features !== null &&
          typeof e.features === "object" &&
          Object.values(e.features).every(
            (f) => Array.isArray(f?.counters) && f.counters.every((c) => isVariation(c?.variation) && isCount(c?.count)),
          )
        );
      default:
        return false;
    }
  });
}
