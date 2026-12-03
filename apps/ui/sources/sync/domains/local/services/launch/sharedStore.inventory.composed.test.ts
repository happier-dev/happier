import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import type { DaemonLocalServiceInventoryWatchRequestV1 } from '@happier-dev/protocol/local/services/inventory/v1';
import type { LocalServiceLauncherSnapshotV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import { createDeferred, createRenderCommitCounter, flushHookEffects, renderHook, useRenderCommitCounter } from '@/dev/testkit';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';

const rpc = vi.hoisted(() => ({ machine: vi.fn(), launcher: vi.fn() }));
// Only the transport is replaced; daemon publication, parked watches and UI stores stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(rpc.machine);
});

import { createLocalServiceInventoryRegistry } from '../../../../../../../cli/src/daemon/local/services/inventory/registry';
import { createWorktreePortsOwner } from '../../../../../../../cli/src/workspaces/execution/worktreePorts';
import { createLocalServicePreviewRegistry, registerLocalServicePreview } from '../../../../../../../cli/src/daemon/local/services/preview/registry';
import { createLocalServicePreviewRoutes } from '../../../../../../../cli/src/daemon/local/services/preview/routes';
import { getLocalServicePreviewState, resetLocalServicePreviewStoreForTests, subscribeLocalServicePreviewStore } from '../preview/sharedStore';
import { projectLocalServiceInventorySnapshotDeltaV1, projectLocalServiceInventorySnapshotV1 } from '../../../../../../../cli/src/daemon/local/services/inventory/wire';
import { createLocalServiceInventoryRoutes } from '../../../../../../../cli/src/daemon/local/services/inventory/routes';
import { getLocalServiceInventoryState, resetLocalServiceInventoryStoreForTests, subscribeLocalServiceInventoryStore } from '../inventory/sharedStore';
import { getLocalServiceLauncherState, resetLocalServiceLauncherStoreForTests, subscribeLocalServiceLauncherStore } from './sharedStore';

beforeEach(() => {
    rpc.machine.mockReset();
    rpc.launcher.mockReset();
});

afterEach(() => {
    resetLocalServiceLauncherStoreForTests();
    resetLocalServiceInventoryStoreForTests();
    resetLocalServicePreviewStoreForTests();
    vi.useRealTimers();
});

