import { useEffect, useMemo, useState } from "react";
import { api, href, navigate } from "../api.js";
import { ClauseEditor, ServeEditor } from "../targeting.jsx";
import { Badge, EnvTabs, Field, Panel, STATUS_KIND, SplitBar, Sparkline, Toggle, VariationName, timeAgo, useAction, useApp, variationColor } from "../ui.jsx";
import { Automation } from "./Automation.jsx";

const TABS = [
  ["targeting", "Targeting"],
  ["insights", "Insights"],
  ["automation", "Automation"],
  ["settings", "Settings"],
  ["code", "Code references"],
  ["history", "History"],
];

export function FlagDetail({ flagKey, tab = "targeting" }) {
  const { state, env, setEnv } = useApp();
  const flag = state.flags[flagKey];
  if (!flag) {
    return (
      <div className="empty">
        No flag called <code>{flagKey}</code>. <a href={href("flags")}>Back to flags</a>
      </div>
    );
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="small">
            <a href={href("flags")}>Flags</a> /
          </div>
          <h1>
            {flag.name} {flag.archived && <Badge>archived</Badge>}
          </h1>
          <p className="subtitle">
            <code>{flag.key}</code> {flag.description && `· ${flag.description}`}
          </p>
        </div>
        <EnvTabs environments={state.environments} value={env} onChange={setEnv} />
      </div>
      <div className="tabs" role="tablist">
        {TABS.map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} className={`tab ${tab === key ? "active" : ""}`} onClick={() => navigate("flags", flagKey, key)}>
            {label}
          </button>
        ))}
      </div>
      {tab === "targeting" && <Targeting key={`${flag.key}:${env}`} flag={flag} />}
      {tab === "insights" && <Insights flag={flag} />}
      {tab === "automation" && <Automation flag={flag} />}
      {tab === "settings" && <FlagSettings key={flag.key} flag={flag} />}
      {tab === "code" && <CodeReferences flag={flag} />}
      {tab === "history" && <History flag={flag} />}
    </>
  );
}

const EDITABLE = ["on", "offVariation", "fallthrough", "targets", "rules", "prerequisites"];
const pickEditable = (config) => Object.fromEntries(EDITABLE.map((k) => [k, structuredClone(config[k])]));

