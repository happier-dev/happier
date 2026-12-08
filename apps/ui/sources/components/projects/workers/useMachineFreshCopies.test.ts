import { createWorkspaceSyncRelationshipsListFixture } from '@/dev/testkit/harness/workspaceSyncHarness';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeWorkspaceSyncPolicyDigest, type WorkspaceSyncRelationshipV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { Modal } from '@/modal';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import {
  getWorkspaceSyncStatusSnapshot,
  resetWorkspaceSyncStatusStoreForTests,
  setWorkspaceSyncStatus,
  subscribeWorkspaceSyncStatus,
} from '@/sync/domains/sessionHandoff/workspaceSyncStatusStore';
import { TokenStorage } from '@/auth/storage/tokenStorage';

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));

const rpc = vi.hoisted(() => ({ machine: vi.fn() }));
// The daemon network is the boundary; classification, Account scope and Sync codecs are real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
  const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
  return createServerScopedMachineRpcBoundaryMock(rpc.machine);
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { storage } = await import('@/sync/domains/state/storage');
const { useMachineFreshCopies } = await import('./useMachineFreshCopies');
const { settingsParse } = await import('@/sync/domains/settings/settings');
let serverId: string;
beforeEach(async () => {
  resetWorkspaceSyncStatusStoreForTests();
  await homes.reset(); await loadSyncSingletonForTests(); rpc.machine.mockReset();
  serverId = await homes.addHome({ name: 'Copies', serverUrl: 'https://fresh-copies.test', serverIdentityId: 'srv_fresh_copies',
    accountId: 'owner', currentAccount: true });
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  // Answer the signed Account Action transport used since b64689faec4 (retire)
  // and 4ed0b0c6a2c (inspect), leaving the Action and Account owners real.
  // The receiving daemon owns native Ask since b64689faec4. Its Protocol
  // executor builds the carried review; only its final network port is replaced.
  const receiver = createActionExecutor(createActionExecutorBoundaryFixture({
    readActionsSettings: () => storage.getState().settings.actionsSettingsV1,
    projectWorkerAction: ({ actionId, input }) => rpc.machine({ method: getActionSpec(actionId).bindings!.rpcMethod!, payload: input }),
  }));
  for (const actionId of ['projects.worker.copy.inspect', 'projects.worker.copy.retire'] as const) {
    await answerExternalActionAccountForHome(homes, serverId, { actionId, machineId: 'controller', tokenEpoch: 0, requesterInvocation: 'optional',
      execute: async (input, context) => {
        const outcome = await receiver.execute(actionId, input, { surface: 'ui', authority: 'present_user',
          actionCaller: { kind: 'host' }, serverId: 'srv_fresh_copies', serverIdentityId: 'srv_fresh_copies',
          runtimeAccountId: 'owner', actionRequestId: context.requestId, externalActionTarget: context.target,
          ...(context.invocation?.presentUserConfirmation ? { presentUserConfirmation: context.invocation.presentUserConfirmation } : {}),
        });
        return outcome.ok ? outcome.result : outcome;
      },
      failure: result => actionId === 'projects.worker.copy.retire' ? readActionFailureEnvelope(result) : null,
    });
  }
});
afterEach(async () => { await homes.reset(); });

async function seed() {
  const scope = { serverId, accountId: 'owner' };
  const source = { id: 'source', serverId, machineId: 'source-machine', rootPath: '/source/project', createdAtMs: 1 };
  const target = { id: 'target', serverId, machineId: 'worker', rootPath: '/worker/project', createdAtMs: 1 };
  const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
  const relationship: WorkspaceSyncRelationshipV1 = {
    v: 1, relationshipId: 'copy', controllerMachineId: 'controller',
    alphaWorkspaceRefId: target.id, betaWorkspaceRefId: source.id, mode: 'keep_synced', enabled: true,
    contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, createdAtMs: 1, updatedAtMs: 1,
    provenance: { kind: 'worker_clean_copy', sourceWorkspaceRefId: source.id, targetWorkspaceRefId: target.id },
  };
  homes.answer(serverId, 'POST /v1/account/project-rows/list', { body: createPlainProjectAccountRowListFixture({
    workspaceRefs: [source, target], relationships: [relationship, { ...relationship, provenance: undefined, relationshipId: 'ordinary' }],
  }) });
  await act(async () => {
    storage.getState().activateProfileScope(scope);
    await storage.getState().activateSettingsScope(scope);
    storage.getState().applySettingsForScope(scope, settingsParse({}), (storage.getState().settingsVersion ?? 0) + 1);
    storage.getState().activateProjectAccountRowsScope(scope);
    storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
      workspaceRefs: [source, target], relationships: [relationship, { ...relationship, provenance: undefined, relationshipId: 'ordinary' }],
      organizations: [], revisionsByPhysicalKey: {} });
  });
  return { scope, relationship, source, target };
}