it.each(['current', 'legacy-echo', 'unchanged'] as const)('keeps an idle running Project with Preview quiet on the %s wire', async mode => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const key = { machineId: 'machine-a', serverId: 'server-a', workspaceRoot: '/project' };
    const registry = createLocalServiceInventoryRegistry();
    registry.replaceSnapshot({ v: 1, machineId: key.machineId, generatedAt: 1_000,
        refreshState: 'idle', entries: [], diagnostics: [] });
    const routes = createLocalServiceInventoryRoutes({ registry });
    const previews = createLocalServicePreviewRegistry(() => registry.invalidate());
    const previewRoutes = createLocalServicePreviewRoutes({ machineId: key.machineId, registry: previews });
    const resource = registerLocalServicePreview(previews, {
        previewId: 'preview-a', machineId: key.machineId, owner: { kind: 'session', id: 'session-a' },
        sessionId: 'session-a', target: { scheme: 'http', host: '127.0.0.1', port: 5173 },
        initialPath: { pathname: '/', search: '' }, originMode: 'host',
        display: { title: 'Dev', addressLabel: '127.0.0.1:5173' },
    });
    if (!resource.ok) throw new Error('Expected registered private Preview');
    let running = true;
    const readSnapshot = async (): Promise<LocalServiceLauncherSnapshotV1> => ({
        v: 1, machineId: key.machineId, updatedAt: Date.now(),
        targets: running ? [{
            id: 'dev', source: 'managed_service', machineId: key.machineId, title: 'Dev',
            sourceClass: { kind: 'managed_service', managedServiceId: 'dev' },
            confidence: 'high', state: 'available', serviceState: 'running',
            subtitle: ' /project ', endpointUrl: 'http://127.0.0.1:5173',
            terminalView: { kind: 'terminal_view', machineId: key.machineId, cwd: '/project',
                terminalId: 'dev', terminalKey: 'dev', sessionId: undefined },
            browserTarget: resource.resource.browserTarget, actions: ['manage', 'open_preview'],
        }] : [],
    });
    const throughWire = (reply: object): unknown => JSON.parse(JSON.stringify(reply));
    let watches = 0;
    let previewReads = 0;
    let releasePreview: (() => void) | undefined;
    rpc.machine.mockImplementation(async (request: { method: string; payload: DaemonLocalServiceInventoryWatchRequestV1; signal: AbortSignal }) => {
        if (request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT) {
            previewReads++;
            return throughWire({ protocolVersion: 1, snapshot: await previewRoutes.getSnapshot() });
        }
        if (request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) {
            return throughWire({ protocolVersion: 1, snapshot: LocalServiceLauncherSnapshotV1Schema.parse(await readSnapshot()) });
        }
        const projection = request.payload.launcherProjection;
        if (!projection) throw new Error('Expected qualified Project watch');
        watches++;
        // Bound broken implementations so the regression fails with counts instead of starving the runner.
        if (watches > 8) return new Promise(resolve => request.signal.addEventListener('abort', () => resolve({ protocolVersion: 1, changed: false }), { once: true }));
        if (mode === 'legacy-echo') return throughWire({ protocolVersion: 1, changed: true, snapshot: LocalServiceLauncherSnapshotV1Schema.parse(await readSnapshot()) });
        if (mode === 'unchanged') return { protocolVersion: 1, changed: false };
        const result = await routes.watchLauncherSnapshot({ ...projection, readSnapshot, signal: request.signal });
        return throughWire(result.changed ? { protocolVersion: 1, changed: true, snapshot: LocalServiceLauncherSnapshotV1Schema.parse(result.snapshot) }
            : { protocolVersion: 1, changed: false });
    });
    const subscribe = (listener: () => void) => subscribeLocalServiceLauncherStore(key, listener);
    const getSnapshot = () => getLocalServiceLauncherState(key);
    const page = await renderHook(() => React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot));
    try {
        expect(page.getCurrent().targetsById.get('dev')?.serviceState).toBe('running');
        releasePreview = subscribeLocalServicePreviewStore(key, () => {});
        await flushHookEffects();
        expect(getLocalServicePreviewState(key).generatedAt).not.toBeNull();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(65_000);
            registry.invalidate();
            await flushHookEffects();
        });
        expect({ watches, previewReads }).toEqual({ watches: 1, previewReads: 1 });
        if (mode === 'current') {
            expect(routes.watcherCount()).toBe(1);
            await act(async () => {
                running = false;
                registry.invalidate();
                await flushHookEffects();
            });
            expect(page.getCurrent().targetIds).toEqual([]);
            expect({ watches, previewReads }).toEqual({ watches: 2, previewReads: 2 });
        }
    } finally { releasePreview?.(); await page.unmount(); }
});

