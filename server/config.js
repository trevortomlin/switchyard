import { join } from "node:path";
import { fileURLToPath } from "node:url";

const env = process.env;
const root = fileURLToPath(new URL("..", import.meta.url));
const list = (value) => (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);

export const config = {
  root,
  host: env.HOST ?? "127.0.0.1",
  port: Number(env.PORT ?? 3000),
  dataDir: env.SWITCHYARD_DATA_DIR ?? join(root, "data"),
  demo: env.SWITCHYARD_DEMO === "1",
  secretKey: env.SWITCHYARD_SECRET_KEY,
  tlsCert: env.TLS_CERT,
  tlsKey: env.TLS_KEY,
  cookieSecure: Boolean(env.TLS_CERT) || env.COOKIE_SECURE === "1",
  trustProxy: env.TRUST_PROXY === "1",
  maxStreams: Number(env.MAX_STREAMS ?? 5000),
  webhookAllowedHosts: list(env.WEBHOOK_ALLOWED_HOSTS),
  codeRefDirs: list(env.CODE_REFS_DIRS ?? "examples"),
  dashboardDir: join(root, "dist", "dashboard"),
};
