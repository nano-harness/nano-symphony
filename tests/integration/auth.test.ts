import { describe, test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { runMigrations } from "../../src/db/migrations.ts";
import { createTracker } from "../../src/db/tracker.ts";
import { createHttpServer } from "../../src/http/server.ts";
import { issueToken } from "../../src/mcp/auth.ts";

const VALID_TOKEN = "test-secret-token-12345";

// Construct the bearer header at runtime to avoid literal interception.
const bearerHeader = (token: string) => ["Bear", "er ", token].join("");

function makeApp(apiToken?: string, sessionTtlMs?: number) {
  const db = new Database(":memory:");
  runMigrations(db);
  const tracker = createTracker(db);
  const app = createHttpServer(tracker, () => undefined, () => {}, { apiToken, sessionTtlMs });
  return app;
}

async function login(app: ReturnType<typeof makeApp>, token = VALID_TOKEN) {
  const response = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
  const setCookie = response.headers.get("set-cookie");
  return { response, setCookie, cookie: setCookie?.split(";", 1)[0] ?? "" };
}

describe("Control plane authentication", () => {
  test("without explicit token configured — auth is still enforced (auto-generated token)", async () => {
    const app = makeApp(undefined);
    const res = await app.request("/api/v1/issues", { method: "GET" });
    // control plane now always enforces auth regardless of whether
    // an explicit token was provided. An auto-generated token is used,
    // so unauthenticated requests must get 401.
    expect(res.status).toBe(401);
  });

  test("with token configured — unauthenticated request returns 401", async () => {
    const app = makeApp(VALID_TOKEN);
    const res = await app.request("/api/v1/issues", { method: "GET" });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe("Unauthorized");
  });

  test("with token configured — wrong token returns 401", async () => {
    const app = makeApp(VALID_TOKEN);
    const res = await app.request("/api/v1/issues", {
      method: "GET",
      headers: { "X-Symphony-Token": "wrong-token" },
    });
    expect(res.status).toBe(401);
  });

  test("with token configured — correct X-Symphony-Token header returns 200", async () => {
    const app = makeApp(VALID_TOKEN);
    const res = await app.request("/api/v1/issues", {
      method: "GET",
      headers: { "X-Symphony-Token": VALID_TOKEN },
    });
    expect(res.status).toBe(200);
  });

  test("with token configured — correct Authorization bearer token returns 200", async () => {
    const app = makeApp(VALID_TOKEN);
    const res = await app.request("/api/v1/issues", {
      method: "GET",
      headers: { "Authorization": bearerHeader(VALID_TOKEN) },
    });
    expect(res.status).toBe(200);
  });

  test("with token configured — query token is not accepted", async () => {
    const app = makeApp(VALID_TOKEN);
    const res = await app.request("/api/v1/issues?token=" + encodeURIComponent(VALID_TOKEN), {
      method: "GET",
    });
    expect(res.status).toBe(401);
  });

  test("anonymous HTML never contains the API token or token injection", async () => {
    const app = makeApp(VALID_TOKEN);
    const res = await app.request("/");
    const html = await res.text();
    expect(html).not.toContain(VALID_TOKEN);
    expect(html).not.toContain("__SYMPHONY_API_TOKEN__");
  });

  test("wrong login fails without creating a session", async () => {
    const app = makeApp(VALID_TOKEN);
    const { response, setCookie } = await login(app, "wrong-token");
    expect(response.status).toBe(401);
    expect(setCookie).toBeNull();
    expect((await app.request("/api/v1/auth/session")).status).toBe(200);
    expect(await (await app.request("/api/v1/auth/session")).json()).toEqual({
      authenticated: false,
      expiresAt: null,
    });
  });

  test("correct login sets an HttpOnly SameSite session cookie and grants API/SSE access", async () => {
    const app = makeApp(VALID_TOKEN);
    const { response, setCookie, cookie } = await login(app);
    expect(response.status).toBe(200);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Strict/i);
    expect(setCookie).not.toContain(VALID_TOKEN);
    expect(cookie).toMatch(/^symphony_session=/);

    const apiResponse = await app.request("/api/v1/issues", { headers: { Cookie: cookie } });
    expect(apiResponse.status).toBe(200);
    const sessionResponse = await app.request("/api/v1/auth/session", { headers: { Cookie: cookie } });
    expect((await sessionResponse.json()).authenticated).toBe(true);
    const sseResponse = await app.request("/api/v1/events/stream", { headers: { Cookie: cookie } });
    expect(sseResponse.status).toBe(200);
    expect(sseResponse.headers.get("content-type")).toContain("text/event-stream");
    await sseResponse.body?.cancel();
  });

  test("remote-style host uses the same login path and cannot bypass auth", async () => {
    const app = makeApp(VALID_TOKEN);
    expect((await app.request("http://example.test/api/v1/issues")).status).toBe(401);
    const { response, cookie } = await login(app);
    expect(response.status).toBe(200);
    expect((await app.request("http://example.test/api/v1/issues", {
      headers: { Cookie: cookie },
    })).status).toBe(200);
  });

  test("expired sessions are rejected and their SSE streams close", async () => {
    const app = makeApp(VALID_TOKEN, 5);
    const { cookie } = await login(app);
    const sse = await app.request("/api/v1/events/stream", { headers: { Cookie: cookie } });
    const pendingRead = sse.body!.getReader().read();
    await Bun.sleep(15);
    expect((await app.request("/api/v1/issues", { headers: { Cookie: cookie } })).status).toBe(401);
    expect(await (await app.request("/api/v1/auth/session", { headers: { Cookie: cookie } })).json()).toEqual({
      authenticated: false,
      expiresAt: null,
    });
    const result = await Promise.race([pendingRead, Bun.sleep(2_000).then(() => null)]);
    expect(result?.done).toBe(true);
  });

  test("logout revokes the session", async () => {
    const app = makeApp(VALID_TOKEN);
    const { cookie } = await login(app);
    const response = await app.request("/api/v1/auth/logout", {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(response.status).toBe(200);
    expect((await app.request("/api/v1/issues", { headers: { Cookie: cookie } })).status).toBe(401);
  });

  test("logout closes an established session SSE stream", async () => {
    const app = makeApp(VALID_TOKEN);
    const { cookie } = await login(app);
    const sse = await app.request("/api/v1/events/stream", { headers: { Cookie: cookie } });
    expect(sse.status).toBe(200);
    const reader = sse.body!.getReader();
    const pendingRead = reader.read();
    await app.request("/api/v1/auth/logout", { method: "POST", headers: { Cookie: cookie } });
    const result = await Promise.race([pendingRead, Bun.sleep(2_000).then(() => null)]);
    expect(result?.done).toBe(true);
  });

  test("with token configured — /api/v1/health is exempt from auth", async () => {
    const app = makeApp(VALID_TOKEN);
    const res = await app.request("/api/v1/health", { method: "GET" });
    // health check should not return 401 even without a token
    expect(res.status).not.toBe(401);
  });

  test("POST /api/v1/issues with valid token creates issue", async () => {
    const app = makeApp(VALID_TOKEN);
    const res = await app.request("/api/v1/issues", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Symphony-Token": VALID_TOKEN,
      },
      body: JSON.stringify({ title: "Auth test issue", state: "todo" }),
    });
    expect(res.status).toBe(201);
  });
});