it('refreshes mounted Preview only for its own registration changes during Machine observation', async () => {
    const key = { machineId: 'machine-a', serverId: 'server-a' };
    const registry = createLocalServiceInventoryRegistry();
    registry.replaceSnapshot({ v: 1, machineId: key.machineId, generatedAt: 1_000,
        refreshState: 'idle', entries: [], diagnostics: [] });
    const routes = createLocalServiceInventoryRoutes({ registry });
    const previews = createLocalServicePreviewRegistry(() => registry.invalidate('preview'));
    const previewRoutes = createLocalServicePreviewRoutes({ machineId: key.machineId, registry: previews });
    const resource = {
        previewId: 'preview-a', machineId: key.machineId, owner: { kind: 'session' as const, id: 'session-a' },
        sessionId: 'session-a', target: { scheme: 'http' as const, host: '127.0.0.1', port: 5173 },
        initialPath: { pathname: '/', search: '' }, originMode: 'host' as const,
        display: { title: 'Dev', addressLabel: '127.0.0.1:5173' },
    };
    expect(registerLocalServicePreview(previews, resource).ok).toBe(true);
    let previewReads = 0;
    rpc.machine.mockImplementation(async (request: { method: string; payload: DaemonLocalServiceInventoryWatchRequestV1; signal: AbortSignal }) => {
        if (request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_PREVIEW_SNAPSHOT) {
            previewReads++;
            return { protocolVersion: 1, snapshot: await previewRoutes.getSnapshot() };
        }
        if (request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_SNAPSHOT) {
            return { protocolVersion: 1, snapshot: projectLocalServiceInventorySnapshotV1(registry.getSnapshot()) };
        }
        const result = await routes.watchSnapshot({ ...request.payload, signal: request.signal });
        if (!result.changed) return { protocolVersion: 1, changed: false };
        return result.base
            ? { protocolVersion: 1, changed: true, delta: projectLocalServiceInventorySnapshotDeltaV1(result.base, result.snapshot) }
            : { protocolVersion: 1, changed: true, snapshot: projectLocalServiceInventorySnapshotV1(result.snapshot) };
    });
    const releaseInventory = subscribeLocalServiceInventoryStore(key, () => {});
    await vi.waitFor(() => expect(routes.watcherCount()).toBe(2));
    const releasePreview = subscribeLocalServicePreviewStore(key, () => {});
    try {
        await vi.waitFor(() => expect(getLocalServicePreviewState(key).previewIds).toEqual(['preview-a']));
        for (let index = 1; index <= 3; index++) {
            registry.replaceSnapshot({ ...registry.getSnapshot(), diagnostics: [{ code: `unrelated_listener_${index}`, severity: 'info' }] });
            await flushHookEffects();
        }
        expect(getLocalServiceInventoryState(key).diagnostics).toEqual([expect.objectContaining({ code: 'unrelated_listener_3' })]);
        expect(previewReads).toBe(1);
        expect(registerLocalServicePreview(previews, { ...resource, initialPath: { pathname: '/ready', search: '' } }).ok).toBe(true);
        await vi.waitFor(() => expect(getLocalServicePreviewState(key).previewsById.get('preview-a')?.resource.initialPath.pathname).toBe('/ready'));
        expect(previewReads).toBe(2);
    } finally { releasePreview(); releaseInventory(); }
});

it('pushes a port-only launcher change through the existing qualified watch and store', async () => {
    const rootPath = await mkdtemp(join(tmpdir(), 'launcher-ports-'));
    const owner = createWorktreePortsOwner({ statePath: join(rootPath, 'ports.json') });
    const assigned = await owner.assign({ rootPath, slots: 1 });
    if (assigned.kind !== 'ready') throw new Error('Real worktree assignment unavailable');
    const registry = createLocalServiceInventoryRegistry();
    registry.replaceSnapshot({ v: 1, machineId: 'machine-a', generatedAt: 1, refreshState: 'idle', entries: [], diagnostics: [] });
    const routes = createLocalServiceInventoryRoutes({ registry, worktreePorts: owner });
    let updatedAt = 1;
    let targets: LocalServiceLauncherSnapshotV1['targets'] = [];
    const readSnapshot = async (): Promise<LocalServiceLauncherSnapshotV1> => ({ v: 1, machineId: 'machine-a', updatedAt: updatedAt++,
        targets, worktreePorts: { rootPath, result: await owner.read({ rootPath }) } });
    const baselines: unknown[] = [];
    rpc.machine.mockImplementation(async (request: { method: string; payload: DaemonLocalServiceInventoryWatchRequestV1; signal: AbortSignal }) => {
        if (request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT)
            return { protocolVersion: 1, snapshot: await readSnapshot() };
        const projection = request.payload.launcherProjection;
        if (!projection) throw new Error('Expected qualified launcher watch');
        baselines.push(projection.worktreePorts);
        return { protocolVersion: 1, ...await routes.watchLauncherSnapshot({ ...projection, readSnapshot, signal: request.signal }) };
    });
    const key = { machineId: 'machine-a', serverId: 'server-a', workspaceRoot: rootPath };
    const release = subscribeLocalServiceLauncherStore(key, () => {});
    try {
        await vi.waitFor(() => expect(getLocalServiceLauncherState(key).worktreePorts?.result).toEqual(assigned));
        await vi.waitFor(() => expect(baselines).toHaveLength(1));
        expect(baselines[0]).toEqual({ rootPath, result: assigned });
        // Positive transport/watch control: a material target change must arrive first.
        targets = [{ id: 'control', source: 'package_script', machineId: 'machine-a', title: 'Control',
            confidence: 'high', state: 'unavailable', unavailableReason: 'launch_unavailable', actions: [] }];
        registry.invalidate();
        await vi.waitFor(() => expect(getLocalServiceLauncherState(key).targetIds).toEqual(['control']));
        await vi.waitFor(() => expect(baselines).toHaveLength(2));
        const retainedTargets = getLocalServiceLauncherState(key).targetsById;
        const reassigned = await owner.reassign({ rootPath, slots: 1, isActive: false });
        if (reassigned.kind !== 'ready') throw new Error('Real worktree reassignment unavailable');
        expect(reassigned.assignment.ports).not.toEqual(assigned.assignment.ports);
        await vi.waitFor(() => expect(getLocalServiceLauncherState(key).worktreePorts?.result).toEqual(reassigned));
        expect(getLocalServiceLauncherState(key).targetsById).toBe(retainedTargets);
    } finally { release(); await rm(rootPath, { recursive: true, force: true }); }
});

