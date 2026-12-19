import { useCallback, useEffect, useMemo, useState } from "react";
import { api, href, useAdminStream, useRoute } from "./api.js";
import { Approvals } from "./pages/Approvals.jsx";
import { Audit } from "./pages/Audit.jsx";
import { Contexts } from "./pages/Contexts.jsx";
import { Experiments } from "./pages/Experiments.jsx";
import { FlagDetail } from "./pages/FlagDetail.jsx";
import { FlagList } from "./pages/FlagList.jsx";
import { Login } from "./pages/Login.jsx";
import { Segments } from "./pages/Segments.jsx";
import { Settings } from "./pages/Settings.jsx";
import { AppContext, Toasts } from "./ui.jsx";

const NAV = [
  ["flags", "Flags"],
  ["segments", "Segments"],
  ["experiments", "Experiments"],
  ["approvals", "Approvals"],
  ["contexts", "Contexts"],
  ["audit", "Audit log"],
  ["settings", "Settings"],
];

export function App() {
  const [me, setMe] = useState(undefined);
  const [toasts, setToasts] = useState([]);

  useEffect(() => {
    api("GET", "/auth/me").then(
      ({ data }) => setMe(data.member),
      () => setMe(null),
    );
  }, []);

  const toast = useCallback((text, kind = "") => {
    const id = Math.random();
    setToasts((list) => [...list, { id, text, kind }]);
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), kind === "error" ? 6000 : 3500);
  }, []);

  if (me === undefined) return null;
  return (
    <>
      {me ? <Shell onLogout={() => setMe(null)} toast={toast} /> : <Login onLogin={setMe} />}
      <Toasts toasts={toasts} />
    </>
  );
}

function Shell({ onLogout, toast }) {
  const { state, insights, connected } = useAdminStream(true);
  const route = useRoute();
  const [env, setEnv] = useState(() => localStorage.getItem("switchyard:env") ?? "test");

  useEffect(() => localStorage.setItem("switchyard:env", env), [env]);

  const context = useMemo(() => {
    if (!state?.me) return null;
    const rank = { reader: 0, writer: 1, admin: 2 }[state.me.role];
    return {
      state,
      insights: insights?.[env],
      env,
      setEnv,
      toast,
      canWrite: rank >= 1,
      isAdmin: rank >= 2,
    };
  }, [state, insights, env, toast]);

  if (!context) return <div className="empty">Loading…</div>;

  const [page = "flags", ...rest] = route;
  const pending = state.approvals.filter((a) => a.status === "pending").length;

  const logout = async () => {
    await api("POST", "/auth/logout", {});
    onLogout();
  };

  return (
    <AppContext.Provider value={context}>
      <div className="layout">
        <nav className="sidebar" aria-label="Main">
          <div className="brand">
            <span className="brand-mark" />
            Switchyard
          </div>
          {NAV.map(([key, label]) => (
            <a key={key} href={href(key)} className={`nav-link ${page === key ? "active" : ""}`}>
              {label}
              {key === "approvals" && pending > 0 && <span className="badge warn">{pending}</span>}
            </a>
          ))}
          <div className="sidebar-foot">
            <span>
              {state.me.name} <span className="badge">{state.me.role}</span>
            </span>
            <span>{connected ? "Live" : "Reconnecting…"}</span>
            <button type="button" className="link" onClick={logout} style={{ justifySelf: "start" }}>
              Log out
            </button>
          </div>
        </nav>
        <main className="main">
          <Page page={page} rest={rest} />
        </main>
      </div>
    </AppContext.Provider>
  );
}

function Page({ page, rest }) {
  switch (page) {
    case "flags":
      return rest[0] ? <FlagDetail flagKey={rest[0]} tab={rest[1]} /> : <FlagList />;
    case "segments":
      return <Segments segmentKey={rest[0]} />;
    case "experiments":
      return <Experiments />;
    case "approvals":
      return <Approvals />;
    case "contexts":
      return <Contexts />;
    case "audit":
      return <Audit />;
    case "settings":
      return <Settings />;
    default:
      return <div className="empty">Page not found.</div>;
  }
}