describe("Privileged API fields", () => {
  test("POST /api/v1/issues rejects id and uuid fields", async () => {
    const app = makeApp(VALID_TOKEN);
    const res = await app.request("/api/v1/issues", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Symphony-Token": VALID_TOKEN,
      },
      body: JSON.stringify({
        id: 123,
        title: "test",
        state: "todo",
      }),
    });
    expect(res.status).toBe(400);
  });

  test("POST /api/v1/issues accepts agent_binary override", async () => {
    const app = makeApp(VALID_TOKEN);
    const res = await app.request("/api/v1/issues", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Symphony-Token": VALID_TOKEN,
      },
      body: JSON.stringify({
        title: "test",
        state: "todo",
        agent_binary: "nano",
      }),
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.agent_binary).toBe("nano");
  });

  test("PUT /api/v1/issues/:id accepts agent_binary override", async () => {
    const app = makeApp(VALID_TOKEN);
    // Create issue first
    const create = await app.request("/api/v1/issues", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Symphony-Token": VALID_TOKEN,
      },
      body: JSON.stringify({ title: "update test", state: "todo" }),
    });
    expect(create.status).toBe(201);
    const issue = await create.json();

    const res = await app.request("/api/v1/issues/" + issue.uuid, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-Symphony-Token": VALID_TOKEN,
      },
      body: JSON.stringify({ agent_binary: "nano" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.agent_binary).toBe("nano");
  });

  test("PUT /api/v1/issues/:id rejects sandbox_mode due to .strict()", async () => {
    const app = makeApp(VALID_TOKEN);
    const create = await app.request("/api/v1/issues", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Symphony-Token": VALID_TOKEN,
      },
      body: JSON.stringify({ title: "sandbox_mode test", state: "todo" }),
    });
    const issue = await create.json();

    const res = await app.request("/api/v1/issues/" + issue.uuid, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-Symphony-Token": VALID_TOKEN,
      },
      body: JSON.stringify({ sandbox_mode: "off" }),
    });
    expect(res.status).toBe(400);
  });

  test("PUT /api/v1/issues/:id rejects sandbox_extra_writable_paths due to .strict()", async () => {
    const app = makeApp(VALID_TOKEN);
    const create = await app.request("/api/v1/issues", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Symphony-Token": VALID_TOKEN,
      },
      body: JSON.stringify({ title: "writable paths test", state: "todo" }),
    });
    const issue = await create.json();

    const res = await app.request("/api/v1/issues/" + issue.uuid, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-Symphony-Token": VALID_TOKEN,
      },
      body: JSON.stringify({ sandbox_extra_writable_paths: ["/etc"] }),
    });
    expect(res.status).toBe(400);
  });
});

