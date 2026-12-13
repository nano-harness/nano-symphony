import { randomBytes, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "symphony_session";
export const DEFAULT_SESSION_TTL_MS = 8 * 60 * 60 * 1000;

export interface SessionInfo {
  expiresAt: number;
}

export interface HttpVariables {
  sessionToken?: string;
}

export function isTokenValid(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function createSessionStore(ttlMs = DEFAULT_SESSION_TTL_MS) {
  const sessions = new Map<string, SessionInfo>();

  function get(token: string | undefined, now = Date.now()): SessionInfo | null {
    if (!token) return null;
    const session = sessions.get(token);
    if (!session) return null;
    if (session.expiresAt <= now) {
      sessions.delete(token);
      return null;
    }
    return session;
  }

  return {
    create(): { token: string; session: SessionInfo } {
      const now = Date.now();
      for (const [token, session] of sessions) {
        if (session.expiresAt <= now) sessions.delete(token);
      }
      const token = randomBytes(32).toString("base64url");
      const session = { expiresAt: now + ttlMs };
      sessions.set(token, session);
      return { token, session };
    },
    get,
    revoke(token: string | undefined): void {
      if (token) sessions.delete(token);
    },
  };
}
