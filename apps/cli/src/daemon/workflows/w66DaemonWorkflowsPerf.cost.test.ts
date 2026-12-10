import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  materializeWorkflowAcceptedSnapshotV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  WorkflowDefinitionV1Schema,
  WorkflowProgressEnvelopeV1Schema,
} from "@happier-dev/protocol";
import { collectWorkflowReviewRoundOutcomes } from "./reviewRoundSettlement";
import { createWorkflowRunRecoveryReader } from "./recovery";
import { createWorkflowRunStorageTestkit } from "./workflowRunStorage.testkit";
import type { WorkflowCoordinatorInvocation } from "./coordinator";

describe("W66-WORKFLOWS-ORCH-P5 daemon workflows cost contracts", () => {
  it("T2: workflowSessionContext.ts imports SESSION_TRANSCRIPT_GET_MAX_LIMIT from leaf transcript module, never actionSpecs barrel", () => {
    const src = readFileSync(resolve(import.meta.dirname, "workflowSessionContext.ts"), "utf8");
    expect(src).not.toMatch(/from\s+[\"\x27]@happier-dev\/protocol\/actions\/actionSpecs[\"\x27]/);
  });

  it("T3: collectWorkflowReviewRoundOutcomes skips Zod input parsing for non-failing invocations and avoids O(N^2) scans", () => {
    const reviewRound = { reviewId: "rev-1", roundOrdinal: 1 };
    let nonFailingInputReads = 0;
    const invocations: WorkflowCoordinatorInvocation[] = [];
    for (let i = 0; i < 60; i++) {
      const trackedValue = new Proxy({ marker: i }, {
        get(target, prop, receiver) {
          nonFailingInputReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
      invocations.push({
        id: `inv-ok-${i}`,
        lifecycle: "completed",
        input: { input: [trackedValue] },
        result: { reviewRound, reviewerId: `ok-${i}`, outcome: "completed" },
      } as unknown as WorkflowCoordinatorInvocation);
    }
    invocations.push({
      id: "inv-fail-1",
      lifecycle: "failed",
      reason: "provider_error",
      execution: {
        kind: "action",
        actionId: "review.start",
        input: { reviewRound, reviewReviewerId: "rev-fail-1" },
      },
    } as unknown as WorkflowCoordinatorInvocation);
    invocations.push({
      id: "inv-cancel-1",
      lifecycle: "cancelled",
      execution: {
        kind: "action",
        actionId: "review.start",
        input: { reviewRound, reviewReviewerId: "rev-cancel-1" },
      },
    } as unknown as WorkflowCoordinatorInvocation);

    const outcomes = collectWorkflowReviewRoundOutcomes(reviewRound, invocations);
    expect(nonFailingInputReads).toBe(0);
    expect(outcomes.find((o) => o.key === "rev-fail-1")?.outcome).toBe("failed");
    expect(outcomes.find((o) => o.key === "rev-cancel-1")?.outcome).toBe("cancelled");
  });

  it("T4: recovery settleRecoveredRun conflict rejoin reads invocation revisions concurrently instead of sequentially", async () => {
    const accountId = "account-1";
    const machineId = "machine-1";
    const runId = "00000000-0000-4000-8000-000000006604";
    const childCount = 8;
    const encryption = {
      witness: { mode: "plain" as const, version: 1, contentKeyFingerprint: null },
      runCrypto: { mode: "plain" as const },
    };
    const definition = WorkflowDefinitionV1Schema.parse({
      version: 1,
      inputs: [],
      defaults: { agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.test", localId: "test" } } },
      blocks: Array.from({ length: childCount }, (_, idx) => ({
        kind: "step",
        id: `step-${idx}`,
        document: { text: `Step ${idx}`, references: [], attachments: [] },
      })),
    });
    const materialized = await materializeWorkflowAcceptedSnapshotV1({
      definition,
      context: {
        source: { kind: "inline" },
        inputs: {},
        machineId,
        executionTarget: { kind: "detached_run" },
        workspaceTarget: { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } },
        origin: { kind: "direct" },
        authorization: { principal: { kind: "host" } },
      },
      admission: { kind: "user" },
      effects: { resolveTargetAvailability: async () => true },
    });
    if (!materialized.ok) throw new Error(materialized.error.code);

    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
      mode: "plain",
      binding: { v: 1, purpose: "accepted_snapshot", accountId, runId },
      acceptedSnapshot: materialized.snapshot,
    }));
    const storage = createWorkflowRunStorageTestkit({
      runId,
      machineId,
      origin: { kind: "direct" },
      acceptedEnvelope,
      state: "claimed",
    });
    const rootId = "root-0";
    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
      mode: "plain",
      binding: { v: 1, purpose: "checkpoint", accountId, runId },
      checkpoint: {
        kind: "happier.workflow-checkpoint.v1",
        rootRecordId: rootId,
        nextSequence: String(childCount + 1),
        frontier: { nextBlockOrdinal: 0, paused: false },
      },
    }));
    const sealProgress = (p: { recordId: string; sequence: string; parentRecordId: string | null; memberOrdinal: string; progress: unknown }) =>
      serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: "plain",
        binding: {
          v: 1, purpose: "invocation_progress", accountId, runId,
          recordId: p.recordId, sequence: p.sequence, parentRecordId: p.parentRecordId, memberOrdinal: p.memberOrdinal, attempt: "0",
        },
        progress: WorkflowProgressEnvelopeV1Schema.parse(p.progress),
      }));

    await storage.execute({
      operation: "initialize",
      runId,
      expectedRevision: 0,
      checkpointEnvelope,
      rootInvocation: {
        id: rootId,
        contentEnvelope: sealProgress({
          recordId: rootId, sequence: "0", parentRecordId: null, memberOrdinal: "0",
          progress: {
            kind: "happier.workflow-progress.v1", blockKind: "root", attempt: "0",
            invocationPath: { blockId: "$root", scope: [] },
            logicalInvocationRecordId: rootId,
            stepProgress: { completed: 0, skipped: 0, total: definition.blocks.length },
          },
        }),
      },
      rootLifecycle: "cancelled",
    });

    await storage.execute({
      operation: "invocations.admit",
      runId,
      parentAttempt: 0,
      accountCurrentness: encryption.witness,
      expectedRevision: storage.run().revision,
      checkpointEnvelope,
      invocations: Array.from({ length: childCount }, (_, idx) => {
        const recordId = `child-${idx}`;
        return {
          id: recordId,
          sequence: String(idx + 1),
          parentRecordId: rootId,
          memberOrdinal: String(idx),
          contentEnvelope: sealProgress({
            recordId, sequence: String(idx + 1), parentRecordId: rootId, memberOrdinal: String(idx),
            progress: {
              kind: "happier.workflow-progress.v1", blockKind: "step", attempt: "0",
              invocationPath: { blockId: `step-${idx}`, scope: [] },
              logicalInvocationRecordId: recordId,
              execution: { kind: "detached_run", runId: `exec-${idx}`, localInputId: `input-${idx}`, runtimeSelection: {} },
            },
          }),
          lifecycle: "running",
        };
      }),
    });

    await storage.execute({
      operation: "transition",
      runId,
      parentAttempt: 0,
      accountCurrentness: encryption.witness,
      expectedRevision: storage.run().revision,
      state: "cancelled",
      checkpointEnvelope,
      custodyState: "pending",
    });

    let inFlightGets = 0;
    let maxInFlightGets = 0;
    let transitionCalls = 0;
    const wrappedStorage = {
      execute: async (op: any, opts?: any) => {
        if (op.operation === "recovery.list") {
          return { candidates: [{ run: storage.run(), parentAttempt: 0 }] };
        }
        if (op.operation === "transition") {
          transitionCalls += 1;
          if (transitionCalls === 1) throw new Error("cas_conflict");
        }
        if (op.operation === "invocations.get") {
          inFlightGets += 1;
          maxInFlightGets = Math.max(maxInFlightGets, inFlightGets);
          await new Promise((r) => setTimeout(r, 15));
          try {
            return await storage.execute(op, opts);
          } finally {
            inFlightGets -= 1;
          }
        }
        return await storage.execute(op, opts);
      },
    };

    const recover = createWorkflowRunRecoveryReader({
      accountId,
      machineId,
      storage: wrappedStorage as any,
      resolveAccountEncryption: async () => ({ kind: "available" as const, witness: encryption.witness }),
      reconcileInvocation: async () => ({ kind: "stopped", code: "cancelled" }),
    });

    await recover("startup");
    expect(transitionCalls).toBe(2);
    expect(maxInFlightGets).toBeGreaterThanOrEqual(childCount);
  });
});
