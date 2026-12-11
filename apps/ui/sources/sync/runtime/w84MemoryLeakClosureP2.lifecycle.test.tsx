import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react-test-renderer";

vi.mock("react-native", async () =>
  (await import("@/dev/testkit/mocks/reactNative")).createReactNativeWebMock(),
);
vi.mock("react-native-unistyles", async () =>
  (await import("@/dev/testkit/mocks/unistyles")).createUnistylesMock(),
);
vi.mock("@/sync/domains/state/browserRecordStorage", async () =>
  (await import("@/dev/testkit/mocks/browserRecordStorage")).createBrowserRecordStorageModuleMock(),
);
vi.mock("@/modal", async () => (await import("@/dev/testkit/mocks/modal")).createModalModuleMock().module);
vi.mock("@/text", async () => {
  const { createTextModuleMock } = await import("@/dev/testkit/mocks/text");
  return createTextModuleMock({ translate: (key: string) => key });
});

import { renderHook } from "@/dev/testkit";
import { replayHomeCredentialMutation } from "@/auth/storage/tokenStorage";
import * as homeAccountChange from "@/sync/runtime/orchestration/homeAccountChange";
import { scopedHomeActionExecutor, resetScopedHomeActionExecutorsForTests } from "@/sync/ops/actions/scopedHomeActionExecutor";
import {
  pinWorkflowOutput,
  readWorkflowPinnedOutputs,
  unpinWorkflowOutput,
} from "@/sync/domains/workflows/workflowPinnedOutputs";
import {
  recordComposerReferenceInsertion,
  readRecentComposerReferenceInsertions,
} from "@/components/sessions/composer/composerReferenceInsertion";
import {
  bindAttachmentDraftPersistence,
  clearAttachmentDraftsForKey,
  flushAttachmentDraftsForKey,
  subscribeAttachmentDraftsForKey,
  writeAttachmentDraftsForKey,
} from "@/components/sessions/attachments/attachmentDraftMemoryStore";
import {
  resetMachinePoolSyncRuntimeForTests,
  useMachinePoolProjectionSync,
} from "@/sync/engine/machines/machinePoolSyncRuntime";
import { useWorkflowRunNowController } from "@/components/workflows/run/useWorkflowRunNowController";
import { createDesktopSecureStorageBoundary } from "@/dev/testkit/mocks/desktopSecureStorage";
import { storage } from "@/sync/domains/state/storageStore";
import { captureActiveServerAccountScopeLifetime } from "@/sync/domains/scope/activeServerAccountScope";
import {
  getAppliedActiveServerSnapshot,
  isAppliedActiveServerRuntimeAvailable,
  publishAppliedActiveServerSnapshot,
} from "@/sync/runtime/orchestration/appliedActiveServerRuntime";

async function forceGcAndSettle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    global.gc?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  global.gc?.();
}

