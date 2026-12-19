import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Drives headless Chromium over the DevTools protocol against a running `npm start`:
// visits every page, fails on console errors or uncaught exceptions, and saves screenshots.
// Usage: CHROME=/usr/bin/chromium node scripts/screenshots.js

const chrome = process.env.CHROME ?? "chromium";
const outDir = fileURLToPath(new URL("../docs/screenshots/", import.meta.url));
const dashboard = process.env.DASHBOARD_URL ?? "http://localhost:3000";
const shop = process.env.SHOP_URL ?? "http://localhost:4000";
const port = 9333;

const browser = spawn(chrome, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "sy-chrome-"))}`, "--window-size=1360,900", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
process.on("exit", () => browser.kill());

let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(100);
  target = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).then((list) => list.find((t) => t.type === "page"), () => null);
}

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
let nextId = 1;
const pending = new Map();
const problems = [];
let page = "start";

ws.addEventListener("message", ({ data }) => {
  const msg = JSON.parse(data);
  if (msg.id) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    return msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  }
  if (msg.method === "Runtime.exceptionThrown") problems.push(`${page}: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
  if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") problems.push(`${page}: console.error ${msg.params.args.map((a) => a.value ?? a.description).join(" ")}`);
  if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") problems.push(`${page}: ${msg.params.entry.text} ${msg.params.entry.url ?? ""}`);
});

const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;

async function visit(name, url, wait = 800) {
  page = name;
  await send("Page.navigate", { url });
  await sleep(wait);
}

async function shot(name) {
  const content = await evaluate(`Math.max(...[...document.querySelectorAll("main > *, .page > *, .login > *")].map((el) => el.getBoundingClientRect().bottom))`);
  const height = Math.min(Math.max(Math.ceil(content) + 24, 560), 900);
  const { data } = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: 1360, height, scale: 1 } });
  writeFileSync(join(outDir, `${name}.png`), Buffer.from(data, "base64"));
}

async function waitForText(text, timeoutMs = 5000) {
  const start = Date.now();
  while (!(await evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`))) {
    if (Date.now() - start > timeoutMs) throw new Error(`"${text}" never appeared on ${page}`);
    await sleep(100);
  }
}

mkdirSync(outDir, { recursive: true });
await send("Runtime.enable");
await send("Log.enable");
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1360, height: 900, deviceScaleFactor: 2, mobile: false });

await visit("login", `${dashboard}/`);
await waitForText("Log in");
await shot("login");
await evaluate(`(() => {
  const set = (el, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  set(document.querySelector("input[type=email]"), "ada@switchyard.local");
  set(document.querySelector("input[type=password]"), "switchyard-demo");
  document.querySelector("form").requestSubmit();
})()`);
await waitForText("Turn features on and off");
await sleep(500);
await shot("flags");

const pages = [
  ["flag-targeting", "#/flags/new-checkout", "Individual targets"],
  ["flag-insights", "#/flags/new-checkout/insights", "Evaluations, last 60 minutes"],
  ["flag-automation", "#/flags/new-checkout/automation", "Progressive rollouts"],
  ["flag-settings", "#/flags/new-checkout/settings", "Serving"],
  ["flag-code", "#/flags/new-checkout/code", "examples/shop"],
  ["flag-history", "#/flags/new-checkout/history", "History"],
  ["segments", "#/segments", "Beta testers"],
  ["segment", "#/segments/beta-testers", "Members by key"],
  ["experiments", "#/experiments", "Experiments"],
  ["approvals", "#/approvals", "Waiting for review"],
  ["contexts", "#/contexts", "Recently seen"],
  ["audit", "#/audit", "Audit log"],
  ["settings", "#/settings", "Environments"],
];
for (const [name, hash, text] of pages) {
  page = name;
  await evaluate(`location.hash = ${JSON.stringify(hash)}`);
  await waitForText(text);
  await sleep(300);
  await shot(name);
}

await evaluate(`location.hash = "#/contexts"`);
await waitForText("Recently seen");
await evaluate(`[...document.querySelectorAll("button")].find((b) => b.textContent === "Evaluate").click()`);
await waitForText("Results");
await shot("contexts");

await visit("shop", `${shop}/`, 1500);
await waitForText("What this browser was served");
await shot("shop");

ws.close();

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`[screenshots] no console errors; saved to ${outDir}`);
process.exit(0);