it('parks each qualified launcher projection independently of broad Machine observation', async () => {
    const registry = createLocalServiceInventoryRegistry();
    registry.replaceSnapshot({ v: 1, machineId: 'machine-a', generatedAt: 1_000,
        refreshState: 'idle', entries: [], diagnostics: [] });
    const routes = createLocalServiceInventoryRoutes({ registry });
    const observations: { scopes: unknown; signal: AbortSignal }[] = [];
    let inventoryReads = 0;
    rpc.machine.mockImplementation(async (request: { method: string; payload: DaemonLocalServiceInventoryWatchRequestV1; signal: AbortSignal }) => {
        if (request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) {
            if (request.payload.launcherProjection) {
                observations.push({ scopes: [request.payload.launcherProjection.request], signal: request.signal });
                return { protocolVersion: 1, ...await routes.watchLauncherSnapshot({
                    targets: request.payload.launcherProjection.targets,
                    readSnapshot: async () => ({ v: 1, machineId: 'machine-a', updatedAt: Date.now(), targets: [] }),
                    signal: request.signal,
                }) };
            }
            if (request.payload.observationOnly) observations.push({ scopes: request.payload.launcherScopes ?? [], signal: request.signal });
            // `base` is daemon-local delta input, never part of the snapshot wire reply.
            const { base: _base, ...reply } = await routes.watchSnapshot({ ...request.payload, signal: request.signal });
            return { protocolVersion: 1, ...reply };
        }
        if (request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_LAUNCHER_SNAPSHOT) return {
            protocolVersion: 1, snapshot: { v: 1, machineId: 'machine-a', updatedAt: 1_000, targets: [] },
        };
        inventoryReads++;
        return { protocolVersion: 1, snapshot: registry.getSnapshot() };
    });
    const machine = { machineId: 'machine-a', serverId: 'server-a' };
    const a = { ...machine, workspaceRoot: '/workspace/a' };
    const b = { ...machine, sessionId: 'session-b' };
    const releaseMachine = subscribeLocalServiceInventoryStore(machine, () => {});
    const releases: (() => void)[] = [releaseMachine];
    const activeScopes = () => observations.filter(observation => !observation.signal.aborted).map(observation => observation.scopes);
    try {
        await vi.waitFor(() => expect(activeScopes()).toEqual([[]]));
        expect(inventoryReads).toBe(1);
        const leaveA = subscribeLocalServiceLauncherStore(a, () => {});
        releases.push(leaveA);
        await vi.waitFor(() => expect(activeScopes()).toEqual([[], [{ workspaceRoot: a.workspaceRoot }]]));
        const duplicate = subscribeLocalServiceLauncherStore(a, () => {});
        releases.push(duplicate);
        const enrolled = observations.length;
        leaveA();
        await flushHookEffects();
        expect(activeScopes()).toEqual([[], [{ workspaceRoot: a.workspaceRoot }]]);
        expect(observations).toHaveLength(enrolled);
        duplicate();
        await vi.waitFor(() => expect(activeScopes()).toEqual([[]]));
        const leaveB = subscribeLocalServiceLauncherStore(b, () => {});
        releases.push(leaveB);
        await vi.waitFor(() => expect(activeScopes()).toEqual([[], [{ sessionId: b.sessionId }]]));
        leaveB();
        await vi.waitFor(() => expect(activeScopes()).toEqual([[]]));
        releases.push(subscribeLocalServiceLauncherStore({ ...machine, scope: 'machine', workspaceRoot: a.workspaceRoot }, () => {}));
        releases.push(subscribeLocalServiceLauncherStore({ ...a, projection: 'managed_bindings' }, () => {}));
        await flushHookEffects();
        expect(activeScopes()).toEqual([[], [{ scope: 'machine', workspaceRoot: a.workspaceRoot }],
            [{ workspaceRoot: a.workspaceRoot, projection: 'managed_bindings' }]]);
        const idleObservations = observations.length;
        for (let index = 0; index < 75; index++) {
            registry.replaceSnapshot({ ...registry.getSnapshot(), generatedAt: 2_000 + index });
            await flushHookEffects();
        }
        expect(observations).toHaveLength(idleObservations);
        expect(inventoryReads).toBe(1);
    } finally { for (const release of releases) release(); }
    await flushHookEffects();
    expect(activeScopes()).toEqual([]);
});