afterEach(() => {
  resetScopedHomeActionExecutorsForTests();
  resetMachinePoolSyncRuntimeForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("w84 UI lifecycle memory leak closure pass #2", () => {
  it("U1: useWorkflowRunNowController does not leak credential subscriptions across account switches & retirements", async () => {
    let activeCredentialObservers = 0;
    const origSubscribe = homeAccountChange.subscribeHomeCredentialChange;
    vi.spyOn(homeAccountChange, "subscribeHomeCredentialChange").mockImplementation((observer) => {
      activeCredentialObservers += 1;
      const unsub = origSubscribe(observer);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        activeCredentialObservers -= 1;
        unsub();
      };
    });

    const { profileScope: prevScope, profile: prevProfile } = storage.getState();
    const prevSnapshot = getAppliedActiveServerSnapshot();
    const prevAvailability = isAppliedActiveServerRuntimeAvailable();
    const ACCOUNTS = 30;
    try {
      for (let i = 0; i < ACCOUNTS; i += 1) {
        const serverId = `wf-leak-home-${i}`;
        const accountId = `wf-leak-acct-${i}`;
        publishAppliedActiveServerSnapshot({
          serverId,
          serverUrl: `https://${serverId}.example.test`,
          generation: prevSnapshot.generation + i + 1,
        });
        storage.getState().activateProfileScope({ serverId, accountId });
        const lifetime = captureActiveServerAccountScopeLifetime();

        const hook = await renderHook(() => useWorkflowRunNowController(lifetime));
        await act(async () => {
          await hook.unmount();
        });

        replayHomeCredentialMutation({
          kind: "credentials_removed",
          serverId,
          serverUrl: `https://${serverId}.example.test`,
        });
      }
    } finally {
      storage.getState().clearProfileScope();
      storage.setState({ profileScope: prevScope, profile: prevProfile });
      publishAppliedActiveServerSnapshot(prevSnapshot, prevAvailability);
    }

    console.log(`[METRIC][U1] accounts=${ACCOUNTS} leakedCredentialObservers=${activeCredentialObservers}`);
    expect(activeCredentialObservers).toBe(0);
  });

  it("U2: attachmentDraftMemoryStore deletes idle empty & retired entries instead of leaking per-session Map entries", async () => {
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: createDesktopSecureStorageBoundary().invoke });
    const SESSIONS = 150;
    const scopeRefs: WeakRef<object>[] = [];

    await forceGcAndSettle();
    const heapBefore = process.memoryUsage().heapUsed;

    const runSessionCycle = async (i: number) => {
      const key = `w84-session-draft-${i}`;
      const scope = { serverId: `draft-home-${i}`, accountId: `draft-acct-${i}`, __pad: Buffer.alloc(16 * 1024, i & 0xff) };
      scopeRefs.push(new WeakRef(scope));
      bindAttachmentDraftPersistence(key, scope);
      const unsub = subscribeAttachmentDraftsForKey(key, () => {});
      await flushAttachmentDraftsForKey(key);
      writeAttachmentDraftsForKey(key, [
        {
          id: `att-${i}`,
          status: "pending",
          source: { kind: "memory", name: "a.txt", bytes: new Uint8Array([1, 2, 3]) },
        },
      ]);
      clearAttachmentDraftsForKey(key);
      await flushAttachmentDraftsForKey(key);
      unsub();
    };
    for (let i = 0; i < SESSIONS; i += 1) {
      await runSessionCycle(i);
    }

    await forceGcAndSettle();
    const heapAfter = process.memoryUsage().heapUsed;
    const retainedScopes = scopeRefs.filter((ref) => ref.deref() !== undefined).length;
    console.log(
      `[METRIC][U2] sessions=${SESSIONS} retainedScopeEntries=${retainedScopes} heapDeltaMB=${((heapAfter - heapBefore) / (1024 * 1024)).toFixed(2)}`,
    );

    if (typeof global.gc === "function") {
      expect(retainedScopes).toBe(0);
    }
  });

  it("U3: scopedHomeActionExecutor evicts cached Home executors on accountLeft credential departure", async () => {
    const HOMES = 150;
    const refs: WeakRef<object>[] = [];

    const runHomeCycle = (i: number) => {
      const serverId = `exec-home-${i}`;
      const scope = { serverId, accountId: `exec-acct-${i}` };
      const exec = scopedHomeActionExecutor(scope);
      refs.push(new WeakRef(exec));
      replayHomeCredentialMutation({
        kind: "credentials_removed",
        serverId,
        serverUrl: `https://${serverId}.example.test`,
      });
    };
    for (let i = 0; i < HOMES; i += 1) {
      runHomeCycle(i);
    }

    const firstFresh = scopedHomeActionExecutor({ serverId: "exec-home-0", accountId: "exec-acct-0" });
    await forceGcAndSettle();
    const retained = refs.filter((ref) => ref.deref() !== undefined).length;
    console.log(`[METRIC][U3] homes=${HOMES} retainedExecutors=${retained}`);

    expect(firstFresh).not.toBe(refs[0]?.deref());
    if (typeof global.gc === "function") {
      expect(retained).toBe(0);
    }
  });

  it("U4: workflowPinnedOutputs evicts large pinned JSON snapshots on unpin and accountLeft", async () => {
    const HOMES = 120;
    const outputRefs: WeakRef<object>[] = [];

    await forceGcAndSettle();
    const heapBefore = process.memoryUsage().heapUsed;

    const runPinCycle = (i: number) => {
      const serverId = `pin-home-${i}`;
      const scope = { serverId, accountId: `pin-acct-${i}` };
      const largeOutput = { blob: "p".repeat(64 * 1024), idx: i };
      outputRefs.push(new WeakRef(largeOutput));
      pinWorkflowOutput(scope, `wf-${i}`, {
        occurrencePath: { blockId: "step-1", scope: [] },
        output: largeOutput,
      });
      if (i % 2 === 0) {
        unpinWorkflowOutput(scope, `wf-${i}`, { blockId: "step-1", scope: [] });
        expect(readWorkflowPinnedOutputs(scope, `wf-${i}`)).toHaveLength(0);
      } else {
        replayHomeCredentialMutation({
          kind: "credentials_removed",
          serverId,
          serverUrl: `https://${serverId}.example.test`,
        });
      }
    };
    for (let i = 0; i < HOMES; i += 1) {
      runPinCycle(i);
    }

    await forceGcAndSettle();
    const heapAfter = process.memoryUsage().heapUsed;
    const retained = outputRefs.filter((ref) => ref.deref() !== undefined).length;
    console.log(
      `[METRIC][U4] homes=${HOMES} retainedPinnedOutputs=${retained} heapDeltaMB=${((heapAfter - heapBefore) / (1024 * 1024)).toFixed(2)}`,
    );

    if (typeof global.gc === "function") {
      expect(retained).toBe(0);
    }
  });

  it("U5: composerReferenceInsertion evicts departed Home suggestions on accountLeft", async () => {
    const HOMES = 150;
    const componentRefs: WeakRef<object>[] = [];
    let staleReadableCount = 0;

    await forceGcAndSettle();
    const heapBefore = process.memoryUsage().heapUsed;

    const runComposerCycle = (i: number) => {
      const serverId = `comp-home-${i}`;
      const scope = { serverId, accountId: `comp-acct-${i}` };
      const payload = Buffer.alloc(64 * 1024, i & 0xff);
      const comp = () => {
        void payload;
        return null;
      };
      componentRefs.push(new WeakRef(comp));
      recordComposerReferenceInsertion(
        scope,
        { label: `ref-${i}`, ref: `ref:${i}`, kind: "session" },
        {
          kind: "session",
          key: `k-${i}`,
          text: `ref-${i}`,
          label: `ref-${i}`,
          component: comp,
        },
      );
      replayHomeCredentialMutation({
        kind: "credentials_removed",
        serverId,
        serverUrl: `https://${serverId}.example.test`,
      });
      if (readRecentComposerReferenceInsertions(scope).length > 0) {
        staleReadableCount += 1;
      }
    };
    for (let i = 0; i < HOMES; i += 1) {
      runComposerCycle(i);
    }

    await forceGcAndSettle();
    const heapAfter = process.memoryUsage().heapUsed;
    const retained = componentRefs.filter((ref) => ref.deref() !== undefined).length;
    console.log(
      `[METRIC][U5] homes=${HOMES} staleReadable=${staleReadableCount} retainedSuggestionClosures=${retained} heapDeltaMB=${((heapAfter - heapBefore) / (1024 * 1024)).toFixed(2)}`,
    );

    expect(staleReadableCount).toBe(0);
    if (typeof global.gc === "function") {
      expect(retained).toBe(0);
    }
  });

  it("U6: machinePoolSyncRuntime deletes lifecycleByServerId snapshot when demand unmounts", async () => {
    const SERVERS = 80;
    const snapshotRefs: WeakRef<object>[] = [];

    await forceGcAndSettle();
    const heapBefore = process.memoryUsage().heapUsed;

    for (let i = 0; i < SERVERS; i += 1) {
      const serverId = `pool-leak-home-${i}`;
      const structuralFactsById = new Map<string, string>();
      for (let m = 0; m < 200; m += 1) {
        structuralFactsById.set(`machine-${i}-${m}`, `kind:${"x".repeat(128)}`);
      }
      const lifecycle = {
        structuralKey: `key-${i}`,
        structuralFactsById,
        settledPoolMemberIds: null,
        memberActivityById: new Map<string, boolean>(),
      };
      snapshotRefs.push(new WeakRef(lifecycle));

      const hook = await renderHook(() => {
        useMachinePoolProjectionSync([
          {
            serverId,
            machineLifecycle: lifecycle,
            transportEnabled: false,
            needsHydration: false,
          },
        ]);
      });
      await act(async () => {
        await hook.unmount();
      });
    }

    await forceGcAndSettle();
    const heapAfter = process.memoryUsage().heapUsed;
    const retained = snapshotRefs.filter((ref) => ref.deref() !== undefined).length;
    console.log(
      `[METRIC][U6] servers=${SERVERS} retainedLifecycleSnapshots=${retained} heapDeltaMB=${((heapAfter - heapBefore) / (1024 * 1024)).toFixed(2)}`,
    );

    if (typeof global.gc === "function") {
      expect(retained).toBe(0);
    }
  });
});
