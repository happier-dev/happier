import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { openSummaryShardIndexDb } from "../memory/summaryShardIndexDb";
import { syncMemoryHintsForSessionsOnce } from "../memory/syncMemoryHintsForSessionsOnce";

describe("W82-S3 warm-birth & newborn seq===0 cost contracts", () => {
  it("skips newborn seq===0 transcript reads under non-full coverage policies while indexing seq>=1 and forceSnapshot normally", async () => {
    const dir = await mkdtemp(join(os.tmpdir(), "happier-w82-s3-hints-"));
    const tier1 = openSummaryShardIndexDb({ dbPath: join(dir, "memory.sqlite") });
    try {
      tier1.init();
      const policies = [
        { type: "latest_messages" as const, maxSemanticMessagesPerSession: 50 },
        { type: "latest_days" as const, days: 7 },
        { type: "since_enabled" as const },
      ];
      for (const coveragePolicy of policies) {
        const fetchRecentIndexableItems = vi.fn(async () => ({ sessionEncryptionMode: 'plain' as const, items: [] }));
        await syncMemoryHintsForSessionsOnce({
          sessionIds: ["sess-newborn"],
          initialCursorSeqBySessionId: new Map([["sess-newborn", 0]]),
          tier1,
          now: () => 10_000,
          settings: {
            enabled: true,
            enabledAtMs: 5_000,
            indexMode: "hints",
            backfillPolicy: "all_history",
            coveragePolicy,
            hints: {
              enabled: true, updateMode: "continuous", idleDelayMs: 0,
              windowSizeMessages: 40, maxShardChars: 12_000, maxSummaryChars: 500,
              maxKeywords: 5, maxEntities: 5, maxDecisions: 5, maxRunsPerHour: 999,
              maxShardsPerSession: 250, failureBackoffBaseMs: 0, failureBackoffMaxMs: 0,
            },
          },
          fetchRecentIndexableItems,
          runSummarizer: async () => "{}",
          commitArtifacts: async () => {},
        });
        expect(fetchRecentIndexableItems).toHaveBeenCalledTimes(0);
      }

      // Positive control 1: session with seq >= 1 still fetches under latest_messages
      const activeFetch = vi.fn(async () => ({ sessionEncryptionMode: 'plain' as const, items: [] }));
      await syncMemoryHintsForSessionsOnce({
        sessionIds: ["sess-active"],
        initialCursorSeqBySessionId: new Map([["sess-active", 2]]),
        tier1,
        now: () => 10_000,
        settings: {
          enabled: true,
          enabledAtMs: 5_000,
          indexMode: "hints",
          backfillPolicy: "all_history",
          coveragePolicy: { type: "latest_messages", maxSemanticMessagesPerSession: 50 },
          hints: {
            enabled: true, updateMode: "continuous", idleDelayMs: 0,
            windowSizeMessages: 40, maxShardChars: 12_000, maxSummaryChars: 500,
            maxKeywords: 5, maxEntities: 5, maxDecisions: 5, maxRunsPerHour: 999,
            maxShardsPerSession: 250, failureBackoffBaseMs: 0, failureBackoffMaxMs: 0,
          },
        },
        fetchRecentIndexableItems: activeFetch,
        runSummarizer: async () => "{}",
        commitArtifacts: async () => {},
      });
      expect(activeFetch).toHaveBeenCalledTimes(1);

      // Positive control 2: forceSnapshot on seq===0 still fetches to invalidate edits
      const forceFetch = vi.fn(async () => ({ sessionEncryptionMode: 'plain' as const, items: [] }));
      await syncMemoryHintsForSessionsOnce({
        sessionIds: ["sess-newborn"],
        forceSnapshotSessionIds: ["sess-newborn"],
        initialCursorSeqBySessionId: new Map([["sess-newborn", 0]]),
        tier1,
        now: () => 10_000,
        settings: {
          enabled: true,
          enabledAtMs: 5_000,
          indexMode: "hints",
          backfillPolicy: "all_history",
          coveragePolicy: { type: "latest_messages", maxSemanticMessagesPerSession: 50 },
          hints: {
            enabled: true, updateMode: "continuous", idleDelayMs: 0,
            windowSizeMessages: 40, maxShardChars: 12_000, maxSummaryChars: 500,
            maxKeywords: 5, maxEntities: 5, maxDecisions: 5, maxRunsPerHour: 999,
            maxShardsPerSession: 250, failureBackoffBaseMs: 0, failureBackoffMaxMs: 0,
          },
        },
        fetchRecentIndexableItems: forceFetch,
        runSummarizer: async () => "{}",
        commitArtifacts: async () => {},
      });
      expect(forceFetch).toHaveBeenCalledTimes(1);
    } finally {
      tier1.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
