const BASE = "/api/v1";
export interface Issue { id: number; uuid: string; identifier: string; title: string; description: string | null; priority: string; state: string; branch: string | null; url: string | null; workspace_path: string | null; agent_kind: "nano" | "claude-code" | null; agent_role: string | null; require_plan: boolean | null; plan_estimates_json: string | null; plan_actuals_json: string | null; plan_progress_json: string | null; cost_budget_usd: number | null; token_budget: number | null; cost_usd: number | null; token_total: number | null; created_at: string; updated_at: string; labels: string[]; blockers: Array<{ blocker_uuid: string; blocker_state: string }>; }
export interface SymphonyRun { issue_uuid: string; next_attempt: number; current_attempt: number | null; last_state: string; workspace_path: string; workspace_managed: boolean; next_due_ts: number | null; last_event: string | null; last_event_ts: number | null; last_error: string | null; token_input: number; token_output: number; token_total: number; }
export interface SymphonyEvent { id: string; issue_uuid: string; ts: number; kind: string; message: string; payload_json: string | null; }
export interface Comment { id: string; issue_uuid: string; ts: number; author: string; body: string; metadata: unknown | null; }
export interface Artifact { id: string; issue_uuid: string; attempt: number; source: "git_diff"; kind: string; label: string | null; path: string | null; content: string | null; metadata_json: string | null; content_size: number; mime_type: string; ts: number; }
export interface PlanRun { id: string; caller_issue_uuid: string | null; script: string; meta: string; args: string | null; state: string; dry_run_summary: string | null; approval_status: string | null; approval_reason: string | null; approved_at: number | null; approved_by: string | null; result: string | null; wall_time_ms: number; started_at: number | null; created_at: number; finished_at: number | null; }
export interface JournalEntry { type: "phase" | "issue_start" | "issue_done" | "issue_error" | "log" | "parallel_start" | "parallel_done" | "dag_start" | "dag_done" | "dag_error"; ts: number; payload: Record<string, unknown>; }
export interface PlanRunNode { run_id: string; node_key: string; issue_uuid: string | null; state: string; started_at: number | null; finished_at: number | null; result_json: string | null; error: string | null; }
export interface PlanRunIssueUsage { issue_uuid: string; identifier: string; state: string; attempts: number; input_tokens: number; output_tokens: number; cost_usd: number; }
export interface PlanRunUsage { id: string; issue_count: number; total: { attempts: number; input_tokens: number; output_tokens: number; cost_usd: number }; consistency: { terminal_issues: number; done_issues: number; first_attempt_successes: number; first_attempt_success_rate: number | null }; issues: PlanRunIssueUsage[]; }
export interface LlmCall { id: string; issue_uuid: string; attempt: number; provider: string | null; model: string | null; input_tokens: number; output_tokens: number; cost_usd: number | null; duration_ms: number | null; duration_api_ms: number | null; created_at: number; }
export interface PlanStep { id: string; title: string; description?: string; }
export interface PlanEstimates { files_touched?: number; complexity?: string; estimated_turns?: number; }
export interface PlanHistoryEntry { revision: number; ts: number; markdown: string; steps?: PlanStep[]; estimates?: PlanEstimates; }
export interface PlanDiff { from_revision: number; to_revision: number; markdown: { hunks: Array<{ oldStart: number; newStart: number; lines: Array<{ kind: "context" | "added" | "removed"; text: string }> }> }; steps: { added: PlanStep[]; removed: PlanStep[]; changed: Array<{ from: PlanStep; to: PlanStep; changedFields: string[] }> }; estimates: { added: Record<string, unknown>; removed: Record<string, unknown>; changed: Record<string, { from: unknown; to: unknown }> }; }
export interface PlanGraphNode { id: string; title: string; description?: string; layer: number; }
export interface PlanGraphEdge { from: string; to: string; }
export interface PlanGraph { nodes: PlanGraphNode[]; edges: PlanGraphEdge[]; layers: string[][]; ok: boolean; error?: string; }

export const UNAUTHORIZED_EVENT = "symphony:unauthorized";

export interface SessionStatus {
  authenticated: boolean;
  expiresAt: number | null;
}

