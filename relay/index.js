import { createRelay } from "./relay.js";

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 3030);
const upstream = process.env.SWITCHYARD_URL ?? "http://localhost:3000";
const demoKeys = process.env.SWITCHYARD_DEMO === "1" ? "sdk-test-demo,sdk-production-demo" : "";
const sdkKeys = (process.env.RELAY_SDK_KEYS ?? demoKeys).split(",").filter(Boolean);

if (sdkKeys.length === 0) {
  console.error("[relay] set RELAY_SDK_KEYS to a comma-separated list of SDK keys");
  process.exit(1);
}

const relay = createRelay({ upstream, sdkKeys });
relay.listen(port, host, () => console.log(`[relay] serving SDKs on http://${host}:${port}`));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    relay.closeUpstream();
    relay.close();
    process.exit(0);
  });
}
