import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol';
import { DaemonLocalServiceInventoryWatchRequestV1Schema } from '@happier-dev/protocol/local/services/inventory/v1';
import { LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';

import { createLocalServiceInventoryRegistry } from '../inventory/registry';
import { createLocalServiceInventoryRoutes } from '../inventory/routes';
import { normalizeLocalServiceScan, type NormalizedLocalServiceInventoryEntry } from '../inventory/scanner';
import { scanPlatformLocalServices } from '../inventory/platform/scan';
import { createLocalServicePreviewRegistry, previewIdForInventoryEntry, registerLocalServicePreview } from '../preview/registry';
import { createLocalServiceLauncherFeed } from './feed';
import { discoverLocalServiceRunTargets } from './runTargets';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { buildLocalServiceRows } from '../../../../../../../apps/ui/sources/sync/domains/local/services/serviceRow';
import { buildBrowserLaunchpadRows, selectRunningServiceForEndedPreview } from '../../../../../../../apps/ui/sources/sync/domains/browser/targets/suggestions';
import { createProjectServiceRelocation } from '@/workspaces/execution/projectServiceRelocation';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { observeProjectServicePlacementActualV1 } from '@happier-dev/protocol/workspaces/projectServicePlacementV1';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { join } from 'node:path';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createWorktreePortsOwner } from '@/workspaces/execution/worktreePorts';

function inventoryEntry(
    overrides: Partial<NormalizedLocalServiceInventoryEntry> = {},
): NormalizedLocalServiceInventoryEntry {
    const port = overrides.port ?? 5173;
    return {
        id: 'inventory-a',
        machineId: 'machine-a',
        address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
        endpoint: {
            scheme: 'http',
            host: '127.0.0.1',
            port,
            probeState: 'ready',
            probedAt: 2_000,
        },
        port,
        protocol: 'tcp',
        detectedAt: 1_000,
        lastSeenAt: 2_000,
        state: 'listening',
        source: 'detected',
        presentation: {
            pageTitle: 'Local Vite App',
            pageTitleSource: 'html_title',
            displayName: 'Vite',
            folderLabel: 'web',
            addressLabel: 'localhost:5173',
        },
        labels: [],
        confidence: 'high',
        // `terminate_detected` now requires established ownership (`high`); `medium` means the
        // platform could not establish who owns the process and the gate fails closed.
        processOwnershipConfidence: 'high',
        workspaceAssociationConfidence: 'high',
        diagnostics: [],
        provenance: {
            process: {
                pid: 400,
                ppid: 300,
                lineagePids: [400, 300],
                command: 'npm run dev',
                cwd: '/repo/web',
                redacted: true,
            },
        },
        classification: {
            kind: 'vite',
            displayName: 'Vite',
            confidence: 'high',
            lowSignal: false,
            signals: ['vite'],
        },
        ...overrides,
    };
}