it('keeps mounted Machine observation enrolled across 75 material inventory replies and cancels on the final unmount', async () => {
    const registry = createLocalServiceInventoryRegistry();
    registry.replaceSnapshot({ v: 1, machineId: 'machine-a', generatedAt: 1_000,
        refreshState: 'idle', entries: [], diagnostics: [] });
    const demand: number[] = [];
    const routes = createLocalServiceInventoryRoutes({ registry, onWatcherCountChanged: count => demand.push(count) });
    const observationSignals: AbortSignal[] = [];
    rpc.machine.mockImplementation(async (request: { method: string; payload: { sinceGeneratedAt?: number; observationOnly?: boolean }; signal: AbortSignal }) => {
        if (request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) {
            if (request.payload.observationOnly) observationSignals.push(request.signal);
            const { base: _base, ...reply } = await routes.watchSnapshot({ ...request.payload, signal: request.signal });
            return { protocolVersion: 1, ...reply };
        }
        return { protocolVersion: 1, snapshot: registry.getSnapshot() };
    });
    const key = { machineId: 'machine-a', serverId: 'server-a' };
    const first = subscribeLocalServiceInventoryStore(key, () => {});
    const second = subscribeLocalServiceInventoryStore({ ...key, sessionId: 'session-a' }, () => {});
    try {
        await vi.waitFor(() => expect(getLocalServiceInventoryState(key).generatedAt).toBe(1_000));
        await flushHookEffects();
        demand.length = 0;
        for (let index = 1; index <= 75; index++) {
            registry.replaceSnapshot({ ...registry.getSnapshot(), generatedAt: 1_000 + index,
                diagnostics: [{ code: `material_change_${index}`, severity: 'info' }] });
            await flushHookEffects();
            expect(getLocalServiceInventoryState(key).generatedAt).toBe(1_000 + index);
        }
        expect(demand).not.toContain(0);
        expect(observationSignals).toHaveLength(1);
        expect(observationSignals[0].aborted).toBe(false);
        first();
        await flushHookEffects();
        expect(routes.watcherCount()).toBe(2);
        expect(observationSignals[0].aborted).toBe(false);
        second();
        await flushHookEffects();
        expect(observationSignals[0].aborted).toBe(true);
        expect(routes.watcherCount()).toBe(0);
    } finally { first(); second(); }
});

