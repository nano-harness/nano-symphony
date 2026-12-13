import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { runMigrations } from "../../src/db/migrations.ts";
import { createTracker } from "../../src/db/tracker.ts";
import { recoverOrphanedAgentProcesses } from "../../src/orchestrator/process-recovery.ts";
import { captureAgentProcessIdentity, isAgentProcessIdentityCurrent } from "../../src/spawner/process-identity.ts";

const logger = { warn: () => {} };

function makeDb() {
  const db = new Database(":memory:");
  runMigrations(db);
  return db;
}

function addRun(db: Database, issueUuid: string) {
  const tracker = createTracker(db);
  tracker.insertIssue({ uuid: issueUuid, title: issueUuid, state: "in_progress" });
  tracker.claimIssue(issueUuid, 0);
  return tracker;
}

describe("conservative orphan process recovery", () => {
  test("legacy and mismatched identities never kill an unrelated live process", async () => {
    const child = Bun.spawn(["sleep", "30"], { stdout: "ignore", stderr: "ignore" });
    const db = makeDb();
    addRun(db, "legacy-run");
    addRun(db, "mismatched-run");
    db.prepare("UPDATE symphony_runs SET agent_pid = ? WHERE issue_uuid = 'legacy-run'").run(child.pid);
    db.prepare(
      `UPDATE symphony_runs SET agent_pid = ?, agent_process_identity = ?
       WHERE issue_uuid = 'mismatched-run'`
    ).run(child.pid, JSON.stringify({
      version: 1,
      platform: "linux",
      pid: child.pid,
      startTimeTicks: "1",
      command: "bWlzbWF0Y2g=",
    }));
    const killCalls: number[] = [];

    try {
      const result = recoverOrphanedAgentProcesses(db, logger, {
        killProcess: (pid) => killCalls.push(pid),
      });
      expect(result).toEqual({ killed: 0, requiresOperator: 2 });
      expect(killCalls).toEqual([]);
      expect(() => process.kill(child.pid, 0)).not.toThrow();
      const rows = db.prepare(
        `SELECT last_state, last_error, agent_pid FROM symphony_runs ORDER BY issue_uuid`
      ).all() as Array<{ last_state: string; last_error: string; agent_pid: number }>;
      expect(rows).toHaveLength(2);
      expect(rows.every((row) => row.last_state === "recovery_required")).toBe(true);
      expect(rows.every((row) => row.last_error.startsWith("recovery_requires_operator:"))).toBe(true);
      expect(rows.every((row) => row.agent_pid === child.pid)).toBe(true);
    } finally {
      process.kill(child.pid, "SIGKILL");
      await child.exited;
      db.close();
    }
  });

  test("only a fully matched identity reaches the kill callback and is cleared", () => {
    const db = makeDb();
    addRun(db, "verified-run");
    const identity = JSON.stringify({ version: 1, platform: "linux", pid: 424242 });
    db.prepare(
      "UPDATE symphony_runs SET agent_pid = 424242, agent_process_identity = ? WHERE issue_uuid = 'verified-run'"
    ).run(identity);
    const killCalls: number[] = [];

    const result = recoverOrphanedAgentProcesses(db, logger, {
      matchesIdentity: (pid, stored) => pid === 424242 && stored === identity,
      killProcess: (pid) => killCalls.push(pid),
    });

    expect(result).toEqual({ killed: 1, requiresOperator: 0 });
    expect(killCalls).toEqual([424242]);
    const row = db.prepare(
      "SELECT agent_pid, agent_process_identity FROM symphony_runs WHERE issue_uuid = 'verified-run'"
    ).get() as { agent_pid: number | null; agent_process_identity: string | null };
    expect(row).toEqual({ agent_pid: null, agent_process_identity: null });
    db.close();
  });

  test("new PID records persist identity and clearing resets both fields", () => {
    const db = makeDb();
    const tracker = addRun(db, "new-run");
    tracker.updateAgentPid("new-run", 12345, "verified-identity");
    expect(tracker.getRun("new-run")?.agent_process_identity).toBe("verified-identity");
    tracker.updateAgentPid("new-run", null);
    const run = tracker.getRun("new-run");
    expect(run?.agent_pid).toBeNull();
    expect(run?.agent_process_identity).toBeNull();
    db.close();
  });

  test("captured identity matches only the same live Linux process", async () => {
    const child = Bun.spawn(["sleep", "30"], { stdout: "ignore", stderr: "ignore" });
    try {
      const identity = captureAgentProcessIdentity(child.pid);
      if (process.platform !== "linux") {
        expect(identity).toBeNull();
        expect(isAgentProcessIdentityCurrent(child.pid, "{}")).toBe(false);
        return;
      }
      if (identity === null) throw new Error("failed to capture a live Linux process identity");
      expect(isAgentProcessIdentityCurrent(child.pid, identity)).toBe(true);
      expect(isAgentProcessIdentityCurrent(child.pid + 1, identity)).toBe(false);
      const changedCommand = identity.replace(/"command":"[^"]*"/, '"command":"AA=="');
      expect(isAgentProcessIdentityCurrent(child.pid, changedCommand)).toBe(false);
      expect(() => process.kill(child.pid, 0)).not.toThrow();
    } finally {
      process.kill(child.pid, "SIGKILL");
      await child.exited;
    }
  });

  test("migration adds process identity to an existing database idempotently", () => {
    const db = makeDb();
    db.exec("ALTER TABLE symphony_runs DROP COLUMN agent_process_identity");
    runMigrations(db);
    runMigrations(db);
    const columns = db.prepare("PRAGMA table_info(symphony_runs)").all() as Array<{ name: string }>;
    expect(columns.filter((column) => column.name === "agent_process_identity")).toHaveLength(1);
    db.close();
  });
});
