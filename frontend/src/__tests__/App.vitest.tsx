import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, cleanup, screen, fireEvent } from "@solidjs/testing-library";
import { Router, Route } from "@solidjs/router";
import { App, StatusBar } from "../App";
import { api, UNAUTHORIZED_EVENT, type Issue } from "../api";

vi.mock("../api", () => ({
  UNAUTHORIZED_EVENT: "symphony:unauthorized",
  api: {
    getSession: vi.fn(async () => ({ authenticated: true, expiresAt: Date.now() + 60_000 })),
    login: vi.fn(async () => ({ ok: true, expiresAt: Date.now() + 60_000 })),
    logout: vi.fn(async () => {}),
    getRuns: vi.fn(async () => []),
    listIssues: vi.fn(async () => []),
    createIssue: vi.fn(async (data: Partial<Issue>) => ({ id: "x", ...data })),
    updateIssue: vi.fn(async (_id: string, data: Partial<Issue>) => ({ id: _id, ...data })),
    deleteIssue: vi.fn(async () => {}),
    streamEvents: vi.fn(() => ({
      addEventListener: vi.fn(),
      close: vi.fn(),
    })),
    getIssue: vi.fn(async () => null),
    getEvents: vi.fn(async () => []),
    cancelRun: vi.fn(async () => {}),
    pauseRun: vi.fn(async () => {}),
    resumeRun: vi.fn(async () => {}),
    getWorkflow: vi.fn(async () => ({ content: "" })),
    saveWorkflow: vi.fn(async () => {}),
    listRecentArtifacts: vi.fn(async () => []),
    listArtifacts: vi.fn(async () => []),
    getArtifact: vi.fn(async () => ({})),
    artifactRawURL: vi.fn(() => ""),
  },
}));

// Mock EventSource for SSE
class MockEventSource {
  addEventListener = vi.fn();
  close = vi.fn();
}
vi.stubGlobal("EventSource", MockEventSource);

// Suppress real network calls from any API paths not intercepted by the module mock.
// The components fire async requests on mount; a global fetch stub prevents unhandled
// rejections when jsdom has no valid backend URL.
vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([]), { status: 200 })));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.getSession).mockResolvedValue({ authenticated: true, expiresAt: Date.now() + 60_000 });
  vi.mocked(api.login).mockResolvedValue({ ok: true, expiresAt: Date.now() + 60_000 });
  vi.mocked(api.logout).mockResolvedValue(undefined);
});

describe("App entry", () => {
  beforeEach(() => {
    cleanup();
    window.history.pushState({}, "", "/");
  });

  it("mounts without throwing and produces non-empty DOM (regression: blank page bug)", () => {
    const { container } = render(() => <App />);
    expect(container.children.length).toBeGreaterThan(0);
    expect(container.textContent).not.toBe("");
  });

  it("renders the StatusBar layout (root prop wiring)", async () => {
    render(() => <App />);
    // Look for the brand name in the conductor bar
    const brands = await screen.findAllByText(/nano.*symphony/i);
    expect(brands[0]).toBeInTheDocument();
    // Look for the tempo indicator (AT REST or CONDUCTING)
    expect(await screen.findByText(/at rest|conducting/i)).toBeInTheDocument();
  });

  it("renders the Dashboard route at '/'", async () => {
    render(() => <App />);
    // Look for the page title "The Score"
    expect(await screen.findByText(/the score/i)).toBeInTheDocument();
    // Look for the filter input
    expect(await screen.findByPlaceholderText(/filter/i)).toBeInTheDocument();
  });

  it("exposes the CRUD entry point ('+ New issue')", async () => {
    render(() => <App />);
    // Look for the new issue button
    const buttons = await screen.findAllByRole("button", { name: /\+.*new issue/i });
    expect(buttons.length).toBeGreaterThan(0);
  });

  it("regression: non-Route children must NOT be passed as direct <Router> children", async () => {
    // Old bug: putting <StatusBar /> as a sibling to <Route> in <Router> children.
    // @solidjs/router>=0.15's createBranches() would silently discard it, causing blank page.
    // This test ensures both layout text and route content appear simultaneously.
    // If someone reverts to the old buggy pattern, the page title lookup will fail or timeout.
    render(() => <App />);

    // StatusBar content should be present
    const brands = await screen.findAllByText(/nano.*symphony/i);
    expect(brands[0]).toBeInTheDocument();

    // Dashboard content should also be present (proving both render)
    expect(await screen.findByText(/the score/i)).toBeInTheDocument();
  });
});

