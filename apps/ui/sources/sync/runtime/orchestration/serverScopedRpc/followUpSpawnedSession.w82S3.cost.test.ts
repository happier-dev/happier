import { describe, expect, it, vi } from "vitest";
import type { Session } from "@/sync/domains/state/storageTypes";
import { createFollowUpSpawnedSessionWithServerScope } from "./followUpSpawnedSession";

describe("W82-S3 followUpSpawnedSession post-birth overlap cost contract", () => {
  it("overlaps refreshSessions and ensureSessionVisibleForMessageRoute concurrently when hasInitialInput is false", async () => {
    let active = 0;
    let peak = 0;
    let releaseRefresh!: () => void;
    let releaseEnsure!: () => void;
    const refreshDone = new Promise<void>((r) => { releaseRefresh = r; });
    const ensureDone = new Promise<void>((r) => { releaseEnsure = r; });

    const storedSession = {
      id: "sess-overlap", createdAt: 1, updatedAt: 2, seq: 0,
      active: true, activeAt: 2, encryptionMode: "plain",
      metadataVersion: 1, metadata: { path: "/repo", host: "h" },
      agentStateVersion: 1, agentState: null,
    } as Session;

    const refreshSessions = vi.fn(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await refreshDone;
      active -= 1;
    });
    const ensureSessionVisibleForMessageRoute = vi.fn(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await ensureDone;
      active -= 1;
      return { kind: "available" };
    });

    const { followUpSpawnedSessionWithServerScope } = createFollowUpSpawnedSessionWithServerScope({
      resolveContext: async () => ({ scope: "active", timeoutMs: 5_000 }),
      activeSync: { refreshSessions },
      ensureSessionVisibleForMessageRoute,
      getStoredSession: () => storedSession,
    });

    const promise = followUpSpawnedSessionWithServerScope({
      sessionId: "sess-overlap",
      targetServerId: "server-1",
    });

    // Wait a tick for concurrent calls to start; if sequential, only 1 starts before release.
    await new Promise((r) => setTimeout(r, 15));
    const startedBeforeRelease = refreshSessions.mock.calls.length + ensureSessionVisibleForMessageRoute.mock.calls.length;
    releaseRefresh();
    releaseEnsure();
    await promise;

    expect(startedBeforeRelease).toBe(2);
    expect(peak).toBe(2);
    expect(refreshSessions).toHaveBeenCalledTimes(1);
    expect(ensureSessionVisibleForMessageRoute).toHaveBeenCalledWith("sess-overlap", {
      forceRefresh: true,
      serverId: "server-1",
    });
  });
});
