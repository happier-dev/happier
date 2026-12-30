import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalServiceLauncherSnapshotV1Schema, type LocalServiceLauncherSnapshotV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorktreePortsOwner } from '@/workspaces/execution/worktreePorts';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';

import { listenerAdapter, listenerResourceId, observeListener } from '@happier-dev/plugins-machine-services/manifest';
import { LocalServiceInventorySnapshotV1Schema, DaemonLocalServiceInventoryWatchResponseV1Schema } from '@happier-dev/protocol/local/services/inventory/v1';
import { projectLocalServiceInventorySnapshotDeltaV1 } from './wire';
import { createLocalServiceInventoryAnnotationsFileStore } from './annotationsFile';
import { createLocalServiceInventoryRegistry } from './registry';
import { createLocalServiceInventoryRoutes } from './routes';

function snapshotAt(generatedAt: number, entryId = 'entry-1') {
    return {
        v: 1 as const,
        machineId: 'machine-a',
        generatedAt,
        refreshState: 'idle' as const,
        diagnostics: [],
        entries: [{
            id: entryId,
            machineId: 'machine-a',
            address: { kind: 'loopback' as const, host: '127.0.0.1', family: 'ipv4' as const },
            port: 5173,
            protocol: 'tcp' as const,
            detectedAt: generatedAt,
            lastSeenAt: generatedAt,
            state: 'listening' as const,
            source: 'detected' as const,
            labels: [],
            confidence: 'high' as const,
            processOwnershipConfidence: 'medium' as const,
            workspaceAssociationConfidence: 'high' as const,
            diagnostics: [],
        }],
    };
}

async function watchSocket(routes: ReturnType<typeof createLocalServiceInventoryRoutes>, port = 5173) {
    const phases: string[] = [];
    const observation = await observeListener({
        adapter: listenerAdapter,
        nativeResourceId: listenerResourceId({ protocol: 'tcp', address: '127.0.0.1', port }),
    }, value => phases.push(value.phase), routes.listenerInventory);
    return { phases, dispose: observation.dispose };
}