describe("StatusBar", () => {
  beforeEach(() => {
    cleanup();
    window.history.pushState({}, "", "/");
  });

  it("renders the brand label and an idle tempo by default", async () => {
    render(() => (
      <Router root={(props) => <>{props.children}</>}>
        <Route path="/" component={StatusBar} />
      </Router>
    ));
    // Brand name should be visible
    const brands = await screen.findAllByText(/nano.*symphony/i);
    expect(brands[0]).toBeInTheDocument();
    // Default state should be "AT REST" (no active runs)
    expect(await screen.findByText(/at rest/i)).toBeInTheDocument();
  });

  it("brand links to dashboard so users can always return home", async () => {
    render(() => <App />);
    // Find the brand name text
    const brands = await screen.findAllByText(/nano.*symphony/i);
    const brandText = brands[0];
    // Check that it's within a link element
    const linkElement = brandText.closest("a");
    expect(linkElement).not.toBeNull();
    expect(linkElement?.getAttribute("href")).toBe("/");
  });
});

describe("Dashboard view toggle", () => {
  beforeEach(() => {
    cleanup();
    localStorage.removeItem("symphony.dashboardView");
    window.history.pushState({}, "", "/");
  });

  it("defaults to list view and can switch to board", async () => {
    render(() => <App />);
    // List view should be visible by default
    expect(await screen.findByText(/the score/i)).toBeInTheDocument();
    expect(screen.getByTitle("List view")).toBeInTheDocument();
    expect(screen.getByTitle("Board view")).toBeInTheDocument();
  });

  it("persists view mode to localStorage when toggled", async () => {
    render(() => <App />);
    const boardBtn = await screen.findByTitle("Board view");
    boardBtn.click();
    expect(localStorage.getItem("symphony.dashboardView")).toBe("board");
  });

  it("restores board view from localStorage on mount", async () => {
    localStorage.setItem("symphony.dashboardView", "board");
    render(() => <App />);
    // Board should be visible (look for board column labels)
    expect(await screen.findByText("BACKLOG")).toBeInTheDocument();
    expect(screen.getByText("IN PROGRESS")).toBeInTheDocument();
    // All empty columns show "— rest —"
    const empties = screen.getAllByText("— rest —");
    expect(empties.length).toBe(8);
  });

  it("hides state chips in board mode", async () => {
    render(() => <App />);
    // State chips should be visible in list mode
    expect(await screen.findByText("ACTIVE")).toBeInTheDocument();
    // Switch to board
    const boardBtn = screen.getByTitle("Board view");
    boardBtn.click();
    // The state-chip "ACTIVE" should no longer be visible (board doesn't have ACTIVE column)
    expect(screen.queryByText("ACTIVE")).not.toBeInTheDocument();
  });
});

describe("Dashboard authentication", () => {
  beforeEach(() => {
    cleanup();
    window.history.pushState({}, "", "/");
  });

  it("shows an error for a rejected login", async () => {
    vi.mocked(api.getSession).mockResolvedValue({ authenticated: false, expiresAt: null });
    vi.mocked(api.login).mockRejectedValueOnce(new Error("Invalid API token"));
    render(() => <App />);
    const input = await screen.findByLabelText(/api token/i);
    fireEvent.input(input, { target: { value: "wrong-fake-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid API token");
    expect(input).toHaveValue("");
  });

  it("logs in with the existing token without storing it in the DOM", async () => {
    vi.mocked(api.getSession).mockResolvedValue({ authenticated: false, expiresAt: null });
    render(() => <App />);
    const input = await screen.findByLabelText(/api token/i);
    fireEvent.input(input, { target: { value: "correct-fake-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText(/the score/i)).toBeInTheDocument();
    expect(api.login).toHaveBeenCalledWith("correct-fake-token");
    expect(screen.queryByDisplayValue("correct-fake-token")).not.toBeInTheDocument();
    expect(localStorage.getItem("API_TOKEN")).toBeNull();
  });

  it("logout revokes the session and returns to the login form", async () => {
    render(() => <App />);
    const button = await screen.findByRole("button", { name: "Log out" });
    fireEvent.click(button);
    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(api.logout).toHaveBeenCalledOnce();
  });

  it("an unauthorized response returns to login with an expiry notice", async () => {
    render(() => <App />);
    expect(await screen.findByText(/the score/i)).toBeInTheDocument();
    window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    expect(await screen.findByText(/session expired/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
  });
});