function Targeting({ flag }) {
  const { state, env, canWrite } = useApp();
  const live = flag.environments[env];
  const environment = state.environments.find((e) => e.key === env);
  const [draft, setDraft] = useState(() => pickEditable(live));
  const [baseVersion, setBaseVersion] = useState(live.version);
  const [comment, setComment] = useState("");
  const [run, busy] = useAction();

  const dirty = JSON.stringify(draft) !== JSON.stringify(pickEditable(live));
  const stale = live.version !== baseVersion;

  useEffect(() => {
    if (!dirty) {
      setDraft(pickEditable(live));
      setBaseVersion(live.version);
    }
  }, [live.version]);

  const disabled = !canWrite || flag.archived;
  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const segments = Object.values(state.segments[env] ?? {});
  const otherFlags = Object.values(state.flags).filter((f) => f.key !== flag.key && !f.archived);

  const save = async () => {
    const result = await run("PATCH", `/admin/flags/${flag.key}/environments/${env}`, { patch: draft, baseVersion, comment }, "Saved");
    if (result) {
      setComment("");
      if (result.approval) {
        setDraft(pickEditable(live));
      } else {
        setBaseVersion(result.version);
      }
    }
  };

  const discard = () => {
    setDraft(pickEditable(live));
    setBaseVersion(live.version);
  };

  const targetsFor = (variation) => draft.targets.find((t) => t.variation === variation && (t.contextKind ?? "user") === "user")?.values ?? [];
  const setTargets = (variation, values) => {
    const others = draft.targets.filter((t) => !(t.variation === variation && (t.contextKind ?? "user") === "user"));
    set({ targets: values.length ? [...others, { contextKind: "user", variation, values }] : others });
  };

  const updateRule = (i, rule) => set({ rules: draft.rules.map((r, j) => (j === i ? rule : r)) });
  const moveRule = (i, by) => {
    const rules = [...draft.rules];
    [rules[i], rules[i + by]] = [rules[i + by], rules[i]];
    set({ rules });
  };

  return (
    <>
      {environment.requireApproval && (
        <div className="banner warn">
          Changes in <strong>{environment.name}</strong> need approval from another member before they apply.
        </div>
      )}
      {stale && dirty && (
        <div className="banner bad">
          Someone saved a newer version while you were editing. Saving will fail; discard your changes to load it.
        </div>
      )}

      <Panel
        title={
          <span className="row">
            <Toggle on={draft.on} disabled={disabled} label="Flag on" onChange={(on) => set({ on })} />
            {draft.on ? "On: rules below decide what each context gets" : "Off: everyone gets the off variation"}
          </span>
        }
      >
        <div className="row">
          <span className="muted">When off, serve</span>
          <select aria-label="Off variation" value={draft.offVariation} disabled={disabled} onChange={(e) => set({ offVariation: Number(e.target.value) })}>
            {flag.variations.map((v, i) => (
              <option key={i} value={i}>
                {JSON.stringify(v)}
              </option>
            ))}
          </select>
        </div>
      </Panel>

      <Panel title="Prerequisites" actions={<button type="button" className="small" disabled={disabled || otherFlags.length === 0} onClick={() => set({ prerequisites: [...draft.prerequisites, { key: otherFlags[0].key, variation: 0 }] })}>Add</button>}>
        {draft.prerequisites.length === 0 && <p className="muted small">None. Add one to only serve this flag to contexts that get a given variation of another flag.</p>}
        {draft.prerequisites.map((p, i) => {
          const other = state.flags[p.key];
          return (
            <div key={i} className="row" style={{ marginBottom: 6 }}>
              <select aria-label="Prerequisite flag" value={p.key} disabled={disabled} onChange={(e) => set({ prerequisites: draft.prerequisites.map((x, j) => (j === i ? { key: e.target.value, variation: 0 } : x)) })}>
                {otherFlags.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.key}
                  </option>
                ))}
              </select>
              <span className="muted">is serving</span>
              <select aria-label="Prerequisite variation" value={p.variation} disabled={disabled} onChange={(e) => set({ prerequisites: draft.prerequisites.map((x, j) => (j === i ? { ...x, variation: Number(e.target.value) } : x)) })}>
                {other?.variations.map((v, k) => (
                  <option key={k} value={k}>
                    {JSON.stringify(v)}
                  </option>
                ))}
              </select>
              <button type="button" className="small danger" disabled={disabled} onClick={() => set({ prerequisites: draft.prerequisites.filter((_, j) => j !== i) })}>
                Remove
              </button>
            </div>
          );
        })}
      </Panel>

      <Panel title="Individual targets">
        <div className="stack">
          {flag.variations.map((v, i) => (
            <div key={i} className="row">
              <span style={{ width: 160 }}>
                <VariationName flag={flag} index={i} />
              </span>
              <input
                style={{ flex: 1 }}
                aria-label={`User keys that get ${JSON.stringify(v)}`}
                placeholder="user keys, comma separated"
                defaultValue={targetsFor(i).join(", ")}
                key={targetsFor(i).join(",")}
                disabled={disabled}
                onBlur={(e) => setTargets(i, e.target.value.split(",").map((s) => s.trim()).filter(Boolean))}
              />
            </div>
          ))}
        </div>
      </Panel>

      <Panel title="Rules" actions={<button type="button" className="small" disabled={disabled} onClick={() => set({ rules: [...draft.rules, { clauses: [{ contextKind: "user", attribute: "key", op: "in", values: [] }], variation: 0 }] })}>Add rule</button>}>
        {draft.rules.length === 0 && <p className="muted small">No rules. The first rule that matches a context decides what it gets.</p>}
        {draft.rules.map((rule, i) => (
          <div key={rule.id ?? i} className="rule">
            <div className="rule-head">
              <strong>Rule {i + 1}</strong>
              <span className="spacer" />
              <button type="button" className="small" disabled={disabled || i === 0} onClick={() => moveRule(i, -1)} aria-label="Move up">
                ↑
              </button>
              <button type="button" className="small" disabled={disabled || i === draft.rules.length - 1} onClick={() => moveRule(i, 1)} aria-label="Move down">
                ↓
              </button>
              <button type="button" className="small danger" disabled={disabled} onClick={() => set({ rules: draft.rules.filter((_, j) => j !== i) })}>
                Delete
              </button>
            </div>
            <span className="small muted">If all of these match</span>
            {rule.clauses.map((clause, c) => (
              <ClauseEditor
                key={c}
                clause={clause}
                segments={segments}
                disabled={disabled}
                onChange={(next) => updateRule(i, { ...rule, clauses: rule.clauses.map((x, k) => (k === c ? next : x)) })}
                onRemove={() => updateRule(i, { ...rule, clauses: rule.clauses.filter((_, k) => k !== c) })}
              />
            ))}
            <div>
              <button type="button" className="small" disabled={disabled} onClick={() => updateRule(i, { ...rule, clauses: [...rule.clauses, { contextKind: "user", attribute: "", op: "in", values: [] }] })}>
                And…
              </button>
            </div>
            <ServeEditor
              flag={flag}
              serve={rule}
              disabled={disabled}
              onChange={(serve) => {
                const { variation, rollout, ...rest } = rule;
                updateRule(i, { ...rest, ...serve });
              }}
            />
          </div>
        ))}
      </Panel>

      <Panel title="Default rule">
        <p className="small muted">For contexts that no target or rule matched.</p>
        <ServeEditor flag={flag} serve={draft.fallthrough} disabled={disabled} onChange={(fallthrough) => set({ fallthrough })} />
      </Panel>

      {canWrite && !flag.archived && (
        <div className="panel row" style={{ position: "sticky", bottom: 12 }}>
          <input style={{ flex: 1 }} placeholder="What changed and why (optional)" value={comment} onChange={(e) => setComment(e.target.value)} aria-label="Comment" maxLength={500} />
          <button type="button" onClick={discard} disabled={!dirty || busy}>
            Discard
          </button>
          <button type="button" className="primary" onClick={save} disabled={!dirty || busy}>
            {environment.requireApproval ? "Request approval" : "Save changes"}
          </button>
        </div>
      )}
    </>
  );
}

