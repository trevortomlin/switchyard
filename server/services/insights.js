import { readFileSync } from "node:fs";
import { canonicalKey } from "../../sdk/shared/context.js";
import { bus, state, writeFileAtomic } from "../db.js";
import { shortId } from "../util.js";
import { compareToControl, sampleRatioMismatch } from "./stats.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const KEEP_MINUTES = 60;
const MAX_CONTEXTS_PER_ENV = 500;
const MAX_EVENT_KEYS_PER_ENV = 200;
const MAX_EXPOSURES = 200_000;

let evaluations = new Map();
let contexts = new Map();
let customEvents = new Map();
let measurements = new Map();
let dirty = false;

/** Record one sanitized batch of analytics events from an SDK in `env`. */
export function ingest(env, events) {
  const now = Date.now();
  for (const event of events) {
    if (event.kind === "index") recordContext(env, event.context, now);
    else if (event.kind === "summary") recordSummary(env, event, now);
    else if (event.kind === "feature") recordExposure(env, event);
    else if (event.kind === "custom") recordCustom(env, event, now);
  }
  dirty = true;
  bus.emit("insights", env);
}

function recordContext(env, context, now) {
  if (!contexts.has(env)) contexts.set(env, new Map());
  const recent = contexts.get(env);
  const key = canonicalKey(context);
  recent.delete(key);
  recent.set(key, { context, lastSeen: now });
  if (recent.size > MAX_CONTEXTS_PER_ENV) recent.delete(recent.keys().next().value);
}

function recordSummary(env, event, now) {
  const minute = Math.floor(now / MINUTE) * MINUTE;
  for (const [flagKey, feature] of Object.entries(event.features)) {
    if (!Object.hasOwn(state.flags, flagKey)) continue;
    const id = `${env}/${flagKey}`;
    if (!evaluations.has(id)) evaluations.set(id, { total: {}, minutes: new Map(), lastEvaluated: null });
    const stats = evaluations.get(id);
    const bucket = stats.minutes.get(minute) ?? {};
    stats.minutes.set(minute, bucket);
    for (const { variation, count } of feature.counters) {
      const key = variation ?? "fallback";
      stats.total[key] = (stats.total[key] ?? 0) + count;
      bucket[key] = (bucket[key] ?? 0) + count;
    }
    stats.lastEvaluated = now;
    for (const old of stats.minutes.keys()) {
      if (old < minute - KEEP_MINUTES * MINUTE) stats.minutes.delete(old);
    }
  }
}

/**
 * Measurements only count contexts served by the default rule: contexts matched by a
 * targeting rule never took part in the random split, so they would bias the comparison.
 */
function recordExposure(env, event) {
  if (event.variation === null || event.reason?.kind !== "FALLTHROUGH") return;
  for (const m of measurements.values()) {
    if (!m.active || m.env !== env || m.flagKey !== event.key || m.exposures.size >= MAX_EXPOSURES) continue;
    const unit = event.contextKeys[m.unitKind];
    if (unit && !m.exposures.has(unit)) m.exposures.set(unit, event.variation);
  }
}

function recordCustom(env, event, now) {
  const id = `${env}/${event.key}`;
  let stats = customEvents.get(id);
  if (!stats) {
    const keysInEnv = [...customEvents.keys()].filter((k) => k.startsWith(`${env}/`)).length;
    if (keysInEnv >= MAX_EVENT_KEYS_PER_ENV) return;
    stats = { count: 0, lastSeen: null };
    customEvents.set(id, stats);
  }
  stats.count++;
  stats.lastSeen = now;

  for (const m of measurements.values()) {
    if (!m.active || m.env !== env || m.metricKey !== event.key) continue;
    const unit = event.contextKeys[m.unitKind];
    if (unit && m.exposures.has(unit)) m.converted.add(unit);
  }
}

/**
 * Count, per variation of `flagKey`, contexts exposed and how many of them later sent
 * `metricKey`. Returns the measurement id.
 */
export function startMeasurement({ env, flagKey, metricKey, unitKind = "user" }) {
  const id = shortId();
  measurements.set(id, { id, env, flagKey, metricKey, unitKind, startedAt: Date.now(), active: true, exposures: new Map(), converted: new Set() });
  dirty = true;
  return id;
}

export function stopMeasurement(id) {
  const m = measurements.get(id);
  if (m) m.active = false;
  dirty = true;
}

