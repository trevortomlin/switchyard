/**
 * Every single-kind context inside `context`, each with its `kind` set.
 * `{ kind: "multi", user: {...}, organization: {...} }` gives two parts.
 */
export function contextParts(context) {
  if (context?.kind === "multi") {
    return Object.entries(context)
      .filter(([kind]) => kind !== "kind")
      .map(([kind, part]) => ({ ...part, kind }));
  }
  return [{ ...context, kind: context?.kind ?? "user" }];
}

/** The part of `context` with this kind, or undefined. */
export function getContext(context, kind = "user") {
  if (!context || typeof context !== "object") return undefined;
  return contextParts(context).find((part) => part.kind === kind);
}

/** An error message, or null if the context can be evaluated. */
export function validateContext(context) {
  if (!context || typeof context !== "object" || Array.isArray(context)) return "context must be an object";
  const parts = contextParts(context);
  if (parts.length === 0) return "a multi context needs at least one kind";
  for (const part of parts) {
    if (typeof part.key !== "string" || part.key === "") return `context kind "${part.kind}" needs a non-empty string key`;
  }
  return null;
}

/** `{ user: "bob", organization: "acme" }` */
export function contextKeys(context) {
  return Object.fromEntries(contextParts(context).map((part) => [part.kind, part.key]));
}

/**
 * One string identifying the context: the key for a plain user context, otherwise sorted
 * "kind:key" pairs. Used for deduplication and for the secure mode hash.
 */
export function canonicalKey(context) {
  const parts = contextParts(context);
  if (parts.length === 1 && parts[0].kind === "user") return parts[0].key;
  return parts
    .map((part) => `${part.kind}:${encodeURIComponent(part.key)}`)
    .sort()
    .join(":");
}