function Insights({ flag }) {
  const { insights, env } = useApp();
  const stats = insights?.flags[flag.key];
  const config = flag.environments[env];
  if (!stats) return <div className="empty">No data yet.</div>;
  const total = Object.values(stats.last60).reduce((a, b) => a + b, 0);

  return (
    <div className="grid-2">
      <Panel title="Evaluations, last 60 minutes">
        <p>
          <strong>{total.toLocaleString()}</strong> evaluations · last {timeAgo(stats.lastEvaluated)} · <Badge kind={STATUS_KIND[stats.status]}>{stats.status}</Badge>
        </p>
        <SplitBar parts={flag.variations.map((_, i) => ({ value: stats.last60[i] ?? 0, color: variationColor(i) }))} />
        <table style={{ marginTop: 12 }}>
          <tbody>
            {flag.variations.map((_, i) => (
              <tr key={i}>
                <td>
                  <VariationName flag={flag} index={i} />
                </td>
                <td style={{ textAlign: "right" }}>{(stats.last60[i] ?? 0).toLocaleString()}</td>
              </tr>
            ))}
            {stats.last60.fallback > 0 && (
              <tr>
                <td className="muted">fallback (flag missing or error)</td>
                <td style={{ textAlign: "right" }}>{stats.last60.fallback}</td>
              </tr>
            )}
          </tbody>
        </table>
      </Panel>
      <Panel title="Per minute, last 30 minutes">
        <Sparkline values={stats.timeline} />
        <p className="small muted" style={{ marginTop: 12 }}>
          Status is <strong>{stats.status}</strong>.{" "}
          {stats.status === "launched" && "Every context gets the same variation. This temporary flag can likely be removed from code."}
          {stats.status === "inactive" && "Not evaluated in 7 days."}
          {stats.status === "new" && "Created recently and not evaluated yet."}
        </p>
        <p className="small muted">Version {config.version} in this environment.</p>
      </Panel>
    </div>
  );
}

