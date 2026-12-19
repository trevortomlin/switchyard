import { existsSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { initDb, save, state } from "./db.js";
import { loadMasterKey } from "./secrets.js";
import { loadInsights, saveInsights } from "./services/insights.js";
import { startScheduler } from "./services/scheduler.js";
import { startWebhooks } from "./services/webhooks.js";
import { closeAllStreams } from "./sse.js";

if (config.demo) config.webhookAllowedHosts.push("localhost:4000");

if (!existsSync(join(config.dashboardDir, "index.html"))) {
  console.warn("[switchyard] dashboard not built; run `npm run build` first");
}

const insightsFile = join(config.dataDir, "insights.json");
loadMasterKey({ envValue: config.secretKey, file: join(config.dataDir, "master.key") });
const { created, initialPassword } = initDb({ path: join(config.dataDir, "db.json"), demo: config.demo });
loadInsights(insightsFile);

if (state.demo && !config.demo) {
  console.warn("[switchyard] this data was created in demo mode and uses the public demo passwords and keys");
  console.warn("[switchyard] run `npm run reset` before serving it anywhere but your own machine");
}

if (initialPassword) {
  console.log(`[switchyard] created admin@localhost with password: ${initialPassword}`);
  console.log("[switchyard] this is shown once; change it after logging in");
} else if (created && config.demo) {
  console.log("[switchyard] demo mode: log in as ada@switchyard.local / switchyard-demo");
}

const scheduler = startScheduler();
const insightsTimer = setInterval(() => saveInsights(insightsFile), 30_000);
startWebhooks();

const server = createApp();
server.listen(config.port, config.host, () => {
  const scheme = config.tlsCert ? "https" : "http";
  console.log(`[switchyard] listening on ${scheme}://${config.host}:${config.port}`);
});

function shutdown() {
  clearInterval(scheduler);
  clearInterval(insightsTimer);
  closeAllStreams();
  server.close();
  save();
  saveInsights(insightsFile);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
