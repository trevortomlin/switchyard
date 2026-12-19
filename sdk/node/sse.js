const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

/**
 * A minimal SSE client over fetch, for Node. Calls `onEvent(eventName, dataString)` per message.
 * Reconnects with exponential backoff (1s, 2s, 4s... up to 30s, with jitter) when the
 * connection drops. Gives up on 401/403, because retrying a bad key never helps.
 * Returns `{ close() }`.
 */
export function connectSSE(url, { headers = {}, onEvent, onOpen, onError }) {
  let closed = false;
  let attempt = 0;
  let controller;
  let retryTimer;

  async function connect() {
    controller = new AbortController();
    try {
      const res = await fetch(url, { headers: { ...headers, Accept: "text/event-stream" }, signal: controller.signal });
      if (!res.ok) throw Object.assign(new Error(`stream returned HTTP ${res.status}`), { status: res.status });
      attempt = 0;
      onOpen?.();

      const decoder = new TextDecoder();
      let buffer = "";
      for await (const chunk of res.body) {
        buffer += decoder.decode(chunk, { stream: true }).replaceAll("\r\n", "\n");
        if (buffer.length > MAX_MESSAGE_BYTES) throw new Error("stream message too large");
        let end;
        while ((end = buffer.indexOf("\n\n")) !== -1) {
          const message = parseMessage(buffer.slice(0, end));
          buffer = buffer.slice(end + 2);
          if (message) onEvent(message.event, message.data);
        }
      }
      throw new Error("stream closed by server");
    } catch (err) {
      if (closed) return;
      onError?.(err);
      if (err.status === 401 || err.status === 403) return;
      const delay = Math.min(30_000, 1000 * 2 ** attempt++) * (0.5 + Math.random() / 2);
      retryTimer = setTimeout(connect, delay);
    }
  }

  connect();
  return {
    close() {
      closed = true;
      clearTimeout(retryTimer);
      controller?.abort();
    },
  };
}

function parseMessage(raw) {
  let event = "message";
  const data = [];
  for (const line of raw.split("\n")) {
    if (line === "" || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  return data.length > 0 ? { event, data: data.join("\n") } : null;
}