export function isMeasured(env, flagKey) {
  for (const m of measurements.values()) {
    if (m.active && m.env === env && m.flagKey === flagKey) return true;
  }
  return false;
}

/** `{ [variation]: { exposed, converted, rate } }`, or null for an unknown measurement. */
export function measurementStats(id) {
  const m = measurements.get(id);
  if (!m) return null;
  const byVariation = {};
  for (const [unit, variation] of m.exposures) {
    const row = (byVariation[variation] ??= { exposed: 0, converted: 0, rate: 0 });
    row.exposed++;
    if (m.converted.has(unit)) row.converted++;
  }
  for (const row of Object.values(byVariation)) row.rate = row.converted / row.exposed;
  return byVariation;
}

function flagStatus(flag, stats, last60, now) {
  if (flag.archived) return "archived";
  if (!stats?.lastEvaluated) return now - flag.createdAt < 7 * DAY ? "new" : "inactive";
  if (now - stats.lastEvaluated > 7 * DAY) return "inactive";
  const served = Object.values(last60).filter((n) => n > 0).length;
  return flag.temporary && served === 1 ? "launched" : "active";
}

export function environmentInsights(env) {
  const now = Date.now();
  const currentMinute = Math.floor(now / MINUTE) * MINUTE;
  const flags = {};
  for (const flag of Object.values(state.flags)) {
    const stats = evaluations.get(`${env}/${flag.key}`);
    const last60 = {};
    const timeline = Array(30).fill(0);
    for (const [minute, bucket] of stats?.minutes ?? []) {
      const ago = (currentMinute - minute) / MINUTE;
      if (ago >= KEEP_MINUTES) continue;
      for (const [variation, n] of Object.entries(bucket)) {
        last60[variation] = (last60[variation] ?? 0) + n;
        if (ago < 30) timeline[29 - ago] += n;
      }
    }
    flags[flag.key] = { status: flagStatus(flag, stats, last60, now), last60, timeline, lastEvaluated: stats?.lastEvaluated ?? null };
  }

  const experiments = {};
  for (const exp of state.experiments.filter((e) => e.env === env)) {
    const stats = measurementStats(exp.measurementId);
    if (!stats) {
      experiments[exp.id] = null;
      continue;
    }
    const observed = Object.fromEntries(Object.entries(stats).map(([v, row]) => [v, row.exposed]));
    experiments[exp.id] = { variations: compareToControl(stats, exp.controlVariation), srm: sampleRatioMismatch(observed, exp.expectedSplit) };
  }

  const rollouts = {};
  for (const rollout of state.rollouts.filter((r) => r.env === env && r.measurementId)) {
    rollouts[rollout.id] = measurementStats(rollout.measurementId);
  }

  const prefix = `${env}/`;
  return {
    flags,
    experiments,
    rollouts,
    contexts: [...(contexts.get(env)?.values() ?? [])].reverse().slice(0, 100),
    customEvents: Object.fromEntries([...customEvents].filter(([id]) => id.startsWith(prefix)).map(([id, s]) => [id.slice(prefix.length), s])),
  };
}

export function saveInsights(path) {
  if (!dirty) return;
  dirty = false;
  const snapshot = {
    evaluations: [...evaluations].map(([id, s]) => [id, { ...s, minutes: [...s.minutes] }]),
    contexts: [...contexts].map(([env, m]) => [env, [...m]]),
    customEvents: [...customEvents],
    measurements: [...measurements].map(([id, m]) => [id, { ...m, exposures: [...m.exposures], converted: [...m.converted] }]),
  };
  writeFileAtomic(path, JSON.stringify(snapshot));
}

export function loadInsights(path) {
  let snapshot;
  try {
    snapshot = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return;
    throw err;
  }
  evaluations = new Map(snapshot.evaluations.map(([id, s]) => [id, { ...s, minutes: new Map(s.minutes) }]));
  contexts = new Map(snapshot.contexts.map(([env, entries]) => [env, new Map(entries)]));
  customEvents = new Map(snapshot.customEvents);
  measurements = new Map(snapshot.measurements.map(([id, m]) => [id, { ...m, exposures: new Map(m.exposures), converted: new Set(m.converted) }]));
}

export function resetInsights() {
  evaluations = new Map();
  contexts = new Map();
  customEvents = new Map();
  measurements = new Map();
}
