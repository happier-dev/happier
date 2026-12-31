import { act } from 'react-test-renderer';
import * as React from 'react';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeWorkspaceSyncPolicyDigest, WorkspaceSyncRelationshipV1Schema, type WorkspaceSyncRelationshipV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { LocalServiceLaunchTargetV1Schema, type LocalServiceLaunchTargetV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RpcError, RPC_ERROR_CODES, MACHINE_RPC_TIMEOUT_ERROR_CODE } from '@happier-dev/protocol/rpcErrors';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { createLocalServiceInventoryState } from '@/sync/domains/local/services/inventory/store';
import type { LocalServiceLauncherSnapshotClientInput } from '@/sync/domains/local/services/launch/api';
import { getLocalServiceLauncherState, invalidateLocalServiceLauncherStore, readLocalServiceLauncherStore, publishLocalServiceLauncherSnapshot, resetLocalServiceLauncherStoreForTests } from '@/sync/domains/local/services/launch/sharedStore';
import { resetLocalServiceInventoryStoreForTests } from '@/sync/domains/local/services/inventory/sharedStore';
import { useLocalServiceLiveFeeds } from './useLocalServiceLiveFeeds';
import { buildLocalServiceRows } from '@/sync/domains/local/services/serviceRow';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { clearMachineRequestReachabilityForMachine } from '@/sync/domains/machines/reachability/machineReachability';

const remote = vi.hoisted(() => vi.fn());
const alert = vi.hoisted(() => vi.fn());
// Host renderer uses the real web adapter for the native haptic boundary.
vi.mock('@/components/ui/theme/haptics', () => import('@/components/ui/theme/haptics.web'));
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ spies: { alert } }).module;
});
// Only the daemon transport is replaced; accepted topology, observation and both stores stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: remote }));
let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
afterEach(async () => { await home?.dispose(); home = undefined; resetLocalServiceLauncherStoreForTests(); resetLocalServiceInventoryStoreForTests();
  storage.getState().clearProjectAccountRowsScope(); remote.mockReset(); alert.mockReset(); });

async function readCatalogBinding(serverId: string) {
  const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
  const resolved = await resolveServerCredentialAccountScope(serverId);
  if (resolved.kind !== 'bound' || !resolved.credentialKey) throw new Error('Expected the fixture Home credential binding');
  return { serverId: resolved.scope.serverId, accountId: resolved.scope.accountId, credentialKey: resolved.credentialKey };
}

