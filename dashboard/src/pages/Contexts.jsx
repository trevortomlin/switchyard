import { useState } from "react";
import { api } from "../api.js";
import { EnvTabs, Panel, VariationName, timeAgo, useApp } from "../ui.jsx";

const EXAMPLE = {
  kind: "multi",
  user: { key: "bob", country: "CA", appVersion: "2.4.1", email: "bob@acme.test" },
  organization: { key: "acme", plan: "enterprise" },
};

const REASON = {
  OFF: "flag is off",
  FALLTHROUGH: "default rule",
  TARGET_MATCH: "individual target",
  RULE_MATCH: "matched a rule",
  PREREQUISITE_FAILED: "prerequisite not met",
  ERROR: "error",
};

export function Contexts() {
  const { state, insights, env, setEnv } = useApp();
  const [text, setText] = useState(JSON.stringify(EXAMPLE, null, 2));
  const [results, setResults] = useState(null);
  const [error, setError] = useState(null);

  const evaluate = async (contextText = text) => {
    setError(null);
    let context;
    try {
      context = JSON.parse(contextText);
    } catch {
      return setError("Not valid JSON.");
    }
    try {
      const { data } = await api("POST", "/admin/evaluate", { env, context });
      setResults(data);
    } catch (err) {
      setError(err.message);
      setResults(null);
    }
  };

  const load = (context) => {
    const json = JSON.stringify(context, null, 2);
    setText(json);
    evaluate(json);
  };

  const reason = (r) => {
    if (r.kind === "RULE_MATCH") return `rule ${r.ruleIndex + 1}`;
    if (r.kind === "PREREQUISITE_FAILED") return `needs ${r.prerequisiteKey}`;
    if (r.kind === "ERROR") return r.errorKind;
    return REASON[r.kind];
  };

  return (
    <>
      <div className="topbar">
        <div>
          <h1>Contexts</h1>
          <p className="subtitle">See what any context gets for every flag, and why.</p>
        </div>
        <EnvTabs environments={state.environments} value={env} onChange={setEnv} />
      </div>
      <div className="grid-2">
        <Panel title="Context" actions={<button type="button" className="primary small" onClick={() => evaluate()}>Evaluate</button>}>
          <textarea rows={12} value={text} onChange={(e) => setText(e.target.value)} aria-label="Context JSON" spellCheck={false} />
          {error && <p className="error-text">{error}</p>}
        </Panel>
        <Panel title="Recently seen">
          {(insights?.contexts ?? []).length === 0 && <p className="muted small">Contexts appear here when SDKs report them.</p>}
          <table>
            <tbody>
              {(insights?.contexts ?? []).slice(0, 12).map(({ context, lastSeen }) => (
                <tr key={JSON.stringify(context)} className="clickable" onClick={() => load(context)}>
                  <td className="mono small">{context.kind === "multi" ? Object.entries(context).filter(([k]) => k !== "kind").map(([k, v]) => `${k}:${v.key}`).join(" ") : context.key}</td>
                  <td className="small muted">{timeAgo(lastSeen)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      </div>
      {results && (
        <Panel title="Results">
          <table>
            <thead>
              <tr>
                <th>Flag</th>
                <th>Value</th>
                <th>Why</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(results).map(([key, r]) => (
                <tr key={key}>
                  <td>
                    <code>{key}</code>
                  </td>
                  <td>
                    <VariationName flag={state.flags[key]} index={r.variation} />
                  </td>
                  <td className="small">{reason(r.reason)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
    </>
  );
}
