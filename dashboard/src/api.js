import { useEffect, useState, useSyncExternalStore } from "react";

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Call the admin API. Resolves with `{ status, data }`; throws ApiError on 4xx/5xx. */
export async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `HTTP ${res.status}`);
  return { status: res.status, data };
}

/** Live dashboard state over SSE. `state` is null until the first message. */
export function useAdminStream(enabled) {
  const [state, setState] = useState(null);
  const [insights, setInsights] = useState(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const source = new EventSource("/admin/stream");
    source.addEventListener("state", (e) => setState((prev) => ({ ...prev, ...JSON.parse(e.data) })));
    source.addEventListener("insights", (e) => setInsights(JSON.parse(e.data)));
    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);
    return () => source.close();
  }, [enabled]);

  return { state, insights, connected };
}

function subscribeHash(callback) {
  addEventListener("hashchange", callback);
  return () => removeEventListener("hashchange", callback);
}

/** `["flags", "new-checkout"]` for `#/flags/new-checkout`. */
export function useRoute() {
  const hash = useSyncExternalStore(subscribeHash, () => location.hash);
  return hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
}

export function navigate(...parts) {
  location.hash = `/${parts.map(encodeURIComponent).join("/")}`;
}

export function href(...parts) {
  return `#/${parts.map(encodeURIComponent).join("/")}`;
}
