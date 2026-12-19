import { Badge, Panel, timeAgo, useAction, useApp } from "../ui.jsx";

const STATUS_KIND = { pending: "warn", applied: "good", declined: "", failed: "bad" };

export function Approvals() {
  const { state, canWrite } = useApp();
  const [run, busy] = useAction();
  const pending = state.approvals.filter((a) => a.status === "pending");
  const done = state.approvals.filter((a) => a.status !== "pending");

  const review = (approval, decision) => {
    const comment = decision === "decline" ? (prompt("Why decline? (optional)") ?? "") : "";
    run("POST", `/admin/approvals/${approval.id}/${decision}`, { comment }, decision === "approve" ? "Approved and applied" : "Declined");
  };

  return (
    <>
      <div className="topbar">
        <div>
          <h1>Approvals</h1>
          <p className="subtitle">Environments that require approval hold changes here until another member reviews them.</p>
        </div>
      </div>
      <Panel title={`Waiting for review (${pending.length})`}>
        {pending.length === 0 && <p className="muted">Nothing to review.</p>}
        {pending.map((a) => (
          <div key={a.id} className="rule">
            <div className="rule-head">
              <Badge>{a.env}</Badge>
              <strong>{a.summary}</strong>
              <span className="spacer" />
              {canWrite && a.requestedBy.id !== state.me.id && (
                <>
                  <button type="button" className="small" disabled={busy} onClick={() => review(a, "decline")}>
                    Decline
                  </button>
                  <button type="button" className="small primary" disabled={busy} onClick={() => review(a, "approve")}>
                    Approve and apply
                  </button>
                </>
              )}
              {a.requestedBy.id === state.me.id && <span className="small muted">your request</span>}
            </div>
            <span className="small muted">
              {a.requestedBy.name} · {timeAgo(a.createdAt)} {a.comment && `· “${a.comment}”`}
            </span>
            <details>
              <summary className="small">Requested change</summary>
              <pre>{JSON.stringify(a.action, null, 2)}</pre>
            </details>
          </div>
        ))}
      </Panel>
      <Panel title="Reviewed">
        {done.length === 0 && <p className="muted">None yet.</p>}
        <table>
          <tbody>
            {done.map((a) => (
              <tr key={a.id}>
                <td>
                  <Badge kind={STATUS_KIND[a.status]}>{a.status}</Badge>
                </td>
                <td>{a.summary}</td>
                <td className="small muted">
                  by {a.requestedBy.name}, reviewed by {a.reviewedBy?.name} {timeAgo(a.reviewedAt)}
                </td>
                <td className="small">{a.error ?? a.reviewComment}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </>
  );
}
