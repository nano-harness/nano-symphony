import { Hono } from "hono";
import { serveStatic } from "hono/bun";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { existsSync, readFileSync } from "fs";
import { resolve, join } from "path";
import { createRoutes } from "./routes/index.ts";
import { createMcpRouter } from "../mcp/server.ts";
import type { Tracker } from "../db/tracker.ts";
import type { Workflow } from "../workflow/types.ts";
import { FRONTEND_DIST } from "../paths.ts";
import {
  DEFAULT_SESSION_TTL_MS,
  SESSION_COOKIE,
  createSessionStore,
  isTokenValid,
  type HttpVariables,
} from "./session.ts";

export function createHttpServer(
  tracker: Tracker,
  getWorkflow: () => { workflow: Workflow; template: string } | undefined,
  triggerTick: () => void,
  options?: {
    reloadWorkflow?: () => { workflow: Workflow; template: string } | null;
    apiToken?: string;
    sessionTtlMs?: number;
    getConcurrencyStatus?: () => { limit: number; available: number; active: number };
  },
): Hono<{ Variables: HttpVariables }> {
  const apiToken = (options?.apiToken && options.apiToken.length > 0)
    ? options.apiToken
    : crypto.randomUUID();
  const sessions = createSessionStore(options?.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS);
  const app = new Hono<{ Variables: HttpVariables }>();
  app.route("/mcp", createMcpRouter(tracker, getWorkflow));

  app.post("/api/v1/auth/login", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid login request" }, 400);
    }
    const token = typeof body === "object" && body !== null && "token" in body
      ? (body as { token?: unknown }).token
      : undefined;
    if (typeof token !== "string" || !isTokenValid(token, apiToken)) {
      return c.json({ error: "Invalid API token" }, 401);
    }

    const { token: sessionToken, session } = sessions.create();
    setCookie(c, SESSION_COOKIE, sessionToken, {
      httpOnly: true,
      sameSite: "Strict",
      secure: new URL(c.req.url).protocol === "https:",
      path: "/",
      maxAge: Math.max(1, Math.floor((session.expiresAt - Date.now()) / 1000)),
      expires: new Date(session.expiresAt),
    });
    c.header("Cache-Control", "no-store");
    return c.json({ ok: true, expiresAt: session.expiresAt });
  });

  app.post("/api/v1/auth/logout", (c) => {
    sessions.revoke(getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, {
      httpOnly: true,
      sameSite: "Strict",
      secure: new URL(c.req.url).protocol === "https:",
      path: "/",
    });
    c.header("Cache-Control", "no-store");
    return c.json({ ok: true });
  });

  app.get("/api/v1/auth/session", (c) => {
    const session = sessions.get(getCookie(c, SESSION_COOKIE));
    c.header("Cache-Control", "no-store");
    return c.json({ authenticated: session !== null, expiresAt: session?.expiresAt ?? null });
  });

  app.use("/api/v1/*", async (c, next) => {
    if (c.req.path === "/api/v1/health" || c.req.path.startsWith("/api/v1/auth/")) return next();

    const authHeader = c.req.header("Authorization");
    const symphonyHeader = c.req.header("X-Symphony-Token");
    const provided = authHeader?.startsWith("Bearer ")
      ? authHeader.slice(7)
      : symphonyHeader ?? "";
    const tokenAuthenticated = isTokenValid(provided, apiToken);
    const sessionToken = getCookie(c, SESSION_COOKIE);
    const sessionAuthenticated = sessions.get(sessionToken) !== null;

    if (!tokenAuthenticated && !sessionAuthenticated) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    if (!tokenAuthenticated && sessionToken) c.set("sessionToken", sessionToken);
    return next();
  });

  app.route("/api/v1", createRoutes(tracker, getWorkflow, triggerTick, {
    ...options,
    isSessionActive: (sessionToken: string) => sessions.get(sessionToken) !== null,
  }));

  const staticRoot = FRONTEND_DIST;
  const indexPath = resolve(join(staticRoot, "index.html"));
  const distExists = existsSync(indexPath);

  if (distExists) {
    const indexHtml = readFileSync(indexPath, "utf-8");

    app.use("/assets/*", serveStatic({ root: staticRoot }));
    app.use("/favicon.svg", serveStatic({ root: staticRoot }));

    app.get("*", (c) => {
      if (c.req.path.includes("/.well-known/")) return c.notFound();
      return c.html(indexHtml);
    });
  } else {
    app.get("/", (c) =>
      c.html(
        `<!doctype html><meta charset="utf-8"><title>nano-symphony</title>
<style>body{font:14px/1.5 -apple-system,Segoe UI,sans-serif;max-width:680px;margin:8vh auto;padding:0 24px;color:#222}code{background:#f4f4f5;padding:2px 6px;border-radius:4px}</style>
<h1>Dashboard not built</h1>
<p>The backend is running, but <code>frontend/dist/index.html</code> was not found at <code>${indexPath}</code>.</p>
<p>Run <code>symphony build</code> (or <code>cd frontend && bun run build</code>) and restart, then reload this page.</p>
<p>API is reachable at <a href="/api/v1/issues">/api/v1/issues</a>.</p>`,
        503
      )
    );
  }

  return app;
}
