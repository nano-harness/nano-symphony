import { Database } from "bun:sqlite";
import sql from "./schema.sql" with { type: "text" };

export function runMigrations(db: Database): void {
  db.exec("PRAGMA journal_mode=WAL");
  db.exec("PRAGMA busy_timeout=5000");
  db.exec(sql);
  const runColumns = db.prepare("PRAGMA table_info(symphony_runs)").all() as Array<{ name: string }>;
  if (!runColumns.some((column) => column.name === "agent_process_identity")) {
    db.exec("ALTER TABLE symphony_runs ADD COLUMN agent_process_identity TEXT DEFAULT NULL");
  }
}
