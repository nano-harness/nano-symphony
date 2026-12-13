import { createSignal } from "solid-js";
import { api } from "./api";

export function Login(props: { onLogin: (expiresAt: number) => void; notice?: string | null }) {
  const [token, setToken] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [submitting, setSubmitting] = createSignal(false);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!token() || submitting()) return;
    setSubmitting(true);
    setError(null);
    try {
      const session = await api.login(token());
      setToken("");
      props.onLogin(session.expiresAt);
    } catch (err) {
      setToken("");
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main class="login-page">
      <form class="login-card" onSubmit={submit}>
        <div class="eyebrow">NANO·SYMPHONY — CONTROL PLANE</div>
        <h1 class="login-title">Sign in</h1>
        <p class="login-copy">Enter the existing API token to create a time-limited dashboard session.</p>
        {props.notice && <p class="login-notice" role="status">{props.notice}</p>}
        <label class="form-label" for="api-token">API token</label>
        <input
          id="api-token"
          class="form-input"
          type="password"
          autocomplete="current-password"
          value={token()}
          onInput={(event) => setToken(event.currentTarget.value)}
          disabled={submitting()}
          autofocus
        />
        {error() && <p class="form-error" role="alert">{error()}</p>}
        <button class="btn login-submit" type="submit" disabled={!token() || submitting()}>
          {submitting() ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