it.each(['observation', 'snapshot'] as const)('releases producer demand after a terminal %s transport failure and restores it on reconnect', async failedRequest => {
    const registry = createLocalServiceInventoryRegistry();
    registry.replaceSnapshot({ v: 1, machineId: 'machine-a', generatedAt: 1_000,
        refreshState: 'idle', entries: [], diagnostics: [] });
    const routes = createLocalServiceInventoryRoutes({ registry });
    const failure = createDeferred<never>();
    let failCurrentTransport = true;
    const signals: AbortSignal[] = [];
    rpc.machine.mockImplementation(async (request: { method: string; payload: { sinceGeneratedAt?: number; observationOnly?: true }; signal: AbortSignal }) => {
        if (request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) {
            signals.push(request.signal);
            const reply = routes.watchSnapshot({ ...request.payload, signal: request.signal });
            const { base: _base, ...result } = await (failCurrentTransport
                && Boolean(request.payload.observationOnly) === (failedRequest === 'observation')
                ? Promise.race([reply, failure.promise]) : reply);
            return { protocolVersion: 1, ...result };
        }
        return { protocolVersion: 1, snapshot: registry.getSnapshot() };
    });
    const key = { machineId: 'machine-a', serverId: 'server-a' };
    const release = subscribeLocalServiceInventoryStore(key, () => {});
    try {
        await vi.waitFor(() => expect(routes.watcherCount()).toBe(2));
        failCurrentTransport = false;
        failure.reject(new Error('connection dropped'));
        await vi.waitFor(() => expect(routes.watcherCount()).toBe(0));
        expect(signals.every(signal => signal.aborted)).toBe(true);
        expect(getLocalServiceInventoryState(key).generatedAt).toBe(1_000);
        expect(getLocalServiceInventoryState(key).refreshState).toBe('error');
        const failedRequests = signals.length;
        await flushHookEffects();
        expect(signals).toHaveLength(failedRequests);
        registry.replaceSnapshot({ ...registry.getSnapshot(), generatedAt: 2_000,
            diagnostics: [{ code: 'connection_recovered', severity: 'info' }] });
        publishHomeAccountChange('server-a', ['self'], { source: 'connected' });
        await vi.waitFor(() => expect(getLocalServiceInventoryState(key).generatedAt).toBe(2_000));
        await vi.waitFor(() => expect(routes.watcherCount()).toBe(2));
    } finally { release(); }
    await flushHookEffects();
    expect(routes.watcherCount()).toBe(0);
});