function FlagSettings({ flag }) {
  const { canWrite, isAdmin, toast } = useApp();
  const [run, busy] = useAction();
  const [form, setForm] = useState({ name: flag.name, description: flag.description, tags: flag.tags.join(", "), temporary: flag.temporary });
  const [variations, setVariations] = useState(JSON.stringify(flag.variations));
  const [clientSide, setClientSide] = useState(flag.clientSide);

  const saveLabels = () =>
    run("PATCH", `/admin/flags/${flag.key}`, { name: form.name, description: form.description, temporary: form.temporary, tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean) }, "Saved");

  const saveServing = () => {
    let parsed;
    try {
      parsed = JSON.parse(variations);
    } catch {
      return toast("Variations must be a JSON list.", "error");
    }
    run("PATCH", `/admin/flags/${flag.key}`, { variations: parsed, clientSide }, "Saved");
  };

  const archiveVerb = flag.archived ? "restore" : "archive";
  const remove = async () => {
    if (!confirm(`Delete ${flag.key} for good? SDKs will get their fallback value.`)) return;
    if (await run("DELETE", `/admin/flags/${flag.key}`, undefined, "Flag deleted")) navigate("flags");
  };

  return (
    <div className="grid-2">
      <Panel title="Details">
        <div className="stack">
          <Field label="Name">
            <input value={form.name} disabled={!canWrite} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="Description">
            <input value={form.description} disabled={!canWrite} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          <Field label="Tags">
            <input value={form.tags} disabled={!canWrite} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
          </Field>
          <label className="check">
            <input type="checkbox" checked={form.temporary} disabled={!canWrite} onChange={(e) => setForm({ ...form, temporary: e.target.checked })} /> Temporary
          </label>
          {canWrite && (
            <button type="button" onClick={saveLabels} disabled={busy} style={{ justifySelf: "start" }}>
              Save details
            </button>
          )}
        </div>
      </Panel>
      <Panel title="Serving">
        <div className="stack">
          <p className="small muted">These change what SDKs receive in every environment, so they go through approval where it is required.</p>
          <Field label="Variations (JSON list, keep the order: targeting refers to positions)">
            <textarea rows={3} value={variations} disabled={!canWrite} onChange={(e) => setVariations(e.target.value)} />
          </Field>
          <label className="check">
            <input type="checkbox" checked={clientSide} disabled={!canWrite} onChange={(e) => setClientSide(e.target.checked)} /> Available to browser SDKs
          </label>
          {canWrite && (
            <button type="button" onClick={saveServing} disabled={busy} style={{ justifySelf: "start" }}>
              Save serving settings
            </button>
          )}
        </div>
      </Panel>
      {canWrite && (
        <Panel title="Lifecycle">
          <p className="small muted">Archived flags are removed from SDK payloads and SDKs fall back to their default value.</p>
          <div className="row">
            <button type="button" onClick={() => run("POST", `/admin/flags/${flag.key}/${archiveVerb}`, {}, flag.archived ? "Restored" : "Archived")} disabled={busy}>
              {flag.archived ? "Restore" : "Archive"}
            </button>
            {isAdmin && flag.archived && (
              <button type="button" className="danger" onClick={remove} disabled={busy}>
                Delete
              </button>
            )}
          </div>
        </Panel>
      )}
    </div>
  );
}

function CodeReferences({ flag }) {
  const [refs, setRefs] = useState(null);
  useEffect(() => {
    api("GET", "/admin/code-refs").then(({ data }) => setRefs(data), () => setRefs({}));
  }, []);
  const list = refs?.[flag.key] ?? [];
  return (
    <Panel title="Code references">
      {!refs && <p className="muted">Scanning…</p>}
      {refs && list.length === 0 && <p className="muted">No references found in the scanned folders. If this flag is launched, it may be safe to archive.</p>}
      {list.length > 0 && (
        <table>
          <tbody>
            {list.map((r, i) => (
              <tr key={i}>
                <td className="mono small" style={{ whiteSpace: "nowrap" }}>
                  {r.file}:{r.line}
                </td>
                <td>
                  <code>{r.text}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}

function History({ flag }) {
  const { state } = useApp();
  const entries = useMemo(() => state.audit.filter((e) => e.kind === "flag" && e.key === flag.key), [state.audit, flag.key]);
  return (
    <Panel title="History">
      {entries.length === 0 ? (
        <p className="muted">No changes recorded yet.</p>
      ) : (
        <table>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id}>
                <td className="small muted" style={{ whiteSpace: "nowrap" }}>
                  {new Date(e.date).toLocaleString()}
                </td>
                <td>{e.actor?.name}</td>
                <td>
                  {e.action} {e.env && <Badge>{e.env}</Badge>}
                </td>
                <td className="small">{e.comment}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  );
}
