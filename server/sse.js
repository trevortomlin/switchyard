import { config } from "./config.js";
import { HttpError } from "./util.js";

const MAX_BUFFERED_BYTES = 1024 * 1024;
const HEARTBEAT_MS = 15_000;
const streams = new Set();

/** Start an SSE response. Throws 503 when the server already holds `config.maxStreams`. */
export function openEventStream(req, res) {
  if (streams.size >= config.maxStreams) throw new HttpError(503, "too many open streams");
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  streams.add(res);
  const heartbeat = setInterval(() => write(res, ": ping\n\n"), HEARTBEAT_MS);
  req.on("close", () => {
    clearInterval(heartbeat);
    streams.delete(res);
  });
}

/** `data` is serialized unless it is already a string. */
export function sendEvent(res, event, data) {
  write(res, `event: ${event}\ndata: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`);
}

/** A client that stops reading is dropped instead of buffering without limit; it reconnects and gets a fresh "put". */
function write(res, chunk) {
  if (res.writableLength > MAX_BUFFERED_BYTES) return res.destroy();
  res.write(chunk);
}

export function openStreamCount() {
  return streams.size;
}

export function closeAllStreams() {
  for (const res of streams) res.end();
  streams.clear();
}