it('refreshes a retained Session projection after a managed-only Stop through its projected watch', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const registry = createLocalServiceInventoryRegistry();
    registry.replaceSnapshot({ v: 1, machineId: 'machine-a', generatedAt: 1_000,
        refreshState: 'idle', entries: [], diagnostics: [] });
    const routes = createLocalServiceInventoryRoutes({ registry });
    let running = true;
    let reads = 0;
    const unrelated = { id: 'unrelated', machineId: 'machine-a', source: 'inventory_entry',
        sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'unrelated' },
        title: 'Unrelated listener', confidence: 'high', state: 'available', actions: [] } as const;
    const readSnapshot = (sessionId?: string): LocalServiceLauncherSnapshotV1 => LocalServiceLauncherSnapshotV1Schema.parse({
            v: 1, machineId: 'machine-a', sessionId, updatedAt: registry.getSnapshot().generatedAt,
            targets: [...(running ? [{ id: 'managed', machineId: 'machine-a', source: 'managed_service',
                sourceClass: { kind: 'managed_service', managedServiceId: 'managed' },
                title: 'Managed', confidence: 'high', state: 'available', actions: ['manage'] }] : []), unrelated],
        });
    rpc.machine.mockImplementation(async (request: { method: string; payload: DaemonLocalServiceInventoryWatchRequestV1 & { sessionId?: string }; signal: AbortSignal }) => {
        if (request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) {
            const projection = request.payload.launcherProjection;
            if (!projection) throw new Error('Launcher requires its projected watch');
            return { protocolVersion: 1, ...await routes.watchLauncherSnapshot({ targets: projection.targets,
                readSnapshot: async () => readSnapshot(projection.request.sessionId), signal: request.signal }) };
        }
        reads++;
        return { protocolVersion: 1, snapshot: readSnapshot(request.payload.sessionId) };
    });
    const machine = { machineId: 'machine-a', serverId: 'server-a' };
    const session = { ...machine, sessionId: 'session-a', scope: 'workspace' as const };
    const sessionListener = vi.fn();
    let releaseSession = subscribeLocalServiceLauncherStore(session, sessionListener);
    const releaseMachine = subscribeLocalServiceLauncherStore(machine, () => {});
    try {
        await vi.waitFor(() => expect(getLocalServiceLauncherState(session).targetIds).toEqual(['managed', 'unrelated']));
        await vi.waitFor(() => expect(routes.watcherCount()).toBe(2));
        await flushHookEffects();
        const retainedUnrelated = getLocalServiceLauncherState(session).targetsById.get('unrelated');
        releaseSession();
        running = false;
        registry.replaceSnapshot({ ...registry.getSnapshot(), generatedAt: 2_000 }, { invalidate: true });
        await vi.waitFor(() => expect(getLocalServiceLauncherState(machine).targetIds).toEqual(['unrelated']));
        releaseSession = subscribeLocalServiceLauncherStore(session, sessionListener);
        await vi.waitFor(() => expect(getLocalServiceLauncherState(session).targetIds).toEqual(['unrelated']));
        expect(getLocalServiceLauncherState(session).targetsById.get('unrelated')).toBe(retainedUnrelated);
        await flushHookEffects();
        const settledReads = reads;
        sessionListener.mockClear();
        for (let scan = 0; scan < 75; scan++) {
            registry.replaceSnapshot({ ...registry.getSnapshot(), generatedAt: 3_000 + scan });
            await flushHookEffects();
        }
        expect(reads).toBe(settledReads);
        expect(sessionListener).not.toHaveBeenCalled();
        expect(routes.watcherCount()).toBe(2);
        const settledWatches = rpc.machine.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH).length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(rpc.machine.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH))
            .toHaveLength(settledWatches);
    } finally { releaseSession(); releaseMachine(); }
});

it('keeps scoped Service rows uncommitted for 75 unrelated listener changes and no-change launcher replies', async () => {
    const registry = createLocalServiceInventoryRegistry();
    registry.replaceSnapshot({ v: 1, machineId: 'machine-a', generatedAt: 1_000,
        refreshState: 'idle', entries: [], diagnostics: [] });
    const routes = createLocalServiceInventoryRoutes({ registry });
    let reads = 0;
    const readSnapshot = (): LocalServiceLauncherSnapshotV1 => LocalServiceLauncherSnapshotV1Schema.parse({
            v: 1, machineId: 'machine-a', updatedAt: 1_000 + ++reads,
            targets: [{ id: 'scoped-service', machineId: 'machine-a', source: 'managed_service',
                sourceClass: { kind: 'managed_service', managedServiceId: 'scoped-service' },
                title: 'Scoped service', confidence: 'high', state: 'available', actions: ['manage'] }],
        });
    rpc.machine.mockImplementation(async (request: { method: string; payload: DaemonLocalServiceInventoryWatchRequestV1; signal: AbortSignal }) => {
        if (request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) {
            const projection = request.payload.launcherProjection;
            if (!projection) throw new Error('Launcher requires its projected watch');
            return { protocolVersion: 1, ...await routes.watchLauncherSnapshot({ targets: projection.targets,
                readSnapshot: async () => readSnapshot(), signal: request.signal }) };
        }
        return { protocolVersion: 1, snapshot: readSnapshot() };
    });
    const key = { machineId: 'machine-a', serverId: 'server-a', scope: 'workspace' as const, workspaceRoot: '/scoped' };
    const counter = createRenderCommitCounter();
    const subscribe = (listener: () => void) => subscribeLocalServiceLauncherStore(key, listener);
    const getSnapshot = () => getLocalServiceLauncherState(key);
    const hook = await renderHook(() => {
        const state = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
        useRenderCommitCounter(counter);
        return state.targetsById.get('scoped-service');
    });
    try {
        await vi.waitFor(() => expect(hook.getCurrent()?.id).toBe('scoped-service'));
        await vi.waitFor(() => expect(routes.watcherCount()).toBe(1));
        await flushHookEffects();
        const initialWatches = rpc.machine.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH).length;
        counter.reset();
        for (let index = 1; index <= 75; index++) {
            await act(async () => {
                registry.replaceSnapshot({ ...registry.getSnapshot(), generatedAt: 1_000 + index,
                    entries: [{ id: 'unrelated-listener', machineId: 'machine-a',
                        address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
                        port: 10_000 + index, protocol: 'tcp', detectedAt: 1_000, lastSeenAt: 1_000 + index,
                        state: 'listening', source: 'detected', labels: [], confidence: 'high',
                        processOwnershipConfidence: 'medium', workspaceAssociationConfidence: 'low', diagnostics: [] }] });
                await flushHookEffects();
            });
        }
        // The owner compares the projection on activity; no remote reply or row commit occurs.
        expect(rpc.machine.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH)).toHaveLength(initialWatches);
        expect(counter.read().commits).toBe(0);
        expect(hook.getCurrent()?.id).toBe('scoped-service');
    } finally { await hook.unmount(); }
});

