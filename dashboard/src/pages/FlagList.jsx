import { useMemo, useState } from "react";
import { navigate } from "../api.js";
import { Badge, EnvTabs, Field, Modal, Panel, STATUS_KIND, Sparkline, Toggle, timeAgo, useAction, useApp } from "../ui.jsx";

export function FlagList() {
  const { state, insights, env, setEnv, canWrite } = useApp();
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const [run] = useAction();

  const flags = useMemo(() => {
    const q = query.trim().toLowerCase();
    return Object.values(state.flags)
      .filter((f) => f.archived === showArchived)
      .filter((f) => !q || f.key.includes(q) || f.name.toLowerCase().includes(q) || f.tags.some((t) => t.includes(q)))
      .sort((a, b) => b.createdAt - a.createdAt || a.key.localeCompare(b.key));
  }, [state.flags, query, showArchived]);

  const toggle = (flag, on) => {
    const config = flag.environments[env];
    run("PATCH", `/admin/flags/${flag.key}/environments/${env}`, { patch: { on }, baseVersion: config.version, comment: `Turned ${on ? "on" : "off"} from the flag list` });
  };

  return (
    <>
      <div className="topbar">
        <div>
          <h1>Flags</h1>
          <p className="subtitle">Turn features on and off, target who sees what, and roll out gradually.</p>
        </div>
        {canWrite && (
          <button type="button" className="primary" onClick={() => setCreating(true)}>
            New flag
          </button>
        )}
      </div>
      <div className="row" style={{ marginBottom: 12 }}>
        <EnvTabs environments={state.environments} value={env} onChange={setEnv} />
        <span className="spacer" />
        <input type="search" placeholder="Search key, name or tag" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search flags" />
        <label className="check small">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          Archived
        </label>
      </div>
      <Panel>
        {flags.length === 0 ? (
          <div className="empty">No flags match.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th style={{ width: 60 }}>On</th>
                <th>Flag</th>
                <th>Status</th>
                <th>Last 30 min</th>
                <th>Evaluated</th>
              </tr>
            </thead>
            <tbody>
              {flags.map((flag) => {
                const config = flag.environments[env];
                const stats = insights?.flags[flag.key];
                return (
                  <tr key={flag.key} className="clickable" onClick={() => navigate("flags", flag.key)}>
                    <td onClick={(e) => e.stopPropagation()}>
                      <Toggle on={config.on} label={`Turn ${flag.key} ${config.on ? "off" : "on"}`} disabled={!canWrite || flag.archived} onChange={(on) => toggle(flag, on)} />
                    </td>
                    <td>
                      <div>
                        <strong>{flag.name}</strong> <code className="muted">{flag.key}</code>
                      </div>
                      <div className="small muted">
                        {flag.tags.map((t) => (
                          <span key={t} className="tag">
                            {t}
                          </span>
                        ))}
                        {flag.clientSide ? "client and server" : "server only"}
                        {flag.temporary ? "" : " · permanent"}
                      </div>
                    </td>
                    <td>{stats && <Badge kind={STATUS_KIND[stats.status]}>{stats.status}</Badge>}</td>
                    <td>{stats?.timeline.some((n) => n > 0) && <Sparkline values={stats.timeline} />}</td>
                    <td className="small muted">{timeAgo(stats?.lastEvaluated)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Panel>
      {creating && <CreateFlag onClose={() => setCreating(false)} />}
    </>
  );
}

const TEMPLATES = {
  boolean: { label: "Boolean", variations: "[false, true]" },
  string: { label: "String", variations: '["control", "treatment"]' },
  number: { label: "Number", variations: "[100, 500, 1000]" },
  json: { label: "JSON", variations: '[{"limit": 10}, {"limit": 50}]' },
};

function CreateFlag({ onClose }) {
  const [run, busy] = useAction();
  const [form, setForm] = useState({ key: "", name: "", description: "", type: "boolean", variations: TEMPLATES.boolean.variations, clientSide: true, temporary: true, tags: "" });
  const [error, setError] = useState(null);
  const set = (field) => (e) => setForm({ ...form, [field]: e.target.type === "checkbox" ? e.target.checked : e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    let variations;
    try {
      variations = JSON.parse(form.variations);
    } catch {
      return setError("Variations must be a JSON list.");
    }
    const tags = form.tags.split(",").map((t) => t.trim()).filter(Boolean);
    const created = await run("POST", "/admin/flags", { key: form.key, name: form.name, description: form.description, variations, clientSide: form.clientSide, temporary: form.temporary, tags }, "Flag created");
    if (created) {
      onClose();
      navigate("flags", created.key);
    }
  };

  return (
    <Modal title="New flag" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="grid-2">
          <Field label="Key (used in code)">
            <input value={form.key} onChange={set("key")} pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,63}" required autoFocus placeholder="dark-mode" />
          </Field>
          <Field label="Name">
            <input value={form.name} onChange={set("name")} placeholder="Dark mode" />
          </Field>
        </div>
        <Field label="Description">
          <input value={form.description} onChange={set("description")} />
        </Field>
        <Field label="Type">
          <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value, variations: TEMPLATES[e.target.value].variations })}>
            {Object.entries(TEMPLATES).map(([key, t]) => (
              <option key={key} value={key}>
                {t.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Variations (JSON list)">
          <textarea rows={2} value={form.variations} onChange={set("variations")} />
        </Field>
        <Field label="Tags (comma separated)">
          <input value={form.tags} onChange={set("tags")} />
        </Field>
        <label className="check">
          <input type="checkbox" checked={form.clientSide} onChange={set("clientSide")} /> Available to browser SDKs
        </label>
        <label className="check">
          <input type="checkbox" checked={form.temporary} onChange={set("temporary")} /> Temporary (remove from code after launch)
        </label>
        {error && <p className="error-text">{error}</p>}
        <div className="row">
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy}>
            Create flag
          </button>
        </div>
      </form>
    </Modal>
  );
}