async function waiveRetirement() {
  const settings = settingsParse({ actionsSettingsV1: { v: 1, actions: {},
    approvalWaivedSurfaces: { 'projects.worker.copy.retire': ['ui'] } } });
  homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
  await act(async () => { storage.getState().applySettingsForScope({ serverId, accountId: 'owner' }, settings,
    (storage.getState().settingsVersion ?? 0) + 1); });
}

function answerFacts(lastCleanSyncAtMs: number | null = 1234, sizeBytes = 0) {
  rpc.machine.mockImplementation(async ({ method }: { method: string }) => {
    if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) return createWorkspaceSyncRelationshipsListFixture([{
      relationshipId: 'copy', controllerMachineId: 'controller', state: 'watching',
      alphaPath: '/worker/project', betaPath: '/source/project', mode: 'keep_synced',
      endpointStates: { alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
        beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 } },
      conflictCount: 0, lastCycleObservedAtMs: 9999, lastCleanSyncAtMs,
    }]);
    if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT) return { ok: true,
      preview: { targetMachineId: 'worker', workspaceRefId: 'target', rootFingerprint: 'a'.repeat(64), sizeBytes } };
    throw new Error(`unexpected_rpc:${method}`);
  });
}

describe('Machine fresh-copy model', () => {
  it('honors the public review Action policy instead of using a private preview bypass', async () => {
    const { scope } = await seed(); answerFacts();
    const settings = settingsParse({ actionsSettingsV1: { v: 1, actions: {
      'projects.worker.copy.inspect': { enabled: false },
    } } });
    homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
    await act(async () => { storage.getState().applySettingsForScope(scope, settings,
      (storage.getState().settingsVersion ?? 0) + 1); });
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    try {
      await waitForHomeGovernance(() => expect(hook.getCurrent().copies?.[0]?.lastCleanSyncAtMs).toBe(1234));
      expect(hook.getCurrent().copies?.[0]?.review).toBeNull();
      expect(rpc.machine.mock.calls.filter(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT)).toHaveLength(0);
    } finally { await hook.unmount(); }
  });
  it('reads only bound worker targets, skips eager disk-walk previews on mount, and reuses canonical workspaceSyncStatusStore (F10)', async () => {
    const { relationship } = await seed(); answerFacts();
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    expect(hook.getCurrent().copies).toHaveLength(1);
    expect(hook.getCurrent().copies?.[0]).toHaveProperty('lastCleanSyncAtMs');
    await waitForHomeGovernance(() => expect(hook.getCurrent().copies?.[0]).toMatchObject({
      source: { id: 'source' }, target: { id: 'target' }, lastCleanSyncAtMs: 1234, sizeBytes: null, review: null,
    }));
    // Zero eager committed-copy disk-walk RPCs on mount (preview runs lazily on Remove with files).
    expect(rpc.machine.mock.calls.filter(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT)).toHaveLength(0);
    await hook.unmount();

    // When a live subscriber keeps workspaceSyncStatusStore ready, mounting reuses it with 0 list RPCs.
    const statusScope = { serverId, controllerMachineId: relationship.controllerMachineId, relationshipId: relationship.relationshipId };
    rpc.machine.mockClear();
    rpc.machine.mockImplementation(async ({ method }: { method: string }) => {
      if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_WATCH) return { changed: false };
      throw new Error(`unexpected_rpc:${method}`);
    });
    setWorkspaceSyncStatus(statusScope, {
      relationshipId: relationship.relationshipId,
      controllerMachineId: relationship.controllerMachineId,
      state: 'watching',
      alphaPath: '/worker/project',
      betaPath: '/source/project',
      mode: 'keep_synced',
      endpointStates: {
        alpha: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
        beta: { connected: true, scanned: true, scanProblemCount: 0, transitionProblemCount: 0 },
      },
      conflictCount: 0,
      lastCycleObservedAtMs: 9999,
      lastCleanSyncAtMs: 5678,
    });
    const unsubscribeLive = subscribeWorkspaceSyncStatus(statusScope, () => {});
    const warm = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    try {
      await waitForHomeGovernance(() => expect(warm.getCurrent().copies?.[0]?.lastCleanSyncAtMs).toBe(5678));
      expect(rpc.machine.mock.calls.filter(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST)).toHaveLength(0);
      expect(rpc.machine.mock.calls.filter(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT)).toHaveLength(0);
    } finally {
      await warm.unmount();
      unsubscribeLive();
    }
  });

  it('re-fetches fresh status on unmount and remount when no live subscriber keeps workspaceSyncStatusStore current (F10)', async () => {
    await seed();
    answerFacts(1234);
    const first = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    try {
      await waitForHomeGovernance(() => expect(first.getCurrent().copies?.[0]?.lastCleanSyncAtMs).toBe(1234));
    } finally {
      await first.unmount();
    }

    // Without a live subscriber, remounting must fetch fresh status from the daemon instead of reading stale lastCleanSyncAtMs.
    rpc.machine.mockClear();
    answerFacts(9876);
    const second = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    try {
      await waitForHomeGovernance(() => expect(second.getCurrent().copies?.[0]?.lastCleanSyncAtMs).toBe(9876));
      expect(rpc.machine.mock.calls.filter(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST)).toHaveLength(1);
    } finally {
      await second.unmount();
    }
  });

  it('returns null lastCleanSyncAtMs when refresh fails instead of substituting a previous status (F10)', async () => {
    await seed();
    answerFacts(1234);
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    try {
      await waitForHomeGovernance(() => expect(hook.getCurrent().copies?.[0]?.lastCleanSyncAtMs).toBe(1234));
      rpc.machine.mockImplementation(async ({ method }: { method: string }) => {
        if (method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST) {
          throw new Error('daemon_unreachable');
        }
        throw new Error(`unexpected_rpc:${method}`);
      });
      await act(async () => { hook.getCurrent().refresh(); });
      await waitForHomeGovernance(() => expect(hook.getCurrent().copies?.[0]?.lastCleanSyncAtMs).toBeNull());
    } finally {
      await hook.unmount();
    }
  });

  it('clears workspaceSyncStatusStore entries for a Home when the Account leaves (F10)', async () => {
    const { relationship } = await seed();
    const statusScope = { serverId, controllerMachineId: relationship.controllerMachineId, relationshipId: relationship.relationshipId };
    const otherHomeScope = { serverId: 'other-home', controllerMachineId: 'other-controller', relationshipId: 'other-copy' };
    setWorkspaceSyncStatus(statusScope, {
      relationshipId: relationship.relationshipId,
      controllerMachineId: relationship.controllerMachineId,
      state: 'watching',
      alphaPath: '/worker/project',
      betaPath: '/source/project',
      mode: 'keep_synced',
      endpointStates: { alpha: null, beta: null },
      conflictCount: 0,
      lastCycleObservedAtMs: 9999,
      lastCleanSyncAtMs: 4321,
    });
    setWorkspaceSyncStatus(otherHomeScope, {
      relationshipId: otherHomeScope.relationshipId,
      controllerMachineId: otherHomeScope.controllerMachineId,
      state: 'watching',
      alphaPath: '/other/alpha',
      betaPath: '/other/beta',
      mode: 'keep_synced',
      endpointStates: { alpha: null, beta: null },
      conflictCount: 0,
      lastCycleObservedAtMs: 9999,
      lastCleanSyncAtMs: 7777,
    });
    expect(getWorkspaceSyncStatusSnapshot(statusScope).status?.lastCleanSyncAtMs).toBe(4321);

    await TokenStorage.removeCredentialsForServerUrl('https://fresh-copies.test', { serverId });

    expect(getWorkspaceSyncStatusSnapshot(statusScope)).toEqual({ phase: 'idle', status: null, error: null });
    expect(getWorkspaceSyncStatusSnapshot(otherHomeScope).status?.lastCleanSyncAtMs).toBe(7777);
  });

  it('keeps unavailable distinct from empty and never substitutes last checked or guessed size', async () => {
    const { scope } = await seed(); answerFacts(null);
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    expect(hook.getCurrent().copies?.[0]).toHaveProperty('lastCleanSyncAtMs');
    await waitForHomeGovernance(() => expect(hook.getCurrent().copies?.[0]).toMatchObject({ lastCleanSyncAtMs: null }));
    await act(async () => { storage.getState().setProjectAccountRowsStatusForScope(scope, 'loading'); });
    expect(hook.getCurrent().copies).toBeNull();
    expect(hook.getCurrent().loading).toBe(true);
    await act(async () => { storage.getState().setProjectAccountRowsStatusForScope(scope, 'locked'); });
    expect(hook.getCurrent().copies).toBeNull();
    expect(hook.getCurrent().loading).toBe(false);
    await act(async () => {
      storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
        workspaceRefs: [], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
    });
    expect(hook.getCurrent().copies).toEqual([]);
    expect(hook.getCurrent().loading).toBe(false);
    await hook.unmount();
  });

  it('continues Ask-first through native confirmation until a retirement receipt removes the row', async () => {
    await seed(); answerFacts();
    await homes.requireUiApproval(serverId, 'projects.worker.copy.retire');
    // a4a360ea3cc routes explicit UI Ask through the native presenter, without an Inbox Artifact.
    const { createDeferred } = await import('@/dev/testkit');
    const confirmationEntered = createDeferred<void>();
    let answer: ((confirmed: boolean) => void) | undefined;
    const confirm = vi.spyOn(Modal, 'confirm').mockImplementation(() => new Promise(resolve => { answer = resolve; confirmationEntered.resolve(); }));
    const readFacts = rpc.machine.getMockImplementation()!;
    rpc.machine.mockImplementation(async input => input.method === 'projects.worker.copy.retire'
      ? { status: 'retired' } : await readFacts(input));
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    await waitForHomeGovernance(() => expect(hook.getCurrent().copies?.[0]?.lastCleanSyncAtMs).toBe(1234));
    const factReads = () => rpc.machine.mock.calls.filter(([input]) =>
      input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST
      || input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT).length;
    const readsBeforeConfirmation = factReads();
    let pending: Promise<void> | undefined;
    try {
      await act(async () => { pending = hook.getCurrent().remove(hook.getCurrent().copies![0]!); });
      await Promise.race([confirmationEntered.promise, pending]);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(hook.getCurrent().approvalId).toBeNull();
      expect(homes.artifacts(serverId).list()).toEqual([]);
      expect(hook.getCurrent().busy).toBe(true);
      expect(hook.getCurrent().copies).toHaveLength(1);
      expect(rpc.machine.mock.calls.filter(([input]) => input.method === 'projects.worker.copy.retire')).toHaveLength(0);
      expect(factReads() - readsBeforeConfirmation).toBe(0);
      await act(async () => { answer!(true); await pending; });
      expect(hook.getCurrent().copies).toEqual([]);
      expect(rpc.machine.mock.calls.filter(([input]) => input.method === 'projects.worker.copy.retire')).toHaveLength(1);
      expect(confirm).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => { answer?.(false); await pending; });
      await hook.unmount();
    }
  });

  it('honors waived Action approval without a second local confirmation and omits files removal', async () => {
    const { relationship } = await seed(); answerFacts();
    await waiveRetirement();
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
    const readFacts = rpc.machine.getMockImplementation()!;
    rpc.machine.mockImplementation(async input => input.method === 'projects.worker.copy.retire'
      ? { status: 'retired' } : await readFacts(input));
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    await act(async () => { await hook.getCurrent().remove(hook.getCurrent().copies![0]!); });
    expect(hook.getCurrent().copies).toEqual([]);
    const writes = rpc.machine.mock.calls.filter(([input]) => input.method === 'projects.worker.copy.retire');
    expect(writes.map(([input]) => input.payload)).toEqual([{
      workspace: { serverId, refId: 'source' }, machineId: 'controller', expectedRelationship: relationship,
    }]);
    expect(confirm).not.toHaveBeenCalled();
    await hook.unmount();
  });

  it('rejects repeated removal in the pending mutation lifetime and accepts renewed intent after settlement', async () => {
    await seed(); answerFacts(); await waiveRetirement();
    const readFacts = rpc.machine.getMockImplementation()!;
    const receipts: Array<() => void> = [];
    rpc.machine.mockImplementation(async input => input.method === 'projects.worker.copy.retire'
      ? await new Promise(resolve => receipts.push(() => resolve({ ok: false, error: 'in_use',
          errorCode: 'workspace_sync_relationship_in_use' })))
      : await readFacts(input));
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    const pending: Promise<void>[] = [];
    try {
      // Two calls before React commits must still share the existing pending interaction.
      await act(async () => {
        const copy = hook.getCurrent().copies![0]!;
        pending.push(hook.getCurrent().remove(copy), hook.getCurrent().remove(copy));
      });
      await waitForHomeGovernance(() => expect(receipts.length).toBeGreaterThan(0));
      expect(receipts).toHaveLength(1);
      await act(async () => { receipts.forEach(receipt => receipt()); await Promise.all(pending); });
      expect(hook.getCurrent().busy).toBe(false);
      expect(hook.getCurrent().copies).toHaveLength(1);
      await act(async () => { pending.push(hook.getCurrent().remove(hook.getCurrent().copies![0]!)); });
      await waitForHomeGovernance(() => expect(receipts).toHaveLength(2));
      await act(async () => { receipts[1]!(); await pending.at(-1); });
    } finally {
      await act(async () => { receipts.forEach(receipt => receipt()); await Promise.all(pending); });
      await hook.unmount();
    }
  });

  it('rejects another removal while native confirmation is pending, then permits renewed intent after decline', async () => {
    await seed(); answerFacts();
    await homes.requireUiApproval(serverId, 'projects.worker.copy.retire');
    const answers: Array<(confirmed: boolean) => void> = [];
    const confirm = vi.spyOn(Modal, 'confirm').mockImplementation(() => new Promise(resolve => { answers.push(resolve); }));
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    await waitForHomeGovernance(() => expect(hook.getCurrent().copies?.[0]?.lastCleanSyncAtMs).toBe(1234));
    let pending: Promise<void> | null = null;
    try {
      await act(async () => { pending = hook.getCurrent().remove(hook.getCurrent().copies![0]!); });
      await waitForHomeGovernance(() => expect(confirm).toHaveBeenCalledTimes(1));
      let repeatedSettled = false;
      await act(async () => { void hook.getCurrent().remove(hook.getCurrent().copies![0]!).then(() => { repeatedSettled = true; }); });
      await waitForHomeGovernance(() => expect(repeatedSettled).toBe(true));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(hook.getCurrent().busy).toBe(true);
      await act(async () => { answers[0]!(false); await pending; });
      expect(hook.getCurrent().busy).toBe(false);
      expect(hook.getCurrent().copies).toHaveLength(1);
      await act(async () => { pending = hook.getCurrent().remove(hook.getCurrent().copies![0]!); });
      await waitForHomeGovernance(() => expect(confirm).toHaveBeenCalledTimes(2));
      await act(async () => { answers[1]!(false); await pending; });
      expect(hook.getCurrent().busy).toBe(false);
      expect(hook.getCurrent().copies).toHaveLength(1);
      expect(homes.artifacts(serverId).list()).toEqual([]);
      expect(rpc.machine.mock.calls.filter(([input]) => input.method === 'projects.worker.copy.retire')).toHaveLength(0);
    } finally {
      await act(async () => { answers.forEach(answer => answer(false)); await pending; });
      await hook.unmount();
    }
  });

  it('gets the exact current preview for explicitly selected files removal', async () => {
    await seed(); answerFacts(); vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    await waiveRetirement();
    const readFacts = rpc.machine.getMockImplementation()!;
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    await waitForHomeGovernance(() => expect(hook.getCurrent().copies?.[0]?.lastCleanSyncAtMs).toBe(1234));
    expect(rpc.machine.mock.calls.filter(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT)).toHaveLength(0);
    rpc.machine.mockImplementation(async input => input.method === 'projects.worker.copy.retire'
      ? { status: 'retired' } : input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT
        ? { ok: true, preview: { targetMachineId: 'worker', workspaceRefId: 'target', rootFingerprint: 'b'.repeat(64), sizeBytes: 42 } }
        : await readFacts(input));
    await act(async () => { await hook.getCurrent().remove(hook.getCurrent().copies![0]!, { removeFiles: true }); });
    const writes = rpc.machine.mock.calls.filter(([input]) => input.method === 'projects.worker.copy.retire');
    expect(writes.map(([input]) => input.payload.removeTargetCopy)).toEqual([{ workspaceRefId: 'target', rootFingerprint: 'b'.repeat(64) }]);
    expect(hook.getCurrent().copies).toEqual([]);
    await hook.unmount();
  });

  it.each([
    ...(['machine_stopped', 'machine_suspended', 'machine_offline'] as const).map(reason => ({
      errorCode: 'target_unavailable', details: { reason, requiredFact: 'machine_online', remedy: 'reconnect_machine' }, kind: 'failed',
    })),
    { errorCode: 'target_unavailable', details: {}, kind: 'failed' },
    { errorCode: 'indeterminate', details: { kind: 'outcomeUnknown' }, kind: 'unknown' },
    { errorCode: 'workspace_sync_relationship_in_use', details: { dependencies: [{ workspaceRefId: 'target', operationId: 'busy', state: 'running' }] }, kind: 'in_use' },
  ])('retains and refreshes $kind without repeating retirement', async failure => {
    await seed(); answerFacts(); vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    await waiveRetirement();
    const readFacts = rpc.machine.getMockImplementation()!;
    rpc.machine.mockImplementation(async input => input.method === 'projects.worker.copy.retire'
      ? { ok: false, error: failure.errorCode, errorCode: failure.errorCode, details: failure.details } : await readFacts(input));
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    rpc.machine.mockClear();
    await act(async () => { await hook.getCurrent().remove(hook.getCurrent().copies![0]!); });
    expect(hook.getCurrent().copies).toHaveLength(1);
    expect(hook.getCurrent().notices.get('copy')).toMatchObject({ kind: failure.kind, failure: { details: failure.details } });
    expect(hook.getCurrent().copies![0]!.relationship.controllerMachineId).toBe('controller');
    await waitForHomeGovernance(() => expect(rpc.machine.mock.calls.some(([input]) => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_RELATIONSHIPS_LIST)).toBe(true));
    expect(rpc.machine.mock.calls.filter(([input]) => input.method === 'projects.worker.copy.retire')).toHaveLength(1);
    await hook.unmount();
  });

  it('refuses explicit byte removal when the committed-copy preview is unavailable', async () => {
    await seed(); answerFacts(); vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    await waiveRetirement();
    const readFacts = rpc.machine.getMockImplementation()!;
    rpc.machine.mockImplementation(async input => input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT
      ? { ok: false, errorCode: 'workspace_copy_not_owned' }
      : input.method === 'projects.worker.copy.retire' ? { status: 'retired' } : await readFacts(input));
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    await waitForHomeGovernance(() => expect(hook.getCurrent().copies?.[0]).toMatchObject({
      lastCleanSyncAtMs: 1234, sizeBytes: null, review: null,
    }));
    await act(async () => { await hook.getCurrent().remove(hook.getCurrent().copies![0]!, { removeFiles: true }); });
    expect(hook.getCurrent().copies).toHaveLength(1);
    expect(rpc.machine.mock.calls.filter(([input]) => input.method === 'projects.worker.copy.retire')).toHaveLength(0);
    await hook.unmount();
  });

  it('keeps the captured target inspectable after definition retirement, without repeating file removal', async () => {
    const { scope, source, target } = await seed(); answerFacts(); await waiveRetirement();
    const readFacts = rpc.machine.getMockImplementation()!;
    let retired = false;
    rpc.machine.mockImplementation(async input => {
      if (input.method === 'projects.worker.copy.retire') {
        retired = true;
        return { ok: false, errorCode: 'workspace_copy_removal_unknown', error: 'unknown', details: { kind: 'outcomeUnknown' } };
      }
      // The real preview requires the definition to remain current. Retired graph custody refuses.
      if (retired && input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT)
        throw new Error('bootstrap_definition_conflict');
      return await readFacts(input);
    });
    const hook = await renderHook((machineId: string) => useMachineFreshCopies(serverId, machineId), { initialProps: 'worker' });
    try {
      await act(async () => { await hook.getCurrent().remove(hook.getCurrent().copies![0]!, { removeFiles: true }); });
      await act(async () => {
        storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
          workspaceRefs: [source, target], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
      });
      expect(hook.getCurrent().copies).toEqual([]);
      expect(hook.getCurrent().notices.get('copy')).toMatchObject({ kind: 'unknown', filesUnknown: true,
        targetRootPath: '/worker/project' });
      rpc.machine.mockClear();
      await act(async () => { hook.getCurrent().refresh(); });
      await waitForHomeGovernance(() => expect(rpc.machine.mock.calls.some(([input]) =>
        input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT
        && input.payload.targetWorkspaceRefId === 'target')).toBe(true));
      expect(rpc.machine.mock.calls.filter(([input]) => input.method === 'projects.worker.copy.retire')).toEqual([]);
      expect(hook.getCurrent().notices.get('copy')?.filesUnknown).toBe(true);
      await act(async () => { hook.getCurrent().dismissNotice('copy'); });
      expect(hook.getCurrent().notices.size).toBe(0);
    } finally { await hook.unmount(); }
  });

  it('retires the previous Machine warning when its captured observation lifetime ends', async () => {
    await seed(); answerFacts(); await waiveRetirement();
    const readFacts = rpc.machine.getMockImplementation()!;
    rpc.machine.mockImplementation(async input => input.method === 'projects.worker.copy.retire'
      ? { ok: false, errorCode: 'workspace_copy_removal_unknown', error: 'unknown',
          details: { kind: 'outcomeUnknown' } }
      : await readFacts(input));
    const hook = await renderHook((machineId: string) => useMachineFreshCopies(serverId, machineId), { initialProps: 'worker' });
    try {
      await act(async () => { await hook.getCurrent().remove(hook.getCurrent().copies![0]!, { removeFiles: true }); });
      expect(hook.getCurrent().notices.get('copy')).toBeTruthy();
      await hook.rerender('other-worker');
      expect(hook.getCurrent().notices.size).toBe(0);
      await hook.rerender('worker');
      expect(hook.getCurrent().notices.size).toBe(0);
    } finally { await hook.unmount(); }
  });

  it('retains independent file-removal outcomes when a second copy is removed', async () => {
    const { scope, source, target, relationship } = await seed(); answerFacts(); await waiveRetirement();
    const secondTarget = { ...target, id: 'target-2', rootPath: '/worker/second-project' };
    const secondRelationship: WorkspaceSyncRelationshipV1 = { ...relationship, relationshipId: 'copy-2',
      alphaWorkspaceRefId: secondTarget.id,
      provenance: { kind: 'worker_clean_copy', sourceWorkspaceRefId: source.id, targetWorkspaceRefId: secondTarget.id } };
    await act(async () => {
      storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
        workspaceRefs: [source, target, secondTarget], relationships: [relationship, secondRelationship],
        organizations: [], revisionsByPhysicalKey: {} });
    });
    const readFacts = rpc.machine.getMockImplementation()!;
    const retiredTargets = new Set<string>();
    rpc.machine.mockImplementation(async input => {
      if (input.method === 'projects.worker.copy.retire') {
        retiredTargets.add(input.payload.removeTargetCopy.workspaceRefId);
        return { ok: false, errorCode: 'workspace_copy_removal_unknown', error: 'unknown', details: { kind: 'outcomeUnknown' } };
      }
      if (input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT) {
        if (retiredTargets.has(input.payload.targetWorkspaceRefId)) throw new Error('bootstrap_definition_conflict');
        return { ok: true, preview: { targetMachineId: 'worker', workspaceRefId: input.payload.targetWorkspaceRefId,
          rootFingerprint: 'a'.repeat(64), sizeBytes: 4 } };
      }
      return await readFacts(input);
    });
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    try {
      await act(async () => { await hook.getCurrent().remove(hook.getCurrent().copies![0]!, { removeFiles: true }); });
      await act(async () => { await hook.getCurrent().remove(hook.getCurrent().copies![1]!, { removeFiles: true }); });
      await act(async () => {
        storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
          workspaceRefs: [source, target, secondTarget], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
      });
      expect([...hook.getCurrent().notices.values()]).toEqual(expect.arrayContaining([
        expect.objectContaining({ relationshipId: 'copy', targetRootPath: '/worker/project', filesUnknown: true }),
        expect.objectContaining({ relationshipId: 'copy-2', targetRootPath: '/worker/second-project', filesUnknown: true }),
      ]));
      await act(async () => { hook.getCurrent().dismissNotice('copy'); });
      expect([...hook.getCurrent().notices.values()]).toEqual([
        expect.objectContaining({ relationshipId: 'copy-2', filesUnknown: true }),
      ]);
      expect(rpc.machine.mock.calls.filter(([input]) => input.method === 'projects.worker.copy.retire')).toHaveLength(2);
    } finally { await hook.unmount(); }
  });

  it('updates uncertain removal to observed files remaining only when the current relationship can still be inspected', async () => {
    await seed(); answerFacts(); await waiveRetirement();
    const readFacts = rpc.machine.getMockImplementation()!;
    let attempted = false;
    let canInspect = false;
    rpc.machine.mockImplementation(async input => {
      if (input.method === 'projects.worker.copy.retire') {
        attempted = true;
        return { ok: false, errorCode: 'workspace_copy_removal_unknown', error: 'unknown', details: { kind: 'outcomeUnknown' } };
      }
      if (attempted && !canInspect && input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT)
        return { ok: false, errorCode: 'workspace_copy_not_owned' };
      return await readFacts(input);
    });
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    try {
      await act(async () => { await hook.getCurrent().remove(hook.getCurrent().copies![0]!, { removeFiles: true }); });
      expect(hook.getCurrent().notices.get('copy')?.filesUnknown).toBe(true);
      canInspect = true;
      await act(async () => { hook.getCurrent().refresh(); });
      await waitForHomeGovernance(() => expect(hook.getCurrent().notices.get('copy')).toMatchObject({
        filesUnknown: false, filesPresent: true, text: 'projectWorkers.removeFilesRemain',
      }));
      expect(hook.getCurrent().copies).toHaveLength(1);
      expect(rpc.machine.mock.calls.filter(([input]) => input.method === 'projects.worker.copy.retire')).toHaveLength(1);
    } finally { await hook.unmount(); }
  });

  it('preserves structured details and failureCause when copy preview fails before retire', async () => {
    await seed(); answerFacts(); await waiveRetirement();
    const workspaceSyncOps = await import('@/sync/ops/workspaceSync');
    const structuredFailure = {
      ok: false as const,
      errorCode: 'target_unavailable',
      error: 'target_unavailable',
      details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' },
      failureCause: { phase: 'daemon.rpc', errorClass: 'RpcError', errorCode: 'target_unavailable' },
    };
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    try {
      await waitForHomeGovernance(() => expect(hook.getCurrent().copies?.[0]?.lastCleanSyncAtMs).toBe(1234));
      const previewSpy = vi.spyOn(workspaceSyncOps, 'getWorkspaceSyncCommittedCopyPreview')
        .mockResolvedValueOnce(structuredFailure as unknown as Awaited<ReturnType<typeof workspaceSyncOps.getWorkspaceSyncCommittedCopyPreview>>);
      await act(async () => { await hook.getCurrent().remove(hook.getCurrent().copies![0]!, { removeFiles: true }); });
      expect(previewSpy).toHaveBeenCalled();
      expect(hook.getCurrent().notices.get('copy')).toMatchObject({
        kind: 'failed',
        failure: {
          errorCode: 'target_unavailable',
          details: structuredFailure.details,
          failureCause: structuredFailure.failureCause,
        },
      });
      expect(rpc.machine.mock.calls.filter(([input]) => input.method === 'projects.worker.copy.retire')).toHaveLength(0);
    } finally { await hook.unmount(); }
  });

  it('classifies workspace_copy_removal_unknown as unknown with filesUnknown even without details.kind', async () => {
    await seed(); answerFacts(); await waiveRetirement();
    const readFacts = rpc.machine.getMockImplementation()!;
    let attempted = false;
    rpc.machine.mockImplementation(async input => {
      if (input.method === 'projects.worker.copy.retire') {
        attempted = true;
        return { ok: false, errorCode: 'workspace_copy_removal_unknown', error: 'unknown' };
      }
      if (attempted && input.method === RPC_METHODS.DAEMON_WORKSPACE_SYNC_COMMITTED_COPY_INSPECT) {
        return { ok: false, errorCode: 'workspace_copy_not_owned' };
      }
      return await readFacts(input);
    });
    const hook = await renderHook(() => useMachineFreshCopies(serverId, 'worker'));
    try {
      await act(async () => { await hook.getCurrent().remove(hook.getCurrent().copies![0]!, { removeFiles: true }); });
      expect(hook.getCurrent().notices.get('copy')).toMatchObject({
        kind: 'unknown',
        filesUnknown: true,
        text: 'projectWorkers.removeFilesUnknown',
      });
    } finally { await hook.unmount(); }
  });
});