it('ignores unchanged scans and unrelated diagnostics but delivers its own material projection', async () => {
    const registry = createLocalServiceInventoryRegistry();
    registry.replaceSnapshot({ v: 1, machineId: 'machine-a', generatedAt: 1_000,
        refreshState: 'idle', entries: [], diagnostics: [] });
    const routes = createLocalServiceInventoryRoutes({ registry });
    rpc.machine.mockImplementation(async (request: { method: string; payload: DaemonLocalServiceInventoryWatchRequestV1; signal: AbortSignal }) => {
        if (request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH) {
            const projection = request.payload.launcherProjection;
            if (!projection) throw new Error('Launcher requires its projected watch');
            return { protocolVersion: 1, ...await routes.watchLauncherSnapshot({ targets: projection.targets,
                readSnapshot: async () => (await rpc.launcher(request)).snapshot, signal: request.signal }) };
        }
        return rpc.launcher(request);
    });
    rpc.launcher.mockResolvedValue({ protocolVersion: 1,
        snapshot: LocalServiceLauncherSnapshotV1Schema.parse({ v: 1, machineId: 'machine-a', updatedAt: 1_000, targets: [] }) });
    const release = subscribeLocalServiceLauncherStore({ machineId: 'machine-a', serverId: 'server-a' }, () => {});
    try {
        await vi.waitFor(() => expect(routes.watcherCount()).toBe(1));
        await flushHookEffects();
        const initialReads = rpc.launcher.mock.calls.length;
        for (let index = 1; index <= 75; index++) {
            registry.replaceSnapshot({ ...registry.getSnapshot(), generatedAt: 1_000 + index * 10_000 });
            await flushHookEffects();
        }
        expect(rpc.launcher.mock.calls.length - initialReads).toBe(0);
        registry.replaceSnapshot({ ...registry.getSnapshot(), generatedAt: 761_000,
            diagnostics: [{ code: 'local_services_process_facts_unavailable', severity: 'warning' }] });
        await flushHookEffects();
        const wireWatches = () => rpc.machine.mock.calls.filter(([request]) => request.method === RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH).length;
        expect(wireWatches()).toBe(1);
        const snapshot = LocalServiceLauncherSnapshotV1Schema.parse({ v: 1, machineId: 'machine-a', updatedAt: 762_000,
            targets: [{ id: 'own-service', machineId: 'machine-a', source: 'managed_service',
                title: 'Own Service', confidence: 'high', state: 'available', actions: ['manage'] }] });
        rpc.launcher.mockResolvedValue({ protocolVersion: 1, snapshot });
        registry.invalidate();
        await vi.waitFor(() => expect(getLocalServiceLauncherState({ machineId: 'machine-a', serverId: 'server-a' }).targetIds).toEqual(['own-service']));
        expect(wireWatches()).toBe(2);
    } finally { release(); }
});
