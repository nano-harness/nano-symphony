import { readFileSync } from "node:fs";

interface LinuxProcessIdentity {
  version: 1;
  platform: "linux";
  pid: number;
  startTimeTicks: string;
  command: string;
}

function readLinuxProcessIdentity(pid: number): LinuxProcessIdentity | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fieldsStart = stat.lastIndexOf(") ");
    if (fieldsStart < 0) return null;
    const fields = stat.slice(fieldsStart + 2).split(" ");
    const startTimeTicks = fields[19];
    if (!startTimeTicks || !/^\d+$/.test(startTimeTicks)) return null;
    const command = readFileSync(`/proc/${pid}/cmdline`).toString("base64");
    return { version: 1, platform: "linux", pid, startTimeTicks, command };
  } catch {
    return null;
  }
}

export function captureAgentProcessIdentity(pid: number): string | null {
  if (process.platform !== "linux") return null;
  const identity = readLinuxProcessIdentity(pid);
  return identity ? JSON.stringify(identity) : null;
}

function parseIdentity(value: string): LinuxProcessIdentity | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null) return null;
    if (!("version" in parsed) || parsed.version !== 1) return null;
    if (!("platform" in parsed) || parsed.platform !== "linux") return null;
    if (!("pid" in parsed) || typeof parsed.pid !== "number") return null;
    if (!("startTimeTicks" in parsed) || typeof parsed.startTimeTicks !== "string") return null;
    if (!("command" in parsed) || typeof parsed.command !== "string") return null;
    return {
      version: 1,
      platform: "linux",
      pid: parsed.pid,
      startTimeTicks: parsed.startTimeTicks,
      command: parsed.command,
    };
  } catch {
    return null;
  }
}

export function isAgentProcessIdentityCurrent(pid: number, serialized: string): boolean {
  if (process.platform !== "linux") return false;
  const expected = parseIdentity(serialized);
  const current = readLinuxProcessIdentity(pid);
  return expected !== null && current !== null
    && expected.pid === pid
    && current.pid === expected.pid
    && current.startTimeTicks === expected.startTimeTicks
    && current.command === expected.command;
}
