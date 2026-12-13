import { Router, Route, A } from "@solidjs/router";
import { createSignal, onMount, onCleanup, Show, type ParentProps } from "solid-js";
import { Dashboard } from "./Dashboard";
import { IssueDetail } from "./IssueDetail";
import { WorkflowEditor } from "./WorkflowEditor";
import { Login } from "./Login";
import { api, UNAUTHORIZED_EVENT, type SymphonyRun } from "./api";

export function StatusBar(props: { onLogout?: () => void }) {
  const [runs, setRuns] = createSignal<SymphonyRun[]>([]);
  onMount(() => {
    const load = async () => { setRuns(await api.getRuns()); };
    load().catch(() => {});
    const i = setInterval(() => load().catch(() => {}), 5000);
    onCleanup(() => clearInterval(i));
  });
  const activeCount = () => runs().filter(r => r.last_state === "claimed").length;
  return (
    <div class="conductor-bar">
      <A href="/" class="brand" title="Back to dashboard">
        <span class="brand-name">nano·symphony</span>
        <span class="opus-label">OPUS 0.1 — LOCAL LOOP</span>
      </A>
      <div class="staff-lines">
        <div class="staff-line"></div>
        <div class="staff-line"></div>
        <div class="staff-line"></div>
        <div class="staff-line"></div>
        <div class="staff-line"></div>
      </div>
      <div class="tempo">
        <span class="tempo-dot" classList={{ active: activeCount() > 0 }}></span>
        <span class="tempo-text">{activeCount() > 0 ? `CONDUCTING ${String(activeCount()).padStart(2, "0")}` : "AT REST"}</span>
      </div>
      {props.onLogout && <button class="btn-ghost logout-button" type="button" onClick={props.onLogout}>Log out</button>}
    </div>
  );
}

export function App() {
  const [authState, setAuthState] = createSignal<"checking" | "authenticated" | "anonymous">("checking");
  const [notice, setNotice] = createSignal<string | null>(null);
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;

  const authenticated = (expiresAt: number) => {
    if (expiryTimer) clearTimeout(expiryTimer);
    setNotice(null);
    setAuthState("authenticated");
    expiryTimer = setTimeout(() => {
      setNotice("Your session expired. Sign in again.");
      setAuthState("anonymous");
    }, Math.max(0, expiresAt - Date.now()));
  };

  onMount(() => {
    const handleUnauthorized = () => {
      if (expiryTimer) clearTimeout(expiryTimer);
      setNotice("Your session expired. Sign in again.");
      setAuthState("anonymous");
    };
    window.addEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
    onCleanup(() => {
      window.removeEventListener(UNAUTHORIZED_EVENT, handleUnauthorized);
      if (expiryTimer) clearTimeout(expiryTimer);
    });

    api.getSession().then((session) => {
      if (session.authenticated && session.expiresAt !== null) authenticated(session.expiresAt);
      else setAuthState("anonymous");
    }).catch(() => setAuthState("anonymous"));
  });

  const logout = async () => {
    try { await api.logout(); } finally {
      if (expiryTimer) clearTimeout(expiryTimer);
      setNotice(null);
      setAuthState("anonymous");
    }
  };

  const Layout = (props: ParentProps) => (
    <>
      <Show when={authState() === "checking"}>
        <main class="login-page"><p class="login-copy">Checking session…</p></main>
      </Show>
      <Show when={authState() === "anonymous"}>
        <Login onLogin={authenticated} notice={notice()} />
      </Show>
      <Show when={authState() === "authenticated"}>
        <StatusBar onLogout={() => void logout()} />
        {props.children}
      </Show>
    </>
  );

  return (
    <Router root={Layout}>
      <Route path="/" component={Dashboard} />
      <Route path="/issues/:uuid" component={IssueDetail} />
      <Route path="/workflow" component={WorkflowEditor} />
    </Router>
  );
}
