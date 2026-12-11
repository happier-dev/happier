import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fsState = vi.hoisted(() => ({
  rmDelayMs: 0,
  rmInFlight: 0,
  rmMaxInFlight: 0,
  rmDelayForPath: null as null | ((path: string) => number),
  rmFailure: null as null | ((path: string) => { delayMs: number; error: Error } | null),
  reset() {
    this.rmDelayMs = 0;
    this.rmInFlight = 0;
    this.rmMaxInFlight = 0;
    this.rmDelayForPath = null;
    this.rmFailure = null;
  },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return {
    ...actual,
    rm: vi.fn(async (...args: Parameters<typeof actual.rm>) => {
      const targetPath = String(args[0]);
      const failure = fsState.rmFailure?.(targetPath) ?? null;
      const delayMs = failure ? failure.delayMs : (fsState.rmDelayForPath?.(targetPath) ?? fsState.rmDelayMs);
      if (failure || delayMs > 0) {
        fsState.rmInFlight += 1;
        fsState.rmMaxInFlight = Math.max(fsState.rmMaxInFlight, fsState.rmInFlight);
        try {
          if (delayMs > 0) {
            await sleep(delayMs);
          }
          if (failure) {
            throw failure.error;
          }
          return await actual.rm(...args);
        } finally {
          fsState.rmInFlight -= 1;
        }
      }
      return actual.rm(...args);
    }),
  };
});

const accountCredentials = vi.hoisted(() => ({
  current: null as Readonly<{ token: string; encryption: null }> | null,
}));

vi.mock("@/persistence", () => ({
  readStoredCredentials: async () => accountCredentials.current,
}));

import { prepareComposerAttachmentDraftsForSendV1, type ComposerAttachmentSendPreparationRegistryV1 } from "./composer/prepareComposerAttachmentDraftsForSendV1";
import { createExternalSessionOperationPrivateStagingStore } from "./external/staging/operationPrivateStaging";
import { executeExternalSessionCandidateQuery, reconcileExternalSessionCandidateIndexes } from "./actions/externalSessions/candidateQuery";

const tempDirs: string[] = [];
afterEach(async () => {
  const deadline = Date.now() + 250;
  while (fsState.rmInFlight > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
  }
  fsState.reset();
  accountCredentials.current = null;
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function accountToken(subject: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({ sub: subject })}.`;
}

describe("W87 Pass #5 Session Sequential-to-Parallel Cost Contracts", () => {
  it("W6 prepareComposerAttachmentDraftsForSendV1: overlaps multi-plugin prepareForSend, preserves exact draft order, and aborts siblings on failure", async () => {
    const drafts = Array.from({ length: 5 }, (_, i) => ({
      v: 1 as const,
      instanceId: `inst-${i}`,
      attachment: { pluginId: `plugin-${i}`, localId: "att" },
      key: `key-${i}`,
      value: { raw: i },
      presentation: { label: `Label ${i}`, typeLabel: "Attachment" },
    }));

    let inFlight = 0;
    let maxInFlight = 0;
    const registry: ComposerAttachmentSendPreparationRegistryV1 = {
      admit: (({ attachments }: any) => attachments) as ComposerAttachmentSendPreparationRegistryV1["admit"],
      isDeclared: () => true,
      requires: () => true,
      supports: async () => {
        await new Promise((r) => setTimeout(r, 10));
        return true;
      },
      prepareForSend: async ({ attachment, request }) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await new Promise((r) => setTimeout(r, 25));
          return {
            attachments: request.attachments.map((item) => ({
              instanceId: item.instanceId,
              status: "ready" as const,
              value: { preparedBy: attachment.pluginId },
            })),
          };
        } finally {
          inFlight -= 1;
        }
      },
      afterMessageAccepted: async () => {},
    };

    const prepared = await prepareComposerAttachmentDraftsForSendV1({
      attachments: registry,
      sessionId: "session-1",
      messageLocalId: "local-1",
      drafts,
      signal: new AbortController().signal,
    });
    expect(maxInFlight).toBe(5);
    expect(prepared.map((d) => d.instanceId)).toEqual(["inst-0", "inst-1", "inst-2", "inst-3", "inst-4"]);
    expect(prepared.map((d) => d.value)).toEqual([
      { preparedBy: "plugin-0" },
      { preparedBy: "plugin-1" },
      { preparedBy: "plugin-2" },
      { preparedBy: "plugin-3" },
      { preparedBy: "plugin-4" },
    ]);

    // Linked abort parity: failure in group 0 aborts sibling group signal immediately.
    let siblingAborted = false;
    const abortRegistry: ComposerAttachmentSendPreparationRegistryV1 = {
      ...registry,
      supports: async () => true,
      prepareForSend: async ({ attachment, request, signal }) => {
        if (attachment.pluginId === "plugin-0") {
          await new Promise((r) => setTimeout(r, 10));
          return {
            attachments: request.attachments.map((item) => ({
              instanceId: item.instanceId,
              status: "failed" as const,
              retryable: false,
              message: "blocked_0",
            })),
          };
        }
        return await new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            siblingAborted = true;
            reject(signal.reason ?? new Error("aborted"));
          }, { once: true });
        });
      },
    };

    await expect(prepareComposerAttachmentDraftsForSendV1({
      attachments: abortRegistry,
      sessionId: "session-1",
      messageLocalId: "local-1",
      drafts: drafts.slice(0, 2),
      signal: new AbortController().signal,
    })).rejects.toThrow("blocked_0");
    expect(siblingAborted).toBe(true);
  });

  it("W7 operationPrivateStaging: overlaps tail payload + unadmitted group metadata removals during rollbackUnacknowledgedCaptureExtension", async () => {
    accountCredentials.current = { token: accountToken("w87-staging-test"), encryption: null };
    const root = await mkdtemp(join(tmpdir(), "w87-staging-"));
    tempDirs.push(root);
    const store = createExternalSessionOperationPrivateStagingStore({ activeServerDir: root });
    const capturedSource = Object.freeze({
      sourceIdentity: "source-1",
      sourceGeneration: "generation-1",
      revision: "revision-1",
      boundary: "boundary-1",
    });
    const sameSourceRead = Object.freeze({
      availability: "reachable" as const,
      sourceIdentity: "source-1",
      sourceGeneration: "generation-1",
      revision: "revision-1",
      relationshipToCapture: "same" as const,
      eof: true,
    });
    await store.beginOperation({
      operationId: "op-rollback-1",
      representation: "content",
      capturedSource,
    });
    await store.appendPageGroup({
      operationId: "op-rollback-1",
      captureIndex: 0,
      groupId: "acknowledged-prefix",
      items: [{ id: "prefix" }],
      sourceRead: sameSourceRead,
    });
    await store.completeCapture({ operationId: "op-rollback-1" });
    await store.acknowledgeReplayGroup({
      operationId: "op-rollback-1",
      captureIndex: 0,
      groupId: "acknowledged-prefix",
      acceptedThroughServerSeq: 1,
    });
    const extension = await store.reopenAcknowledgedCapture({ operationId: "op-rollback-1" });
    for (let i = 0; i < 6; i += 1) {
      await store.appendPageGroup({
        operationId: "op-rollback-1",
        captureIndex: extension.nextCaptureIndex + i,
        groupId: `discarded-ext-${i}`,
        items: [{ id: `ext-${i}` }],
        sourceRead: {
          ...sameSourceRead,
          revision: `revision-${i + 2}`,
          relationshipToCapture: "appended" as const,
          eof: i === 5,
        },
      });
    }

    fsState.reset();
    fsState.rmDelayMs = 20;
    await store.rollbackUnacknowledgedCaptureExtension({ operationId: "op-rollback-1" });
    expect(fsState.rmMaxInFlight).toBeGreaterThanOrEqual(4);
  });

  it("W7 operationPrivateStaging: settles every in-flight tail payload removal before releasing staging lock and rethrows first error in input order", async () => {
    accountCredentials.current = { token: accountToken("w87-staging-test"), encryption: null };
    const root = await mkdtemp(join(tmpdir(), "w87-staging-fail-tail-"));
    tempDirs.push(root);
    const store = createExternalSessionOperationPrivateStagingStore({ activeServerDir: root });
    const capturedSource = Object.freeze({
      sourceIdentity: "source-1",
      sourceGeneration: "generation-1",
      revision: "revision-1",
      boundary: "boundary-1",
    });
    const sameSourceRead = Object.freeze({
      availability: "reachable" as const,
      sourceIdentity: "source-1",
      sourceGeneration: "generation-1",
      revision: "revision-1",
      relationshipToCapture: "same" as const,
      eof: true,
    });
    await store.beginOperation({
      operationId: "op-rollback-fail-tail",
      representation: "content",
      capturedSource,
    });
    await store.appendPageGroup({
      operationId: "op-rollback-fail-tail",
      captureIndex: 0,
      groupId: "acknowledged-prefix",
      items: [{ id: "prefix" }],
      sourceRead: sameSourceRead,
    });
    await store.completeCapture({ operationId: "op-rollback-fail-tail" });
    await store.acknowledgeReplayGroup({
      operationId: "op-rollback-fail-tail",
      captureIndex: 0,
      groupId: "acknowledged-prefix",
      acceptedThroughServerSeq: 1,
    });
    const extension = await store.reopenAcknowledgedCapture({ operationId: "op-rollback-fail-tail" });
    for (let i = 0; i < 4; i += 1) {
      await store.appendPageGroup({
        operationId: "op-rollback-fail-tail",
        captureIndex: extension.nextCaptureIndex + i,
        groupId: `discarded-ext-${i}`,
        items: [{ id: `ext-${i}` }],
        sourceRead: {
          ...sameSourceRead,
          revision: `revision-${i + 2}`,
          relationshipToCapture: "appended" as const,
          eof: i === 3,
        },
      });
    }

    fsState.reset();
    fsState.rmDelayMs = 45;
    fsState.rmFailure = (targetPath) => {
      if (targetPath.endsWith("page-000000000002.json")) {
        return { delayMs: 5, error: new Error("injected_second_tail_rm_failure") };
      }
      if (targetPath.endsWith("page-000000000001.json")) {
        return { delayMs: 25, error: new Error("injected_first_tail_rm_failure") };
      }
      return null;
    };

    let caughtError: unknown = null;
    let inFlightAtReject = -1;
    try {
      await store.rollbackUnacknowledgedCaptureExtension({ operationId: "op-rollback-fail-tail" });
    } catch (error) {
      caughtError = error;
      inFlightAtReject = fsState.rmInFlight;
    }

    expect(caughtError).toBeInstanceOf(Error);
    expect((caughtError as Error).message).toBe("injected_first_tail_rm_failure");
    expect(inFlightAtReject).toBe(0);
    expect(fsState.rmMaxInFlight).toBeGreaterThanOrEqual(4);
  });

  it("W7 operationPrivateStaging: settles every in-flight unadmitted group metadata removal before releasing staging lock", async () => {
    accountCredentials.current = { token: accountToken("w87-staging-test"), encryption: null };
    const root = await mkdtemp(join(tmpdir(), "w87-staging-fail-meta-"));
    tempDirs.push(root);
    const store = createExternalSessionOperationPrivateStagingStore({ activeServerDir: root });
    const capturedSource = Object.freeze({
      sourceIdentity: "source-1",
      sourceGeneration: "generation-1",
      revision: "revision-1",
      boundary: "boundary-1",
    });
    const sameSourceRead = Object.freeze({
      availability: "reachable" as const,
      sourceIdentity: "source-1",
      sourceGeneration: "generation-1",
      revision: "revision-1",
      relationshipToCapture: "same" as const,
      eof: true,
    });
    await store.beginOperation({
      operationId: "op-rollback-fail-meta",
      representation: "content",
      capturedSource,
    });
    await store.appendPageGroup({
      operationId: "op-rollback-fail-meta",
      captureIndex: 0,
      groupId: "acknowledged-prefix",
      items: [{ id: "prefix" }],
      sourceRead: sameSourceRead,
    });
    await store.completeCapture({ operationId: "op-rollback-fail-meta" });
    await store.acknowledgeReplayGroup({
      operationId: "op-rollback-fail-meta",
      captureIndex: 0,
      groupId: "acknowledged-prefix",
      acceptedThroughServerSeq: 1,
    });
    const extension = await store.reopenAcknowledgedCapture({ operationId: "op-rollback-fail-meta" });
    for (let i = 0; i < 4; i += 1) {
      await store.appendPageGroup({
        operationId: "op-rollback-fail-meta",
        captureIndex: extension.nextCaptureIndex + i,
        groupId: `discarded-ext-${i}`,
        items: [{ id: `ext-${i}` }],
        sourceRead: {
          ...sameSourceRead,
          revision: `revision-${i + 2}`,
          relationshipToCapture: "appended" as const,
          eof: i === 3,
        },
      });
    }

    fsState.reset();
    fsState.rmDelayForPath = (targetPath) => (/group-\d+\.json$/.test(targetPath) ? 45 : 0);
    fsState.rmFailure = (targetPath) => {
      if (targetPath.endsWith("group-000000000001.json")) {
        return { delayMs: 5, error: new Error("injected_group_meta_rm_failure") };
      }
      return null;
    };

    let caughtError: unknown = null;
    let inFlightAtReject = -1;
    try {
      await store.rollbackUnacknowledgedCaptureExtension({ operationId: "op-rollback-fail-meta" });
    } catch (error) {
      caughtError = error;
      inFlightAtReject = fsState.rmInFlight;
    }

    expect(caughtError).toBeInstanceOf(Error);
    expect((caughtError as Error).message).toBe("injected_group_meta_rm_failure");
    expect(inFlightAtReject).toBe(0);
    expect(fsState.rmMaxInFlight).toBeGreaterThanOrEqual(3);
  });

  it("W8 candidateQuery: overlaps stale candidate index retirement across multiple agents/sources while preserving admitted indexes", async () => {
    const root = await mkdtemp(join(tmpdir(), "w87-cand-query-"));
    tempDirs.push(root);
    const agentIdentity = { pluginId: "fixture", localId: "fixture-agent" };

    // Populate 6 distinct source indexes (1 retained, 5 stale)
    for (let i = 0; i < 6; i += 1) {
      await executeExternalSessionCandidateQuery({
        activeServerDir: root,
        agentIdentity,
        agentSourceCustody: { kind: "development", registeredRootId: "root" },
        source: { kind: "fixture", bucket: `b-${i}` },
        limit: 2,
        listCandidates: async () => ({
          candidates: [{
            remoteSessionId: `s-${i}`,
            updatedAtMs: 1_700_000_000_000,
            title: `t-${i}`,
            candidateIndexState: { v: 1, title: `t-${i}` },
          }],
          nextCursor: null,
        }),
      });
    }

    fsState.reset();
    fsState.rmDelayMs = 25;
    await reconcileExternalSessionCandidateIndexes({
      activeServerDir: root,
      admitted: [{ agentIdentity, source: { kind: "fixture", bucket: "b-0" } }],
    });
    expect(fsState.rmMaxInFlight).toBeGreaterThanOrEqual(4);
  });
});
