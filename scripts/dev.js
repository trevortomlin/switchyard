import { spawn } from "node:child_process";

const watch = process.argv.includes("--watch");
const start = (args, env = {}) =>
  spawn(process.execPath, args, { stdio: "inherit", env: { ...process.env, SWITCHYARD_DEMO: "1", ...env } });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const build = start(["scripts/build.js", ...(watch ? ["--watch"] : [])]);
if (!watch) {
  const code = await new Promise((resolve) => build.on("exit", resolve));
  if (code !== 0) process.exit(code);
}

// Started in dependency order so first connections don't fail and retry.
const processes = watch ? [build] : [];
processes.push(start(["server/index.js"]));
await wait(500);
processes.push(start(["relay/index.js"]));
await wait(500);
processes.push(start(["examples/shop/server.js"], { SWITCHYARD_STREAM_URL: "http://localhost:3030" }));

const stopAll = () => {
  for (const child of processes) child.kill("SIGTERM");
  process.exit();
};
process.on("SIGINT", stopAll);
process.on("SIGTERM", stopAll);
for (const child of processes) child.on("exit", (code) => code && stopAll());

console.log("\n  Dashboard  http://localhost:3000   (ada@switchyard.local / switchyard-demo)");
console.log("  Shop       http://localhost:4000");
console.log("  Relay      http://localhost:3030\n");
