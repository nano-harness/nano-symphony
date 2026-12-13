import type { Database } from "bun:sqlite";
import { isAgentProcessIdentityCurrent } from "../spawner/process-identity.ts";

interface RecoveryLogger {
  warn: (obj: unknown, message: string) => void;
}

interface RecoveryDependencies {
  matchesIdentity?: (pid: number, identity: string) => boolean;
  killProcess?: (pid: number) => void;
}

export function recoverOrphanedAgentProcesses(
  db: Database,
  logger: RecoveryLogger,
  dependencies: RecoveryDependencies = {},
): { killed: number; requiresOperator: number } {
  const matchesIdentity = dependencies.matchesIdentity ?? isAgentProcessIdentityCurrent;
  const killProcess = dependencies.killProcess ?? ((pid: number) => process.kill(pid, "SIGKILL"));
  const rows = db.prepare(
    `SELECT issue_uuid, agent_pid, agent_process_identity
     FROM symphony_runs WHERE agent_pid IS NOT NULL`
  ).all() as Array<{ issue_uuid: string; agent_pid: number; agent_process_identity: string | null }>;
  const markOperatorReview = db.prepare(
    `UPDATE symphony_runs
     SET last_state = 'recovery_required', last_error = ?
     WHERE issue_uuid = ?`
  );
  const clearProcess = db.prepare(
    `UPDATE symphony_runs
     SET agent_pid = NULL, agent_process_identity = NULL
     WHERE issue_uuid = ?`
  );
  let killed = 0;
  let requiresOperator = 0;

  for (const { issue_uuid: issueUuid, agent_pid: pid, agent_process_identity: identity } of rows) {
    const requireOperator = (reason: string) => {
      const message = `recovery_requires_operator: ${reason}; pid=${pid} was not killed`;
      markOperatorReview.run(message, issueUuid);
      requiresOperator++;
      logger.warn({ issueUuid, pid, reason }, "Agent process recovery requires operator intervention");
    };

    if (!identity) {
      requireOperator("missing or unsupported process identity");
      continue;
    }
    if (!matchesIdentity(pid, identity)) {
      requireOperator("process identity is missing, mismatched, or cannot be verified");
      continue;
    }

    try {
      killProcess(pid);
      clearProcess.run(issueUuid);
      killed++;
      logger.warn({ issueUuid, pid }, "Killed identity-verified orphaned agent process");
    } catch {
      requireOperator("failed to kill the identity-verified process");
    }
  }

  return { killed, requiresOperator };
}