describe('Project Services source feed plus actual native binding', () => {
  it('checks requester Services again without retrying the admitted unavailable Machine scan', async () => {
    home = await createPlainArtifactHomeFixture('https://requester-services-refresh.test');
    const serverId = home.home.id;
    let launcherReads = 0;
    let broadReads = 0;
    let broadWatches = 0;
    remote.mockImplementation(async ({ method, machineId, payload }: { method: string; machineId: string;
      payload: { launcherProjection?: unknown } }) => {
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) {
        launcherReads++;
        return { protocolVersion: 1, snapshot: { v: 1, machineId, updatedAt: launcherReads, targets: [],
          worktreePorts: { rootPath: '/repo', declaredSlots: 2, result: { kind: 'ready', assignment: { ports: [4100 + launcherReads], listenerPorts: {} } } } } };
      }
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH && payload.launcherProjection) return new Promise(() => {});
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) broadWatches++;
      broadReads++;
      throw new RpcError('Inventory scope unavailable', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
    });
    const hook = await renderHook(() => useLocalServiceLiveFeeds({ machineId: 'worker', serverId,
      workspaceRoot: '/repo', scope: 'workspace' }));
    try {
      await vi.waitFor(() => expect(hook.getCurrent().launcherState?.updatedAt).not.toBeNull());
      await vi.waitFor(() => expect(hook.getCurrent().inventoryState.refreshState).toBe('unavailable'));
      expect(broadWatches).toBe(0);
      const readsBeforeRefresh = broadReads;
      await act(async () => { await hook.getCurrent().refresh?.(); });
      await vi.waitFor(() => expect(launcherReads).toBe(2));
      expect(hook.getCurrent().launcherState?.worktreePorts?.result).toMatchObject({ assignment: { ports: [4102] } });
      expect(hook.getCurrent()).toMatchObject({ worktreePortSlots: 2 });
      expect(broadReads).toBe(readsBeforeRefresh);
      expect(broadWatches).toBe(0);
      expect(alert).not.toHaveBeenCalled();
    } finally { await hook.unmount(); }
  });

  it('shares canonical controller demand and current Action publication for an admitted Project Home alias', async () => {
    home = await createPlainArtifactHomeFixture('https://project-services-alias.test', { handleRequest: async path =>
      path === '/v1/machines?includeRevoked=true&daemonStateScope=active' ? Response.json([{ id: 'source', revokedAt: null, replacedByMachineId: null }]) : null });
    const { setServerProfileIdentityForUrl, resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { resolveAuthCredentialsScopeKey } = await import('@/auth/storage/resolveAuthCredentialsScopeKey');
    const { createLocalServicesRuntimeActionExecutor } = await import('@/sync/domains/local/services/actions/runtimeActionExecutor');
    const { fetchLocalServiceLauncherSnapshotViaMachineRpc } = await import('@/sync/domains/local/services/launch/machineRpc');
    const identified = await setServerProfileIdentityForUrl(home.home.serverUrl, 'srv_project_services_alias');
    if (!identified?.serverIdentityId) throw new Error('Expected the actual Home identity owner to admit its portable alias');
    const canonicalServerId = resolveServerProfileScopeIdForIdentifier(identified.id);
    const serverId = identified.id === canonicalServerId ? identified.serverIdentityId : identified.id;
    expect(serverId).not.toBe(canonicalServerId);
    expect(resolveServerProfileScopeIdForIdentifier(serverId)).toBe(canonicalServerId);
    const account = await captureLazyActionAccountContext(serverId);
    const scope = account.accountLifetime.scope;
    storage.setState({ profileScope: scope });
    const source = { id: 'source-ref', machineId: 'source', serverId, rootPath: '/source', createdAtMs: 1 };
    storage.getState().activateProjectAccountRowsScope(scope);
    storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
      workspaceRefs: [source], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
    const declaration = LocalServiceLaunchTargetV1Schema.parse({ id: 'source-service', source: 'managed_service', machineId: source.machineId,
      workspaceId: source.id, workspace: { serverId, machineId: source.machineId, workspaceId: source.id, rootPath: source.rootPath },
      declaration: { workspaceRefId: source.id, selection: { kind: 'manifest', name: 'web' } }, cwd: source.rootPath,
      title: 'web', confidence: 'high', state: 'available', serviceState: 'stopped', actions: ['start'] });
    const actual = LocalServiceLaunchTargetV1Schema.parse({ ...declaration, id: 'native-instance',
      sourceClass: { kind: 'managed_service', managedServiceId: 'native-instance' }, serviceState: 'healthy',
      state: 'available', unavailableReason: undefined, readiness: 'ready', actions: ['manage'] });
    const watchSignals: AbortSignal[] = [];
    const observationSignals: AbortSignal[] = [];
    let running = false;
    let failNativeRead = false;
    remote.mockImplementation(async ({ method, machineId, payload, signal }: {
      method: string; machineId: string; payload: { projection?: 'managed_bindings'; observationOnly?: true }; signal: AbortSignal;
    }) => {
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) {
        // The cancellation-owned demand observation is a separate request (363303bc81);
        // count it apart from the value watch so either one duplicating still fails.
        (payload.observationOnly ? observationSignals : watchSignals).push(signal);
        return new Promise(() => {});
      }
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) {
        if (failNativeRead && payload.projection) throw new Error('Native read unavailable');
        return { protocolVersion: 1, snapshot: { v: 1, machineId, updatedAt: running ? 2 : 1,
          targets: payload.projection ? running ? [actual] : [] : [declaration] } };
      }
      return { protocolVersion: 1, snapshot: { v: 1, machineId, generatedAt: 1, refreshState: 'idle', entries: [], diagnostics: [] } };
    });
    const hook = await renderHook(() => useLocalServiceLiveFeeds({ machineId: source.machineId, serverId,
      workspaceRefId: source.id, workspaceRoot: source.rootPath, scope: 'workspace' }));
    const readRows = () => buildLocalServiceRows({ inventoryRows: [],
      launchTargets: [...hook.getCurrent().launcherState!.targetsById.values()],
      rowIdsByTargetId: hook.getCurrent().launcherState?.rowIdsByTargetId, sessionId: null, scope: 'workspace' });
    try {
      await vi.waitFor(() => expect(readRows()[0]).toMatchObject({ status: 'stopped', primaryAction: { kind: 'start' } }));
      // Broad inventory, SOURCE declarations and native managed bindings each
      // own one qualified value watch; the demand observation is separate.
      expect(watchSignals).toHaveLength(3);
      expect(observationSignals).toHaveLength(1);
      running = true;
      const execute = createLocalServicesRuntimeActionExecutor({
        catalogBinding: { lifetime: account.accountLifetime, credentialKey: resolveAuthCredentialsScopeKey(account.credentials) },
        fetchLauncherSnapshot: fetchLocalServiceLauncherSnapshotViaMachineRpc,
      });
      await act(async () => { await execute({ actionId: 'localServices.launcher.snapshot',
        input: { machineId: source.machineId, scope: 'workspace', workspaceRoot: source.rootPath }, context: { serverId } }); });
      await vi.waitFor(() => expect(readRows()[0]).toMatchObject({ id: declaration.id, status: 'running', target: actual }));
      expect(watchSignals).toHaveLength(3);
      expect(storage.getState().projectAccountRows?.workspaceRefs[0]?.serverId).toBe(serverId);
      const lastKnownRow = readRows()[0];
      const bindingKey = { ...await readCatalogBinding(serverId), machineId: source.machineId,
        scope: 'workspace' as const, workspaceRoot: source.rootPath, projection: 'managed_bindings' as const };
      failNativeRead = true;
      await act(async () => {
        invalidateLocalServiceLauncherStore(bindingKey);
        await readLocalServiceLauncherStore(bindingKey);
      });
      await vi.waitFor(() => expect(getLocalServiceLauncherState(bindingKey).refreshStatus).toBe('error'));
      await flushHookEffects();
      expect(readRows()[0]).toEqual(lastKnownRow);
    } finally { await hook.unmount(); account.dispose(); }
    expect(watchSignals.every(signal => signal.aborted)).toBe(true);
  });

  it.each(['watch', 'home-reconnect', 'home-reconnect-invalid', 'daemon-restart', 'visibility'] as const)('updates a mounted stopped declaration after an external Start (%s)', async recovery => {
    let holdCensus = false;
    let censusReads = 0;
    const census = createDeferred<Response>();
    const machineRows = () => Response.json([{ id: 'source', revokedAt: null, replacedByMachineId: null }]);
    home = await createPlainArtifactHomeFixture('https://project-services-external-start.test', { handleRequest: async path => {
      if (path !== '/v1/machines?includeRevoked=true&daemonStateScope=active') return null;
      censusReads++;
      return holdCensus ? census.promise : machineRows();
    } });
    const serverId = home.home.id;
    const scope = { serverId, accountId: 'artifact-account' };
    const source = { id: 'source-ref', machineId: 'source', serverId, rootPath: '/source', createdAtMs: 1 };
    storage.getState().activateProjectAccountRowsScope(scope);
    storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
      workspaceRefs: [source], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
    const declaration = LocalServiceLaunchTargetV1Schema.parse({ id: 'source-service', source: 'managed_service', machineId: source.machineId,
      workspaceId: source.id, workspace: { serverId, machineId: source.machineId, workspaceId: source.id, rootPath: source.rootPath },
      declaration: { workspaceRefId: source.id, selection: { kind: 'manifest', name: 'web' } }, cwd: source.rootPath,
      title: 'web', confidence: 'high', state: 'available', serviceState: 'stopped', actions: ['start'] });
    const actual = LocalServiceLaunchTargetV1Schema.parse({ ...declaration, id: 'native-instance',
      sourceClass: { kind: 'managed_service', managedServiceId: 'native-instance' }, serviceState: 'healthy',
      state: 'available', unavailableReason: undefined, readiness: 'ready', actions: ['manage'] });
    const watches: Array<(value: unknown) => void> = [];
    const watchSignals: AbortSignal[] = [];
    let running = false;
    let sourceGeneration = 1;
    let holdReopen = false;
    let failBindings = false;
    const reopenedLauncher = createDeferred<void>();
    remote.mockImplementation(async ({ method, machineId, payload, signal }: {
      method: string; machineId: string; payload: { projection?: 'managed_bindings'; observationOnly?: true;
        launcherProjection?: { request: { projection?: 'managed_bindings' } } }; signal: AbortSignal;
    }) => {
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) {
        watchSignals.push(signal);
        if (payload.launcherProjection?.request.projection !== 'managed_bindings') return new Promise(() => {});
        return new Promise((resolve, reject) => watches.push(value => value instanceof Error ? reject(value) : resolve(value)));
      }
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) {
        if (holdReopen) await reopenedLauncher.promise;
        if (payload.projection && failBindings) throw new Error('binding unavailable');
        return { protocolVersion: 1,
          snapshot: { v: 1, machineId, updatedAt: running ? 100 : payload.projection ? 1 : sourceGeneration,
            targets: payload.projection ? running ? [actual] : [] : [declaration] } };
      }
      return { protocolVersion: 1, snapshot: { v: 1, machineId, generatedAt: 1, refreshState: 'idle', entries: [], diagnostics: [] } };
    });
    let presented = true;
    const wrapper = ({ children }: React.PropsWithChildren) => React.createElement(PluginSurfaceFocusEligibilityProvider, { active: presented, children });
    let rowPublications = 0;
    let feedCommits = 0;
    const hook = await renderHook(() => {
      const feeds = useLocalServiceLiveFeeds({ machineId: source.machineId, serverId,
        workspaceRefId: source.id, workspaceRoot: source.rootPath, scope: 'workspace' });
      React.useLayoutEffect(() => { rowPublications++; }, [feeds.launcherState?.targetsById, feeds.launcherState?.rowIdsByTargetId]);
      React.useLayoutEffect(() => { feedCommits++; });
      return feeds;
    }, { wrapper });
    const readRows = () => buildLocalServiceRows({ inventoryRows: [],
      launchTargets: [...hook.getCurrent().launcherState!.targetsById.values()],
      rowIdsByTargetId: hook.getCurrent().launcherState?.rowIdsByTargetId, sessionId: null, scope: 'workspace' });
    try {
      await vi.waitFor(() => expect(readRows()[0]).toMatchObject({ status: 'stopped', primaryAction: { kind: 'start' } }));
      await vi.waitFor(() => expect(watches).toHaveLength(1));
      if (recovery === 'watch') {
        await flushHookEffects();
        const before = rowPublications;
        const commitsBefore = feedCommits;
        const countReads = (bindings: boolean) => remote.mock.calls.filter(([request]) =>
          request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT
            && Boolean(request.payload.projection) === bindings).length;
        const sourceReads = countReads(false);
        const bindingReads = countReads(true);
        const key = { ...(await readCatalogBinding(serverId)), machineId: source.machineId,
          scope: 'workspace' as const, workspaceRoot: source.rootPath };
        // Replay 75 required source reads at the brief's four-second observation cadence.
        // Unchanged facts must not republish rows or restart the admitted binding census.
        for (let generation = 2; generation <= 76; generation++) {
          await act(async () => {
            sourceGeneration = generation;
            invalidateLocalServiceLauncherStore(key);
            await readLocalServiceLauncherStore(key);
          });
        }
        expect(rowPublications - before).toBe(0);
        expect(feedCommits - commitsBefore).toBe(0);
        expect(countReads(false) - sourceReads).toBe(75);
        expect(countReads(true) - bindingReads).toBe(0);
        expect(readRows()[0]).toMatchObject({ status: 'stopped', primaryAction: { kind: 'start' } });
        const bindingKey = { ...key, projection: 'managed_bindings' as const };
        failBindings = true;
        await act(async () => {
          invalidateLocalServiceLauncherStore(bindingKey);
          await readLocalServiceLauncherStore(bindingKey);
        });
        await vi.waitFor(() => expect(getLocalServiceLauncherState(bindingKey).refreshStatus).toBe('error'));
        await flushHookEffects();
        expect(readRows()[0]).toMatchObject({ status: 'stopped', primaryAction: { kind: 'start' } });
        const failedCensuses = censusReads;
        const failedCommits = feedCommits;
        const failedBindingReads = countReads(true);
        for (let failure = 1; failure < 75; failure++) {
          await act(async () => {
            invalidateLocalServiceLauncherStore(bindingKey);
            await readLocalServiceLauncherStore(bindingKey);
          });
        }
        expect(countReads(true) - failedBindingReads).toBe(74);
        expect(censusReads - failedCensuses).toBe(0);
        expect(feedCommits - failedCommits).toBe(0);
        failBindings = false;
        await act(async () => {
          invalidateLocalServiceLauncherStore(bindingKey);
          await readLocalServiceLauncherStore(bindingKey);
        });
        await vi.waitFor(() => expect(readRows()[0]?.status).toBe('stopped'));
      }
      if (recovery === 'visibility') {
        const cachedRow = readRows()[0];
        presented = false;
        await hook.rerender();
        expect(watchSignals.every(signal => signal.aborted)).toBe(true);
        const readsWhileClosed = remote.mock.calls.length;
        await act(async () => { publishHomeAccountChange(serverId, undefined, { source: 'connected' }); });
        expect(remote.mock.calls).toHaveLength(readsWhileClosed);
        running = true;
        holdReopen = true;
        presented = true;
        await hook.rerender();
        // SOURCE declaration plus its accepted native census stay visible while
        // the same canonical stores revalidate; pending is not cached content.
        expect(readRows()[0]).toEqual(cachedRow);
        reopenedLauncher.resolve();
        await vi.waitFor(() => expect(watches).toHaveLength(2));
      } else if (recovery !== 'watch') {
        // Non-timeout transport failure or invalid reply, without navigating the Services page.
        await act(async () => { watches[0]!(recovery !== 'home-reconnect-invalid'
          ? new RpcError('Transport unavailable', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) : { invalid: true }); });
        await flushHookEffects();
        expect.soft(getLocalServiceLauncherState({ ...(await readCatalogBinding(serverId)), machineId: source.machineId,
          scope: 'workspace', workspaceRoot: source.rootPath, projection: 'managed_bindings' }).refreshStatus).toBe('error');
        expect.soft(readRows()[0]).toMatchObject({ id: declaration.id, status: 'stopped', primaryAction: { kind: 'start' } });
        expect(watches).toHaveLength(1);
        await act(async () => { publishHomeAccountChange('another-home', undefined, { source: 'connected' }); });
        await act(async () => {
          clearMachineRequestReachabilityForMachine({ ...scope, serverId: 'another-home' }, source.machineId);
          clearMachineRequestReachabilityForMachine(scope, 'another-machine');
        });
        await flushHookEffects();
        expect(watches).toHaveLength(1);
        const censusesBeforeRecovery = censusReads;
        holdReopen = recovery === 'home-reconnect-invalid';
        await act(async () => {
          if (recovery === 'daemon-restart') clearMachineRequestReachabilityForMachine(scope, source.machineId);
          else publishHomeAccountChange(serverId, undefined, { source: 'connected' });
        });
        if (holdReopen) {
          await flushHookEffects();
          // Failed native observation keeps last-known rows, with failed freshness.
          // Reconnect waits for a successful native read before renewing its census.
          expect.soft(censusReads - censusesBeforeRecovery).toBe(0);
          await act(async () => { holdReopen = false; reopenedLauncher.resolve(); });
          await vi.waitFor(() => expect(readRows()[0]?.status).toBe('stopped'));
          await vi.waitFor(() => expect(censusReads - censusesBeforeRecovery).toBe(1));
        }
        // The reconnect read re-establishes the baseline before its watch parks.
        await vi.waitFor(() => expect(watches).toHaveLength(2));
      }
      running = true;
      const previousCensuses = censusReads;
      holdCensus = recovery === 'watch';
      await act(async () => { watches.at(-1)!({ protocolVersion: 1, changed: true,
        snapshot: { v: 1, machineId: source.machineId, updatedAt: 100, targets: [actual] } }); });
      if (recovery === 'watch') {
        const key = { ...(await readCatalogBinding(serverId)), machineId: source.machineId,
          scope: 'workspace' as const, workspaceRoot: source.rootPath, projection: 'managed_bindings' as const };
        const beforeAdmission = feedCommits;
        await vi.waitFor(() => expect(getLocalServiceLauncherState(key).targetsById.get(actual.id)?.serviceState).toBe('healthy'));
        // Steady healthy watch ticks reuse the admitted Machine census (0 fetchMachineRows HTTP calls).
        await vi.waitFor(() => expect(readRows()[0]?.status).toBe('running'));
        expect(censusReads).toBe(previousCensuses);
        expect(feedCommits - beforeAdmission).toBeLessThanOrEqual(2);
      }
      await vi.waitFor(() => expect(readRows()[0]).toMatchObject({ id: declaration.id, status: 'running', target: actual }));
    } finally { census.resolve(machineRows()); reopenedLauncher.resolve(); await hook.unmount(); }
  });
  it.each([false, true])('isolates failed candidate reads from present SOURCE custody, while absence requires the full census (present=%s)', async hostPresent => {
    home = await createPlainArtifactHomeFixture('https://project-services-copy-binding.test', { handleRequest: async path =>
      path === '/v1/machines?includeRevoked=true&daemonStateScope=active' ? new Response(JSON.stringify(
        ['source', 'worker', 'paused-worker'].map(id => ({ id, revokedAt: null, replacedByMachineId: null })),
      )) : null });
    const serverId = home.home.id;
    const scope = { serverId, accountId: 'artifact-account' };
    const source = { id: 'source-ref', machineId: 'source', serverId, rootPath: '/source', createdAtMs: 1 };
    const worker = { ...source, id: 'worker-ref', machineId: 'worker', rootPath: '/copy' };
    const pausedWorker = { ...worker, id: 'paused-ref', machineId: 'paused-worker' };
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const relationship = WorkspaceSyncRelationshipV1Schema.parse({ v: 1, relationshipId: 'committed-copy',
      controllerMachineId: source.machineId, alphaWorkspaceRefId: source.id, betaWorkspaceRefId: worker.id,
      mode: 'keep_synced', enabled: true, contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
      provenance: { kind: 'worker_clean_copy', sourceWorkspaceRefId: source.id, targetWorkspaceRefId: worker.id },
      committedAtMs: 1, createdAtMs: 1, updatedAtMs: 1 });
    const paused = WorkspaceSyncRelationshipV1Schema.parse({ ...relationship, relationshipId: 'paused-copy', enabled: false,
      betaWorkspaceRefId: pausedWorker.id, provenance: { ...relationship.provenance, targetWorkspaceRefId: pausedWorker.id } });
    const staged = WorkspaceSyncRelationshipV1Schema.parse({ ...paused, committedAtMs: null });
    const rows = { scope, status: 'ready' as const, coverage: 'complete' as const,
      workspaceRefs: [source, worker, pausedWorker], relationships: [relationship, staged], organizations: [], revisionsByPhysicalKey: {} };
    storage.getState().activateProjectAccountRowsScope(scope);
    storage.getState().applyProjectAccountRowsForScope(scope, rows);
    const declaration = LocalServiceLaunchTargetV1Schema.parse({ id: 'source-service', source: 'managed_service', machineId: source.machineId,
      workspaceId: source.id, workspace: { serverId, machineId: source.machineId, workspaceId: source.id, rootPath: source.rootPath },
      declaration: { workspaceRefId: source.id, selection: { kind: 'manifest', name: 'web' } }, cwd: source.rootPath,
      title: 'web', confidence: 'high', state: 'available', serviceState: 'stopped', actions: ['start'] });
    const actual = LocalServiceLaunchTargetV1Schema.parse({ ...declaration,
      sourceClass: { kind: 'managed_service', managedServiceId: 'source-instance' }, serviceState: 'healthy',
      state: 'available', unavailableReason: undefined, readiness: 'ready', actions: ['manage'] });
    let pausedAvailable = false;
    const observedMachines = new Set<string>();
    // The production snapshot codec, shared stores, Account rows and binding hook are real.
    // Only the remote daemon/OS transport is substituted.
    remote.mockImplementation(async ({ method, machineId, payload }: {
      method: string; machineId: string; payload: { projection?: 'managed_bindings' };
    }) => {
      if (method.endsWith('.watch')) return new Promise(() => {});
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) {
        if (payload.projection === 'managed_bindings') {
          observedMachines.add(machineId);
          if (machineId === pausedWorker.machineId && !pausedAvailable) {
            throw new RpcError('Remote binding unavailable', RPC_ERROR_CODES.FORBIDDEN);
          }
        }
        return { protocolVersion: 1, snapshot: { v: 1, machineId, updatedAt: 1,
          targets: payload.projection ? machineId === source.machineId && hostPresent ? [actual] : [] : [declaration] } };
      }
      return { protocolVersion: 1, snapshot: { v: 1, machineId, generatedAt: 1, refreshState: 'idle', entries: [], diagnostics: [] } };
    });
    const hook = await renderHook(() => useLocalServiceLiveFeeds({ machineId: source.machineId, serverId,
      workspaceRefId: source.id, workspaceRoot: source.rootPath, scope: 'workspace', inventoryState: createLocalServiceInventoryState() }));
    const readRows = () => buildLocalServiceRows({ inventoryRows: [],
      launchTargets: [...hook.getCurrent().launcherState!.targetsById.values()], sessionId: null, scope: 'workspace' });
    try {
      const expected = hostPresent ? { status: 'running', target: actual } : { status: 'stopped', primaryAction: { kind: 'start', target: declaration } };
      await vi.waitFor(() => expect(readRows()[0]).toMatchObject(expected));
      expect(observedMachines).toEqual(new Set([source.machineId, worker.machineId]));
      await act(async () => { storage.getState().applyProjectAccountRowsForScope(scope, { ...rows, relationships: [relationship, paused] }); });
      await vi.waitFor(() => expect(readRows()[0]).toMatchObject(hostPresent ? expected : { status: 'unavailable',
        reasonCode: 'project_service_binding_unavailable', primaryAction: null,
        target: { unavailableMachineId: pausedWorker.machineId } }));
      expect(observedMachines.has(pausedWorker.machineId)).toBe(true);
      pausedAvailable = true;
      await act(async () => { publishHomeAccountChange(serverId, undefined, { source: 'connected' }); });
      await vi.waitFor(() => expect(readRows()[0]).toMatchObject(expected));
    } finally { await hook.unmount(); }
  });
  // A failed first read has no requester projection to baseline a value watch.
  // Explicit Retry and authenticated reconnect own recovery until one succeeds.
  it.each(['retry', 'daemon-restart'] as const)('recovers a failed cold launcher through the real %s path', async recovery => {
    home = await createPlainArtifactHomeFixture('https://project-services-recovery.test', { handleRequest: async path =>
      path === '/v2/account/settings' ? new Response(JSON.stringify({ content: { t: 'plain', v: {} }, version: 0 })) : null });
    await home.hydrateAccountSettings();
    let available = false;
    let watches = 0;
    remote.mockImplementation(async ({ method, machineId, payload }: { method: string; machineId: string; payload?: { observationOnly?: true } }) => {
      const inventory = { v: 1, machineId, generatedAt: 2, refreshState: 'idle', entries: [], diagnostics: [] };
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) {
        if (payload?.observationOnly) return new Promise(() => {});
        watches++;
        return new Promise(() => {});
      }
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) {
        if (!available) throw Object.assign(new Error('deadline'), { code: MACHINE_RPC_TIMEOUT_ERROR_CODE });
        return { protocolVersion: 1, snapshot: { v: 1, machineId, updatedAt: 2, targets: [] } };
      }
      return { protocolVersion: 1, snapshot: inventory };
    });
    const hook = await renderHook(() => useLocalServiceLiveFeeds({ machineId: 'source', serverId: home!.home.id, scope: 'machine' }));
    try {
      await vi.waitFor(() => expect(hook.getCurrent().launcherState?.refreshStatus).toBe('error'));
      await vi.waitFor(() => expect(watches).toBe(1));
      const unavailableRequests = remote.mock.calls.length;
      await flushHookEffects();
      expect(remote.mock.calls).toHaveLength(unavailableRequests);
      available = true;
      await act(async () => {
        if (recovery === 'retry') await hook.getCurrent().refresh!();
        else if (recovery === 'daemon-restart') clearMachineRequestReachabilityForMachine(
          { serverId: home!.home.id, accountId: 'artifact-account' }, 'source');
      });
      await vi.waitFor(() => expect(hook.getCurrent().launcherState).toMatchObject({ refreshStatus: 'idle', updatedAt: 2 }));
      expect(hook.getCurrent().inventoryState.generatedAt).toBe(2);
      expect(alert).not.toHaveBeenCalled();
    } finally { await hook.unmount(); }
  });
  it.each(['absent', 'failed', 'retired'] as const)('settles the first fresh binding without another Machine census or inventory watch (%s)', async outcome => {
    remote.mockImplementation(async ({ method, machineId }: { method: string; machineId: string }) =>
      method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH ? new Promise(() => {})
        : { protocolVersion: 1, snapshot: { v: 1, machineId, generatedAt: 1, refreshState: 'idle', entries: [], diagnostics: [] } });
    let censusReads = 0;
    home = await createPlainArtifactHomeFixture('https://project-services-first-binding.test', { handleRequest: async path => {
      if (path !== '/v1/machines?includeRevoked=true&daemonStateScope=active') return null;
      if (++censusReads > 1) return new Promise<Response>(() => {});
      return new Response(JSON.stringify([{ id: 'source', revokedAt: null, replacedByMachineId: null }]));
    } });
    const serverId = home.home.id;
    const scope = { serverId, accountId: 'artifact-account' };
    const source = { id: 'source-ref', machineId: 'source', serverId, rootPath: '/source', createdAtMs: 1 };
    storage.getState().activateProjectAccountRowsScope(scope);
    storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
      workspaceRefs: [source], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
    const declaration = LocalServiceLaunchTargetV1Schema.parse({ id: 'source-service', source: 'managed_service', machineId: source.machineId,
      workspaceId: source.id, workspace: { serverId, machineId: source.machineId, workspaceId: source.id, rootPath: source.rootPath },
      declaration: { workspaceRefId: source.id, selection: { kind: 'manifest', name: 'web' } }, cwd: source.rootPath,
      title: 'web', confidence: 'high', state: 'available', serviceState: 'stopped', actions: ['start'] });
    let releaseBinding!: () => void;
    const bindingRead = new Promise<void>(resolve => { releaseBinding = resolve; });
    let bindingRequested = false;
    const snapshotClient = async (input: LocalServiceLauncherSnapshotClientInput) => {
      if (input.projection) { bindingRequested = true; await bindingRead; }
      if (input.projection && outcome === 'failed') return { ok: false as const, reason: 'request_failed' as const };
      return { ok: true as const, snapshot: { v: 1 as const, machineId: input.machineId, updatedAt: 1,
        targets: input.projection ? [] : [declaration] } };
    };
    const hook = await renderHook(() => useLocalServiceLiveFeeds({ machineId: 'source', serverId,
      workspaceRefId: source.id, workspaceRoot: source.rootPath, scope: 'workspace',
      inventoryState: createLocalServiceInventoryState(), launcherSnapshotClient: snapshotClient }));
    try {
      await vi.waitFor(() => expect(bindingRequested).toBe(true));
      const before = buildLocalServiceRows({ inventoryRows: [], launchTargets: [...hook.getCurrent().launcherState!.targetsById.values()],
        sessionId: null, scope: 'workspace' });
      expect(before[0]?.primaryAction).toBeNull();
      expect.soft(before[0]?.status).toBe('loading');
      expect.soft(before[0]?.reasonCode).not.toBe('project_service_binding_unavailable');
      expect.soft(hook.getCurrent().launcherState!.refreshStatus).toBe('refreshing');
      await act(async () => {
        if (outcome === 'retired') storage.getState().clearProjectAccountRowsScope();
        releaseBinding();
      });
      await vi.waitFor(() => {
        const rows = buildLocalServiceRows({ inventoryRows: [], launchTargets: [...hook.getCurrent().launcherState!.targetsById.values()],
          sessionId: null, scope: 'workspace' });
        expect(rows[0]).toMatchObject(outcome === 'absent'
          ? { status: 'stopped', primaryAction: { kind: 'start', target: declaration } }
          : { status: 'unavailable', primaryAction: null });
        if (outcome === 'failed') expect(hook.getCurrent().launcherState!.refreshStatus).toBe('idle');
      });
      if (outcome === 'absent') {
        // A scan's timestamp alone does not change native bindings. Re-reading the
        // census here can suspend an already-settled page behind another slow request.
        await act(async () => {
          publishLocalServiceLauncherSnapshot({ ...(await readCatalogBinding(serverId)), machineId: source.machineId,
            scope: 'workspace', workspaceRoot: source.rootPath, projection: 'managed_bindings' },
          { v: 1, machineId: source.machineId, updatedAt: 2, targets: [] });
          await flushHookEffects();
        });
        expect(censusReads).toBe(1);
        expect(hook.getCurrent().launcherState!.refreshStatus).toBe('idle');
      }
    } finally { releaseBinding(); await hook.unmount(); }
  });
  it.each(['retry', 'daemon-restart'] as const)('recovers a failed Project census with unchanged native snapshots (%s)', async recovery => {
    let censusAvailable = false;
    let censusReads = 0;
    home = await createPlainArtifactHomeFixture('https://project-services-census-recovery.test', { handleRequest: async path => {
      if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 0 });
      if (path !== '/v1/machines?includeRevoked=true&daemonStateScope=active') return null;
      censusReads++;
      return censusAvailable ? Response.json([{ id: 'source', revokedAt: null, replacedByMachineId: null }])
        : new Response('', { status: 503 });
    } });
    await home.hydrateAccountSettings();
    const serverId = home.home.id;
    const scope = { serverId, accountId: 'artifact-account' };
    const source = { id: 'source-ref', machineId: 'source', serverId, rootPath: '/source', createdAtMs: 1 };
    storage.getState().activateProjectAccountRowsScope(scope);
    storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
      workspaceRefs: [source], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
    const declaration = LocalServiceLaunchTargetV1Schema.parse({ id: 'source-service', source: 'managed_service', machineId: source.machineId,
      workspaceId: source.id, workspace: { serverId, machineId: source.machineId, workspaceId: source.id, rootPath: source.rootPath },
      declaration: { workspaceRefId: source.id, selection: { kind: 'manifest', name: 'web' } }, cwd: source.rootPath,
      title: 'web', confidence: 'high', state: 'available', serviceState: 'stopped', actions: ['start'] });
    remote.mockImplementation(async ({ method, machineId, payload }: {
      method: string; machineId: string; payload: { projection?: 'managed_bindings' };
    }) => {
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) return new Promise(() => {});
      return { protocolVersion: 1, snapshot: method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT
        ? { v: 1, machineId, updatedAt: 1, targets: payload.projection ? [] : [declaration] }
        : { v: 1, machineId, generatedAt: 1, refreshState: 'idle', entries: [], diagnostics: [] } };
    });
    const hook = await renderHook(() => useLocalServiceLiveFeeds({ machineId: source.machineId, serverId,
      workspaceRefId: source.id, workspaceRoot: source.rootPath, scope: 'workspace' }));
    const row = () => buildLocalServiceRows({ inventoryRows: [],
      launchTargets: [...hook.getCurrent().launcherState!.targetsById.values()], sessionId: null, scope: 'workspace' })[0];
    try {
      await vi.waitFor(() => expect(row()).toMatchObject({ status: 'unavailable', primaryAction: null }));
      await flushHookEffects();
      const unavailableRequests = remote.mock.calls.length;
      const unavailableCensuses = censusReads;
      await flushHookEffects();
      expect(remote.mock.calls).toHaveLength(unavailableRequests);
      expect(censusReads).toBe(unavailableCensuses);
      censusAvailable = true;
      await act(async () => {
        if (recovery === 'retry') await hook.getCurrent().refresh!();
        else clearMachineRequestReachabilityForMachine(scope, source.machineId);
      });
      await vi.waitFor(() => expect(row()).toMatchObject({ status: 'stopped', primaryAction: { kind: 'start' } }));
      expect(censusReads).toBe(unavailableCensuses + 1);
    } finally { await hook.unmount(); }
  });
  it('shows the typed daemon refusal through Refresh without exposing the transport message', async () => {
    home = await createPlainArtifactHomeFixture('https://project-services-refusal.test', { handleRequest: async path =>
      path === '/v2/account/settings' ? new Response(JSON.stringify({ content: { t: 'plain', v: {} }, version: 0 })) : null });
    await home.hydrateAccountSettings();
    let refuseRefresh = false;
    remote.mockImplementation(async ({ method, machineId }: { method: string; machineId: string }) => {
      if (method.endsWith('.watch')) return new Promise(() => {});
      if (refuseRefresh && method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_REFRESH) {
        throw Object.assign(new RpcError('private transport detail', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, { phase: 'rpc.discovery', errorClass: 'Error', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, httpStatus: null }), {
          effectAttempted: false,
        });
      }
      return { protocolVersion: 1, snapshot: { v: 1, machineId, generatedAt: 2,
        refreshState: 'idle', entries: [], diagnostics: [] } };
    });
    const hook = await renderHook(() => useLocalServiceLiveFeeds({ machineId: 'source', serverId: home!.home.id,
      scope: 'machine', launcherState: null }));
    try {
      await vi.waitFor(() => expect(hook.getCurrent().inventoryState.generatedAt).toBe(2));
      refuseRefresh = true;
      await act(async () => { await hook.getCurrent().refresh!(); });
      expect(alert).toHaveBeenCalledTimes(1);
      expect(alert.mock.calls[0]?.[1]).not.toContain(RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
      expect(alert.mock.calls[0]?.[1]).not.toContain('private transport detail');
      const buttons = alert.mock.calls[0]?.[2] as import('@/modal/types').AlertButton[];
      buttons.find(button => button.onPress)?.onPress?.();
      expect(alert.mock.calls[1]?.[1]).toContain(RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
      const requestIdLabel = t('browserDiagnostics.host.devtools.fields.requestId') + ': ';
      const requestIdLine = alert.mock.calls[1]?.[1].split('\n').find((line: string) => line.startsWith(requestIdLabel));
      expect(requestIdLine?.slice(requestIdLabel.length)).toBeTruthy();
      expect(alert.mock.calls[1]?.[1]).toContain('false');
      expect(alert.mock.calls[1]?.[1]).toContain('rpc.discovery');
    } finally {
      await hook.unmount();
    }
  });
  it.each([false, true])('explicit Refresh obeys Action enablement (%s), while automatic observations remain available', async enabled => {
    home = await createPlainArtifactHomeFixture('https://project-services-refresh.test', { handleRequest: async path =>
      path === '/v2/account/settings' ? new Response(JSON.stringify({ content: { t: 'plain', v: {
        actionsSettingsV1: { v: 1, actions: { 'localServices.inventory.refresh': { enabled } } },
      } }, version: 0 })) : null });
    await home.hydrateAccountSettings();
    remote.mockImplementation(async ({ method, machineId }: { method: string; machineId: string }) => {
      if (method.endsWith('.watch')) return new Promise(() => {});
      return { protocolVersion: 1, snapshot: { v: 1, machineId, generatedAt: method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_REFRESH ? 2 : 1,
        refreshState: 'idle', entries: [], diagnostics: [] } };
    });
    const hook = await renderHook(() => useLocalServiceLiveFeeds({ machineId: 'source', serverId: home!.home.id,
      scope: 'machine', launcherState: null }));
    // Automatic observation reads the daemon-kept snapshot; it never needs the refresh Action.
    await vi.waitFor(() => expect(hook.getCurrent().inventoryState.generatedAt).toBe(1));
    remote.mockClear();
    await act(async () => { await hook.getCurrent().refresh!(); });
    expect(remote.mock.calls.some(([request]) => request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_REFRESH)).toBe(enabled);
    await hook.unmount();
  });
  it.each([false, true])('shows the worker occurrence and reobserves Stop (bind-child SOURCE=%s)', async bindChild => {
    let childProjection: unknown;
    let managedRow: unknown;
    let managedReads = 0;
    let managedReadFails = false;
    let sourceRevoked = false;
    home = await createPlainArtifactHomeFixture('https://project-services-feed.test', { handleRequest: async path => {
      if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 0 });
      if (path === '/v1/machines?includeRevoked=true&daemonStateScope=active') return new Response(JSON.stringify([{ id: 'source', installationId: 'child-installation',
        devcontainerChild: childProjection, revokedAt: sourceRevoked ? 1 : null, replacedByMachineId: null },
        { id: 'worker', installationId: 'worker-installation', revokedAt: null, replacedByMachineId: null },
        { id: 'parent', installationId: 'parent-installation', revokedAt: null, replacedByMachineId: null }]));
      if (path === managedMachineActionEndpointPathV1('machines.managed.get')) {
        managedReads++;
        if (managedReadFails) return Response.json({ error: 'unavailable' }, { status: 503 });
        return new Response(JSON.stringify(managedRow));
      }
      return null;
    } });
    await home.hydrateAccountSettings();
    const serverId = home.home.id;
    const scope = { serverId, accountId: 'artifact-account' };
    const source = { id: 'source-ref', machineId: 'source', serverId, rootPath: '/source', createdAtMs: 1 };
    const worker = { id: 'worker-ref', machineId: 'worker', serverId, rootPath: '/copy', createdAtMs: 1 };
    const parent = { ...source, id: 'parent-ref', machineId: 'parent', rootPath: '/host-source' };
    const observation = { nativeResourceId: 'native-child', user: 'coder', workspaceFolder: source.rootPath,
      storage: { kind: 'bind', hostPath: parent.rootPath, childPath: source.rootPath } };
    childProjection = bindChild ? { relation: { managedMachineId: 'managed-child', managedMachineKind: 'devcontainer', parentMachineId: 'parent' }, observation } : undefined;
    const initialManagedRow = { id: 'managed-child', homeId: serverId, custodianAccountId: 'artifact-account',
      controller: { machineId: 'parent', installationId: 'parent-installation' },
      launch: { provider: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1, name: 'Child', choices: {} },
      resource: { contributionRef: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1, value: {}, devcontainerObservation: observation },
      allocation: 'bound', creationState: 'active', enrolledMachineId: 'source', desired: 'start', desiredWhen: 'now',
      intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false };
    managedRow = initialManagedRow;
    const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
    const relationship: WorkspaceSyncRelationshipV1 = { v: 1, relationshipId: 'copy', controllerMachineId: source.machineId,
      alphaWorkspaceRefId: source.id, betaWorkspaceRefId: worker.id, mode: 'keep_synced', enabled: false,
      contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) }, createdAtMs: 1, updatedAtMs: 1 };
    storage.getState().activateProjectAccountRowsScope(scope);
    storage.getState().applyProjectAccountRowsForScope(scope, { scope, status: 'ready', coverage: 'complete',
      workspaceRefs: bindChild ? [source, parent, worker] : [source, worker], relationships: [relationship], organizations: [], revisionsByPhysicalKey: {} });
    const declaration: LocalServiceLaunchTargetV1 = { id: 'source-service', source: 'managed_service', machineId: source.machineId,
      workspaceId: source.id, workspace: { serverId, machineId: source.machineId, workspaceId: source.id, rootPath: source.rootPath },
      declaration: { workspaceRefId: source.id, selection: { kind: 'manifest', name: 'web' } }, cwd: source.rootPath,
      title: 'web', confidence: 'high', state: 'available', serviceState: 'stopped', actions: ['start'] };
    const actual: LocalServiceLaunchTargetV1 = { ...declaration, id: 'worker-service', machineId: worker.machineId,
      workspaceId: worker.id, workspace: { serverId, machineId: worker.machineId, workspaceId: worker.id, rootPath: worker.rootPath },
      declaration: { workspaceRefId: worker.id, selection: { kind: 'manifest', name: 'web' } }, cwd: worker.rootPath,
      sourceClass: { kind: 'managed_service', managedServiceId: 'native-instance' }, state: 'available',
      unavailableReason: undefined, serviceState: 'running', readiness: 'ready', actions: ['manage'] };
    const declarations = Array.from({ length: 32 }, (_, index) => LocalServiceLaunchTargetV1Schema.parse({ ...declaration,
      id: `${declaration.id}-${index}`, declaration: { ...declaration.declaration, selection: { kind: 'manifest', name: `web-${index}` } } }));
    const actuals = declarations.map((target, index) => LocalServiceLaunchTargetV1Schema.parse({ ...actual,
      id: `${actual.id}-${index}`, sourceClass: { kind: 'managed_service', managedServiceId: `native-instance-${index}` },
      declaration: { ...actual.declaration, selection: target.declaration!.selection } }));
    let running = true;
    let finishRefresh!: () => void;
    const pendingRefresh = new Promise<void>(resolve => { finishRefresh = resolve; });
    let refreshing = false;
    const snapshotClient = async (input: LocalServiceLauncherSnapshotClientInput) => {
      if (input.projection && !running) { refreshing = true; await pendingRefresh; }
      return { ok: true as const,
      snapshot: { v: 1 as const, machineId: input.machineId, updatedAt: running ? 1 : 2,
        targets: input.projection === 'managed_bindings' ? input.machineId === 'worker' && running ? actuals : [] : declarations } };
    };
    const watchReplies = new Map<string, (value: unknown) => void>();
    let sourceRefreshRequests = 0;
    let workerBroadRequests = 0;
    remote.mockImplementation(async ({ method, machineId }: { method: string; machineId: string }) => {
      if (method.endsWith('.watch')) return new Promise((resolve, reject) => {
        watchReplies.set(machineId, value => value instanceof Error ? reject(value) : resolve(value));
      });
      if (machineId === 'worker') {
        workerBroadRequests++;
        throw new RpcError('Worker inventory unavailable', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
      }
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_REFRESH) sourceRefreshRequests++;
      return { protocolVersion: 1, snapshot: { v: 1, machineId, generatedAt: 1, refreshState: 'idle', entries: [], diagnostics: [] } };
    });
    const hook = await renderHook(() => useLocalServiceLiveFeeds({ machineId: 'source', serverId,
      workspaceRefId: source.id, workspaceRoot: source.rootPath, scope: 'workspace',
      launcherSnapshotClient: snapshotClient }));
    await vi.waitFor(() => expect([...hook.getCurrent().launcherState!.targetsById.values()]).toEqual(actuals));
    await flushHookEffects();
    const readRows = () => buildLocalServiceRows({ inventoryRows: [],
      launchTargets: [...hook.getCurrent().launcherState!.targetsById.values()],
      rowIdsByTargetId: hook.getCurrent().launcherState?.rowIdsByTargetId, sessionId: null, scope: 'workspace' });
    expect(readRows()[0]).toMatchObject({ id: declarations[0]!.id, target: actuals[0] });
    await vi.waitFor(() => expect(watchReplies.has('worker')).toBe(true));
    const retainedWorkerRows = readRows();
    await act(async () => { watchReplies.get('worker')!(new RpcError('Daemon disconnected', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE)); });
    await flushHookEffects();
    expect(readRows()).toEqual(retainedWorkerRows);
    await act(async () => { clearMachineRequestReachabilityForMachine(scope, 'worker'); });
    await vi.waitFor(() => expect(readRows()[0]).toMatchObject({ id: declarations[0]!.id, status: 'running', target: actuals[0] }));
    const readsBeforeRefresh = managedReads;
    running = false;
    let refresh: Promise<void> | undefined;
    await act(async () => { refresh = hook.getCurrent().refresh?.(); });
    await vi.waitFor(() => expect(sourceRefreshRequests).toBe(1));
    await vi.waitFor(() => expect(refreshing).toBe(true));
    expect([...hook.getCurrent().launcherState!.targetsById.values()]).toEqual(actuals);
    expect(buildLocalServiceRows({ inventoryRows: [], launchTargets: [...hook.getCurrent().launcherState!.targetsById.values()],
      sessionId: null, scope: 'workspace' })[0]).toMatchObject({ status: 'running' });
    await act(async () => { finishRefresh(); await refresh; });
    await vi.waitFor(() => expect([...hook.getCurrent().launcherState!.targetsById.values()]).toEqual(declarations));
    expect(managedReads - readsBeforeRefresh).toBe(bindChild ? 1 : 0);
    expect(readRows()[0]).toMatchObject({ id: declarations[0]!.id, target: declarations[0] });
    const [row] = buildLocalServiceRows({ inventoryRows: [], launchTargets: [...hook.getCurrent().launcherState!.targetsById.values()],
      sessionId: null, scope: 'workspace' });
    expect(row).toMatchObject({ status: 'stopped', primaryAction: { kind: 'start', target: declarations[0] } });
    expect(row!.target.actions).toEqual(['start']);
    expect(workerBroadRequests).toBe(0);
    await hook.unmount();
    if (bindChild) {
      const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
      const { readUiWorkspaceSyncChildMachineFacts } = await import('@/sync/ops/workspaceSyncChildMachineFacts');
      const cancellation = new AbortController();
      const account = await captureLazyActionAccountContext(serverId);
      try {
        const failedCensus = await readUiWorkspaceSyncChildMachineFacts(account);
        managedReadFails = true;
        let before = managedReads;
        const failures = await Promise.allSettled([failedCensus.readChildMachines(['source']), failedCensus.readChildMachines(['source'])]);
        expect(failures.map(result => result.status)).toEqual(['rejected', 'rejected']);
        expect(managedReads - before).toBe(1);
        managedReadFails = false;
        // Recovery is a new census, not a per-declaration retry of this one's
        // settled failure, even when the HTTP boundary is now healthy.
        await expect(failedCensus.readChildMachines(['source'])).rejects.toThrow();
        expect(managedReads - before).toBe(1);
        managedRow = { ...initialManagedRow, intentRevision: 2 };
        const freshCensus = await readUiWorkspaceSyncChildMachineFacts(account, cancellation.signal);
        before = managedReads;
        const values = await Promise.all([freshCensus.readChildMachines(['source', 'parent']), freshCensus.readChildMachines(['source'])]);
        expect(values.map(value => value.map(fact => fact.machineId))).toEqual([['source'], ['source']]);
        expect(values.map(value => value.map(fact => fact.managedMachine?.intentRevision))).toEqual([[2], [2]]);
        expect(managedReads - before).toBe(1);
        cancellation.abort();
        await expect(freshCensus.readChildMachines(['source'])).rejects.toThrow();
        expect(managedReads - before).toBe(1);
        sourceRevoked = true;
        const staleCensus = await readUiWorkspaceSyncChildMachineFacts(account);
        await expect(staleCensus.readChildMachines(['source'])).rejects.toThrow('Current Machine is unavailable');
        expect(managedReads - before).toBe(1);
        await home.dispose(); home = undefined;
        await expect(failedCensus.readChildMachines(['source'])).rejects.toThrow();
        expect(managedReads - before).toBe(1);
      } finally { account.dispose(); }
    }
  });

  it.each(['unrelated relationships', 'last declaration removed'] as const)(
    'scopes Project service binding demand when %s', async (scenario) => {
    let censusReads = 0;
    home = await createPlainArtifactHomeFixture("https://project-services-stability.test", { handleRequest: async path => {
      if (path !== "/v1/machines?includeRevoked=true&daemonStateScope=active") return null;
      censusReads += 1;
      return Response.json(["source", "other-beta"].map(id => ({ id, revokedAt: null, replacedByMachineId: null })));
    } });
    const serverId = home.home.id;
    const scope = { serverId, accountId: "artifact-account" };
    const source = { id: "source-ref", machineId: "source", serverId, rootPath: "/source", createdAtMs: 1 };
    const baseRows = { scope, status: "ready" as const, coverage: "complete" as const,
      workspaceRefs: [source], relationships: [], organizations: [], revisionsByPhysicalKey: {} };
    storage.getState().activateProjectAccountRowsScope(scope);
    storage.getState().applyProjectAccountRowsForScope(scope, baseRows);
    const declaration = LocalServiceLaunchTargetV1Schema.parse({ id: "source-service", source: "managed_service", machineId: source.machineId,
      workspaceId: source.id, workspace: { serverId, machineId: source.machineId, workspaceId: source.id, rootPath: source.rootPath },
      declaration: { workspaceRefId: source.id, selection: { kind: "manifest", name: "web" } }, cwd: source.rootPath,
      title: "web", confidence: "high", state: "available", serviceState: "stopped", actions: ["start"] });
    const runningActual = LocalServiceLaunchTargetV1Schema.parse({ ...declaration, id: "running-service",
      sourceClass: { kind: "managed_service", managedServiceId: "managed-1" },
      serviceState: "healthy", readiness: "ready", actions: ["manage"] });
    const beta = { ...source, id: 'other-beta', machineId: 'other-beta', rootPath: '/beta' };
    const connectedActual = LocalServiceLaunchTargetV1Schema.parse({ ...runningActual, id: 'connected-service',
      machineId: beta.machineId, workspaceId: beta.id, cwd: beta.rootPath,
      workspace: { serverId, machineId: beta.machineId, workspaceId: beta.id, rootPath: beta.rootPath },
      declaration: { ...declaration.declaration, workspaceRefId: beta.id } });
    const bindingWatches: Array<(reply: unknown) => void> = [];
    let abortedBindingWatches = 0;
    let bindingReads = 0;
    let updatedAt = 1;
    let currentTargets = [declaration];
    remote.mockImplementation(async ({ method, machineId, payload, signal }: {
      method: string; machineId: string; payload?: { projection?: "managed_bindings"; observationOnly?: true;
        launcherProjection?: { request?: { projection?: "managed_bindings" } } }; signal?: AbortSignal;
    }) => {
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) {
        if (payload?.launcherProjection?.request?.projection === "managed_bindings" && !payload.observationOnly) {
          return await new Promise(resolve => {
            signal?.addEventListener("abort", () => { abortedBindingWatches += 1; resolve({ protocolVersion: 1, changed: false }); }, { once: true });
            bindingWatches.push(resolve);
          });
        }
        return new Promise(() => {});
      }
      if (method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) {
        if (payload?.projection === "managed_bindings") bindingReads += 1;
        return { protocolVersion: 1, snapshot: { v: 1 as const, machineId, updatedAt,
          targets: payload?.projection === "managed_bindings" ? machineId === beta.machineId ? [connectedActual] : [] : currentTargets } };
      }
      return { protocolVersion: 1, snapshot: { v: 1, machineId, generatedAt: 1, refreshState: "idle", entries: [], diagnostics: [] } };
    });
    const hook = await renderHook(() => useLocalServiceLiveFeeds({ machineId: source.machineId, serverId,
      workspaceRefId: source.id, workspaceRoot: source.rootPath, scope: "workspace" }));
    try {
      await vi.waitFor(() => expect(bindingWatches).toHaveLength(1));
      await vi.waitFor(() => expect(censusReads).toBe(1));
      const bindingReadsAfterMount = bindingReads;

      if (scenario === 'last declaration removed') {
        const key = { ...(await readCatalogBinding(serverId)), machineId: source.machineId,
          scope: 'workspace' as const, workspaceRoot: source.rootPath };
        await act(async () => {
          currentTargets = [];
          publishLocalServiceLauncherSnapshot(key, { v: 1, machineId: source.machineId, updatedAt: ++updatedAt, targets: [] });
        });
        await vi.waitFor(() => expect(hook.getCurrent().launcherState?.targetsById.has(declaration.id)).toBe(false));
        await vi.waitFor(() => expect(abortedBindingWatches).toBe(1));
        await act(async () => {
          currentTargets = [declaration];
          publishLocalServiceLauncherSnapshot(key, { v: 1, machineId: source.machineId, updatedAt: ++updatedAt, targets: currentTargets });
        });
        await vi.waitFor(() => expect(bindingWatches).toHaveLength(2));
        return;
      }

      const alpha = { ...source, id: 'other-alpha', machineId: 'other-alpha', rootPath: '/alpha' };
      const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
      const unrelatedRelationship = WorkspaceSyncRelationshipV1Schema.parse({ v: 1, relationshipId: 'unrelated',
        controllerMachineId: alpha.machineId, alphaWorkspaceRefId: alpha.id, betaWorkspaceRefId: beta.id,
        mode: 'keep_synced', enabled: false, contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
        createdAtMs: 1, updatedAtMs: 1 });
      // Account row edits disconnected from this Project do not renew its binding watches or census.
      for (let i = 1; i <= 3; i += 1) {
        await act(async () => {
          storage.getState().applyProjectAccountRowsForScope(scope, {
            ...baseRows,
            workspaceRefs: [source, alpha, beta],
            relationships: [{ ...unrelatedRelationship, updatedAtMs: i + 1 }],
          });
        });
      }
      await flushHookEffects();
      expect(abortedBindingWatches).toBe(0);
      expect(bindingWatches).toHaveLength(1);
      expect(bindingReads).toBe(bindingReadsAfterMount);
      expect(censusReads).toBe(1);

      // 2. Service status/port ticks must update projected rows with ZERO fetchMachineRows HTTP requests.
      for (let tick = 1; tick <= 3; tick += 1) {
        await vi.waitFor(() => expect(bindingWatches).toHaveLength(tick));
        updatedAt += 1;
        const serviceState = tick % 2 === 1 ? "healthy" : "unhealthy";
        await act(async () => {
          bindingWatches[tick - 1]!({ protocolVersion: 1, changed: true,
            snapshot: { v: 1, machineId: source.machineId, updatedAt,
              targets: [{ ...runningActual, serviceState }] } });
        });
        await vi.waitFor(() => expect(hook.getCurrent().launcherState?.targetsById.get("running-service")?.serviceState).toBe(serviceState));
      }
      expect(censusReads).toBe(1);
      await act(async () => {
        storage.getState().applyProjectAccountRowsForScope(scope, {
          ...baseRows, workspaceRefs: [source, beta],
          relationships: [{ ...unrelatedRelationship, relationshipId: 'connected',
            alphaWorkspaceRefId: source.id, controllerMachineId: source.machineId }],
        });
      });
      await vi.waitFor(() => expect(hook.getCurrent().launcherState?.targetsById.get(connectedActual.id)).toEqual(connectedActual));
    } finally {
      await hook.unmount();
    }
  });
});