function notifyUnauthorized(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { ...init, credentials: "same-origin" });
  if (!r.ok) {
    if (r.status === 401 && url !== `${BASE}/auth/login`) notifyUnauthorized();
    let msg = `${r.status} ${r.statusText}`;
    try {
      const body = await r.json();
      if (body.error && typeof body.error === "string") {
        msg = body.error;
      }
    } catch {}
    throw new Error(msg);
  }
  if (r.status === 204) {
    return undefined as T;
  }
  return r.json();
}

function jsonInit(method: string, body?: unknown): RequestInit {
  const init: RequestInit = { method, headers: { "Content-Type": "application/json" } };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  return init;
}

function openEventSource(url: string): EventSource {
  const source = new EventSource(url, { withCredentials: true });
  source.addEventListener("error", () => {
    void request<SessionStatus>(`${BASE}/auth/session`).then((session) => {
      if (!session.authenticated) notifyUnauthorized();
    }).catch(() => {});
  });
  return source;
}

export const api = {
  async getSession(): Promise<SessionStatus> { return request<SessionStatus>(`${BASE}/auth/session`); },
  async login(token: string): Promise<{ ok: boolean; expiresAt: number }> {
    return request<{ ok: boolean; expiresAt: number }>(`${BASE}/auth/login`, jsonInit("POST", { token }));
  },
  async logout(): Promise<void> { await request<void>(`${BASE}/auth/logout`, jsonInit("POST")); },
  async getHealth(): Promise<{ available_agents: string[]; [key: string]: unknown }> {
    return request(`${BASE}/health`);
  },
  async listIssues(state?: string): Promise<Issue[]> { const url = state ? `${BASE}/issues?state=${encodeURIComponent(state)}` : `${BASE}/issues`; return request<Issue[]>(url); },
  async getIssue(uuid: string): Promise<Issue> { return request<Issue>(`${BASE}/issues/${uuid}`); },
  async createIssue(data: Partial<Issue>): Promise<Issue> { return request<Issue>(`${BASE}/issues`, jsonInit("POST", data)); },
  async updateIssue(uuid: string, data: Partial<Issue>): Promise<Issue> { return request<Issue>(`${BASE}/issues/${uuid}`, jsonInit("PUT", data)); },
  async deleteIssue(uuid: string): Promise<void> { await request<void>(`${BASE}/issues/${uuid}`, { method: "DELETE" }); },
  async getRuns(): Promise<SymphonyRun[]> { return request<SymphonyRun[]>(`${BASE}/runs`); },
  async getRun(issueUuid: string): Promise<SymphonyRun> { return request<SymphonyRun>(`${BASE}/runs/${issueUuid}`); },
  async getEvents(since?: number): Promise<SymphonyEvent[]> { return request<SymphonyEvent[]>(since ? `${BASE}/events?since=${since}` : `${BASE}/events`); },
  async cancelRun(issueUuid: string): Promise<void> { await request<void>(`${BASE}/runs/${issueUuid}/cancel`, jsonInit("POST")); },
  async pauseRun(issueUuid: string): Promise<void> { await request<void>(`${BASE}/runs/${issueUuid}/pause`, jsonInit("POST")); },
  async resumeRun(issueUuid: string): Promise<void> { await request<void>(`${BASE}/runs/${issueUuid}/resume`, jsonInit("POST")); },
  async getWorkflow(): Promise<{ content: string }> { return request<{ content: string }>(`${BASE}/workflow`); },
  async saveWorkflow(content: string): Promise<void> { await request<void>(`${BASE}/workflow`, jsonInit("PUT", { content })); },
  streamEvents(): EventSource { return openEventSource(`${BASE}/events/stream`); },
  streamLogs(issueUuid: string, attempt: number): EventSource { return openEventSource(`${BASE}/logs/${issueUuid}/${attempt}`); },
  async getHandoff(issueUuid: string): Promise<unknown> { return request<unknown>(`${BASE}/issues/${issueUuid}/handoff`); },
  async approveHandoff(issueUuid: string, note?: string): Promise<void> { await request<void>(`${BASE}/issues/${issueUuid}/approve`, jsonInit("POST", { note })); },
  async requestChanges(issueUuid: string, note: string): Promise<void> { await request<void>(`${BASE}/issues/${issueUuid}/request-changes`, jsonInit("POST", { note })); },
  async getPlan(issueUuid: string): Promise<{ payload: { markdown?: string; revision?: number; estimates?: Record<string, unknown> } } | null> {
    try { return await request<{ payload: { markdown?: string; revision?: number; estimates?: Record<string, unknown> } }>(`${BASE}/issues/${issueUuid}/plan`); }
    catch { return null; }
  },
  async approvePlan(issueUuid: string, note?: string): Promise<{ ok: boolean; state: string }> { return request<{ ok: boolean; state: string }>(`${BASE}/issues/${issueUuid}/approve-plan`, jsonInit("POST", { note })); },
  async setPlanActuals(issueUuid: string, actuals: { actual_turns?: number; actual_files_touched?: number; actual_complexity?: "low" | "medium" | "high" }): Promise<{ ok: boolean }> { return request<{ ok: boolean }>(`${BASE}/issues/${issueUuid}/actuals`, jsonInit("POST", actuals)); },
  async revisePlan(issueUuid: string, note: string, feedback?: { category: "scope" | "approach" | "estimate" | "missing_tests" | "other"; severity: "minor" | "major" | "blocking"; must_fix?: string[] }): Promise<{ ok: boolean; state: string }> { return request<{ ok: boolean; state: string }>(`${BASE}/issues/${issueUuid}/revise-plan`, jsonInit("POST", { note, feedback })); },
  async getPlanHistory(issueUuid: string): Promise<{ history: PlanHistoryEntry[] }> { return request<{ history: PlanHistoryEntry[] }>(`${BASE}/issues/${issueUuid}/plan-history`); },
  async getPlanDiff(issueUuid: string, fromRevision: number, toRevision: number): Promise<PlanDiff> { return request<PlanDiff>(`${BASE}/issues/${issueUuid}/plan-diff?from=${fromRevision}&to=${toRevision}`); },
  async getPlanGraph(issueUuid: string): Promise<PlanGraph> { return request<PlanGraph>(`${BASE}/issues/${issueUuid}/plan-graph`); },
  async revealWorkspace(issueUuid: string): Promise<{ ok: boolean; path: string }> { return request<{ ok: boolean; path: string }>(`${BASE}/issues/${issueUuid}/reveal-workspace`, jsonInit("POST")); },
  fileURL(issueUuid: string, relativePath: string): string { return `${BASE}/workspaces/${issueUuid}/file?path=${encodeURIComponent(relativePath)}`; },
  async listComments(issueUuid: string): Promise<Comment[]> { return request<Comment[]>(`${BASE}/issues/${issueUuid}/comments`); },
  async addComment(issueUuid: string, body: string, author?: string): Promise<Comment> { return request<Comment>(`${BASE}/issues/${issueUuid}/comments`, jsonInit("POST", { body, author })); },
  async deleteComment(issueUuid: string, commentId: string): Promise<void> { await request<{ ok: boolean }>(`${BASE}/issues/${issueUuid}/comments/${commentId}`, { method: "DELETE" }); },
  async retrigger(issueUuid: string, opts?: { target_state?: string; note?: string }): Promise<void> { await request<{ ok: boolean }>(`${BASE}/issues/${issueUuid}/retrigger`, jsonInit("POST", opts ?? {})); },
  async addBlocker(issueUuid: string, blockerUuid: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`${BASE}/issues/${issueUuid}/blockers`, jsonInit("POST", { blocker_uuid: blockerUuid }));
  },
  async removeBlocker(issueUuid: string, blockerUuid: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`${BASE}/issues/${issueUuid}/blockers/${blockerUuid}`, { method: "DELETE" });
  },
  async listArtifacts(issueUuid: string, attempt?: number): Promise<Artifact[]> { const url = attempt !== undefined ? `${BASE}/issues/${issueUuid}/artifacts?attempt=${attempt}` : `${BASE}/issues/${issueUuid}/artifacts`; return request<Artifact[]>(url); },
  async getRelatedArtifacts(issueUuid: string): Promise<{ related_issue_uuids: string[]; artifacts: Artifact[] }> { return request<{ related_issue_uuids: string[]; artifacts: Artifact[] }>(`${BASE}/issues/${issueUuid}/related-artifacts`); },
  async listRecentArtifacts(limit?: number): Promise<Artifact[]> { const url = limit ? `${BASE}/artifacts?limit=${limit}` : `${BASE}/artifacts`; return request<Artifact[]>(url); },
  async getArtifact(id: string): Promise<Artifact> { return request<Artifact>(`${BASE}/artifacts/${id}`); },
  artifactRawURL(id: string): string { return `${BASE}/artifacts/${id}/raw`; },
  async listPlanRuns(callerIssueUuid?: string): Promise<PlanRun[]> {
    const url = callerIssueUuid ? `${BASE}/plan-runs?caller_issue_uuid=${encodeURIComponent(callerIssueUuid)}` : `${BASE}/plan-runs`;
    return request<PlanRun[]>(url);
  },
  async createPlanRun(data: { script: string; meta: { name: string; max_issues: number; max_budget_tokens?: number; phases?: string[] }; args?: unknown; caller_issue_uuid?: string; wall_time_ms?: number }): Promise<{ id: string; state: string }> {
    return request<{ id: string; state: string }>(`${BASE}/plan-runs`, jsonInit("POST", data));
  },
  async getPlanRun(id: string): Promise<PlanRun> { return request<PlanRun>(`${BASE}/plan-runs/${id}`); },
  async approvePlanRun(id: string): Promise<{ ok: boolean; state: string; approval_status: string }> {
    return request<{ ok: boolean; state: string; approval_status: string }>(`${BASE}/plan-runs/${id}/approve`, jsonInit("POST"));
  },
  async rejectPlanRun(id: string, reason?: string): Promise<{ ok: boolean; state: string }> {
    return request<{ ok: boolean; state: string }>(`${BASE}/plan-runs/${id}/reject`, jsonInit("POST", { reason }));
  },
  async getPlanRunResult(id: string): Promise<{ id: string; state: string; result: string | null }> {
    return request<{ id: string; state: string; result: string | null }>(`${BASE}/plan-runs/${id}/result`);
  },
  async getPlanRunJournal(id: string): Promise<{ id: string; entries: JournalEntry[] }> {
    return request<{ id: string; entries: JournalEntry[] }>(`${BASE}/plan-runs/${id}/journal`);
  },
  async getPlanRunNodes(id: string): Promise<{ id: string; nodes: PlanRunNode[] }> {
    return request<{ id: string; nodes: PlanRunNode[] }>(`${BASE}/plan-runs/${id}/nodes`);
  },
  async getPlanRunUsage(id: string): Promise<PlanRunUsage> {
    return request<PlanRunUsage>(`${BASE}/plan-runs/${id}/usage`);
  },
  async getLlmCalls(issueUuid: string): Promise<{ issue_uuid: string; calls: LlmCall[] }> {
    return request<{ issue_uuid: string; calls: LlmCall[] }>(`${BASE}/issues/${issueUuid}/llm-calls`);
  },
  async getLlmCallSummary(issueUuid: string): Promise<{ issue_uuid: string; input_tokens: number; output_tokens: number; cost_usd: number; duration_ms: number; call_count: number }> {
    return request<{ issue_uuid: string; input_tokens: number; output_tokens: number; cost_usd: number; duration_ms: number; call_count: number }>(`${BASE}/issues/${issueUuid}/llm-calls/summary`);
  },
  async getGlobalSpendSummary(): Promise<{ total_issues: number; total_cost_usd: number; total_input_tokens: number; total_output_tokens: number; total_tokens: number; total_llm_calls: number; state_counts: Record<string, number> }> {
    return request<{ total_issues: number; total_cost_usd: number; total_input_tokens: number; total_output_tokens: number; total_tokens: number; total_llm_calls: number; state_counts: Record<string, number> }>(`${BASE}/issues/summary`);
  },
  async exportMetrics(format: "json" | "csv"): Promise<Blob> {
    const r = await fetch(`${BASE}/metrics/export?format=${format}`, { credentials: "same-origin" });
    if (r.status === 401) notifyUnauthorized();
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    return r.blob();
  },
};