describe('createLocalServiceInventoryRoutes', () => {
    it('keeps a forgotten listener present until a complete scan observes its disappearance', async () => {
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot(snapshotAt(1_000));
        const watch = await watchSocket(createLocalServiceInventoryRoutes({ registry }));
        try {
            expect(registry.forgetEntry({ inventoryId: 'entry-1', updatedAt: 1_100 }).ok).toBe(true);
            expect(registry.getSnapshot().entries).toEqual([]);
            expect(watch.phases).toEqual(['running']);
            registry.replaceSnapshot({ ...snapshotAt(2_000), entries: [] });
            expect(watch.phases).toEqual(['running', 'stopped']);
        } finally { await watch.dispose(); }
    });

    it('stays unknown when invalidation precedes the first accepted scan', async () => {
        const registry = createLocalServiceInventoryRegistry();
        registry.invalidate('preview');
        const watch = await watchSocket(createLocalServiceInventoryRoutes({ registry }));
        try {
            expect(watch.phases).toEqual(['unknown']);
            registry.replaceSnapshot({ ...snapshotAt(2_000), entries: [] });
            expect(watch.phases).toEqual(['unknown', 'stopped']);
        } finally { await watch.dispose(); }
    });

    it.each(['darwin_lsof_scan_partial', 'windows_netstat_scan_partial'])(
        'observes presence but cannot prove absence from %s', async code => {
            const registry = createLocalServiceInventoryRegistry();
            registry.replaceSnapshot({ ...snapshotAt(1_000), diagnostics: [{ code, severity: 'warning' as const }] });
            const routes = createLocalServiceInventoryRoutes({ registry });
            const present = await watchSocket(routes);
            const missing = await watchSocket(routes, 5174);
            try {
                expect(present.phases).toEqual(['running']);
                expect(missing.phases).toEqual(['unknown']);
                registry.replaceSnapshot({ ...snapshotAt(2_000), entries: [] });
                expect(present.phases).toEqual(['running', 'stopped']);
                expect(missing.phases).toEqual(['unknown', 'stopped']);
            } finally { await Promise.all([present.dispose(), missing.dispose()]); }
        },
    );

    it('wakes a passive Session summary for recorded exits without acquiring native demand', async () => {
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot(snapshotAt(1_000));
        const demand = vi.fn();
        const routes = createLocalServiceInventoryRoutes({ registry, onWatcherCountChanged: demand });
        const abort = new AbortController();
        const initial = await routes.watchSessionProgramSummary({ sessionId: 'session-a' });
        expect(initial.changed).toBe(true);
        if (!initial.changed) throw new Error('missing initial summary');
        const pending = routes.watchSessionProgramSummary({ sessionId: 'session-a', held: initial.snapshot, signal: abort.signal });
        let changed: Awaited<typeof pending> | undefined;
        void pending.then(result => { changed = result; });
        try {
            registry.replaceSnapshot({ ...snapshotAt(2_000), recordedProgramFailures: [
                { terminalId: 'failure', terminalKey: 'build', cwd: '/repo', sessionId: 'session-a', ended: true, exit: { exitCode: 17, signal: null } },
                { terminalId: 'foreign', terminalKey: 'build', cwd: '/repo', sessionId: 'session-b', ended: true, exit: { exitCode: 19, signal: null } },
            ] });
            await vi.waitFor(() => expect(changed).toEqual({ changed: true, snapshot: { runningCount: 0, exitedCount: 1, ports: [] } }));
            expect(demand).not.toHaveBeenCalled();
            expect(routes.watcherCount()).toBe(0);
        } finally { abort.abort(); await pending; }
    });

    it('counts workers with excluded listeners without exposing their ports to guests', async () => {
        const registry = createLocalServiceInventoryRegistry();
        const base = snapshotAt(1_000).entries[0]!;
        const program = (id: string, pid: number, port: number) => ({
            id, sessionId: 'session-a', pid, label: id, command: id, workspacePath: '/repo', status: 'running' as const,
            ports: [{ port, address: '127.0.0.1', addressLabel: `localhost:${port}`, protocol: 'tcp' as const, inventoryId: `entry-${port}` }],
        });
        const classified = (port: number, kind: string, lowSignal: boolean) => ({
            ...base, id: `entry-${port}`, port,
            classification: { kind, displayName: kind, confidence: 'high' as const, lowSignal, signals: [] },
        });
        const database = classified(5432, 'system', true);
        const databaseWorker = program('database', 10, 5432);
        registry.replaceSnapshot({ ...snapshotAt(1_000), entries: [database], backgroundPrograms: [databaseWorker] });
        const routes = createLocalServiceInventoryRoutes({ registry, accountId: 'owner', machineId: 'machine-a' });
        const { getSummary } = routes;
        if (!getSummary) throw new Error('Expected the local service summary route');
        const read = async (guest: boolean) => {
            const result = await routes.watchSessionProgramSummary({ sessionId: 'session-a' }, guest ? {
                machineAdmission: { actorAccountId: 'guest', custodianAccountId: 'owner', machineId: 'machine-a',
                    installationId: 'installation-a', role: 'use', encryptionMode: 'plain' },
                ownSessionReadId: 'session-a', signal: new AbortController().signal,
                verifyMachineAdmissionCurrent: async () => true,
            } : undefined);
            if (!result.changed) throw new Error('missing summary');
            return result.snapshot;
        };

        expect(await read(true)).toEqual({ runningCount: 1, ports: [] });
        expect(await read(false)).toEqual({ runningCount: 1, ports: [5432] });
        await expect(getSummary()).resolves.toEqual({ v: 1, state: 'ready', runningCount: 1 });

        const web = classified(5173, 'vite', false);
        const webWorker = program('web', 11, 5173);
        registry.replaceSnapshot({ ...snapshotAt(2_000), entries: [database, web],
            backgroundPrograms: [databaseWorker, webWorker] });
        expect(await read(true)).toEqual({ runningCount: 2, ports: [5173] });
        await expect(getSummary()).resolves.toEqual({ v: 1, state: 'ready', runningCount: 2 });

        const onBothPorts = {
            ...databaseWorker,
            ports: [...databaseWorker.ports, ...webWorker.ports],
        };
        registry.replaceSnapshot({ ...snapshotAt(3_000), entries: [database, web], backgroundPrograms: [onBothPorts] });
        expect(await read(true)).toEqual({ runningCount: 1, ports: [5173] });
        await expect(getSummary()).resolves.toEqual({ v: 1, state: 'ready', runningCount: 1 });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('reads the launcher projection once per wake and retains changes arriving during the read', async () => {
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot(snapshotAt(1_000));
        const routes = createLocalServiceInventoryRoutes({ registry });
        const abort = new AbortController();
        let reads = 0;
        let worktreePorts: LocalServiceLauncherSnapshotV1['worktreePorts'];
        let changeDuringRead = false;
        const targets: LocalServiceLauncherSnapshotV1['targets'] = [{
            id: 'dev', machineId: 'machine-a', source: 'managed_service', title: 'Dev',
            subtitle: ' /project ', confidence: 'high', state: 'available', serviceState: 'running', actions: ['manage'],
            terminalView: { kind: 'terminal_view', machineId: 'machine-a', cwd: '/project',
                terminalId: 'dev', terminalKey: 'dev', sessionId: undefined },
        }];
        const readSnapshot = async () => {
            reads++;
            const snapshot = { v: 1 as const, machineId: 'machine-a', updatedAt: reads, targets, ...(worktreePorts ? { worktreePorts } : {}) };
            if (changeDuringRead) {
                changeDuringRead = false;
                worktreePorts = { rootPath: '/workspace', result: { kind: 'ready', assignment: { ports: [5173], listenerPorts: {} } } };
                registry.replaceSnapshot(snapshotAt(3_000));
            }
            return snapshot;
        };
        const held = LocalServiceLauncherSnapshotV1Schema.parse(JSON.parse(JSON.stringify({
            v: 1, machineId: 'machine-a', updatedAt: 0, targets,
        })));
        const pending = routes.watchLauncherSnapshot({ targets: held.targets, readSnapshot, signal: abort.signal });
        try {
            await vi.waitFor(() => expect(routes.watcherCount()).toBe(1));
            expect(reads).toBe(1);
            registry.replaceSnapshot(snapshotAt(2_000));
            await vi.waitFor(() => expect(reads).toBeGreaterThan(1));
            expect(reads).toBe(2);
            expect(routes.watcherCount()).toBe(1);
            changeDuringRead = true;
            registry.replaceSnapshot(snapshotAt(2_500));
            expect(await pending).toMatchObject({ changed: true, snapshot: { worktreePorts: { result: { assignment: { ports: [5173] } } } } });
            expect(reads).toBe(4);
        } finally { abort.abort(); await pending; }
        expect(routes.watcherCount()).toBe(0);
    });

    it('retains an assignment change during the first asynchronous root subscription', async () => {
        const rootPath = await mkdtemp(join(tmpdir(), 'launcher-assignment-'));
        const owner = createWorktreePortsOwner({ statePath: join(rootPath, 'ports.json') });
        const assigned = await owner.assign({ rootPath, slots: 1 });
        expect(assigned.kind).toBe('ready');
        const registry = createLocalServiceInventoryRegistry();
        const routes = createLocalServiceInventoryRoutes({ registry, worktreePorts: owner });
        const abort = new AbortController();
        let reads = 0;
        let releaseDuringRealpath = false;
        // Root resolution is the filesystem boundary; assignment and watch owners stay real.
        const pending = runWithWorkspaceSource({ ...localWorkspaceSource, realpath: async path => {
            if (releaseDuringRealpath) {
                releaseDuringRealpath = false;
                await owner.release({ rootPath });
            }
            return localWorkspaceSource.realpath(path);
        } }, () => routes.watchLauncherSnapshot({ targets: [], worktreePorts: { rootPath, result: assigned },
            signal: abort.signal, readSnapshot: async () => {
                const result = await owner.read({ rootPath });
                reads++;
                if (reads === 1) releaseDuringRealpath = true;
                return { v: 1, machineId: 'machine-a', updatedAt: reads, targets: [], worktreePorts: { rootPath, result } };
            } }));
        let settled: Awaited<typeof pending> | undefined;
        void pending.then(result => { settled = result; });
        try {
            await vi.waitFor(() => expect(settled).toMatchObject({ changed: true,
                snapshot: { worktreePorts: { result: { kind: 'ready', assignment: { ports: [] } } } } }));
            expect(reads).toBe(2);
        } finally { abort.abort(); await pending; await rm(rootPath, { recursive: true, force: true }); }
    });

    it('reads snapshots and applies label patches through the inventory registry', async () => {
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot({
            v: 1,
            machineId: 'machine-a',
            generatedAt: 1_000,
            refreshState: 'idle',
            diagnostics: [],
            entries: [{
                id: 'entry-1',
                machineId: 'machine-a',
                address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
                port: 5173,
                protocol: 'tcp',
                detectedAt: 1_000,
                lastSeenAt: 1_000,
                state: 'listening',
                source: 'detected',
                labels: [],
                confidence: 'high',
                processOwnershipConfidence: 'medium',
                workspaceAssociationConfidence: 'high',
                diagnostics: [],
            }],
        });
        const routes = createLocalServiceInventoryRoutes({ registry });

        expect((await routes.getSnapshot()).entries).toHaveLength(1);
        expect(await routes.patchLabel({
            inventoryId: 'entry-1',
            label: { text: 'Web app' },
            source: 'user',
            now: 2_000,
        })).toEqual({ ok: true });
        expect((await routes.getSnapshot()).entries[0]?.labels.map((label) => label.text)).toEqual(['Web app']);
    });
    it('keeps an accepted 121-character label readable in a watch and after daemon restart', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'inventory-label-watch-'));
        const abort = new AbortController();
        const text = 'x'.repeat(121);
        try {
            const annotations = createLocalServiceInventoryAnnotationsFileStore({ path: join(dir, 'annotations.json') });
            const registry = createLocalServiceInventoryRegistry({ annotations });
            registry.replaceSnapshot(snapshotAt(1_000));
            const routes = createLocalServiceInventoryRoutes({ registry });
            const before = await routes.getSnapshot();
            const watch = routes.watchSnapshot({ sinceGeneratedAt: before.generatedAt, signal: abort.signal });
            expect(await routes.patchLabel({ inventoryId: 'entry-1', label: { text }, source: 'user', now: 2_000 }))
                .toEqual({ ok: true });
            const restarted = createLocalServiceInventoryRegistry({ annotations });
            restarted.replaceSnapshot(snapshotAt(3_000, 'entry-after-restart'));
            const snapshot = await createLocalServiceInventoryRoutes({ registry: restarted }).getSnapshot();
            expect(LocalServiceInventorySnapshotV1Schema.parse(snapshot).entries[0]?.labels[0]?.text).toBe(text);
            const result = await watch;
            if (!result.changed || !result.base) throw new Error('Expected a delta from the held snapshot');
            const update = DaemonLocalServiceInventoryWatchResponseV1Schema.parse({ protocolVersion: 1, changed: true,
                delta: projectLocalServiceInventorySnapshotDeltaV1(result.base, result.snapshot) });
            expect(update).toMatchObject({ changed: true, delta: { upserts: [{ labels: [{ text }] }] } });
        } finally {
            abort.abort();
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('answers a watch immediately when it already has a snapshot newer than the caller holds', async () => {
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot(snapshotAt(2_000));
        const routes = createLocalServiceInventoryRoutes({ registry });

        const result = await routes.watchSnapshot({ sinceGeneratedAt: 1_000 });

        expect(result).toEqual({ changed: true, snapshot: registry.getSnapshot() });
        // Nothing parked, so the scan loop is not kept alive by a call that returned instantly.
        expect(routes.watcherCount()).toBe(0);
    });

    it('parks on the registry event producer and answers when the inventory changes', async () => {
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot(snapshotAt(1_000));
        const routes = createLocalServiceInventoryRoutes({ registry });

        const pending = routes.watchSnapshot({ sinceGeneratedAt: 1_000 });
        await Promise.resolve();
        expect(routes.watcherCount()).toBe(1);

        // A dev server starts: the next scan replaces the snapshot.
        registry.replaceSnapshot(snapshotAt(2_000, 'entry-2'));

        const result = await pending;
        expect(result.changed).toBe(true);
        expect(result.changed && result.snapshot.entries.map((entry) => entry.id)).toEqual(['entry-2']);
        expect(routes.watcherCount()).toBe(0);
    });

    it('does not re-arm during an idle minute and reconnects from the retained cursor', async () => {
        vi.useFakeTimers();
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot(snapshotAt(1_000));
        const routes = createLocalServiceInventoryRoutes({ registry });
        const disconnected = new AbortController();
        let dispatches = 0;
        let idleAnswerBytes = 0;
        const pending = (async () => {
            while (!disconnected.signal.aborted) {
                dispatches++;
                const result = await routes.watchSnapshot({ sinceGeneratedAt: 1_000, signal: disconnected.signal });
                if (!disconnected.signal.aborted) idleAnswerBytes += Buffer.byteLength(JSON.stringify(result));
                else expect(result).toEqual({ changed: false });
            }
        })();
        try {
            await vi.advanceTimersByTimeAsync(60_000);
            expect({ reArms: dispatches - 1, idleAnswerBytes }).toEqual({ reArms: 0, idleAnswerBytes: 0 });
            expect(routes.watcherCount()).toBe(1);
        } finally { disconnected.abort(); await pending; }
        expect(routes.watcherCount()).toBe(0);
        // The old request is cancelled by transport disconnect. A replacement
        // request catches changes made while disconnected without a timer.
        registry.replaceSnapshot(snapshotAt(2_000, 'entry-reconnected'));
        expect(await routes.watchSnapshot({ sinceGeneratedAt: 1_000 })).toEqual({ changed: true, snapshot: registry.getSnapshot() });
        const reconnected = new AbortController();
        const held = registry.getSnapshot();
        const next = routes.watchSnapshot({ sinceGeneratedAt: 2_000, signal: reconnected.signal });
        registry.replaceSnapshot(snapshotAt(3_000, 'entry-live'));
        // The caller holds the 2_000 snapshot, so the answer names it as the delta base.
        expect(await next).toEqual({ changed: true, snapshot: registry.getSnapshot(), base: held });
        expect(vi.getTimerCount()).toBe(0);
    });

    it('does not miss a snapshot produced while demand starts before subscription', async () => {
        vi.useFakeTimers();
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot(snapshotAt(1_000));
        const routes = createLocalServiceInventoryRoutes({
            registry,
            onWatcherCountChanged(count) {
                if (count === 1) registry.replaceSnapshot(snapshotAt(2_000, 'entry-new'));
            },
        });

        const held = registry.getSnapshot();
        const pending = routes.watchSnapshot({ sinceGeneratedAt: 1_000 });
        await vi.advanceTimersByTimeAsync(25_000);

        expect(await pending).toEqual({ changed: true, snapshot: registry.getSnapshot(), base: held });
        expect(routes.watcherCount()).toBe(0);
    });

    it('releases its watcher slot when the caller aborts', async () => {
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot(snapshotAt(1_000));
        const routes = createLocalServiceInventoryRoutes({ registry });
        const controller = new AbortController();

        const pending = routes.watchSnapshot({ sinceGeneratedAt: 1_000, signal: controller.signal });
        await Promise.resolve();
        expect(routes.watcherCount()).toBe(1);

        controller.abort();
        expect(await pending).toEqual({ changed: false });
        expect(routes.watcherCount()).toBe(0);
    });

    it('refreshes a stale snapshot for a reader that is not watching', async () => {
        const registry = createLocalServiceInventoryRegistry();
        registry.replaceSnapshot(snapshotAt(1_000));
        const ensureFreshSnapshot = vi.fn(async () => {
            registry.replaceSnapshot(snapshotAt(9_000, 'entry-fresh'));
        });
        const routes = createLocalServiceInventoryRoutes({ registry, ensureFreshSnapshot });

        const snapshot = await routes.getSnapshot();

        expect(ensureFreshSnapshot).toHaveBeenCalledTimes(1);
        expect(snapshot.entries.map((entry) => entry.id)).toEqual(['entry-fresh']);
    });
});
