import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { Tracker, SymphonyEvent } from "../../db/tracker.ts";
import type { Workflow } from "../../workflow/types.ts";
import type { RunPatch } from "../../db/event_bus.ts";
import { bus } from "../../db/event_bus.ts";
import { MAX_SSE_CONNECTIONS } from "./schemas.ts";
import type { HttpVariables } from "../session.ts";

let activeSSECount = 0;

export function createEventsRoutes(
  tracker: Tracker,
  _getWorkflow: () => { workflow: Workflow; template: string } | undefined,
  _triggerTick: () => void,
  options?: { isSessionActive?: (sessionToken: string) => boolean },
): Hono<{ Variables: HttpVariables }> {
  const app = new Hono<{ Variables: HttpVariables }>();

  app.get("/events", (c) => {
    const since = c.req.query("since");
    return c.json(tracker.getEvents(since ? Number(since) : undefined));
  });

  app.get("/events/stream", (c) => {
    if (activeSSECount >= MAX_SSE_CONNECTIONS) {
      return c.json({ error: "Too many SSE connections" }, 503);
    }
    // Increment before entering streamSSE so the check above is consistent.
    activeSSECount++;
    return streamSSE(c, async (stream) => {
      // Support Last-Event-ID for reconnection catch-up
      const lastEventId = c.req.header("Last-Event-ID");
      const querySince = c.req.query("since");
      const since = lastEventId ? Number(lastEventId) : (querySince ? Number(querySince) : undefined);

      // Catch up with historical events if since is provided
      if (since !== undefined) {
        const events = tracker.getEvents(since);
        for (const ev of events) {
          await stream.writeSSE({ data: JSON.stringify(ev), id: String(ev.ts), event: "message" });
        }
      }

      let lastWriteTs = Date.now();
      let cleanedUp = false;
      const sessionToken: string | undefined = c.get("sessionToken");
      let finish = () => {};
      const done = new Promise<void>((resolve) => { finish = resolve; });

      // Listen to bus events
      const onEvent = async (event: SymphonyEvent) => {
        try {
          await stream.writeSSE({ data: JSON.stringify(event), id: String(event.ts), event: "message" });
          lastWriteTs = Date.now();
        } catch (e) {
          // Stream closed, cleanup will happen in abort handler
        }
      };

      const onRun = async (patch: RunPatch) => {
        try {
          await stream.writeSSE({ data: JSON.stringify(patch), event: "run" });
          lastWriteTs = Date.now();
        } catch (e) {
          // Stream closed
        }
      };

      bus.on("event", onEvent);
      bus.on("run", onRun);

      const heartbeatInterval = setInterval(async () => {
        if (Date.now() - lastWriteTs > 10_000) {
          try {
            await stream.writeSSE({ data: "", event: "ping" });
            lastWriteTs = Date.now();
          } catch (e) {
            // Stream closed
          }
        }
      }, 10_000);
      let authCheckInterval: ReturnType<typeof setInterval> | undefined;

      const cleanup = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        activeSSECount--;
        bus.off("event", onEvent);
        bus.off("run", onRun);
        clearInterval(heartbeatInterval);
        if (authCheckInterval) clearInterval(authCheckInterval);
      };

      c.req.raw.signal.addEventListener("abort", () => {
        cleanup();
        finish();
      }, { once: true });

      const isSessionActive = options?.isSessionActive;
      if (sessionToken && isSessionActive) {
        authCheckInterval = setInterval(() => {
          if (!isSessionActive(sessionToken)) finish();
        }, 1_000);
      }

      try {
        await done;
      } finally {
        cleanup();
      }
    });
  });

  return app;
}
