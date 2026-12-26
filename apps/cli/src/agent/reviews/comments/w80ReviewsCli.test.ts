import { describe, expect, it, vi } from "vitest";
import type { ScmComparison } from "@happier-dev/protocol";

const state = vi.hoisted(() => ({
  inFlight: 0,
  peak: 0,
}));

vi.mock("@/api/artifacts/accountArtifactStore", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/api/artifacts/accountArtifactStore")>(),
  createCredentialedAccountArtifactStore: () => ({
    readForUpdate: vi.fn(async (reviewId: string) => {
      state.inFlight += 1;
      if (state.inFlight > state.peak) state.peak = state.inFlight;
      await new Promise((resolve) => setTimeout(resolve, 20));
      state.inFlight -= 1;
      return {
        artifact: { id: reviewId, revision: 1 },
        storageMode: "plain" as const,
        openAssociatedContent: async () => ({}),
        sealAssociatedContent: async ({ value }: { value: unknown }) => ({ t: "plain", v: value }),
        associatedContentCommitment: () => "c-1",
      };
    }),
  }),
}));

vi.mock("axios", () => ({
  default: {
    defaults: {},
    post: vi.fn(async (_u: string, b: { items?: unknown[] }) => ({
      status: 200,
      data: {
        items: (b?.items ?? []).map((_, i) => ({
          ok: true,
          value: { commentId: `c-${i}`, revision: 1, serverRevision: 1 },
        })),
      },
    })),
    get: vi.fn(),
    patch: vi.fn(),
  },
}));

import { createCliReviewCommentActionExecutorFromCredentials } from "./executor";
import { createReviewCommentSnapshotResolver } from "./snapshots";

describe("W80 CLI Reviews batch concurrency & snapshot hunk indexing cost contracts", () => {
  it("createBatch loads review contexts concurrently across distinct review IDs", async () => {
    state.inFlight = 0;
    state.peak = 0;
    const executor = createCliReviewCommentActionExecutorFromCredentials({
      credentials: { token: "tok", encryption: { type: "legacy", secret: new Uint8Array(32) } },
      resolveAccountId: () => "acc-1",
    });
    const batchItems = Array.from({ length: 6 }, (_, i) => ({
      input: {
        reviewId: `rev-${i}`,
        clientMutationId: `mut-${i}`,
        anchor: { kind: "line" as const, filePath: "src/a.ts", line: i + 1 },
        body: `Finding ${i}`,
      },
    }));
    const results = await executor.createBatch!(batchItems as never);
    expect(results).toHaveLength(6);
    expect(state.peak).toBe(6);
  });

  it("precomputes hunk before/after line arrays once instead of re-filtering on every comment lookup", async () => {
    const hunkCount = 60;
    const linesPerHunk = 20;
    const hunksText: string[] = [];
    for (let h = 0; h < hunkCount; h += 1) {
      const start = h * 100 + 1;
      hunksText.push(`@@ -${start},${linesPerHunk} +${start},${linesPerHunk} @@`);
      for (let l = 0; l < linesPerHunk; l += 1) {
        hunksText.push(l % 3 === 0 ? `+const x_${h}_${l} = ${l};` : ` const c_${h}_${l} = ${l};`);
      }
    }
    const comparison = {
      source: { kind: "pullRequest" },
      repository: { rootPath: "/repo" },
      endpoints: { before: "a".repeat(40), after: "b".repeat(40) },
      inventory: {
        files: [
          {
            path: "src/big.ts",
            changeKind: "modified",
            evidence: { state: "available", unifiedDiff: hunksText.join("\n") },
            occurrences: [],
          },
        ],
      },
    } as unknown as ScmComparison;

    const filterSpy = vi.spyOn(Array.prototype, "filter");
    try {
      const resolveSnapshot = createReviewCommentSnapshotResolver();
      for (let h = 0; h < hunkCount; h += 1) {
        const snap = await resolveSnapshot({
          cwd: "/repo",
          comparison,
          anchor: { kind: "line", filePath: "src/big.ts", line: h * 100 + 5 },
        });
        expect(snap).not.toBeNull();
      }
      expect(filterSpy.mock.calls.length).toBeLessThanOrEqual(hunkCount * 2);
    } finally {
      filterSpy.mockRestore();
    }
  });
});