describe('createLocalServiceLauncherFeed', () => {
    it('offers Start for an accepted non-Git folder script while unqualified scripts stay unavailable', async () => {
        const directory = await fs.mkdtemp(join(tmpdir(), 'happier-folder-service-'));
        try {
            await fs.writeFile(join(directory, 'package.json'), JSON.stringify({
                name: 'billing-api', scripts: { dev: 'python3 -m http.server 5173' },
            }));
            const workspace: WorkspaceRefV1 = {
                id: 'folder-workspace', serverId: 'home', machineId: 'machine-a', rootPath: directory, createdAtMs: 1,
            };
            const createFeed = (acceptedWorkspaceRefs: readonly WorkspaceRefV1[], operations: readonly ActionOperationSnapshotV1[] = []) => createLocalServiceLauncherFeed({
                machineId: 'machine-a', inventoryRegistry: createLocalServiceInventoryRegistry(),
                previewRegistry: createLocalServicePreviewRegistry(), startOperations: () => operations,
                runTargets: () => discoverLocalServiceRunTargets({ roots: [directory], acceptedWorkspaceRefs }),
            });
            const declared = LocalServiceLauncherSnapshotV1Schema.parse(await createFeed([workspace])
                .getSnapshot({ scope: 'workspace', workspaceRoot: directory }));
            expect(declared.targets).toHaveLength(1);
            expect(declared.targets[0]).toMatchObject({
                state: 'available', serviceState: 'stopped', actions: ['start'],
                workspace: { serverId: workspace.serverId, machineId: workspace.machineId,
                    workspaceId: workspace.id, rootPath: workspace.rootPath },
                declaration: { selection: { kind: 'native', source: {
                    kind: 'native', tool: 'package_script', file: 'package.json', target: 'dev',
                } } },
            });
            // The same script already runs from the Project's Scripts page: it isn't waiting to be started.
            const runningScript = (target: string) => ({ actionId: 'projects.script.run', state: 'running', scope: { machineId: 'machine-a' },
                domainRef: { kind: 'projectCommand', purpose: 'script', serverId: 'home', machineId: 'machine-a',
                    workspaceRefId: workspace.id, cwd: directory, script: { source: {
                        target, file: 'package.json', tool: 'package_script', kind: 'native',
                    } } } }) as unknown as ActionOperationSnapshotV1;
            for (const [script, shown] of [['dev', 0], ['build', 1]] as const) {
                const whileRunning = await createFeed([workspace], [runningScript(script)])
                    .getSnapshot({ scope: 'workspace', workspaceRoot: directory });
                expect(whileRunning.targets).toHaveLength(shown);
            }
            const unqualified = LocalServiceLauncherSnapshotV1Schema.parse(await createFeed([])
                .getSnapshot({ scope: 'workspace', workspaceRoot: directory }));
            expect(unqualified.targets).toHaveLength(1);
            expect(unqualified.targets[0]).toMatchObject({ state: 'unavailable', actions: [] });
        } finally { await fs.rm(directory, { recursive: true, force: true }); }
    });

    it('keeps distinct long package script IDs across a scoped Session refresh', async () => {
        const directory = await fs.mkdtemp(join(tmpdir(), 'happier-long-package-service-'));
        try {
            const names = ['a'.repeat(240), 'a'.repeat(260) + 'b'];
            for (const [index, name] of names.entries()) {
                const child = join(directory, String(index));
                await fs.mkdir(child);
                await fs.writeFile(join(child, 'package.json'), JSON.stringify({ name, scripts: { dev: 'node server.js' } }));
            }
            const feed = createLocalServiceLauncherFeed({
                machineId: 'machine-a', inventoryRegistry: createLocalServiceInventoryRegistry(),
                previewRegistry: createLocalServicePreviewRegistry(),
                runTargets: () => discoverLocalServiceRunTargets({ roots: [directory], acceptedWorkspaceRefs: [] }),
            });
            const read = async () => LocalServiceLauncherSnapshotV1Schema.parse(await feed.getSnapshot({
                sessionId: 'session-long-packages', scope: 'workspace', workspaceRoot: directory,
            })).targets;
            const first = await read();
            expect(first).toHaveLength(2);
            expect(first.map(row => row.sourceClass).map(source => source?.kind === 'package_script' ? source.packageName : null).sort()).toEqual(names);
            expect(new Set(first.map(row => row.id)).size).toBe(2);
            expect((await read()).map(row => row.id)).toEqual(first.map(row => row.id));
        } finally { await fs.rm(directory, { recursive: true, force: true }); }
    });

    it('projects only the selected opted-in worktree assignment, including a checkout with no services', async () => {
        const directory = await fs.mkdtemp(join(tmpdir(), 'happier-ports-feed-'));
        try {
            const selected = join(directory, 'selected');
            const sibling = join(directory, 'sibling');
            await Promise.all([fs.mkdir(selected), fs.mkdir(sibling)]);
            const owner = createWorktreePortsOwner({ statePath: join(directory, 'ports.json') });
            // Retained assignments may exceed today's declaration; named listeners are separate.
            const assignment = await owner.assign({ rootPath: selected, slots: 4, listenerKeys: ['capture'] });
            await owner.assign({ rootPath: sibling, slots: 1 });
            const feed = createLocalServiceLauncherFeed({ machineId: 'machine-a',
                inventoryRegistry: createLocalServiceInventoryRegistry(), previewRegistry: createLocalServicePreviewRegistry(),
                runTargets: () => ({ targets: [], worktreePortDefinitions: [{ rootPath: selected, slots: 2 }] }), worktreePorts: owner });
            const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(await feed.getSnapshot({ scope: 'workspace', workspaceRoot: selected }));
            expect(snapshot.worktreePorts).toEqual({ rootPath: selected, declaredSlots: 2, result: assignment });
            expect(JSON.stringify(snapshot)).not.toContain(sibling);
            await fs.writeFile(join(directory, 'ports.json'), '{damaged');
            expect((await feed.getSnapshot({ scope: 'workspace', workspaceRoot: selected })).worktreePorts)
                .toMatchObject({ rootPath: selected, result: { kind: 'unavailable', reason: 'state_corrupt' } });
            const read = vi.spyOn(fs, 'readFile');
            try {
                expect(await feed.getSnapshot({ scope: 'machine' })).not.toHaveProperty('worktreePorts');
                expect(await feed.getSnapshot({ scope: 'workspace', workspaceRoot: sibling })).not.toHaveProperty('worktreePorts');
                expect(read).not.toHaveBeenCalled();
            } finally { read.mockRestore(); }
        } finally { await fs.rm(directory, { recursive: true, force: true }); }
    });

    it.each([
        ['Start', 'source'], ['Start', 'worker'], ['Move', 'source'], ['Move', 'worker'],
    ] as const)('keeps a complete binding read pending through %s settlement on %s, then offers Open without prior registration', async (operation, destination) => {
        const historyDirectory = operation === 'Move' ? await fs.mkdtemp(join(tmpdir(), 'happier-move-history-')) : undefined;
        const createOwner = (retained = false) => createManagedServicesOwner({
            ...(retained ? { projectServiceStateDirectory: historyDirectory } : {}),
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            // Literal Project launches never install plugin dependencies.
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
        });
        const owner = createOwner();
        const oldOwner = createOwner(operation === 'Move');
        const workspace: WorkspaceRefV1 = { id: `${destination}-ref`, serverId: 'home', machineId: destination,
            rootPath: process.cwd(), createdAtMs: 1 };
        const oldWorkspace = { ...workspace, id: `${destination}-old-ref`, machineId: destination === 'source' ? 'worker' : 'source' };
        let release!: () => void;
        const launchGate = new Promise<void>(resolve => { release = resolve; });
        let launchEntered = false;
        const supervise = async (custodian: typeof owner, target: typeof workspace, pending: boolean) => custodian.superviseProject({
            kind: 'workspace',
            workspace: target, declaration: { workspaceRefId: target.id, selection: { kind: 'manifest', name: 'httpPort' } },
            cwd: target.rootPath, serviceId: 'project-service:httpPort', specIdentity: 'httpPort', execution: 'portable', isCurrent: () => true,
            requester: { serverId: 'home', accountId: 'owner', machineId: target.machineId, installationId: 'installation' },
            processSpec: { mode: { kind: 'managedSpawn', host: '127.0.0.1' } },
            // Hold the genuine process-launch boundary, with real native custody and feed logic beneath the read.
            authorizeLaunch: async input => {
                if (pending) { launchEntered = true; await launchGate; }
                return { command: process.execPath,
                    args: ['-e', `require('node:http').createServer((req,res)=>res.end('ok')).listen(${input.endpoint!.port},'127.0.0.1')`],
                    env: {}, release: async () => undefined };
            },
        });
        const targetFor = (handle: Awaited<ReturnType<typeof supervise>>) => ({
            kind: 'managed_service' as const, machineId: handle.workspace.machineId, workspaceId: handle.workspace.id,
            managedServiceId: handle.instanceId, declaration: handle.declaration, cwd: handle.cwd,
        });
        const feed = createLocalServiceLauncherFeed({ machineId: destination, projectManagedServices: owner,
            inventoryRegistry: createLocalServiceInventoryRegistry(), previewRegistry: createLocalServicePreviewRegistry() });
        let completion: Promise<unknown> | undefined;
        try {
            if (operation === 'Start') completion = supervise(owner, workspace, true);
            else {
                const old = await supervise(oldOwner, oldWorkspace, false);
                const currentTarget = targetFor(old);
                const address = { serverId: 'home', refId: 'source-ref' };
                const choice = destination === 'source' ? { kind: 'primary' as const }
                    : { kind: 'workers' as const, destination: { kind: 'machine' as const, machineId: destination } };
                const request = { workspace: address, serviceName: 'httpPort', requestId: `move-${destination}`, currentTarget,
                    destination: choice, selectedTarget: { machineId: destination }, desiredPlacement: { workspace: address,
                        serviceName: 'httpPort', expectedRevision: 'absent' as const, expected: { kind: 'absent' as const },
                        value: { runsOn: choice, unavailable: 'fail' as const } } };
                completion = createProjectServiceRelocation({
                    readService: async () => ({ status: 'resolved', execution: 'portable', currentTarget,
                        workspace: oldWorkspace, instanceId: old.instanceId, snapshot: old.snapshot() }),
                    resolveDestination: async () => ({ status: 'resolved', workspace }),
                    // Account/config and Sync transport are the boundaries; relocation and both native owners stay real.
                    saveDesiredPlacement: async () => ({ status: 'applied', placement: request.desiredPlacement.value,
                        revision: 1, provenance: 'saved' }),
                    stopService: async () => old.stop(),
                    reviewDestinationSetup: async () => ({ status: 'admitted' }),
                    handoffPrepareBetween: async () => ({ ok: true, traversed: [] }),
                    startService: async () => {
                        expect(old.snapshot().state).toBe('stopped');
                        return { status: 'succeeded', currentTarget: targetFor(await supervise(owner, workspace, true)) };
                    },
                })(request).then(result => { expect(result).toMatchObject({ ok: true, result: { status: 'moved' } }); });
            }
            void completion.catch(() => {});
            // A Move first ends the old program, which reads the Machine's process table.
            await vi.waitFor(() => expect(launchEntered).toBe(true), { timeout: 30_000 });
            // An unrelated Workspace need not wait for this declaration's native publication.
            expect((await feed.getSnapshot({ projection: 'managed_bindings', workspaceRoot: join(workspace.rootPath, 'unrelated') })).targets).toEqual([]);
            const observations: unknown[] = [];
            const bindingRead = feed.getSnapshot({ projection: 'managed_bindings', workspaceRoot: workspace.rootPath });
            void bindingRead.then(value => observations.push(value), error => observations.push(error));
            await new Promise<void>(resolve => setImmediate(resolve));
            // Incomplete native custody is neither an unavailable Machine nor authoritative absence.
            expect(observations).toEqual([]);
            release();
            await completion;
            const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(await bindingRead);
            const handle = owner.listProjectServices()[0]!;
            expect(snapshot.targets).toEqual([expect.objectContaining({ machineId: destination,
                sourceClass: { kind: 'managed_service', managedServiceId: handle.instanceId }, serviceState: 'healthy' })]);
            expect(buildLocalServiceRows({ inventoryRows: [], launchTargets: snapshot.targets, sessionId: null, scope: 'workspace' }))
                .toEqual([expect.objectContaining({ status: 'running',
                    primaryAction: expect.objectContaining({ kind: 'open', openTarget: snapshot.targets[0] }) })]);
            if (operation === 'Move') {
                const oldFeed = createLocalServiceLauncherFeed({ machineId: oldWorkspace.machineId, projectManagedServices: oldOwner,
                    inventoryRegistry: createLocalServiceInventoryRegistry(), previewRegistry: createLocalServicePreviewRegistry() });
                const policy = { v: 1 as const, selection: 'all_files' as const, extraIgnorePatterns: [], extraIncludePatterns: [] };
                const observePlacement = () => observeProjectServicePlacementActualV1({
                    workspace: { serverId: 'home', refId: oldWorkspace.id }, serviceName: 'httpPort',
                    workspaceRefs: [oldWorkspace, workspace], relationships: [{ v: 1, relationshipId: 'move-copy',
                        controllerMachineId: oldWorkspace.machineId, alphaWorkspaceRefId: oldWorkspace.id, betaWorkspaceRefId: workspace.id,
                        mode: 'keep_synced', enabled: true, contentPolicy: { ...policy, policyDigest: computeWorkspaceSyncPolicyDigest(policy) },
                        createdAtMs: 1, updatedAtMs: 1 }], isCurrent: () => true,
                    // Only the daemon-to-daemon transport is substituted; both feeds and native owners stay real.
                    readSnapshot: async request => ({ protocolVersion: 1,
                        snapshot: await (request.machineId === destination ? feed : oldFeed).getSnapshot(request) }),
                });
                expect(oldOwner.listProjectServices().map(handle => handle.snapshot().state)).toEqual(['stopped']);
                expect(await observePlacement()).toMatchObject({ status: 'present', target: {
                    machineId: destination, sourceClass: { managedServiceId: handle.instanceId }, serviceState: 'healthy',
                } });
                // A second real native process must still compete with the moved destination.
                const second = await supervise(oldOwner, oldWorkspace, false);
                const double = await observePlacement();
                expect(double.status).toBe('ambiguous');
                if (double.status !== 'ambiguous') throw new Error('Two live placements were not reported');
                expect(double.targets.map(target => target.sourceClass?.kind === 'managed_service'
                    ? target.sourceClass.managedServiceId : undefined).sort()).toEqual([handle.instanceId, second.instanceId].sort());
            }
        } finally {
            release(); await completion?.catch(() => {}); await owner.dispose(); await oldOwner.dispose();
            if (historyDirectory) await fs.rm(historyDirectory, { recursive: true, force: true });
        }
    });

    it('settles a pending complete read as failed when native establishment fails, without reporting absence', async () => {
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
        });
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let launchEntered = false;
        const start = owner.superviseProject({
            kind: 'workspace',
            workspace: { id: 'checkout', serverId: 'home', machineId: 'source', rootPath: process.cwd(), createdAtMs: 1 },
            declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'httpPort' } },
            cwd: process.cwd(), serviceId: 'httpPort', specIdentity: 'httpPort', isCurrent: () => true,
            requester: { serverId: 'home', accountId: 'owner', machineId: 'source', installationId: 'installation' },
            processSpec: { mode: { kind: 'managedSpawn', endpointNone: true } },
            authorizeLaunch: async () => {
                launchEntered = true; await gate;
                throw Object.assign(new Error('OS launch refused'), { code: 'EACCES' });
            },
        });
        void start.catch(() => {});
        const feed = createLocalServiceLauncherFeed({ machineId: 'source', projectManagedServices: owner,
            inventoryRegistry: createLocalServiceInventoryRegistry(), previewRegistry: createLocalServicePreviewRegistry() });
        try {
            await vi.waitFor(() => expect(launchEntered).toBe(true));
            const read = feed.getSnapshot({ projection: 'managed_bindings', workspaceRoot: process.cwd() });
            const rejected = expect(read).rejects.toMatchObject({ code: 'plugin_managed_service_establishment_failed' });
            release();
            await expect(start).rejects.toMatchObject({ code: 'plugin_managed_service_establishment_failed' });
            await rejected;
            expect(owner.listProjectServices()).toEqual([]);
        } finally { release(); await start.catch(() => {}); await owner.dispose(); }
    });

    describe('a Project service that is still starting', () => {
        const directories: string[] = [];
        afterEach(async () => { for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true }); });
        const mount = async () => {
            const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'happier-starting-service-')));
            directories.push(root);
            const owner = createManagedServicesOwner({
                processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
                // Literal Project launches never install plugin dependencies.
                dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
            });
            const inventoryRegistry = createLocalServiceInventoryRegistry();
            const feed = createLocalServiceLauncherFeed({ machineId: 'machine-a', projectManagedServices: owner,
                inventoryRegistry, previewRegistry: createLocalServicePreviewRegistry() });
            const start = (name: string, command: string, args: readonly string[]) => owner.superviseProject({
                kind: 'workspace',
                workspace: { id: 'checkout', serverId: 'home', machineId: 'machine-a', rootPath: root, createdAtMs: 1 },
                declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name } },
                cwd: root, serviceId: `project-service:${name}`, specIdentity: name, isCurrent: () => true,
                requester: { serverId: 'home', accountId: 'owner', machineId: 'machine-a', installationId: 'installation' },
                processSpec: { mode: { kind: 'managedSpawn',
                    endpointDetection: { kind: 'detectAfterLaunch', minimumConfidence: 'high' } } },
                authorizeLaunch: async () => ({ command, args: [...args], env: {}, release: async () => undefined }),
            });
            /** The Machine's own listener scan, narrowed to this test's ports. */
            const scan = async (...ports: readonly number[]) => {
                const found = await scanPlatformLocalServices();
                const snapshot = normalizeLocalServiceScan({ machineId: 'machine-a', now: Date.now(), previous: null,
                    listeners: found.listeners, processes: found.processes, workspaces: found.workspaces });
                inventoryRegistry.replaceSnapshot({ ...snapshot, entries: snapshot.entries.filter(entry => ports.includes(entry.port)) });
            };
            const listening = async (name: string) => {
                const path = join(root, name);
                await expect.poll(() => fs.readFile(path, 'utf8').then(Number).catch(() => 0), { timeout: 30_000 }).toBeGreaterThan(0);
                return Number(await fs.readFile(path, 'utf8'));
            };
            const server = join(root, 'server.cjs');
            await fs.writeFile(server, `const server = require('node:http').createServer((request, response) => response.end('ok'));
server.listen(0, '127.0.0.1', () => require('node:fs').writeFileSync(process.argv[2], String(server.address().port)));`);
            return { root, owner, feed, start, scan, listening, server };
        };

        it.runIf(process.platform !== 'win32')('runs as one row whose Stop frees the port when its shell ends at once', async () => {
            const h = await mount();
            const establishing = h.start('leaver', '/bin/sh', ['-c', `"${process.execPath}" "${h.server}" "${join(h.root, 'port')}" & exit 0`]);
            void establishing.catch(() => {});
            try {
                const port = await h.listening('port');
                await expect.poll(() => h.owner.listProjectServices().map(service => service.snapshot()), { timeout: 30_000 })
                    .toEqual([expect.objectContaining({ state: 'healthy', baseUrl: `http://127.0.0.1:${port}` })]);
                const handle = await establishing;
                await h.scan(port);
                expect((await h.feed.getSnapshot({ workspaceRoot: h.root })).targets)
                    .toEqual([expect.objectContaining({ id: 'project-service:leaver', serviceState: 'healthy', readiness: 'ready', actions: expect.arrayContaining(['manage']) })]);
                await expect(handle.stop()).resolves.toMatchObject({ status: 'stopped' });
                await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
            } finally { await h.owner.dispose(); }
        }, 120_000);

        it('offers its Stop and holds back no other service of the Project', async () => {
            const h = await mount();
            // A program that never opens its port keeps its Start open for as long as it runs.
            const hanging = h.start('hanging', process.execPath, ['-e',
                `require('node:fs').writeFileSync(${JSON.stringify(join(h.root, 'pid'))}, String(process.pid)); setInterval(() => {}, 1000)`]);
            const ended = hanging.then(() => null, (error: unknown) => error);
            try {
                const pid = await h.listening('pid');
                const row = expect.objectContaining({ id: 'project-service:hanging', state: 'starting', serviceState: 'starting', actions: ['manage'] });
                await vi.waitFor(async () => expect((await h.feed.getSnapshot({ workspaceRoot: h.root })).targets).toEqual([row]), { timeout: 10_000 });
                // The read every Start of this Project begins with.
                expect((await h.feed.getSnapshot({ projection: 'managed_bindings', workspaceRoot: h.root })).targets).toEqual([row]);
                const other = await h.start('other', process.execPath, [h.server, join(h.root, 'port')]);
                expect(other.snapshot()).toMatchObject({ state: 'healthy' });

                const starting = h.owner.listProjectServices().find(handle => handle.serviceId === 'project-service:hanging')!;
                await expect(starting.stop()).resolves.toMatchObject({ status: 'stopped' });
                expect(await ended).toBeInstanceOf(Error);
                expect(() => process.kill(pid, 0)).toThrow();
                expect(h.owner.listProjectServices().map(handle => handle.serviceId)).toEqual(['project-service:other']);
            } finally { await h.owner.dispose(); }
        }, 120_000);
    });

    it.each(['inventory', 'declaration', 'move'] as const)('keeps native listener provenance through %s custody and preserves unrelated listeners', async scenario => {
        let current = true;
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            // This literal Project command does not install plugin dependencies.
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
        });
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        const previewRegistry = createLocalServicePreviewRegistry();
        try {
            const handle = await owner.superviseProject({
                kind: 'workspace',
                workspace: { id: 'checkout', serverId: 'home', machineId: 'machine-a', rootPath: process.cwd(), createdAtMs: 1 },
                declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'httpPort' } },
                cwd: process.cwd(), serviceId: 'project-service:httpPort', specIdentity: 'httpPort', isCurrent: () => current,
                requester: { serverId: 'home', accountId: 'owner', machineId: 'machine-a', installationId: 'installation' },
                processSpec: { mode: { kind: 'managedSpawn', host: '127.0.0.1' } },
                authorizeLaunch: async input => ({ command: process.execPath,
                    args: ['-e', `require('node:http').createServer((req,res)=>res.end('ok')).listen(${input.endpoint!.port},'127.0.0.1')`],
                    env: {}, release: async () => undefined }),
            });
            const root = owner.readProcessRoots()[0];
            if (!root) throw new Error('Managed native process root is missing');
            const port = Number(new URL(handle.snapshot().baseUrl!).port);
            const direct = inventoryEntry({ id: 'owned-loopback', port,
                classification: { confidence: 'medium', lowSignal: false, signals: [] },
                provenance: {
                    process: { pid: root.pid, lineagePids: [root.pid], command: 'unknown', cwd: process.cwd(), redacted: true },
                    workspace: { path: process.cwd(), association: 'process_tree' },
                },
            });
            const child = inventoryEntry({ id: 'owned-wildcard', port,
                address: { kind: 'wildcard', host: '0.0.0.0', family: 'ipv4' },
                provenance: { process: { pid: root.pid + 1, lineagePids: [root.pid + 1, root.pid],
                    command: 'http child', cwd: process.cwd(), redacted: true } },
            });
            const unrelated = inventoryEntry({ id: 'unrelated', port,
                address: { kind: 'lan', host: '192.168.1.20', family: 'ipv4' },
                endpoint: { scheme: 'http', host: '192.168.1.20', port, probeState: 'ready', probedAt: 2_000 },
                provenance: { process: { pid: root.pid + 2, lineagePids: [root.pid + 2], command: 'http server', cwd: process.cwd(), redacted: true } },
            });
            inventoryRegistry.replaceSnapshot({ v: 1, machineId: 'machine-a', generatedAt: 2_000,
                refreshState: 'idle', entries: [direct, child, unrelated], diagnostics: [] });
            // Before its first Open, the row already names the service's own address for the Browser it opens.
            const unopened = await createLocalServiceLauncherFeed({ machineId: 'machine-a', projectManagedServices: owner,
                inventoryRegistry, previewRegistry: createLocalServicePreviewRegistry() }).getSnapshot();
            expect(unopened.targets.find(target => target.id === handle.serviceId)?.browserTarget)
                .toMatchObject({ targetId: handle.serviceId, display: { addressLabel: `127.0.0.1:${port}` } });
            const serviceTarget = { kind: 'managed_service' as const, machineId: handle.workspace.machineId,
                workspaceId: handle.workspace.id, managedServiceId: handle.instanceId, cwd: handle.cwd, declaration: handle.declaration };
            const retiredPreview = registerLocalServicePreview(previewRegistry, { previewId: 'a-retired-preview', machineId: 'machine-a',
                serviceTarget: { ...serviceTarget, managedServiceId: 'retired-occurrence' },
                owner: { kind: 'user', id: 'owner' }, target: { scheme: 'http', host: '127.0.0.1', port },
                initialPath: { pathname: '/', search: '' }, display: { title: 'httpPort', addressLabel: `localhost:${port}` }, originMode: 'host' });
            expect(retiredPreview.ok).toBe(true);
            const preview = registerLocalServicePreview(previewRegistry, { previewId: 'owned-preview', machineId: 'machine-a', serviceTarget,
                owner: { kind: 'user', id: 'owner' }, target: { scheme: 'http', host: '127.0.0.1', port },
                initialPath: { pathname: '/', search: '' }, display: { title: 'httpPort', addressLabel: `localhost:${port}` }, originMode: 'host' });
            expect(preview.ok).toBe(true);
            if (!preview.ok) throw new Error('Managed preview registration failed');
            const createFeed = () => createLocalServiceLauncherFeed({ machineId: 'machine-a', projectManagedServices: owner,
                inventoryRegistry, previewRegistry, runTargets: scenario === 'inventory' ? [] : [{
                    id: handle.serviceId, cwd: handle.cwd, workspaceId: handle.workspace.id,
                    workspace: { serverId: handle.workspace.serverId, machineId: handle.workspace.machineId,
                        workspaceId: handle.workspace.id, rootPath: handle.workspace.rootPath },
                    declaration: handle.declaration, title: 'httpPort',
                }] });
            const feed = createFeed();
            const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(await feed.getSnapshot());
            expect(snapshot.targets.map(target => target.id)).toEqual([handle.serviceId, 'inventory:unrelated']);
            expect(snapshot.targets[0]).toMatchObject({ title: 'httpPort', actions: ['manage', 'register_preview', 'open_preview'],
                sourceClass: { kind: 'managed_service', managedServiceId: handle.instanceId, inventoryEntryId: direct.id },
                browserTarget: { kind: 'localServicePreview', targetId: 'owned-preview' } });
            expect(buildLocalServiceRows({ inventoryRows: [], launchTargets: snapshot.targets, sessionId: null, scope: 'machine' })
                .map(row => row.id)).toEqual([handle.serviceId, 'inventory:unrelated']);
            const bindings = LocalServiceLauncherSnapshotV1Schema.parse(await feed.getSnapshot({ projection: 'managed_bindings' }));
            expect(bindings.targets).toEqual([snapshot.targets[0]]);
            const parked = Promise.withResolvers<'parked'>();
            const routes = createLocalServiceInventoryRoutes({ registry: inventoryRegistry,
                onWatcherCountChanged: count => { if (count === 1) parked.resolve('parked'); } });
            const request = { scope: 'machine' as const };
            const readSnapshot = () => feed.getSnapshot({ ...request, discovery: 'cached' });
            const first = await routes.watchLauncherSnapshot({ targets: [], readSnapshot });
            expect(first.changed).toBe(true);
            if (!first.changed) throw new Error('Initial launcher watch returned no snapshot');
            const baseline = DaemonLocalServiceInventoryWatchRequestV1Schema.parse(JSON.parse(JSON.stringify({
                machineId: 'machine-a', launcherProjection: { request, targets: first.snapshot.targets },
            }))).launcherProjection!;
            expect(baseline.targets[0]?.sourceClass).toMatchObject({ inventoryEntryId: direct.id });
            const cancellation = new AbortController();
            let previewInvalidations = 0;
            const watch = routes.watchLauncherSnapshot({ ...baseline, readSnapshot, signal: cancellation.signal }).then(result => {
                // The launcher's shared store invalidates previews for every changed watch reply.
                if (result.changed) previewInvalidations++;
                return result;
            });
            try {
                expect(await Promise.race([parked.promise, watch])).toBe('parked');
                expect(routes.watcherCount()).toBe(1);
                expect(previewInvalidations).toBe(0);
                // The native listener may belong only to a descendant, with no direct-root binding.
                inventoryRegistry.replaceSnapshot({ v: 1, machineId: 'machine-a', generatedAt: 3_000,
                    refreshState: 'idle', entries: [child, unrelated], diagnostics: [] });
                const reply = await watch;
                expect(reply).toMatchObject({ changed: true, snapshot: { targets: [
                    expect.objectContaining({ sourceClass: expect.objectContaining({ inventoryEntryId: child.id }) }),
                    expect.objectContaining({ id: 'inventory:unrelated' }),
                ] } });
                expect(previewInvalidations).toBe(1);
            } finally {
                cancellation.abort();
                await watch;
            }
            const descendantSnapshot = LocalServiceLauncherSnapshotV1Schema.parse(await feed.getSnapshot());
            expect(descendantSnapshot.targets.map(target => target.id)).toEqual([handle.serviceId, 'inventory:unrelated']);
            expect(descendantSnapshot.targets[0]?.sourceClass).toMatchObject({ inventoryEntryId: child.id });
            // A snapshot without listener evidence still reports authoritative managed custody.
            inventoryRegistry.replaceSnapshot({ v: 1, machineId: 'machine-a', generatedAt: 4_000,
                refreshState: 'idle', entries: [], diagnostics: [] });
            expect((await feed.getSnapshot({ projection: 'managed_bindings' })).targets).toEqual([
                expect.objectContaining({ id: handle.serviceId, actions: ['manage', 'register_preview', 'open_preview'] }),
            ]);
            inventoryRegistry.replaceSnapshot({ v: 1, machineId: 'machine-a', generatedAt: 5_000,
                refreshState: 'idle', entries: [direct, child, unrelated], diagnostics: [] });
            if (scenario === 'move') {
                // Move retires serving authority before the old Machine finishes Stop.
                current = false;
                await expect(feed.getSnapshot({ projection: 'managed_bindings' })).rejects.toMatchObject({ code: 'plugin_managed_service_unavailable' });
                const handoff = LocalServiceLauncherSnapshotV1Schema.parse(await feed.getSnapshot());
                expect(handoff.targets.map(target => target.id)).toEqual([handle.serviceId, 'inventory:unrelated']);
                expect(handoff.targets[0]?.actions).toEqual(['manage']);
                expect(handoff.targets[0]?.browserTarget).toMatchObject({
                    kind: 'localServicePreview', machineId: 'machine-a', targetId: handle.serviceId,
                });
                // A first read during retirement must also correlate the live root.
                expect((await createFeed().getSnapshot()).targets.map(target => target.id)).toEqual([
                    handle.serviceId, 'inventory:unrelated',
                ]);
            }
            await handle.stop();
            expect(owner.listProjectServices()).toEqual([]);
            expect(owner.readProcessRoots()).toEqual([]);
            const stopped = LocalServiceLauncherSnapshotV1Schema.parse(await feed.getSnapshot());
            expect(selectRunningServiceForEndedPreview(buildBrowserLaunchpadRows({ launcherSnapshot: stopped }),
                preview.resource.browserTarget!)).toBeNull();
            expect(stopped.targets.map(target => target.id)).toEqual(scenario === 'inventory' ? [
                'inventory:owned-loopback', 'inventory:owned-wildcard', 'inventory:unrelated',
            ] : [handle.serviceId, 'inventory:unrelated']);
            if (scenario !== 'inventory') {
                // With only the cached owned listener, exactly the declaration remains.
                inventoryRegistry.replaceSnapshot({ v: 1, machineId: 'machine-a', generatedAt: 6_000,
                    refreshState: 'idle', entries: [{ ...direct }], diagnostics: [] });
                expect((await feed.getSnapshot()).targets.map(target => target.id)).toEqual([handle.serviceId]);
                // A fresh listener on the identical address/id, even with a reused PID,
                // is not the previously correlated cached observation.
                inventoryRegistry.replaceSnapshot({ v: 1, machineId: 'machine-a', generatedAt: 7_000,
                    refreshState: 'idle', entries: [{ ...direct, lastSeenAt: 7_000, provenance: {
                        ...direct.provenance,
                        process: { ...direct.provenance!.process!, processStartTimeMs: 7_000 },
                    } }], diagnostics: [] });
                expect((await feed.getSnapshot()).targets.map(target => target.id)).toEqual([
                    handle.serviceId, 'inventory:owned-loopback',
                ]);
            }
        } finally { await owner.dispose(); }
    });

    it.each(['running', 'no-endpoint', 'unknown', 'stopped'] as const)('projects %s plugin-native custody with its exact preview and manage rights', async nativePhase => {
        let phase: 'running' | 'stopped' | 'unknown' = nativePhase === 'no-endpoint' ? 'running' : nativePhase;
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            // This Project launch never reaches plugin dependency installation.
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
        });
        const handle = await owner.superviseProject({
            kind: 'workspace',
            workspace: { id: 'checkout', serverId: 'home', machineId: 'machine-a', rootPath: process.cwd(), createdAtMs: 1 },
            declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'native-service' } },
            cwd: process.cwd(), serviceId: 'native-service', specIdentity: 'native-service', isCurrent: () => true,
            ...(nativePhase === 'unknown' ? { execution: 'portable' as const } : {}),
            requester: { serverId: 'home', accountId: 'owner', machineId: 'machine-a', installationId: 'installation' },
            processSpec: { mode: { kind: 'native',
                instance: { adapter: { pluginId: 'fixture.plugin', localId: 'native-service' }, nativeResourceId: 'exact-instance' },
                lifecycle: { inspect: async () => ({ phase, readiness: phase === 'running' ? 'ready' : 'not_reported',
                    endpoint: phase === 'running' && nativePhase !== 'no-endpoint' ? ['http:', '//127.0.0.1:4312'].join('') : null }),
                    stop: async () => { phase = 'stopped'; return { status: 'stopped' }; } } } },
            authorizeLaunch: async () => ({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'],
                env: {}, release: async () => undefined }),
        });
        try {
            const previewRegistry = createLocalServicePreviewRegistry();
            if (nativePhase === 'running') {
                expect(registerLocalServicePreview(previewRegistry, { previewId: 'plugin-native-preview', machineId: 'machine-a',
                    serviceTarget: { kind: 'managed_service', machineId: 'machine-a', managedServiceId: handle.instanceId,
                        cwd: handle.cwd, declaration: handle.declaration }, owner: { kind: 'user', id: 'owner' },
                    target: { scheme: 'http', host: '127.0.0.1', port: 4312 }, initialPath: { pathname: '/', search: '' },
                    display: { title: 'Native service', addressLabel: 'localhost:4312' }, originMode: 'host' }).ok).toBe(true);
            }
            const feed = createLocalServiceLauncherFeed({ machineId: 'machine-a', projectManagedServices: owner,
                inventoryRegistry: createLocalServiceInventoryRegistry(), previewRegistry });
            const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(await feed.getSnapshot());
            if (nativePhase === 'running') {
                expect(owner.readProcessRoots()).toEqual([]);
                expect(snapshot.targets).toEqual([expect.objectContaining({ serviceState: 'healthy', actions: ['manage', 'register_preview', 'open_preview'],
                    browserTarget: expect.objectContaining({ targetId: 'plugin-native-preview',
                        serviceTarget: expect.objectContaining({ managedServiceId: handle.instanceId }) }) })]);
                await handle.stop();
                expect((await feed.getSnapshot()).targets).toEqual([]);
                return;
            }
            if (nativePhase === 'no-endpoint') {
                expect(snapshot.targets).toEqual([expect.objectContaining({ serviceState: 'healthy', endpointKind: 'native', actions: ['manage'] })]);
                expect(snapshot.targets[0]).not.toHaveProperty('endpointUrl');
                expect(buildLocalServiceRows({ inventoryRows: [], launchTargets: snapshot.targets, sessionId: null, scope: 'workspace' })[0]?.primaryAction)
                    .toMatchObject({ kind: 'open', openTarget: { browserTarget: {
                        kind: 'localServicePreview', machineId: 'machine-a', targetId: handle.serviceId,
                    } } });
                return;
            }
            expect(snapshot.targets).toEqual([expect.objectContaining({
                state: 'available', serviceState: 'unhealthy', actions: ['manage'],
                sourceClass: { kind: 'managed_service', managedServiceId: handle.instanceId },
                unavailableReason: nativePhase === 'unknown' ? 'managed_service_native_state_unknown' : 'managed_service_native_cleanup_unconfirmed',
            })]);
            expect(owner.listProjectServices()).toEqual([handle]);
            if (nativePhase === 'unknown') expect(snapshot.targets[0]).toHaveProperty('execution', 'portable');
            else expect(snapshot.targets[0]).not.toHaveProperty('execution');
        } finally { await handle.stop(); await owner.dispose(); }
    });

    it('does not offer private-preview registration for an Environment endpoint outside that owner scope', async () => {
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
        });
        try {
            await owner.superviseProject({ kind: 'environment', serverId: 'home', machineId: 'machine-a',
                environmentId: 'production', environmentInstanceId: 'production-machine', deploymentId: 'deployment-a',
                composeService: 'web', serviceId: 'production-machine/web', specIdentity: 'deployment-a', isCurrent: () => true,
                release: { rootPath: process.cwd(), environmentId: 'production', environmentInstanceId: 'production-machine',
                    deploymentId: 'deployment-a', machineId: 'machine-a', installationId: 'installation-a',
                    manifestFingerprint: 'exact-a', assertCurrent: async () => {}, commit: async () => {}, abort: async () => {} },
                releaseObservation: async () => {}, nativeEffects: { keys: [] },
                processSpec: { mode: { kind: 'native', observationOnly: true, builtinLifecycle: {
                    inspect: async () => ({ phase: 'running', readiness: 'ready', endpoint: 'http://127.0.0.1:4312' }),
                    stop: async () => ({ status: 'stopped' }),
                } } },
            });
            const feed = createLocalServiceLauncherFeed({ machineId: 'machine-a', projectManagedServices: owner,
                inventoryRegistry: createLocalServiceInventoryRegistry(), previewRegistry: createLocalServicePreviewRegistry() });
            const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(await feed.getSnapshot());
            expect(snapshot.targets).toEqual([expect.objectContaining({ serviceState: 'healthy',
                endpointUrl: 'http://127.0.0.1:4312', actions: ['manage'] })]);
            expect(buildLocalServiceRows({ inventoryRows: [], launchTargets: snapshot.targets, sessionId: null, scope: 'machine' })[0]?.primaryAction).toBeNull();
        } finally { await owner.dispose(); }
    });

    it('refuses an unmounted managed binding owner instead of reporting authoritative absence', async () => {
        const feed = createLocalServiceLauncherFeed({ machineId: 'machine-a',
            inventoryRegistry: createLocalServiceInventoryRegistry(), previewRegistry: createLocalServicePreviewRegistry() });
        const request = { workspaceRoot: '/repo', projection: 'managed_bindings' as const };
        await expect(feed.getSnapshot(request)).rejects.toMatchObject({ code: 'project_service_bindings_unavailable' });
        expect((await feed.getSnapshot()).targets).toEqual([]);
    });

    it('projects daemon registries into a fail-closed launcher snapshot', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        const previewRegistry = createLocalServicePreviewRegistry();
        inventoryRegistry.replaceSnapshot({
            v: 1,
            machineId: 'machine-a',
            generatedAt: 2_000,
            refreshState: 'idle',
            entries: [
                inventoryEntry(),
                inventoryEntry({
                    id: 'inventory-without-preview',
                    port: 3000,
                    presentation: { addressLabel: 'localhost:3000', displayName: 'Next app' },
                }),
            ],
            diagnostics: [],
        });
        const previewId = previewIdForInventoryEntry('account-a', 'machine-a', 'session-a', 'inventory-a');
        registerLocalServicePreview(previewRegistry, {
            previewId,
            sessionId: 'session-a',
            machineId: 'machine-a',
            owner: { kind: 'session', id: 'session-a' },
            target: { scheme: 'http', host: '127.0.0.1', port: 5173 },
            initialPath: { pathname: '/', search: '' },
            display: {
                title: 'Local Vite App',
                addressLabel: 'localhost:5173',
                folderLabel: 'web',
                iconToken: 'vite',
            },
            originMode: 'host',
        });
        const feed = createLocalServiceLauncherFeed({
            machineId: 'machine-a',
            sessionId: 'session-a',
            accountId: 'account-a',
            inventoryRegistry,
            previewRegistry,
            now: () => 3_000,
            runTargets: [{
                id: 'web:dev',
                cwd: '/repo/web',
                packageName: 'web',
                packageManager: 'npm',
                scriptName: 'dev',
                command: 'vite --host 127.0.0.1',
                launchIntent: {
                    kind: 'packageScript',
                    packageManager: 'npm',
                    cwd: '/repo/web',
                    scriptName: 'dev',
                },
            }],
        });

        const snapshot = await feed.getSnapshot();

        expect(LocalServiceLauncherSnapshotV1Schema.parse(snapshot)).toEqual(snapshot);
        expect(snapshot.targets.map((target) => ({
            id: target.id,
            source: target.source,
            state: target.state,
            unavailableReason: target.unavailableReason ?? null,
            actions: target.actions,
            browserTargetKind: target.browserTarget?.kind ?? null,
        }))).toEqual([
            {
                id: 'inventory:inventory-a',
                source: 'inventory_entry',
                state: 'available',
                unavailableReason: null,
                actions: ['open_preview', 'register_preview'],
                browserTargetKind: 'localServicePreview',
            },
            {
                id: 'inventory:inventory-without-preview',
                source: 'inventory_entry',
                state: 'available',
                unavailableReason: null,
                actions: ['register_preview'],
                browserTargetKind: null,
            },
            {
                id: 'package:web:dev',
                source: 'package_script',
                state: 'unavailable',
                unavailableReason: 'launch_unavailable',
                actions: [],
                browserTargetKind: null,
            },
        ]);
        expect(snapshot.targets.find(target => target.id === 'inventory:inventory-a')?.browserTarget)
            .toMatchObject({ kind: 'localServicePreview', targetId: previewId });
    });

    it('preserves private-preview registration for a listening detected entry without a raw loopback target', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        const previewRegistry = createLocalServicePreviewRegistry();
        inventoryRegistry.replaceSnapshot({
            v: 1,
            machineId: 'machine-a',
            generatedAt: 2_000,
            refreshState: 'idle',
            entries: [inventoryEntry({ id: 'loopback-open', port: 5173, presentation: { addressLabel: 'localhost:5173' } })],
            diagnostics: [],
        });
        const feed = createLocalServiceLauncherFeed({
            machineId: 'machine-a',
            inventoryRegistry,
            previewRegistry,
            now: () => 3_000,
        });

        const snapshot = await feed.getSnapshot();
        const target = snapshot.targets.find((t) => t.id === 'inventory:loopback-open');
        expect(target?.state).toBe('available');
        expect(target?.actions).toEqual(['register_preview']);
        expect(target?.browserTarget).toBeUndefined();
    });

    it('ranks an openable loopback entry above a package_script suggestion', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        const previewRegistry = createLocalServicePreviewRegistry();
        inventoryRegistry.replaceSnapshot({
            v: 1,
            machineId: 'machine-a',
            generatedAt: 2_000,
            refreshState: 'idle',
            entries: [inventoryEntry({ id: 'loopback-open', port: 5173, presentation: { addressLabel: 'localhost:5173' } })],
            diagnostics: [],
        });
        const feed = createLocalServiceLauncherFeed({
            machineId: 'machine-a',
            inventoryRegistry,
            previewRegistry,
            now: () => 3_000,
            runTargets: [{
                id: 'web:dev',
                cwd: '/repo/web',
                packageName: 'web',
                packageManager: 'npm',
                scriptName: 'dev',
                command: 'vite',
                launchIntent: { kind: 'packageScript', packageManager: 'npm', cwd: '/repo/web', scriptName: 'dev' },
            }],
        });

        const snapshot = await feed.getSnapshot();
        const ids = snapshot.targets.map((t) => t.id);
        expect(ids.indexOf('inventory:loopback-open')).toBeLessThan(ids.indexOf('package:web:dev'));
    });

    it('honors an explicit machine scope by returning entries from all workspaces even with a sessionId', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        const previewRegistry = createLocalServicePreviewRegistry();
        inventoryRegistry.replaceSnapshot({
            v: 1,
            machineId: 'machine-a',
            generatedAt: 2_000,
            refreshState: 'idle',
            entries: [
                inventoryEntry({ id: 'entry-web', port: 5173, presentation: { addressLabel: 'localhost:5173' }, provenance: { workspace: { path: '/repo/web', association: 'process_tree' } } }),
                inventoryEntry({ id: 'entry-foreign', port: 9999, presentation: { addressLabel: 'localhost:9999' }, provenance: { workspace: { path: '/other/app', association: 'cwd_containment' } } }),
            ],
            diagnostics: [],
        });
        const feed = createLocalServiceLauncherFeed({
            machineId: 'machine-a',
            inventoryRegistry,
            previewRegistry,
            now: () => 3_000,
            resolveSessionWorkspacePaths: () => ['/repo/web'],
        });

        const scoped = await feed.getSnapshot({ sessionId: 'session-b', scope: 'machine' });
        const ids = scoped.targets.filter((t) => t.source === 'inventory_entry').map((t) => t.id);
        expect(ids).toContain('inventory:entry-web');
        expect(ids).toContain('inventory:entry-foreign');
    });

    it('scopes to an explicit session-less workspaceRoot', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        const previewRegistry = createLocalServicePreviewRegistry();
        inventoryRegistry.replaceSnapshot({
            v: 1,
            machineId: 'machine-a',
            generatedAt: 2_000,
            refreshState: 'idle',
            entries: [
                inventoryEntry({ id: 'entry-web', port: 5173, presentation: { addressLabel: 'localhost:5173' }, provenance: { workspace: { path: '/repo/web', association: 'process_tree' } } }),
                inventoryEntry({ id: 'entry-foreign', port: 9999, presentation: { addressLabel: 'localhost:9999' }, provenance: { workspace: { path: '/other/app', association: 'cwd_containment' } } }),
            ],
            diagnostics: [],
        });
        const feed = createLocalServiceLauncherFeed({
            machineId: 'machine-a',
            inventoryRegistry,
            previewRegistry,
            now: () => 3_000,
        });

        const scoped = await feed.getSnapshot({ workspaceRoot: '/repo/web' });
        const ids = scoped.targets.filter((t) => t.source === 'inventory_entry').map((t) => t.id);
        expect(ids).toContain('inventory:entry-web');
        expect(ids).not.toContain('inventory:entry-foreign');
    });

    it('expands a ~-prefixed workspaceRoot at the daemon boundary before scoping', async () => {
        const previousHome = process.env.HOME;
        process.env.HOME = '/repo';
        try {
            const inventoryRegistry = createLocalServiceInventoryRegistry();
            const previewRegistry = createLocalServicePreviewRegistry();
            inventoryRegistry.replaceSnapshot({
                v: 1,
                machineId: 'machine-a',
                generatedAt: 2_000,
                refreshState: 'idle',
                entries: [
                    inventoryEntry({ id: 'entry-web', port: 5173, presentation: { addressLabel: 'localhost:5173' }, provenance: { workspace: { path: '/repo/web', association: 'process_tree' } } }),
                    inventoryEntry({ id: 'entry-foreign', port: 9999, presentation: { addressLabel: 'localhost:9999' }, provenance: { workspace: { path: '/other/app', association: 'cwd_containment' } } }),
                ],
                diagnostics: [],
            });
            const feed = createLocalServiceLauncherFeed({
                machineId: 'machine-a',
                inventoryRegistry,
                previewRegistry,
                now: () => 3_000,
            });

            const scoped = await feed.getSnapshot({ workspaceRoot: '~/web' });
            const ids = scoped.targets.filter((t) => t.source === 'inventory_entry').map((t) => t.id);
            expect(ids).toContain('inventory:entry-web');
            expect(ids).not.toContain('inventory:entry-foreign');
        } finally {
            if (previousHome === undefined) {
                delete process.env.HOME;
            } else {
                process.env.HOME = previousHome;
            }
        }
    });

    it('scopes a requested snapshot to the session workspace PATH (not the session) and projects attribution', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        const previewRegistry = createLocalServicePreviewRegistry();
        inventoryRegistry.replaceSnapshot({
            v: 1,
            machineId: 'machine-a',
            generatedAt: 2_000,
            refreshState: 'idle',
            entries: [
                // (a) same-workspace service started by session-a
                inventoryEntry({
                    id: 'entry-session-a',
                    port: 5173,
                    presentation: { addressLabel: 'localhost:5173', displayName: 'Vite A' },
                    provenance: {
                        process: { pid: 400, lineagePids: [400], command: 'vite', cwd: '/repo/web', redacted: true },
                        session: { id: 'session-a' },
                        workspace: { path: '/repo/web', association: 'process_tree' },
                    },
                }),
                // (b) same-workspace service started by session-b
                inventoryEntry({
                    id: 'entry-session-b',
                    port: 5174,
                    presentation: { addressLabel: 'localhost:5174', displayName: 'Vite B' },
                    provenance: {
                        process: { pid: 410, lineagePids: [410], command: 'vite', cwd: '/repo/web', redacted: true },
                        session: { id: 'session-b' },
                        workspace: { path: '/repo/web', association: 'process_tree' },
                    },
                }),
                // (c) foreign-workspace listener
                inventoryEntry({
                    id: 'entry-foreign',
                    port: 9999,
                    presentation: { addressLabel: 'localhost:9999', displayName: 'Other' },
                    provenance: {
                        process: { pid: 500, lineagePids: [500], command: 'node', cwd: '/other/app', redacted: true },
                        workspace: { path: '/other/app', association: 'cwd_containment' },
                    },
                }),
            ],
            diagnostics: [],
        });

        const feed = createLocalServiceLauncherFeed({
            machineId: 'machine-a',
            inventoryRegistry,
            previewRegistry,
            now: () => 3_000,
            resolveSessionWorkspacePaths: (sessionId) =>
                sessionId === 'session-b' ? ['/repo/web'] : [],
        });

        const snapshot = await feed.getSnapshot({ sessionId: 'session-b' });

        expect(LocalServiceLauncherSnapshotV1Schema.parse(snapshot)).toEqual(snapshot);
        const inventoryTargets = snapshot.targets.filter((target) => target.source === 'inventory_entry');
        const byId = new Map(inventoryTargets.map((target) => [target.id, target]));
        // Scope is workspace PATH: BOTH same-workspace entries are present, even though
        // entry-session-a belongs to a different session.
        expect(byId.has('inventory:entry-session-a')).toBe(true);
        expect(byId.has('inventory:entry-session-b')).toBe(true);
        // Foreign workspace excluded.
        expect(byId.has('inventory:entry-foreign')).toBe(false);
        // Attribution projected onto each target's sessionId.
        expect(byId.get('inventory:entry-session-a')?.sessionId).toBe('session-a');
        expect(byId.get('inventory:entry-session-b')?.sessionId).toBe('session-b');
    });

    it('scopes run-targets to the session workspace and surfaces a package_script target', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        const previewRegistry = createLocalServicePreviewRegistry();

        const feed = createLocalServiceLauncherFeed({
            machineId: 'machine-a',
            inventoryRegistry,
            previewRegistry,
            now: () => 3_000,
            resolveSessionWorkspacePaths: () => ['/repo/web'],
            runTargets: [
                {
                    id: 'web:dev',
                    cwd: '/repo/web',
                    packageName: 'web',
                    packageManager: 'npm',
                    scriptName: 'dev',
                    command: 'vite',
                    launchIntent: { kind: 'packageScript', packageManager: 'npm', cwd: '/repo/web', scriptName: 'dev' },
                },
                {
                    id: 'api:dev',
                    cwd: '/other/api',
                    packageName: 'api',
                    packageManager: 'npm',
                    scriptName: 'dev',
                    command: 'uvicorn',
                    launchIntent: { kind: 'packageScript', packageManager: 'npm', cwd: '/other/api', scriptName: 'dev' },
                },
            ],
        });

        const snapshot = await feed.getSnapshot({ sessionId: 'session-b' });

        const scriptIds = snapshot.targets.filter((t) => t.source === 'package_script').map((t) => t.id);
        expect(scriptIds).toContain('package:web:dev');
        expect(scriptIds).not.toContain('package:api:dev');
    });

    it('returns all entries unscoped when no sessionId is supplied', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        const previewRegistry = createLocalServicePreviewRegistry();
        inventoryRegistry.replaceSnapshot({
            v: 1,
            machineId: 'machine-a',
            generatedAt: 2_000,
            refreshState: 'idle',
            entries: [
                inventoryEntry({ id: 'entry-web', port: 5173, presentation: { addressLabel: 'localhost:5173' }, provenance: { workspace: { path: '/repo/web', association: 'process_tree' } } }),
                inventoryEntry({ id: 'entry-foreign', port: 9999, presentation: { addressLabel: 'localhost:9999' }, provenance: { workspace: { path: '/other/app', association: 'cwd_containment' } } }),
            ],
            diagnostics: [],
        });

        const feed = createLocalServiceLauncherFeed({
            machineId: 'machine-a',
            inventoryRegistry,
            previewRegistry,
            now: () => 3_000,
            resolveSessionWorkspacePaths: () => ['/repo/web'],
        });

        const snapshot = await feed.getSnapshot();

        const inventoryIds = snapshot.targets.filter((t) => t.source === 'inventory_entry').map((t) => t.id);
        expect(inventoryIds).toContain('inventory:entry-web');
        expect(inventoryIds).toContain('inventory:entry-foreign');
    });

    it('retains valid run-target discovery beyond one second', async () => {
        vi.useFakeTimers();
        try {
            const inventoryRegistry = createLocalServiceInventoryRegistry();
            const previewRegistry = createLocalServicePreviewRegistry();
            inventoryRegistry.replaceSnapshot({
                v: 1,
                machineId: 'machine-a',
                generatedAt: 2_000,
                refreshState: 'idle',
                entries: [inventoryEntry({ id: 'loopback-open', port: 5173, presentation: { addressLabel: 'localhost:5173' } })],
                diagnostics: [],
            });
            const discoveredTargets = [{
                id: 'web:dev',
                cwd: '/repo/web',
                packageName: 'web',
                packageManager: 'npm' as const,
                scriptName: 'dev',
                command: 'vite',
                launchIntent: { kind: 'packageScript' as const, packageManager: 'npm' as const, cwd: '/repo/web', scriptName: 'dev' },
            }];
            let releaseRunTargets: (targets: typeof discoveredTargets) => void = () => {};
            const runTargets = new Promise<typeof discoveredTargets>((resolve) => {
                releaseRunTargets = resolve;
            });
            const feed = createLocalServiceLauncherFeed({
                machineId: 'machine-a',
                inventoryRegistry,
                previewRegistry,
                now: () => 3_000,
                runTargets: async () => ({ targets: await runTargets, worktreePortDefinitions: [] }),
            });

            let settled = false;
            const snapshotPromise = feed.getSnapshot()
                .then((snapshot) => { settled = true; return snapshot; });
            await vi.advanceTimersByTimeAsync(1_001);
            const settledBeforeDiscovery = settled;
            releaseRunTargets(discoveredTargets);
            const snapshot = await snapshotPromise;

            expect(settledBeforeDiscovery).toBe(false);
            expect(LocalServiceLauncherSnapshotV1Schema.parse(snapshot)).toEqual(snapshot);
            expect(snapshot.targets.map((target) => target.id)).toEqual(['inventory:loopback-open', 'package:web:dev']);
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not fail the launcher snapshot when run-target discovery rejects', async () => {
        const inventoryRegistry = createLocalServiceInventoryRegistry();
        const previewRegistry = createLocalServicePreviewRegistry();
        const errors: unknown[] = [];
        inventoryRegistry.replaceSnapshot({
            v: 1,
            machineId: 'machine-a',
            generatedAt: 2_000,
            refreshState: 'idle',
            entries: [inventoryEntry({ id: 'loopback-open', port: 5173, presentation: { addressLabel: 'localhost:5173' } })],
            diagnostics: [],
        });
        const feed = createLocalServiceLauncherFeed({
            machineId: 'machine-a',
            inventoryRegistry,
            previewRegistry,
            now: () => 3_000,
            onRunTargetsError: (error) => errors.push(error),
            runTargets: async () => {
                throw new Error('package discovery failed');
            },
        });

        const snapshot = await feed.getSnapshot();

        expect(LocalServiceLauncherSnapshotV1Schema.parse(snapshot)).toEqual(snapshot);
        expect(snapshot.targets.map((target) => target.id)).toEqual(['inventory:loopback-open']);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toBeInstanceOf(Error);
    });
});
