import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, UNAUTHORIZED_EVENT } from "../api";

class MockEventSource {
  static instances: MockEventSource[] = [];
  listeners = new Map<string, () => void>();

  constructor(public url: string, public options?: EventSourceInit) {
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, listener);
  }

  close(): void {}
}

describe("API session transport", () => {
  beforeEach(() => {
    MockEventSource.instances = [];
    vi.stubGlobal("EventSource", MockEventSource);
    vi.stubGlobal("fetch", vi.fn());
  });

  it("submits the token only to login and uses same-origin credentials", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, expiresAt: 123 }), { status: 200 }));
    await api.login("fake-token");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/v1/auth/login");
    expect(init?.credentials).toBe("same-origin");
    expect(init?.body).toBe(JSON.stringify({ token: "fake-token" }));
    expect(init?.headers).toEqual({ "Content-Type": "application/json" });
  });

  it("uses cookie-authenticated EventSource URLs without token parameters", () => {
    api.streamEvents();
    api.streamLogs("issue-1", 2);
    expect(MockEventSource.instances.map((source) => source.url)).toEqual([
      "/api/v1/events/stream",
      "/api/v1/logs/issue-1/2",
    ]);
    expect(MockEventSource.instances.every((source) => source.options?.withCredentials)).toBe(true);
  });

  it("announces expired sessions after a 401", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }));
    const listener = vi.fn();
    window.addEventListener(UNAUTHORIZED_EVENT, listener, { once: true });
    await expect(api.listIssues()).rejects.toThrow("Unauthorized");
    expect(listener).toHaveBeenCalledOnce();
  });
});
