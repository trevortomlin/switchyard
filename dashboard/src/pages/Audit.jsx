import { useMemo, useState } from "react";
import { href } from "../api.js";
import { Badge, Panel, useApp } from "../ui.jsx";

export function Audit() {
  const { state } = useApp();
  const [query, setQuery] = useState("");
  const entries = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return state.audit;
    return state.audit.filter((e) => [e.actor?.name, e.action, e.kind, e.key, e.env, e.comment].some((v) => v?.toLowerCase().includes(q)));
  }, [state.audit, query]);

  return (
    <>
      <div className="topbar">
        <div>
          <h1>Audit log</h1>
          <p className="subtitle">Every change, who made it and why. Webhooks receive the same entries.</p>
        </div>
        <input type="search" placeholder="Filter" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Filter audit log" />
      </div>
      <Panel>
        {entries.length === 0 ? (
          <div className="empty">No entries.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
                <th>Comment</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className="small muted" style={{ whiteSpace: "nowrap" }}>
                    {new Date(e.date).toLocaleString()}
                  </td>
                  <td>{e.actor?.name}</td>
                  <td>
                    {e.action} {e.kind}{" "}
                    {e.kind === "flag" ? (
                      <a href={href("flags", e.key)}>
                        <code>{e.key}</code>
                      </a>
                    ) : (
                      <code>{e.key}</code>
                    )}{" "}
                    {e.env && <Badge>{e.env}</Badge>}
                  </td>
                  <td className="small">{e.comment}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}
