import { useEffect, useState } from "react";
import { href, navigate } from "../api.js";
import { ClauseEditor, describeClause } from "../targeting.jsx";
import { EnvTabs, Field, Modal, Panel, useAction, useApp } from "../ui.jsx";

export function Segments({ segmentKey }) {
  const { state, env, setEnv } = useApp();
  const segments = state.segments[env] ?? {};
  if (segmentKey) {
    const segment = segments[segmentKey];
    return segment ? <SegmentDetail key={`${env}:${segmentKey}`} segment={segment} /> : <div className="empty">No segment {segmentKey} in this environment. <a href={href("segments")}>Back</a></div>;
  }
  return <SegmentList segments={Object.values(segments)} environments={state.environments} env={env} setEnv={setEnv} />;
}

function SegmentList({ segments, environments, env, setEnv }) {
  const { canWrite } = useApp();
  const [creating, setCreating] = useState(false);
  return (
    <>
      <div className="topbar">
        <div>
          <h1>Segments</h1>
          <p className="subtitle">Reusable groups of contexts. Flag rules can target a segment by name.</p>
        </div>
        <div className="row">
          <EnvTabs environments={environments} value={env} onChange={setEnv} />
          {canWrite && (
            <button type="button" className="primary" onClick={() => setCreating(true)}>
              New segment
            </button>
          )}
        </div>
      </div>
      <Panel>
        {segments.length === 0 ? (
          <div className="empty">No segments in this environment.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Segment</th>
                <th>Included</th>
                <th>Rules</th>
              </tr>
            </thead>
            <tbody>
              {segments.map((s) => (
                <tr key={s.key} className="clickable" onClick={() => navigate("segments", s.key)}>
                  <td>
                    <strong>{s.name}</strong> <code className="muted">{s.key}</code>
                    <div className="small muted">{s.description}</div>
                  </td>
                  <td>{s.included.length}</td>
                  <td className="small">{s.rules.map((r) => r.clauses.map(describeClause).join(" and ")).join(" · ") || <span className="muted">none</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      {creating && <CreateSegment onClose={() => setCreating(false)} />}
    </>
  );
}

function CreateSegment({ onClose }) {
  const { env } = useApp();
  const [run, busy] = useAction();
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const submit = async (e) => {
    e.preventDefault();
    const created = await run("POST", `/admin/segments/${env}`, { key, name }, "Segment created");
    if (created) {
      onClose();
      navigate("segments", created.key);
    }
  };
  return (
    <Modal title="New segment" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label="Key">
          <input value={key} onChange={(e) => setKey(e.target.value)} required autoFocus />
        </Field>
        <Field label="Name">
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="row">
          <span className="spacer" />
          <button type="submit" className="primary" disabled={busy}>
            Create
          </button>
        </div>
      </form>
    </Modal>
  );
}

const EDITABLE = (s) => ({ name: s.name, description: s.description, included: s.included, excluded: s.excluded, rules: structuredClone(s.rules) });

function SegmentDetail({ segment }) {
  const { state, env, canWrite } = useApp();
  const [run, busy] = useAction();
  const [draft, setDraft] = useState(() => EDITABLE(segment));
  const [baseVersion, setBaseVersion] = useState(segment.version);
  const dirty = JSON.stringify(draft) !== JSON.stringify(EDITABLE(segment));
  const others = Object.values(state.segments[env]).filter((s) => s.key !== segment.key);

  useEffect(() => {
    if (!dirty) {
      setDraft(EDITABLE(segment));
      setBaseVersion(segment.version);
    }
  }, [segment.version]);

  const set = (patch) => setDraft((d) => ({ ...d, ...patch }));
  const keys = (text) => text.split(",").map((s) => s.trim()).filter(Boolean);
  const save = async () => {
    const result = await run("PATCH", `/admin/segments/${env}/${segment.key}`, { patch: draft, baseVersion }, "Saved");
    if (result && !result.approval) setBaseVersion(result.version);
  };
  const remove = async () => {
    if (confirm(`Delete segment ${segment.key}?`) && (await run("DELETE", `/admin/segments/${env}/${segment.key}`, undefined, "Deleted"))) navigate("segments");
  };
  const updateRule = (i, rule) => set({ rules: draft.rules.map((r, j) => (j === i ? rule : r)) });

  return (
    <>
      <div className="topbar">
        <div>
          <div className="small">
            <a href={href("segments")}>Segments</a> /
          </div>
          <h1>{segment.name}</h1>
          <p className="subtitle">
            <code>{segment.key}</code> in {env} · version {segment.version}
          </p>
        </div>
        {canWrite && (
          <button type="button" className="danger" onClick={remove} disabled={busy}>
            Delete
          </button>
        )}
      </div>
      <Panel title="Details">
        <div className="grid-2">
          <Field label="Name">
            <input value={draft.name} disabled={!canWrite} onChange={(e) => set({ name: e.target.value })} />
          </Field>
          <Field label="Description">
            <input value={draft.description} disabled={!canWrite} onChange={(e) => set({ description: e.target.value })} />
          </Field>
        </div>
      </Panel>
      <Panel title="Members by key">
        <div className="stack">
          <Field label="Always included (user keys)">
            <input defaultValue={draft.included.join(", ")} key={`i${draft.included.join()}`} disabled={!canWrite} onBlur={(e) => set({ included: keys(e.target.value) })} />
          </Field>
          <Field label="Always excluded (user keys, beats rules)">
            <input defaultValue={draft.excluded.join(", ")} key={`e${draft.excluded.join()}`} disabled={!canWrite} onBlur={(e) => set({ excluded: keys(e.target.value) })} />
          </Field>
        </div>
      </Panel>
      <Panel title="Rules" actions={canWrite && <button type="button" className="small" onClick={() => set({ rules: [...draft.rules, { clauses: [{ contextKind: "user", attribute: "email", op: "endsWith", values: [] }] }] })}>Add rule</button>}>
        <p className="small muted">A context is in the segment if it matches any rule.</p>
        {draft.rules.map((rule, i) => (
          <div key={rule.id ?? i} className="rule">
            <div className="rule-head">
              <strong>Rule {i + 1}</strong>
              <span className="spacer" />
              <button type="button" className="small danger" disabled={!canWrite} onClick={() => set({ rules: draft.rules.filter((_, j) => j !== i) })}>
                Delete
              </button>
            </div>
            {rule.clauses.map((clause, c) => (
              <ClauseEditor
                key={c}
                clause={clause}
                segments={others}
                disabled={!canWrite}
                onChange={(next) => updateRule(i, { ...rule, clauses: rule.clauses.map((x, k) => (k === c ? next : x)) })}
                onRemove={() => updateRule(i, { ...rule, clauses: rule.clauses.filter((_, k) => k !== c) })}
              />
            ))}
            <div>
              <button type="button" className="small" disabled={!canWrite} onClick={() => updateRule(i, { ...rule, clauses: [...rule.clauses, { contextKind: "user", attribute: "", op: "in", values: [] }] })}>
                And…
              </button>
            </div>
          </div>
        ))}
      </Panel>
      {canWrite && (
        <div className="panel row" style={{ position: "sticky", bottom: 12 }}>
          <span className="spacer" />
          <button type="button" disabled={!dirty || busy} onClick={() => setDraft(EDITABLE(segment))}>
            Discard
          </button>
          <button type="button" className="primary" disabled={!dirty || busy} onClick={save}>
            Save segment
          </button>
        </div>
      )}
    </>
  );
}
