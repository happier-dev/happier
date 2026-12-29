import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import * as filesystem from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { createLocalServiceActionConfirmationNonceV1, type LocalServiceActionRequestV1 } from '@happier-dev/protocol/local/services/actions/v1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

import { createLocalServicesDaemonRuntime } from './runtime';
import {
    listLocalServicePreviewResources,
    registerLocalServicePreview,
    unregisterLocalServicePreview,
} from './preview/registry';
import type { NormalizedLocalServiceInventorySnapshot } from './inventory/scanner';
import { createLocalServiceEndpointEnricher } from './inventory/endpoint';
import { createLocalPageTitleEnricher } from './inventory/pageTitle';
import { parseLinuxProcNetTcpListeners } from './inventory/platform/linux';
import { LocalServicePreviewResourceV1Schema, LocalServicePreviewSnapshotV1Schema, localServicePreviewDirectBindingV1 } from '@happier-dev/protocol/local/services/preview/v1';
import { LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { createLiveWorkProducerGroup } from '@/daemon/lifecycle/managedActivity';
import { applyLocalServiceLauncherSnapshot, createLocalServiceLauncherState, selectLocalServiceLaunchTargets } from '../../../../../../apps/ui/sources/sync/domains/local/services/launch/store';
import { buildLocalServiceRows } from '../../../../../../apps/ui/sources/sync/domains/local/services/serviceRow';
import { groupLocalServiceRowsBySection } from '../../../../../../apps/ui/sources/sync/domains/local/services/serviceRow';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createProjectServiceDeclarationTargetIdV1 } from '@happier-dev/protocol/local/services/actions/v1';

function previewServerBoundary() {
    const registrations = new Map<string, unknown>();
    return {
        registrations,
        input: {
            token: 'daemon-token', serverBaseUrl: 'https://home.example.test',
            http: {
                async post(_url: string, body: unknown) {
                    const resource = LocalServicePreviewResourceV1Schema.parse(body);
                    registrations.set(resource.previewId, resource);
                    return { data: { resource, accessUrl: `https://preview.example.test${resource.initialPath.pathname}${resource.initialPath.search}`, expiresAt: 65_000 } };
                },
                async delete(url: string) {
                    if (!registrations.delete(decodeURIComponent(new URL(url).pathname.split('/').at(-1) ?? ''))) {
                        throw new AxiosError('Preview not found', undefined, undefined, undefined, {
                            status: 404,
                            statusText: 'Not Found',
                            headers: {},
                            config: { headers: new AxiosHeaders() },
                            data: { error: 'preview_not_found', reasonCode: 'preview_not_found' },
                        });
                    }
                    return { data: { ok: true } };
                },
            },
        },
    };
}

function buildSnapshot(
    overrides: Partial<NormalizedLocalServiceInventorySnapshot> = {},
): NormalizedLocalServiceInventorySnapshot {
    return {
        v: 1,
        machineId: 'machine-a',
        generatedAt: 1_000,
        refreshState: 'idle',
        diagnostics: [],
        entries: [{
            id: 'entry-1',
            machineId: 'machine-a',
            address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
            endpoint: {
                scheme: 'http',
                host: '127.0.0.1',
                port: 5173,
                probeState: 'ready',
                probedAt: 1_000,
            },
            port: 5173,
            protocol: 'tcp',
            detectedAt: 1_000,
            lastSeenAt: 1_000,
            state: 'listening',
            source: 'detected',
            classification: { kind: 'vite', signals: ['command:vite'] },
            labels: [],
            confidence: 'high',
            processOwnershipConfidence: 'medium',
            workspaceAssociationConfidence: 'high',
            diagnostics: [],
            provenance: {
                process: {
                    pid: 400,
                    ppid: 300,
                    lineagePids: [400, 300, 1],
                    command: 'npm run dev',
                    cwd: '/repo/app',
                    redacted: true,
                },
            },
        }],
        ...overrides,
    };
}

describe('createLocalServicesDaemonRuntime', () => {
    it('probes only the explicitly opened listener rather than inventory refreshes', async () => {
        const probes: number[] = [];
        const server = previewServerBoundary();
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a', accountId: 'owner', previewServer: server.input,
            inventoryEnabled: () => true, startLoop: false, now: () => 2_000,
            endpointEnricher: createLocalServiceEndpointEnricher({
                now: () => 2_000, probe: async ({ port, scheme }) => { probes.push(port); return scheme === 'http'; },
            }),
            scan: async () => ({
                listeners: Array.from({ length: 513 }, (_, index) => ({ address: '127.0.0.1', port: 5_000 + index,
                    pid: 1_000 + index, protocol: 'tcp' as const })),
                processes: new Map(Array.from({ length: 513 }, (_, index) => [1_000 + index,
                    { pid: 1_000 + index, command: 'node vite' }])), workspaces: [], diagnostics: [],
            }),
        });
        try {
            await runtime.refreshInventoryNow();
            const snapshot = await runtime.refreshInventoryNow();
            expect(probes.length).toBe(0);
            const launcher = LocalServiceLauncherSnapshotV1Schema.parse(await runtime.launcherRoutes.getSnapshot({ scope: 'machine' }));
            expect(launcher.targets.filter(target => target.actions.includes('register_preview'))).toHaveLength(513);
            const opened = await runtime.previewRoutes.openOrCreate({ machineId: 'machine-a', inventoryEntryId: snapshot.entries[0]!.id });
            expect(opened).toMatchObject({ ok: true, response: { preview: { resource: {
                target: { scheme: 'http', host: '127.0.0.1', port: 5_000 },
            } } } });
            expect(probes).toEqual([5_000, 5_000]);
            await runtime.previewRoutes.openOrCreate({ machineId: 'machine-a', inventoryEntryId: snapshot.entries[0]!.id });
            expect(probes).toEqual([5_000, 5_000, 5_000, 5_000]);
        } finally { await runtime.stop(); }
    });

    it('does no discovery for unrelated operations before Services demand, then pushes a real Start', async () => {
        const accountId = 'owner';
        const machineId = 'machine-a';
        const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId });
        let scans = 0;
        let discoveries = 0;
        let publications = 0;
        const runtime = createLocalServicesDaemonRuntime({ machineId, accountId, startLoop: false, inventoryEnabled: () => true,
            runTargets: () => { discoveries++; return ({ targets: [], worktreePortDefinitions: [] }); },
            scan: async () => { scans++; return { listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }; } });
        const detach = runtime.launcherRoutes.bindStartOperations?.(operations.store, accountId);
        const unsubscribe = runtime.inventoryRegistry.subscribe(() => { publications++; });
        try {
            const unrelated = operations.store.create({ operationId: 'script', actionId: 'projects.script.run',
                scope: { accountId, machineId }, title: 'Script', inputIdentity: '{}', cancellation: 'unsupported' });
            operations.store.markRunning(unrelated.operationId);
            operations.store.updateProgress(unrelated.operationId, { kind: 'phase', phase: 'running' });
            operations.store.succeed(unrelated.operationId, {});
            await new Promise<void>(resolve => setImmediate(resolve));
            expect({ scans, discoveries, publications }).toEqual({ scans: 0, discoveries: 0, publications: 0 });
            const start = operations.store.create({ operationId: 'service', actionId: 'localServices.launcher.start',
                scope: { accountId, machineId }, title: 'Start', inputIdentity: '{}', cancellation: 'unsupported',
                domainRef: { kind: 'projectService', purpose: 'start', sourceWorkspace: { serverId: 'home', refId: 'checkout' },
                    workspace: { serverId: 'home', machineId, workspaceId: 'checkout', rootPath: process.cwd() },
                    declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'worker' } } } });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect({ scans, discoveries, publications }).toEqual({ scans: 0, discoveries: 0, publications: 1 });
            operations.store.cancel(start.operationId);
            await new Promise<void>(resolve => setImmediate(resolve));
            expect({ scans, discoveries, publications }).toEqual({ scans: 0, discoveries: 0, publications: 2 });
        } finally { unsubscribe(); detach?.(); await runtime.stop(); }
    });

    it.each(['failed', 'cancelled', 'native_ready'] as const)('publishes an accepted retry before native readiness and settles from %s authority', async outcome => {
        const machineId = 'machine-a';
        const accountId = 'owner';
        const workspace = { id: 'checkout', serverId: 'home', machineId, rootPath: process.cwd(), createdAtMs: 1 };
        const address = { serverId: workspace.serverId, machineId, workspaceId: workspace.id, rootPath: workspace.rootPath };
        const declaration = { workspaceRefId: workspace.id, selection: { kind: 'manifest' as const, name: 'worker' } };
        const serviceId = createProjectServiceDeclarationTargetIdV1(workspace, declaration.selection);
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
        });
        const launch = (exitFile?: string) => owner.superviseProject({ kind: 'workspace', workspace, declaration, cwd: workspace.rootPath,
            serviceId, specIdentity: 'worker', isCurrent: () => true,
            requester: { serverId: 'home', accountId, machineId, installationId: 'installation' },
            processSpec: { mode: { kind: 'managedSpawn', endpointNone: true } },
            authorizeLaunch: async () => ({ command: process.execPath, args: ['-e', exitFile
                ? 'const { existsSync } = require("node:fs"); setInterval(() => { if (existsSync(process.argv[1])) process.exit(1); }, 20);'
                : 'setInterval(() => {}, 1000)', ...(exitFile ? [exitFile] : [])],
                env: {}, release: async () => undefined }) });
        const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId });
        let scans = 0;
        let discoveries = 0;
        const runtime = createLocalServicesDaemonRuntime({ machineId, accountId, startLoop: false,
            inventoryEnabled: () => true, projectManagedServices: owner,
            runTargets: () => { discoveries++; return ({ targets: [{ id: serviceId, cwd: workspace.rootPath,
                workspaceId: workspace.id, workspace: address, declaration, title: 'worker' }], worktreePortDefinitions: [] }); },
            scan: async () => { scans++; return { listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }; } });
        const detach = runtime.launcherRoutes.bindStartOperations?.(operations.store, accountId);
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let enter!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; });
        let completion: Promise<unknown> | undefined;
        const fixture = await mkdtemp(join(tmpdir(), 'happier-service-retry-'));
        const exitFile = join(fixture, 'exit');
        try {
            const first = await launch(exitFile);
            let observedState = first.snapshot().state;
            const failureObservation = first.observe(snapshot => { observedState = snapshot.state; });
            try {
                // Ask the worker to exit so the native output supervisor can reap it.
                await writeFile(exitFile, '');
                await vi.waitFor(() => expect(observedState, 'initial worker exit reached the managed service handle').toBe('failed'),
                    { timeout: 5_000 });
                expect(first.snapshot().state).toBe('failed');
            } finally { failureObservation.dispose(); }
            await runtime.refreshInventoryNow();
            const read = async () => LocalServiceLauncherSnapshotV1Schema.parse(await runtime.launcherRoutes.getSnapshot({ scope: 'machine', discovery: 'cached' }));
            expect((await read()).targets[0]?.serviceState).toBe('failed');
            const before = { scans, discoveries };
            let publications = 0;
            const unsubscribe = runtime.inventoryRegistry.subscribe(() => { publications++; });
            try {
                completion = operations.observeExecution({ actionId: 'localServices.launcher.start', input: {}, execute: async operation => {
                    operation.operationOwnerUpdate.update({ state: 'running', domainRef: { kind: 'projectService', purpose: 'start',
                        sourceWorkspace: { serverId: 'home', refId: workspace.id }, workspace: address, declaration } });
                    enter(); await gate;
                    return outcome === 'failed' ? { ok: false, errorCode: 'project_service_start_unavailable', error: 'failed' }
                        : { ok: true, result: {} };
                } });
                await entered;
                await new Promise<void>(resolve => setImmediate(resolve));
                const pending = await read();
                expect(pending.targets).toHaveLength(1);
                expect(pending.targets[0]).toMatchObject({ state: 'starting', serviceState: 'starting' });
                const rows = buildLocalServiceRows({ inventoryRows: [], launchTargets: pending.targets, sessionId: null, scope: 'workspace' });
                expect(rows[0]?.status).toBe('starting');
                expect(groupLocalServiceRowsBySection(rows)[0]?.section).toBe('running');
                expect(publications).toBe(1);
                const start = operations.store.list({ accountId, machineId }).items[0]!;
                for (let index = 0; index < 20; index++) operations.store.updateProgress(start.operationId, { kind: 'phase', phase: `preparing-${index}` });
                const foreign = operations.store.create({ operationId: 'foreign', actionId: 'localServices.launcher.start',
                    scope: { accountId: 'someone-else', machineId }, title: 'Start', inputIdentity: '{}', cancellation: 'unsupported',
                    domainRef: { kind: 'projectService', purpose: 'start', sourceWorkspace: { serverId: 'home', refId: workspace.id }, workspace: address, declaration } });
                operations.store.succeed(foreign.operationId, {});
                await new Promise<void>(resolve => setImmediate(resolve));
                expect(publications).toBe(1);
                expect({ scans, discoveries }).toEqual(before);
                if (outcome === 'native_ready') {
                    await launch();
                    await new Promise<void>(resolve => setImmediate(resolve));
                    expect((await read()).targets[0]?.serviceState).toBe('running');
                } else if (outcome === 'cancelled') operations.store.cancel(start.operationId);
                release(); await completion;
                await new Promise<void>(resolve => setImmediate(resolve));
                const settled = await read();
                expect(settled.targets[0]?.serviceState).toBe(outcome === 'native_ready' ? 'running' : 'failed');
                expect(publications).toBe(2);
                expect({ scans, discoveries }).toEqual(before);
            } finally { release(); await completion; unsubscribe(); }
        } finally {
            try { detach?.(); await runtime.stop(); await owner.dispose(); }
            finally { await rm(fixture, { recursive: true, force: true }); }
        }
    });

    it('pushes native readiness and reads the complete current feed without rediscovering the Machine', async () => {
        let observedAt = 1_000;
        let scans = 0;
        let discoveries = 0;
        let holdDiscovery = false;
        let running = true;
        let releaseDiscovery!: () => void;
        const discoveryGate = new Promise<void>(resolve => { releaseDiscovery = resolve; });
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
        });
        const workspace = { id: 'checkout', serverId: 'home', machineId: 'machine-a', rootPath: process.cwd(), createdAtMs: 1 };
        const declaredWorkspace = { serverId: workspace.serverId, machineId: workspace.machineId,
            workspaceId: workspace.id, rootPath: workspace.rootPath };
        const runTargets = Array.from({ length: 100 }, (_, index) => ({ id: `worker-${index}`, cwd: workspace.rootPath,
            workspaceId: workspace.id, workspace: declaredWorkspace, title: `worker-${index}`,
            declaration: { workspaceRefId: workspace.id, selection: { kind: 'manifest' as const, name: `worker-${index}` } } }));
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false,
            inventoryEnabled: () => true, now: () => observedAt, projectManagedServices: owner,
            // Discovery's filesystem boundary may be pending while native custody already knows readiness.
            runTargets: async () => { discoveries++; if (holdDiscovery) await discoveryGate; return ({ targets: runTargets, worktreePortDefinitions: [] }); },
            scan: async () => { scans++; return { listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }; } });
        const cancellation = new AbortController();
        try {
            await runtime.launcherRoutes.getSnapshot({ scope: 'machine' });
            await runtime.refreshInventoryNow();
            const initial = runtime.inventoryRegistry.getSnapshot();
            const before = { discoveries, scans };
            holdDiscovery = true;
            const answers: unknown[] = [];
            const watch = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: initial.generatedAt,
                signal: cancellation.signal }).then(answer => { answers.push(answer); });
            await new Promise<void>(resolve => setImmediate(resolve));
            observedAt += 10_000;
            const handle = await owner.superviseProject({ kind: 'workspace', workspace,
                declaration: runTargets[0]!.declaration, cwd: workspace.rootPath, serviceId: 'worker-0', specIdentity: 'worker-0',
                isCurrent: () => true,
                requester: { serverId: 'home', accountId: 'owner', machineId: 'machine-a', installationId: 'installation' },
                processSpec: { mode: { kind: 'native',
                    instance: { adapter: { pluginId: 'fixture.plugin', localId: 'worker' }, nativeResourceId: 'worker' },
                    lifecycle: { inspect: async () => ({ phase: running ? 'running' : 'stopped', readiness: 'ready', endpoint: null }),
                        stop: async () => { running = false; return { status: 'stopped' }; } } } },
                authorizeLaunch: async () => ({ command: process.execPath, args: [], env: {}, release: async () => undefined }),
            });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(handle.snapshot().state).toBe('healthy');
            expect({ discoveries, scans }).toEqual(before);
            expect(answers).toEqual([expect.objectContaining({ changed: true })]);
            const current = LocalServiceLauncherSnapshotV1Schema.parse(await runtime.launcherRoutes.getSnapshot({
                scope: 'machine', discovery: 'cached',
            }));
            expect(current.targets).toHaveLength(100);
            expect(current.targets.find(target => target.id === 'worker-0')).toMatchObject({ serviceState: 'healthy' });
            expect({ discoveries, scans }).toEqual(before);
            cancellation.abort();
            await watch;
        } finally { releaseDiscovery(); cancellation.abort(); await runtime.stop(); await owner.dispose(); }
    });

    it('pushes preview registration and revocation through the existing Machine watch without another scan', async () => {
        const scan = vi.fn(async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }));
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false,
            inventoryEnabled: () => true, runTargets: () => ({ targets: [], worktreePortDefinitions: [] }), scan, now: () => 1_000 });
        const cancellation = new AbortController();
        try {
            await runtime.refreshInventoryNow();
            runtime.inventoryRegistry.replaceSnapshot(buildSnapshot());
            const forgotten = runtime.inventoryRegistry.forgetEntry({ inventoryId: 'entry-1', updatedAt: 1_001 });
            if (!forgotten.ok) throw new Error('Expected a forgotten listener');
            const first = runtime.inventoryRegistry.getSnapshot();
            const scans = scan.mock.calls.length;
            let notifications = 0;
            runtime.inventoryRegistry.subscribe(() => { notifications++; });
            const answers: unknown[] = [];
            const watched = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: first.generatedAt, signal: cancellation.signal })
                .then(answer => { answers.push(answer); });
            await new Promise<void>(resolve => setImmediate(resolve));
            const resource = { previewId: 'preview-a', sessionId: 'session-a', machineId: 'machine-a',
                owner: { kind: 'session' as const, id: 'session-a' },
                target: { scheme: 'http' as const, host: '127.0.0.1', port: 5173 },
                initialPath: { pathname: '/', search: '' }, display: { title: 'App', addressLabel: 'localhost:5173' }, originMode: 'host' as const };
            expect(registerLocalServicePreview(runtime.previewRegistry, resource).ok).toBe(true);
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(answers).toEqual([expect.objectContaining({ changed: true })]);
            await watched;
            const registered = runtime.inventoryRegistry.getSnapshot();
            expect(registered.previewChangedAt).toBe(registered.generatedAt);
            expect(notifications).toBe(1);
            registerLocalServicePreview(runtime.previewRegistry, resource);
            expect(notifications).toBe(1);
            unregisterLocalServicePreview(runtime.previewRegistry, resource.previewId);
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(notifications).toBe(2);
            const revoked = runtime.inventoryRegistry.getSnapshot();
            expect(revoked.previewChangedAt).toBe(revoked.generatedAt);
            expect(revoked.previewChangedAt).toBeGreaterThan(registered.previewChangedAt!);
            expect(scan).toHaveBeenCalledTimes(scans);
            expect(runtime.getSummary()).toEqual({ v: 1, state: 'ready', runningCount: 0 });
            expect(runtime.inventoryRegistry.undoForget(forgotten.undoKey).ok).toBe(true);
            expect(runtime.inventoryRegistry.getSnapshot().entries.map(entry => entry.id)).toEqual(['entry-1']);
        } finally { cancellation.abort(); await runtime.stop(); }
    });

    it('opens detected Linux mapped loopback and keeps mapped LAN unavailable for Preview', async () => {
        const machineId = 'machine-a';
        const server = previewServerBoundary();
        const header = 'sl local_address rem_address st tx_queue rx_queue tr tm->when retrnsmt uid timeout inode';
        const runtime = createLocalServicesDaemonRuntime({
            machineId, accountId: 'owner', inventoryEnabled: () => true, startLoop: false, previewServer: server.input,
            runTargets: () => ({ targets: [], worktreePortDefinitions: [] }),
            endpointEnricher: createLocalServiceEndpointEnricher({ now: () => 1_000, probe: async ({ scheme }) => scheme === 'http' }),
            scan: async () => ({
                listeners: parseLinuxProcNetTcpListeners({
                    tcp4: [header, '0: 0100007F:1435 00000000:0000 0A 0 0 0 501 0 12345'].join('\n'),
                    tcp6: [header,
                        '0: 0000000000000000FFFF00000700027F:1436 00000000000000000000000000000000:0000 0A 0 0 0 501 0 12346',
                        '1: 0000000000000000FFFF00000701A8C0:1437 00000000000000000000000000000000:0000 0A 0 0 0 501 0 12347',
                        '2: 00000000000000000000000000000000:1438 00000000000000000000000000000000:0000 0A 0 0 0 501 0 12348',
                    ].join('\n'),
                    inodeToPid: new Map([['12345', 401], ['12346', 402], ['12347', 403], ['12348', 404]]),
                }),
                processes: new Map(), workspaces: [], diagnostics: [],
            }),
        });
        try {
            const { entries } = await runtime.refreshInventoryNow();
            const open = (port: number) => runtime.previewRoutes.openOrCreate({
                machineId, inventoryEntryId: entries.find(entry => entry.port === port)!.id,
            });

            await expect(open(5173)).resolves.toMatchObject({ ok: true, response: {
                preview: { resource: { target: { scheme: 'http', host: '127.0.0.1', port: 5173 } } },
            } });
            await expect(open(5175)).resolves.toEqual({ ok: false, reasonCode: 'non_loopback_target' });
            await expect(open(5176)).resolves.toMatchObject({ ok: true, response: {
                preview: { resource: { target: { scheme: 'http', host: '::1', port: 5176 } } },
            } });
            await expect(open(5174)).resolves.toMatchObject({ ok: true, response: {
                preview: { resource: { target: { scheme: 'http', host: '::ffff:7f02:7', port: 5174 } } },
            } });
        } finally { await runtime.stop(); }
    });

    it('keeps the settled Machine watch quiet after preview registration while scans continue, and pushes real preview changes', async () => {
        let observedAt = 1_000;
        const server = previewServerBoundary();
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false,
            accountId: 'owner', previewServer: server.input,
            inventoryEnabled: () => true, runTargets: () => ({ targets: [], worktreePortDefinitions: [] }), now: () => observedAt,
            endpointEnricher: createLocalServiceEndpointEnricher({ now: () => observedAt,
                probe: async () => true }),
            scan: async () => ({ listeners: [{ address: '127.0.0.1', port: 5173, protocol: 'tcp' as const, pid: 400 }],
                processes: new Map([[400, { pid: 400, command: 'node vite' }]]), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        try {
            const initial = await runtime.refreshInventoryNow();
            const registration = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
                signal: cancellation.signal });
            await new Promise<void>(resolve => setImmediate(resolve));
            const created = await runtime.previewRoutes.openOrCreate({ machineId: 'machine-a', sessionId: 'session-a',
                inventoryEntryId: initial.entries[0]!.id });
            if (!created.ok) throw new Error(created.reasonCode);
            const resource = created.response.preview.resource;
            expect((await registration).changed).toBe(true);
            await new Promise<void>(resolve => setImmediate(resolve));
            const cursor = runtime.inventoryRegistry.getSnapshot().generatedAt;
            let publications = 0;
            let launcherReads = 0;
            const release = runtime.inventoryRegistry.subscribe(() => { publications++; });
            const watch = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: cursor, signal: cancellation.signal })
                .then(async answer => {
                    if (answer.changed) { launcherReads++; await runtime.launcherRoutes.getSnapshot({ scope: 'machine' }); }
                    return answer;
                });
            try {
                // The same post-registration idle period as QA-R81e: real scans,
                // one parked watch, no navigation or additional preview mutation.
                for (let scan = 0; scan < 12; scan++) { observedAt += 10_000; await runtime.refreshInventoryNow(); }
                await new Promise<void>(resolve => setImmediate(resolve));
                expect({ publications, launcherReads }).toEqual({ publications: 0, launcherReads: 0 });
                expect(runtime.inventoryRegistry.getSnapshot().generatedAt).toBe(cursor);
                // The registry derives the launcher's binding from the display it is given; a stored binding would keep the old name.
                const { browserTarget: _derivedBinding, ...registration } = resource;
                const renamed = { ...registration, display: { ...resource.display, title: 'Renamed app' } };
                registerLocalServicePreview(runtime.previewRegistry, renamed);
                expect((await watch).changed).toBe(true);
                expect({ publications, launcherReads }).toEqual({ publications: 1, launcherReads: 1 });
                expect((await runtime.launcherRoutes.getSnapshot({ scope: 'machine' })).targets).toEqual([
                    expect.objectContaining({ browserTarget: expect.objectContaining({ display: expect.objectContaining({ title: 'Renamed app' }) }) }),
                ]);
                const bindingWatch = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
                    signal: cancellation.signal });
                await new Promise<void>(resolve => setImmediate(resolve));
                // A real preview binding change is not necessarily a changed launcher row.
                registerLocalServicePreview(runtime.previewRegistry, { ...renamed, initialPath: { pathname: '/changed', search: '' } });
                expect((await bindingWatch).changed).toBe(true);
                expect((await runtime.previewRoutes.getSnapshot()).resources[0]?.initialPath.pathname).toBe('/changed');
                const changedPublications = publications;
                for (let scan = 0; scan < 12; scan++) { observedAt += 10_000; await runtime.refreshInventoryNow(); }
                expect(publications).toBe(changedPublications);
                const forgotten = runtime.inventoryRegistry.forgetEntry({ inventoryId: initial.entries[0]!.id, updatedAt: observedAt });
                if (!forgotten.ok) throw new Error(forgotten.reason);
                const revokeWatch = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
                    signal: cancellation.signal });
                await new Promise<void>(resolve => setImmediate(resolve));
                unregisterLocalServicePreview(runtime.previewRegistry, resource.previewId);
                expect((await revokeWatch).changed).toBe(true);
                const revokedPublications = publications;
                for (let scan = 0; scan < 12; scan++) { observedAt += 10_000; await runtime.refreshInventoryNow(); }
                expect(publications).toBe(revokedPublications);
                expect(runtime.inventoryRegistry.getSnapshot().entries).toEqual([]);
                expect(runtime.inventoryRegistry.undoForget(forgotten.undoKey).ok).toBe(true);
                expect(runtime.inventoryRegistry.getSnapshot().entries).toHaveLength(1);
            } finally { release(); cancellation.abort(); await watch; }
        } finally { cancellation.abort(); await runtime.stop(); }
    });

    it('keeps settled native Services quiet across unchanged scans and operation projection wakes', async () => {
        const accountId = 'owner';
        const machineId = 'machine-a';
        const workspace = { id: 'checkout', serverId: 'home', machineId, rootPath: process.cwd(), createdAtMs: 1 };
        const declaration = { workspaceRefId: workspace.id, selection: { kind: 'manifest' as const, name: 'worker' } };
        const serviceId = createProjectServiceDeclarationTargetIdV1(workspace, declaration.selection);
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
        });
        const operations = createHostActionOperationRuntime({ machineId, resolveAccountId: async () => accountId });
        const operation = operations.store.create({ operationId: 'accepted-start', actionId: 'localServices.launcher.start',
            scope: { accountId, machineId }, title: 'Start', inputIdentity: '{}', cancellation: 'unsupported',
            domainRef: { kind: 'projectService', purpose: 'start', sourceWorkspace: { serverId: 'home', refId: workspace.id },
                workspace: { serverId: 'home', machineId, workspaceId: workspace.id, rootPath: workspace.rootPath }, declaration } });
        operations.store.markRunning(operation.operationId);
        let observedAt = 1_000;
        const runtime = createLocalServicesDaemonRuntime({ machineId, accountId, startLoop: false,
            inventoryEnabled: () => true, now: () => observedAt, projectManagedServices: owner, runTargets: () => ({ targets: [], worktreePortDefinitions: [] }),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const cancellation = new AbortController();
        let detach: (() => void) | undefined;
        try {
            // Native IO alone is substituted; supervision, accepted-operation storage,
            // launcher publication and the mounted reader's parked watch remain real.
            const handle = await owner.superviseProject({ kind: 'workspace', workspace, declaration,
                cwd: workspace.rootPath, serviceId, specIdentity: serviceId, isCurrent: () => true,
                requester: { serverId: 'home', accountId, machineId, installationId: 'installation' },
                processSpec: { mode: { kind: 'native',
                    instance: { adapter: { pluginId: 'fixture.plugin', localId: 'worker' }, nativeResourceId: 'ready-worker' },
                    lifecycle: { inspect: async () => ({ phase: 'running', readiness: 'ready', endpoint: null }),
                        stop: async () => ({ status: 'stopped' }) } } },
                authorizeLaunch: async () => ({ command: process.execPath, args: [], env: {}, release: async () => undefined }),
            });
            detach = runtime.launcherRoutes.bindStartOperations?.(operations.store, accountId);
            await runtime.refreshInventoryNow();
            expect((await runtime.launcherRoutes.getSnapshot({ scope: 'machine' })).targets)
                .toEqual([expect.objectContaining({ serviceState: 'healthy', state: 'available' })]);
            const cursor = runtime.inventoryRegistry.getSnapshot().generatedAt;
            let launcherReads = 0;
            let publications = 0;
            const unsubscribe = runtime.inventoryRegistry.subscribe(() => { publications++; });
            const watch = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: cursor, signal: cancellation.signal })
                .then(async answer => {
                    if (answer.changed) {
                        launcherReads++;
                        await runtime.launcherRoutes.getSnapshot({ scope: 'machine' });
                    }
                    return answer;
                });
            try {
                for (let index = 0; index < 75; index++) {
                    observedAt += 10_000;
                    operations.store.updateProgress(operation.operationId, { kind: 'phase', phase: `receipt-${index}` });
                    const unrelated = operations.store.create({ operationId: `script-${index}`, actionId: 'projects.script.run',
                        scope: { accountId, machineId }, title: 'Script', inputIdentity: '{}', cancellation: 'unsupported' });
                    operations.store.markRunning(unrelated.operationId);
                    operations.store.succeed(unrelated.operationId, {});
                    await runtime.refreshInventoryNow();
                }
                operations.store.succeed(operation.operationId, {});
                await new Promise<void>(resolve => setImmediate(resolve));
                expect({ launcherReads, publications }).toEqual({ launcherReads: 0, publications: 0 });
                expect(runtime.inventoryRegistry.getSnapshot().generatedAt).toBe(cursor);
                await handle.stop();
                await runtime.refreshInventoryNow();
                expect((await watch).changed).toBe(true);
                expect(launcherReads).toBe(1);
                // Stop can publish distinct control/retirement facts. The exact
                // zero-publication contract above concerns unchanged idle work.
                expect(publications).toBeGreaterThan(0);
                expect(owner.listProjectServices()).toEqual([]);
                expect((await runtime.launcherRoutes.getSnapshot({ scope: 'machine', discovery: 'cached' })).targets)
                    .toEqual([]);
            } finally { unsubscribe(); cancellation.abort(); await watch; }
        } finally { detach?.(); cancellation.abort(); await runtime.stop(); await owner.dispose(); }
    });

    it('keeps scans fresh without waking inventory or launcher readers for unchanged facts', async () => {
        let observedAt = 1_000;
        let port = 5173;
        const scan = vi.fn(async () => ({
            listeners: [{ address: '127.0.0.1', port, protocol: 'tcp' as const }],
            processes: new Map(), workspaces: [], diagnostics: [],
        }));
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false,
            inventoryEnabled: () => true, scan, runTargets: () => ({ targets: [], worktreePortDefinitions: [] }), now: () => observedAt });
        const cancellation = new AbortController();
        try {
            const first = await runtime.refreshInventoryNow();
            let publications = 0;
            let launcherReads = 0;
            runtime.inventoryRegistry.subscribe(() => { publications++; });
            const watched = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: first.generatedAt, signal: cancellation.signal })
                .then(async result => {
                    if (result.changed) {
                        launcherReads++;
                        await runtime.launcherRoutes.getSnapshot({ scope: 'machine' });
                    }
                });
            for (let index = 1; index <= 75; index++) {
                observedAt += 10_000;
                await runtime.refreshInventoryNow();
            }
            await new Promise<void>(resolve => setImmediate(resolve));
            expect({ publications, launcherReads }).toEqual({ publications: 0, launcherReads: 0 });
            expect(runtime.inventoryRegistry.getSnapshot().generatedAt).toBe(first.generatedAt);
            expect(runtime.inventoryRegistry.getSnapshot().entries[0]?.lastSeenAt).toBe(observedAt);
            const scanCount = scan.mock.calls.length;
            await runtime.inventoryRoutes.getSnapshot();
            await runtime.launcherRoutes.getSnapshot({ scope: 'machine' });
            expect(scan).toHaveBeenCalledTimes(scanCount);
            port = 5174;
            observedAt += 10_000;
            await runtime.refreshInventoryNow();
            await watched;
            expect({ publications, launcherReads }).toEqual({ publications: 1, launcherReads: 1 });
        } finally { cancellation.abort(); await runtime.stop(); }
    });

    it('keeps native action freshness independent of a silent material generation', async () => {
        let observedAt = 1_000;
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false,
            inventoryEnabled: () => true, now: () => observedAt, runTargets: () => ({ targets: [], worktreePortDefinitions: [] }),
            scan: async () => ({ listeners: [{ address: '127.0.0.1', port: 5173, protocol: 'tcp', pid: 400 }],
                processes: new Map([[400, { pid: 400, ppid: 1, command: 'server', cwd: '/repo' }]]),
                workspaces: [], diagnostics: [] }) });
        try {
            const first = await runtime.refreshInventoryNow();
            const entry = first.entries[0];
            if (!entry?.provenance?.process) throw new Error('Expected listener identity');
            observedAt = 2_000;
            // A mismatched identity must be rejected by the real native probe, before signalling.
            const outcome = await runtime.terminateDetectedService({ now: observedAt,
                entry: { ...entry, provenance: { process: { ...entry.provenance.process, pid: 401 } } },
                request: { requestId: 'identity-check', action: 'terminate_detected', force: false,
                    target: { kind: 'inventory_entry', machineId: 'machine-a', inventoryEntryId: entry.id } } });
            expect(outcome).toEqual({ status: 'denied', reasonCode: 'identity_changed' });
            expect(runtime.inventoryRegistry.getSnapshot().generatedAt).toBe(first.generatedAt);
        } finally { await runtime.stop(); }
    });

    it('preserves native discovery cadence through an idle watch and reports disappearance on the next scan', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        let listenerPresent = true;
        const scan = vi.fn(async () => ({ listeners: listenerPresent
            ? [{ address: '127.0.0.1', port: 5173, protocol: 'tcp' as const }] : [],
            processes: new Map(), workspaces: [], diagnostics: [] }));
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', inventoryEnabled: () => true,
            scan, runTargets: () => ({ targets: [], worktreePortDefinitions: [] }) });
        const cancellation = new AbortController();
        try {
            const initial = await runtime.inventoryRoutes.getSnapshot();
            let replies = 0;
            const pending = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: initial.generatedAt, signal: cancellation.signal })
                .then(reply => { replies++; return reply; });
            await vi.advanceTimersByTimeAsync(25_000);
            expect(replies).toBe(0);
            expect(scan).toHaveBeenCalledTimes(3);
            listenerPresent = false;
            await vi.advanceTimersByTimeAsync(4_999);
            expect(scan).toHaveBeenCalledTimes(3);
            await vi.advanceTimersByTimeAsync(1);
            const changed = await pending;
            expect(scan).toHaveBeenCalledTimes(4);
            expect(changed.changed && changed.snapshot.entries[0]?.state).toBe('stale');
        } finally { cancellation.abort(); await runtime.stop(); vi.useRealTimers(); }
    });

    it('publishes declaration changes and endpoint-free managed start/stop without a listener change', async () => {
        let observedAt = 1_000;
        let scans = 0;
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            // Literal Project commands do not install plugin dependencies.
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
        });
        const runTargets: import('./launch/runTargets').LocalServiceLauncherRunTarget[] = [];
        const serviceActivity = createLiveWorkProducerGroup(() => [owner.activity]);
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false,
            inventoryEnabled: () => true, now: () => observedAt, projectManagedServices: { ...owner, activity: serviceActivity },
            runTargets: () => ({ targets: runTargets, worktreePortDefinitions: [] }),
            scan: async () => { scans++; return { listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }; } });
        const workspaceRef = { id: 'checkout', serverId: 'home', machineId: 'machine-a', rootPath: process.cwd(), createdAtMs: 1 };
        const workspace = { serverId: workspaceRef.serverId, machineId: workspaceRef.machineId, workspaceId: workspaceRef.id,
            rootPath: workspaceRef.rootPath };
        const declaration = { workspaceRefId: workspaceRef.id, selection: { kind: 'manifest', name: 'worker' } } as const;
        let publications = 0;
        runtime.inventoryRegistry.subscribe(() => { publications++; });
        const observe = async () => { observedAt += 10_000; await runtime.refreshInventoryNow(); };
        try {
            await observe();
            expect(publications).toBe(1);
            await observe();
            expect(publications).toBe(1);
            runTargets.push({ id: 'worker', cwd: workspace.rootPath, workspaceId: workspace.workspaceId,
                workspace, declaration, title: 'worker' });
            await runtime.launcherRoutes.getSnapshot({ scope: 'machine' });
            await observe();
            expect(publications).toBe(2);
            const handle = await owner.superviseProject({ kind: 'workspace', workspace: workspaceRef, declaration, cwd: workspaceRef.rootPath,
                serviceId: 'worker', specIdentity: 'worker', isCurrent: () => true,
                requester: { serverId: 'home', accountId: 'owner', machineId: 'machine-a', installationId: 'installation' },
                processSpec: { mode: { kind: 'managedSpawn', endpointNone: true } },
                authorizeLaunch: async () => ({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'],
                    env: {}, release: async () => undefined }) });
            await observe();
            expect(publications).toBe(3);
            expect((await runtime.launcherRoutes.getSnapshot({ scope: 'machine' })).targets).toEqual([
                expect.objectContaining({ serviceState: 'running', endpointKind: 'none' }),
            ]);
            await observe();
            expect(publications).toBe(3);
            const beforeStop = runtime.inventoryRegistry.getSnapshot();
            const scansBeforeStop = scans;
            const cancellation = new AbortController();
            const changed: unknown[] = [];
            const watch = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: beforeStop.generatedAt,
                signal: cancellation.signal }).then(result => { changed.push(result); });
            await new Promise<void>(resolve => setImmediate(resolve));
            await handle.stop();
            await new Promise<void>(resolve => setImmediate(resolve));
            cancellation.abort();
            await watch;
            expect(changed).toEqual([expect.objectContaining({ changed: true })]);
            expect((await runtime.launcherRoutes.getSnapshot({ scope: 'machine' })).targets).toEqual([
                expect.objectContaining({ id: 'worker', state: 'available', serviceState: 'stopped', actions: ['start'] }),
            ]);
            expect(scans).toBe(scansBeforeStop);
            const stoppedPublications = publications;
            await observe();
            expect(publications).toBe(stoppedPublications);
        } finally { await runtime.stop(); serviceActivity.dispose(); await owner.dispose(); }
    });

    it('pushes Machine summary counts for a managed worker without a listener or another scan', async () => {
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            dependencies() { throw new Error('These Project workers do not install plugin dependencies'); },
            resolveScope: scope => scope,
        });
        const activity = createLiveWorkProducerGroup(() => [owner.activity]);
        const scan = vi.fn(async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }));
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a', startLoop: false, inventoryEnabled: () => true,
            projectManagedServices: { ...owner, activity },
            runTargets: () => ({ targets: [], worktreePortDefinitions: [] }),
            scan,
        });
        const workspace = { id: 'checkout', serverId: 'home', machineId: 'machine-a', rootPath: process.cwd(), createdAtMs: 1 };
        const worker = (name: string) => ({
            kind: 'workspace' as const, workspace, cwd: workspace.rootPath, serviceId: name, specIdentity: name,
            declaration: { workspaceRefId: workspace.id, selection: { kind: 'manifest' as const, name } },
            isCurrent: () => true,
            requester: { serverId: 'home', accountId: 'owner', machineId: 'machine-a', installationId: 'installation' },
            authorizeLaunch: async () => ({
                command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'],
                env: {}, release: async () => undefined,
            }),
        });
        const counts: number[] = [];
        const unsubscribe = runtime.subscribeSummary(summary => {
            if (summary.state === 'ready') counts.push(summary.runningCount);
        });
        try {
            let nativePhase: 'unknown' | 'stopped' = 'unknown';
            const uncertain = await owner.superviseProject({
                ...worker('uncertain-worker'),
                processSpec: { mode: {
                    kind: 'native',
                    instance: { adapter: { pluginId: 'fixture.plugin', localId: 'worker' }, nativeResourceId: 'uncertain-worker' },
                    lifecycle: {
                        inspect: async () => ({ phase: nativePhase, readiness: 'not_reported', endpoint: null }),
                        stop: async () => { nativePhase = 'stopped'; return { status: 'stopped' }; },
                    },
                } },
            });
            await runtime.refreshInventoryNow();
            const cachedLauncher = () => runtime.launcherRoutes.getSnapshot({ scope: 'machine', discovery: 'cached' });
            expect((await cachedLauncher()).targets).toEqual([
                expect.objectContaining({ id: uncertain.serviceId, serviceState: 'unhealthy',
                    unavailableReason: 'managed_service_native_state_unknown' }),
            ]);
            expect(counts).toEqual([0]);

            const handle = await owner.superviseProject({
                ...worker('worker'),
                processSpec: { mode: { kind: 'managedSpawn', endpointNone: true } },
            });
            await vi.waitFor(() => expect(counts).toEqual([0, 1]));
            expect((await cachedLauncher()).targets).toContainEqual(expect.objectContaining({
                id: handle.serviceId, serviceState: 'running', endpointKind: 'none',
            }));
            expect(runtime.inventoryRegistry.getSnapshot().entries).toEqual([]);

            await handle.stop();
            await vi.waitFor(() => expect(counts).toEqual([0, 1, 0]));
            expect((await cachedLauncher()).targets.map(target => target.id)).toEqual([uncertain.serviceId]);
            expect(runtime.inventoryRegistry.getSnapshot().entries).toEqual([]);
            expect(scan).toHaveBeenCalledTimes(1);
        } finally {
            unsubscribe();
            await runtime.stop();
            activity.dispose();
            await owner.dispose();
        }
    });

    it.each(['managed_bindings', 'workspace'] as const)('pushes a retained Project Service Stop during discovery for a %s watch', async projection => {
        const root = await mkdtemp(join(tmpdir(), 'happier-service-stop-push-'));
        const workspace = { id: 'checkout', serverId: 'home', machineId: 'machine-a', rootPath: root, createdAtMs: 1 };
        const declaration = { workspaceRefId: workspace.id, selection: { kind: 'manifest', name: 'web' } } as const;
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            dependencies() { throw new Error('Literal Project commands do not install plugin dependencies'); },
            resolveScope: scope => scope, projectServiceStateDirectory: join(root, 'retained'),
        });
        const activity = createLiveWorkProducerGroup(() => [owner.activity]);
        const scan = vi.fn(async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }));
        let finishWorkspaceDiscovery!: () => void;
        const discovering = new Promise<void>(resolve => { finishWorkspaceDiscovery = resolve; });
        const runtime = createLocalServicesDaemonRuntime({ machineId: workspace.machineId, startLoop: false,
            inventoryEnabled: () => true, projectManagedServices: { ...owner, activity }, scan,
            async workspaceFacts() {
                await discovering;
                return { facts: [{ id: workspace.id, path: root }], acceptedWorkspaceRefs: [workspace], diagnostics: [] };
            } });
        const cancellation = new AbortController();
        let watch: Promise<unknown> | undefined;
        try {
            const handle = await owner.superviseProject({ kind: 'workspace', workspace, declaration, cwd: root,
                serviceId: 'web', specIdentity: 'web', isCurrent: () => true,
                requester: { serverId: workspace.serverId, accountId: 'owner', machineId: workspace.machineId, installationId: 'installation' },
                processSpec: { mode: { kind: 'managedSpawn', endpointNone: true } },
                authorizeLaunch: async () => ({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'],
                    env: {}, release: async () => undefined }) });
            // The previously hydrated Worktree remains open while Home facts
            // for new declaration observation are in flight.
            const scope = { scope: 'workspace' as const, workspaceRoot: root, discovery: 'cached' as const,
                ...(projection === 'managed_bindings' ? { projection } : {}) };
            const baseline = await runtime.launcherRoutes.getSnapshot(scope);
            expect(baseline.targets).toEqual([expect.objectContaining({ id: 'web', serviceState: 'running' })]);
            watch = runtime.inventoryRoutes.watchLauncherSnapshot({ targets: baseline.targets, signal: cancellation.signal,
                ...(projection === 'workspace' ? { launcherScopes: [{ workspaceRoot: root }] } : {}),
                readSnapshot: () => runtime.launcherRoutes.getSnapshot(scope) });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(await handle.stop()).toEqual({ status: 'stopped' });
            expect(handle.snapshot().state).toBe('stopped');
            await new Promise<void>(resolve => setImmediate(resolve));
            cancellation.abort();
            const replyWhileDiscovering = await Promise.race([watch, new Promise<void>(resolve => setImmediate(resolve))]);
            finishWorkspaceDiscovery();
            expect(replyWhileDiscovering).toMatchObject({ changed: true,
                snapshot: expect.objectContaining({ targets: [expect.objectContaining({ id: 'web', serviceState: 'stopped', actions: [] })] }),
            });
            expect(scan).not.toHaveBeenCalled();
        } finally {
            cancellation.abort();
            finishWorkspaceDiscovery();
            await watch?.catch(() => undefined);
            await runtime.stop();
            activity.dispose();
            await owner.dispose();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('pushes ended managed previews without Reload, native probes or scans while preserving unknown and scanned registrations', async () => {
        let phase: 'running' | 'unknown' | 'stopped' = 'running';
        let inspections = 0;
        let scans = 0;
        let scannedObservations = 0;
        const server = previewServerBoundary();
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            dependencies() { throw new Error('Project native services do not resolve plugin dependencies'); },
            resolveScope: scope => scope,
        });
        const serviceActivity = createLiveWorkProducerGroup(() => [owner.activity]);
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', accountId: 'account-a',
            previewServer: server.input, startLoop: false, inventoryEnabled: () => true,
            projectManagedServices: { ...owner, activity: serviceActivity }, runTargets: () => ({ targets: [], worktreePortDefinitions: [] }),
            scan: async () => { scans++; return { listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }; } });
        const workspace = { id: 'checkout', serverId: 'home', machineId: 'machine-a', rootPath: process.cwd(), createdAtMs: 1 };
        const declaration = { workspaceRefId: workspace.id, selection: { kind: 'manifest' as const, name: 'native-web' } };
        const endpoint = buildSnapshot().entries[0]!.endpoint!;
        const start = () => owner.superviseProject({ kind: 'workspace', workspace, declaration, cwd: workspace.rootPath,
            serviceId: 'native-web', specIdentity: 'native-web', isCurrent: () => true,
            requester: { serverId: 'home', accountId: 'account-a', machineId: 'machine-a', installationId: 'installation' },
            processSpec: { mode: { kind: 'native',
                instance: { adapter: { pluginId: 'fixture.plugin', localId: 'web' }, nativeResourceId: 'owned-web' },
                // The external native program supplies lifecycle evidence; the supervisor and watch stay real.
                lifecycle: {
                    inspect: async () => { inspections++; return { phase, readiness: 'not_reported',
                        endpoint: `http://${endpoint.host}:${endpoint.port}` }; },
                    stop: async () => { phase = 'stopped'; return { status: 'stopped' }; },
                } } },
            authorizeLaunch: async () => ({ command: process.execPath, args: ['-e', ''], env: {}, release: async () => undefined }),
        });
        const targetFor = (handle: Awaited<ReturnType<typeof start>>) => ({
            kind: 'managed_service' as const, machineId: workspace.machineId, workspaceId: workspace.id,
            managedServiceId: handle.instanceId, declaration, cwd: workspace.rootPath,
        });
        const snapshot = async () => LocalServicePreviewSnapshotV1Schema.parse(await runtime.previewRoutes.getSnapshot());
        const cancellation = new AbortController();
        try {
            await runtime.refreshInventoryNow();
            const handle = await start();
            const opened = await runtime.previewRoutes.openOrCreate({ machineId: workspace.machineId, serviceTarget: targetFor(handle) });
            if (!opened.ok) throw new Error(opened.reasonCode);
            const resource = opened.response.preview.resource;
            registerLocalServicePreview(runtime.previewRegistry, { ...resource, previewId: 'unrelated-scanned', serviceTarget: undefined },
                { isCurrent() { scannedObservations++; throw new Error('Scanned native observation must remain request-owned'); } });
            expect((await snapshot()).resources.map(row => row.previewId)).toContain(resource.previewId);
            const beforeFreshAccess = inspections;
            await runtime.previewRoutes.resolveApplication(localServicePreviewDirectBindingV1(resource));
            expect(inspections).toBe(beforeFreshAccess + 1);

            phase = 'unknown';
            await handle.inspectCurrentOccurrence();
            const unknownInspections = inspections;
            await new Promise<void>(resolve => setImmediate(resolve));
            expect((await snapshot()).resources.map(row => row.previewId)).toContain(resource.previewId);
            expect(runtime.previewRegistry.previewsById.get(resource.previewId)?.occurrence?.ended).not.toBe(true);
            expect(inspections).toBe(unknownInspections);
            phase = 'running';
            await handle.inspectCurrentOccurrence();
            const recoveredInspections = inspections;
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(inspections).toBe(recoveredInspections);

            const scansBeforeStop = scans;
            const changed: unknown[] = [];
            const watched = runtime.inventoryRoutes.watchSnapshot({
                sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt, signal: cancellation.signal,
            }).then(result => { changed.push(result); });
            await new Promise<void>(resolve => setImmediate(resolve));
            await handle.stop();
            await new Promise<void>(resolve => setImmediate(resolve));
            cancellation.abort();
            await watched;
            expect(changed).toEqual([expect.objectContaining({ changed: true })]);
            expect((await snapshot()).resources.map(row => row.previewId)).toEqual(['unrelated-scanned']);
            expect((await snapshot()).previews.map(row => row.previewId)).toEqual(['unrelated-scanned']);
            expect(scans).toBe(scansBeforeStop);
            expect(scannedObservations).toBe(0);
            const stoppedGeneration = runtime.inventoryRegistry.getSnapshot().generatedAt;
            await handle.stop();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(runtime.inventoryRegistry.getSnapshot().generatedAt).toBe(stoppedGeneration);

            phase = 'running';
            const restarted = await start();
            const reopened = await runtime.previewRoutes.openOrCreate({ machineId: workspace.machineId, serviceTarget: targetFor(restarted) });
            if (!reopened.ok) throw new Error(reopened.reasonCode);
            expect(reopened.response.preview.previewId).not.toBe(resource.previewId);
            expect((await snapshot()).resources.map(row => row.previewId)).toContain(reopened.response.preview.previewId);
            await expect(runtime.previewRoutes.resolveApplication(localServicePreviewDirectBindingV1(resource)))
                .rejects.toMatchObject({ reasonCode: 'preview_not_found' });
        } finally { cancellation.abort(); await runtime.stop(); serviceActivity.dispose(); await owner.dispose(); }
    });

    it.each(['running', 'unknown'] as const)('carries only failed native diagnostics to Services rows without republishing equal %s observations', async initialPhase => {
        let phase: 'running' | 'unknown' | 'stopped' = initialPhase;
        let observedAt = 1_000;
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            // Literal Project commands never reach plugin dependency installation.
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
        });
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false,
            inventoryEnabled: () => true, now: () => observedAt, projectManagedServices: owner, runTargets: () => ({ targets: [], worktreePortDefinitions: [] }),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        try {
            const handle = await owner.superviseProject({
                kind: 'workspace',
                workspace: { id: 'checkout', serverId: 'home', machineId: 'machine-a', rootPath: process.cwd(), createdAtMs: 1 },
                declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'native-worker' } },
                cwd: process.cwd(), serviceId: 'native-worker', specIdentity: 'native-worker', isCurrent: () => true,
                requester: { serverId: 'home', accountId: 'owner', machineId: 'machine-a', installationId: 'installation' },
                // Native lifecycle callbacks are the external-system boundary. Supervision, sanitization,
                // daemon projection, wire parsing and the Services data model remain real.
                processSpec: { mode: { kind: 'native',
                    instance: { adapter: { pluginId: 'fixture.plugin', localId: 'worker' }, nativeResourceId: 'exact-worker' },
                    lifecycle: {
                        inspect: async () => ({ phase, readiness: phase === 'running' ? 'ready' : 'not_ready', endpoint: null }),
                        logs: async () => ({ kind: 'page', page: { sourceRevision: 'native-worker',
                            text: 'Native worker failed with fixture-service-secret', nextCursor: null, truncated: false } }),
                        stop: async () => { phase = 'stopped'; return { status: 'stopped' }; },
                    } } },
                authorizeLaunch: async () => ({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'],
                    env: { FIXTURE_SERVICE_TOKEN: 'fixture-service-secret' }, release: async () => undefined }),
            });
            await runtime.refreshInventoryNow();
            const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(await runtime.launcherRoutes.getSnapshot({ scope: 'machine' }));
            const targets = selectLocalServiceLaunchTargets(applyLocalServiceLauncherSnapshot(createLocalServiceLauncherState(), snapshot));
            const [row] = buildLocalServiceRows({ inventoryRows: [], launchTargets: targets, sessionId: null, scope: 'machine' });
            expect(row?.target.id).toBe(handle.serviceId);
            if (initialPhase === 'unknown') {
                const retainedOutput = handle.snapshot().diagnostics.find(diagnostic => diagnostic.code === 'native_service_output');
                expect(retainedOutput).toMatchObject({ severity: 'info', message: expect.stringContaining('Native worker failed') });
                expect(row?.target).toHaveProperty('diagnostics', expect.arrayContaining([retainedOutput]));
                expect(JSON.stringify(snapshot)).not.toContain('fixture-service-secret');
                expect(JSON.stringify(snapshot)).not.toContain('FIXTURE_SERVICE_TOKEN');
            } else {
                expect(row?.target).not.toHaveProperty('diagnostics');
            }
            let publications = 0;
            runtime.inventoryRegistry.subscribe(() => { publications++; });
            for (let index = 0; index < 75; index++) {
                observedAt += 10_000;
                await runtime.refreshInventoryNow();
            }
            expect(publications).toBe(0);
            if (initialPhase === 'unknown') {
                phase = 'running';
                await handle.waitUntilHealthy();
                expect(handle.snapshot().diagnostics.some(diagnostic => diagnostic.code === 'native_service_output')).toBe(true);
                observedAt += 10_000;
                await runtime.refreshInventoryNow();
                expect(publications).toBe(1);
                const recovered = LocalServiceLauncherSnapshotV1Schema.parse(await runtime.launcherRoutes.getSnapshot({ scope: 'machine' }));
                expect(recovered.targets[0]).not.toHaveProperty('diagnostics');
            }
        } finally { await runtime.stop(); await owner.dispose(); }
    });

    it.each(['command', 'native-starter', 'native-resource', 'native-lifetime'] as const)('retains a failed %s start and its existing output through the real Services feed', async kind => {
        let observedAt = 1_000;
        let restored = false;
        let started = false;
        let resourceExited = false;
        let logStarted = false;
        let releaseOutput!: () => void;
        const outputReady = new Promise<void>(resolve => { releaseOutput = resolve; });
        let releaseLaunch!: () => void;
        const launchReleased = new Promise<void>(resolve => { releaseLaunch = resolve; });
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
        });
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false,
            inventoryEnabled: () => true, now: () => observedAt, projectManagedServices: owner, runTargets: () => ({ targets: [], worktreePortDefinitions: [] }),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
        const start = () => owner.superviseProject({
            kind: 'workspace',
            workspace: { id: 'checkout', serverId: 'home', machineId: 'machine-a', rootPath: process.cwd(), createdAtMs: 1 },
            declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: kind } },
            cwd: process.cwd(), serviceId: kind, specIdentity: restored ? `${kind}-restored` : kind, isCurrent: () => true,
            requester: { serverId: 'home', accountId: 'owner', machineId: 'machine-a', installationId: 'installation' },
            processSpec: { ...(kind === 'native-lifetime' ? { watchdog: { intervalMs: 250, missedIntervals: 1 } } : {}),
                mode: kind === 'command' ? { kind: 'managedSpawn', endpointNone: true } : {
                kind: 'native', builtinLifecycle: {
                    inspect: async () => {
                        const running = started && (restored || kind === 'native-lifetime' && !resourceExited);
                        return { phase: running ? 'running' : 'stopped', readiness: 'not_reported',
                            endpoint: running && kind === 'native-lifetime' ? 'http://127.0.0.1:43210' : null };
                    },
                    markStarted() { started = true; },
                    logs: async () => {
                        logStarted = true;
                        if (kind === 'native-lifetime') await outputReady;
                        return { kind: 'page', page: { sourceRevision: kind,
                            text: 'container failed with fixture-service-secret', nextCursor: null, truncated: false } };
                    },
                    stop: async () => { started = false; return { status: 'stopped' }; },
                },
            } },
            authorizeLaunch: async () => ({ command: process.execPath,
                args: ['-e', restored && kind === 'command' ? 'setInterval(() => {}, 1000)'
                    : `console.error('service failed with fixture-service-secret'); process.exit(${kind === 'native-resource' || kind === 'native-lifetime' || restored ? 0 : 3})`],
                env: { FIXTURE_TOKEN: 'fixture-service-secret' }, release: async () => { releaseLaunch(); } }),
        });
        const readRow = async (projection?: 'managed_bindings') => {
            const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(await runtime.launcherRoutes.getSnapshot({ scope: 'machine', projection }));
            const targets = selectLocalServiceLaunchTargets(applyLocalServiceLauncherSnapshot(createLocalServiceLauncherState(), snapshot));
            return buildLocalServiceRows({ inventoryRows: [], launchTargets: targets, sessionId: null, scope: 'machine' })[0];
        };
        try {
            // A rejected starter still leaves a reviewable failed attempt; a successful detached
            // starter does not make its already-dead native resource a successful Service.
            const launching = start();
            const joinedFailure = kind === 'native-starter'
                ? readRow('managed_bindings').catch((error: unknown) => ({ error })) : null;
            await launching.catch(() => undefined);
            if (joinedFailure) expect(await joinedFailure).toMatchObject({ status: 'failed' });
            // Endpoint-free admission returns before process exit. Join the actual launch
            // release so this checks the observed exit rather than scheduler speed.
            if (kind === 'command') await launchReleased;
            resourceExited = true;
            if (kind === 'native-lifetime') {
                await vi.waitFor(() => expect(logStarted).toBe(true));
                // Output IO may remain pending after resource death. Serving authority
                // must be withdrawn before awaiting it, without racing cleanup against it.
                expect(owner.listProjectServices()[0]?.snapshot().baseUrl).toBeNull();
                expect((await readRow())?.target).not.toHaveProperty('endpointUrl');
                releaseOutput();
            }
            await vi.waitFor(async () => {
                const row = await readRow();
                expect(row?.status).toBe('failed');
                expect(row?.target.diagnostics).toEqual(expect.arrayContaining([
                    expect.objectContaining({ message: expect.stringContaining('failed with [REDACTED]') }),
                ]));
                expect(JSON.stringify(row)).not.toContain('fixture-service-secret');
            }, { timeout: 10_000 });
            expect((await readRow('managed_bindings'))?.status).toBe('failed');
            await runtime.refreshInventoryNow();
            let publications = 0;
            runtime.inventoryRegistry.subscribe(() => { publications++; });
            for (let index = 0; index < 75; index++) { observedAt += 10_000; await runtime.refreshInventoryNow(); }
            expect(publications).toBe(0);
            restored = true;
            started = false;
            const recovered = await start();
            observedAt += 10_000;
            await runtime.refreshInventoryNow();
            expect((await readRow())?.status).toBe('running');
            expect((await readRow())?.target).not.toHaveProperty('diagnostics');
            // Retiring the failed occurrence and publishing its replacement are distinct changes.
            expect(publications).toBe(2);
            await recovered.stop();
            expect(owner.listProjectServices()).toEqual([]);
        } finally { releaseOutput(); await runtime.stop(); await owner.dispose(); }
    });

    it('reads exact managed bindings while listener hydration is pending, keeping ordinary launcher reads fresh', async () => {
        let releaseScan!: () => void;
        const scanned = new Promise<void>(resolve => { releaseScan = resolve; });
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            // No plugin dependency operation is reached by an empty Project binding observation.
            dependencies: Object.freeze({}) as never, resolveScope: scope => scope,
        });
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false,
            inventoryEnabled: () => true, projectManagedServices: owner, runTargets: () => ({ targets: [], worktreePortDefinitions: [] }),
            scan: async () => { await scanned; return { listeners: [{ address: '127.0.0.1', port: 5173, protocol: 'tcp' as const, pid: 400 }],
                processes: new Map([[400, { pid: 400, command: 'node vite' }]]), workspaces: [], diagnostics: [] }; } });
        const inventory = runtime.refreshInventoryNow();
        let bindings: unknown;
        let ordinary: unknown;
        const bindingRead = runtime.launcherRoutes.getSnapshot({ scope: 'workspace', workspaceRoot: '/source', projection: 'managed_bindings' })
            .then(value => { bindings = LocalServiceLauncherSnapshotV1Schema.parse(value); });
        const ordinaryRead = runtime.launcherRoutes.getSnapshot({ scope: 'machine' }).then(value => { ordinary = value; });
        try {
            await vi.waitFor(() => expect(bindings).toMatchObject({ machineId: 'machine-a', targets: [] }));
            expect(ordinary).toBeUndefined();
            releaseScan();
            await Promise.all([inventory, bindingRead, ordinaryRead]);
            expect(LocalServiceLauncherSnapshotV1Schema.parse(ordinary).targets).toEqual([
                expect.objectContaining({ source: 'inventory_entry', state: 'available' }),
            ]);
        } finally { releaseScan(); await Promise.all([inventory, bindingRead, ordinaryRead]); await runtime.stop(); await owner.dispose(); }
    });
    it.each(['machine', 'workspace'] as const)('keeps automatic package suggestions in Workspace scope only: %s', async scope => {
        const root = await mkdtemp(join(tmpdir(), 'FIX15-SVCSCOPE-'));
        // Multiple checkouts and nested packages expose the checkout × script expansion.
        const workspaces = Array.from({ length: 16 }, (_, index) => ({ id: `workspace-${index}`,
            serverId: 'home-a', machineId: 'machine-a', rootPath: join(root, `checkout-${index}`), createdAtMs: 1 }));
        let runtime: ReturnType<typeof createLocalServicesDaemonRuntime> | undefined;
        const cancellation = new AbortController();
        let observing: Promise<unknown> | undefined;
        const reads = vi.spyOn(filesystem, 'readdir');
        try {
            await Promise.all(workspaces.map(async workspace => {
                await mkdir(workspace.rootPath);
                await Promise.all(Array.from({ length: 4 }, async (_, index) => {
                    const directory = index === 0 ? workspace.rootPath : join(workspace.rootPath, `package-${index}`);
                    if (index > 0) await mkdir(directory);
                    await writeFile(join(directory, 'package.json'), JSON.stringify({ name: '@happier-dev/app',
                        scripts: { start: 'vite', dev: 'vite' } }));
                }));
            }));
            const workspace = workspaces[0]!;
            await mkdir(join(workspace.rootPath, '.happier'));
            await writeFile(join(workspace.rootPath, '.happier/project.json'), JSON.stringify({ version: 1,
                services: { http: { source: { kind: 'command', command: 'http-command' } } } }));
            // Observe real filesystem traversal. Workspace facts and the native scan are system boundaries.
            runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false,
                inventoryEnabled: () => true, workspaceFacts: () => ({
                    facts: workspaces.map(ref => ({ id: ref.id, path: ref.rootPath })),
                    acceptedWorkspaceRefs: workspaces, diagnostics: [],
                }), scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
            const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(await runtime.launcherRoutes.getSnapshot({
                scope, ...(scope === 'workspace' ? { workspaceRoot: workspace.rootPath } : {}),
            }));
            expect.soft(snapshot.targets.filter(target => target.source === 'package_script'))
                .toHaveLength(scope === 'machine' ? 0 : 8);
            expect(snapshot.targets.filter(target => target.source === 'managed_service'))
                .toEqual([expect.objectContaining({ title: 'http', workspaceId: workspace.id })]);
            if (scope === 'machine') {
                expect(reads.mock.calls.filter(([path]) => String(path).startsWith(root)
                    && !String(path).endsWith('.devcontainer'))).toHaveLength(0);
                const repeated = await runtime.launcherRoutes.getSnapshot({ scope: 'machine' });
                expect(repeated.targets).toEqual(snapshot.targets);
                expect(reads.mock.calls.filter(([path]) => String(path).startsWith(root)
                    && !String(path).endsWith('.devcontainer'))).toHaveLength(0);
                const suggestions = await runtime.launcherRoutes.getSnapshot({ workspaceRoot: workspace.rootPath });
                expect(suggestions.targets.filter(target => target.source === 'package_script')).toHaveLength(8);
            } else {
                expect(snapshot.targets.every(target => target.cwd?.startsWith(workspace.rootPath))).toBe(true);
                // A later cached Machine projection must not inherit this Workspace's package suggestions.
                const machine = await runtime.launcherRoutes.getSnapshot({ scope: 'machine', discovery: 'cached' });
                expect(machine.targets).toEqual([expect.objectContaining({ title: 'http', source: 'managed_service' })]);
                await runtime.launcherRoutes.getSnapshot({ scope: 'machine' });
                const retained = await runtime.launcherRoutes.getSnapshot({ scope: 'workspace', workspaceRoot: workspace.rootPath,
                    discovery: 'cached' });
                expect(retained.targets.filter(target => target.source === 'package_script')).toHaveLength(8);
                await runtime.refreshInventoryNow();
                const watchedRuntime = runtime;
                observing = watchedRuntime.inventoryRoutes.watchSnapshot({
                    observationOnly: true, signal: cancellation.signal,
                    launcherScopes: [{ workspaceRoot: workspace.rootPath }],
                });
                // The watch parks only after the mounted Workspace's demand attaches.
                await vi.waitFor(() => expect(watchedRuntime.inventoryRoutes.watcherCount()).toBe(1));
                expect((await watchedRuntime.launcherRoutes.getSnapshot({ scope: 'workspace', workspaceRoot: workspace.rootPath,
                    discovery: 'cached' })).targets.filter(target => target.source === 'package_script')).toHaveLength(8);
                let publications = 0;
                const unsubscribe = runtime.inventoryRegistry.subscribe(() => { publications++; });
                try {
                    await writeFile(join(workspace.rootPath, 'package.json'), JSON.stringify({ name: '@happier-dev/app',
                        scripts: { start: 'vite', dev: 'vite', serve: 'vite' } }));
                    await vi.waitFor(async () => expect((await watchedRuntime.launcherRoutes.getSnapshot({ scope: 'workspace', workspaceRoot: workspace.rootPath }))
                        .targets.filter(target => target.source === 'package_script')).toHaveLength(9));
                    await runtime.refreshInventoryNow();
                    expect(publications).toBe(1);
                    await runtime.refreshInventoryNow();
                    expect(publications).toBe(1);
                } finally { unsubscribe(); }
            }
        } finally {
            cancellation.abort();
            await observing;
            reads.mockRestore();
            await runtime?.stop();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('projects manifest and detected native services from actual accepted WorkspaceRefs without a Session', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-local-service-declarations-'));
        await mkdir(join(root, '.happier'));
        await writeFile(join(root, '.happier', 'project.json'), JSON.stringify({
            version: 1, services: { worker: { source: { kind: 'command', command: 'worker-command' } } },
        }));
        await writeFile(join(root, 'compose.yaml'), 'services:\n  web:\n    image: nginx\n');
        const workspace = { id: 'accepted-workspace', serverId: 'home-a', machineId: 'machine-a',
            rootPath: root, projectKey: 'project-a', createdAtMs: 1 };
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a', startLoop: false, inventoryEnabled: () => true,
            workspaceFacts: () => ({ facts: [{ id: workspace.id, path: root }],
                acceptedWorkspaceRefs: [workspace], diagnostics: [] }),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }),
        });
        try {
            const snapshot = await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            expect(snapshot.targets.map(target => ({
                cwd: target.cwd, workspaceId: target.workspaceId, declaration: target.declaration,
            }))).toEqual(expect.arrayContaining([
                { cwd: root, workspaceId: workspace.id, declaration: {
                    workspaceRefId: workspace.id, selection: { kind: 'manifest', name: 'worker' },
                } },
                { cwd: root, workspaceId: workspace.id, declaration: {
                    workspaceRefId: workspace.id, selection: { kind: 'native', source: {
                        kind: 'native', tool: 'compose', file: 'compose.yaml', target: 'web',
                    } },
                } },
            ]));
            expect(snapshot).not.toHaveProperty('sessionId');
            expect(snapshot.targets.every(target => target.actions.includes('start'))).toBe(true);
        } finally {
            await runtime.stop();
            await rm(root, { recursive: true, force: true });
        }
    });
    it('keeps healthy checkout declarations current when another checkout has an invalid manifest', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-local-service-invalid-checkout-'));
        const workspaces = ['broken', 'healthy'].map(id => ({
            id, serverId: 'home-a', machineId: 'machine-a', rootPath: join(root, id), projectKey: id, createdAtMs: 1,
        }));
        const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
            if (new URL(url).pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
            throw new Error(`Unexpected fixture GET ${url}`);
        });
        const post = vi.spyOn(axios, 'post').mockImplementation(async url => {
            const path = new URL(url).pathname;
            if (path === '/v1/account/project-rows/list') return { status: 200, data: { status: 'listed', rows: [], coverage: 'complete' } };
            if (path === '/v1/account/project-rows/read') return { status: 200, data: { status: 'absent' } };
            throw new Error(`Unexpected fixture POST ${url}`);
        });
        const writeHealthy = (service: string) => writeFile(join(root, 'healthy', '.happier', 'project.json'), JSON.stringify({
            version: 1, services: { [service]: { source: { kind: 'command', command: 'healthy-command' } } },
        }));
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a', startLoop: false, inventoryEnabled: () => true,
            projectDefinitionAccount: { account: { credentials: { token: 'invalid-checkout-fixture', encryption: null } },
                serverHttpBaseUrl: 'https://invalid-checkout.example.test' },
            workspaceFacts: () => ({ facts: workspaces.map(workspace => ({ id: workspace.id, path: workspace.rootPath })),
                acceptedWorkspaceRefs: workspaces, diagnostics: [] }),
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }),
        });
        const cancellation = new AbortController();
        let observing: Promise<unknown> | undefined;
        try {
            await Promise.all(workspaces.map(workspace => mkdir(join(workspace.rootPath, '.happier'), { recursive: true })));
            await writeFile(join(root, 'broken', '.happier', 'project.json'), '{');
            await writeFile(join(root, 'broken', 'compose.yaml'), 'services:\n  broken:\n    image: nginx\n');
            const read = async () => (await runtime.launcherRoutes.getSnapshot({ scope: 'machine' })).targets.map(target => target.declaration);
            const expected = (name: string) => [{ workspaceRefId: 'healthy', selection: { kind: 'manifest', name } }];
            await writeHealthy('first');
            expect.soft(await read()).toEqual(expected('first'));
            observing = runtime.inventoryRoutes.watchSnapshot({
                observationOnly: true, signal: cancellation.signal, launcherScopes: [{ scope: 'machine' }],
            });
            await vi.waitFor(() => expect(runtime.inventoryRoutes.watcherCount()).toBe(1));
            await writeHealthy('updated');
            await vi.waitFor(async () => expect(await read()).toEqual(expected('updated')));
        } finally {
            cancellation.abort();
            await observing;
            await runtime.stop();
            get.mockRestore();
            post.mockRestore();
            await rm(root, { recursive: true, force: true });
        }
    });

    it.each(['throw', 'diagnostic'] as const)('keeps declared Services and one scan failure on cold and hydrated %s reads', async failure => {
        const root = await mkdtemp(join(tmpdir(), 'SVC-SCAN-declarations-'));
        await mkdir(join(root, '.happier'));
        await writeFile(join(root, '.happier', 'project.json'), JSON.stringify({
            version: 1, services: { web: { source: { kind: 'command', command: 'web-command' } } },
        }));
        const workspace = { id: 'accepted-workspace', serverId: 'home-a', machineId: 'machine-a',
            rootPath: root, projectKey: 'project-a', createdAtMs: 1 };
        let fail = true;
        let observedAt = 1_000;
        let scans = 0;
        const diagnostic = { code: failure === 'throw' ? 'local_services_inventory_scan_failed' : 'linux_procfs_scan_failed',
            severity: 'error' as const };
        const runtime = createLocalServicesDaemonRuntime({
            machineId: workspace.machineId, startLoop: false, inventoryEnabled: () => true, now: () => observedAt,
            onError: () => undefined,
            workspaceFacts: () => ({ facts: [{ id: workspace.id, path: root }],
                acceptedWorkspaceRefs: [workspace], diagnostics: [] }),
            scan: async () => {
                scans++;
                if (fail && failure === 'throw') throw new Error('Listener scan unavailable');
                return { listeners: [], processes: new Map(), workspaces: [], diagnostics: fail ? [diagnostic] : [] };
            },
        });
        const read = async () => {
            const [launcher, inventory] = await Promise.all([
                runtime.launcherRoutes.getSnapshot({ workspaceRoot: root }), runtime.inventoryRoutes.getSnapshot(),
            ]);
            const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(launcher);
            expect(snapshot.targets).toEqual([expect.objectContaining({
                declaration: { workspaceRefId: workspace.id, selection: { kind: 'manifest', name: 'web' } },
                state: 'available', serviceState: 'stopped', actions: ['start'],
            })]);
            const state = applyLocalServiceLauncherSnapshot(createLocalServiceLauncherState(), snapshot);
            const rows = buildLocalServiceRows({ inventoryRows: [], launchTargets: selectLocalServiceLaunchTargets(state),
                rowIdsByTargetId: state.rowIdsByTargetId, sessionId: null, scope: 'workspace' });
            expect(rows).toEqual([expect.objectContaining({ status: 'stopped', primaryAction: { kind: 'start', target: snapshot.targets[0] } })]);
            return inventory;
        };
        try {
            const cold = await read();
            expect(cold).toMatchObject({ refreshState: 'error', diagnostics: [diagnostic] });
            expect(scans).toBe(1); // Launcher and inventory share the owner's single failed scan, with no retry.
            fail = false;
            observedAt += 10_000;
            await runtime.inventoryRoutes.refreshSnapshot();
            expect(await read()).toMatchObject({ refreshState: 'idle', diagnostics: [] });
            expect(scans).toBe(2);
            fail = true;
            observedAt += 10_000;
            expect(await runtime.inventoryRoutes.refreshSnapshot()).toMatchObject({ refreshState: 'error', diagnostics: [diagnostic] });
            expect(await read()).toMatchObject({ refreshState: 'error', diagnostics: [diagnostic] });
            expect(scans).toBe(3);
        } finally { await runtime.stop(); await rm(root, { recursive: true, force: true }); }
    });

    it('discovers a sessionless workspace through the same workspace facts used by inventory', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-local-service-workspace-'));
        await writeFile(join(root, 'package.json'), JSON.stringify({
            name: 'sessionless-project', scripts: { dev: 'vite' },
        }));
        // Scan and workspace facts are OS/storage boundaries. Discovery and feed projection stay real.
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a', startLoop: false, inventoryEnabled: () => true,
            workspaceFacts: () => [{ id: 'accepted-workspace', path: root }],
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }),
        });
        try {
            const snapshot = await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
            expect(snapshot.targets).toEqual([expect.objectContaining({
                id: expect.stringMatching(/^package:sessionless-project:dev:[a-f0-9]{12}$/), source: 'package_script', cwd: root,
            })]);
            expect(snapshot).not.toHaveProperty('sessionId');
        } finally {
            await runtime.stop();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('never projects an unavailable scan or a disabled feature as a ready zero', async () => {
        const failed = createLocalServicesDaemonRuntime({
            machineId: 'machine-a', startLoop: false, inventoryEnabled: () => true,
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [{ code: 'windows_netstat_scan_failed', severity: 'error' as const }] }),
        });
        expect(failed.subscribeSummary).toBeTypeOf('function');
        const errors: unknown[] = [];
        const unsubscribeFailed = failed.subscribeSummary((summary) => errors.push(summary));
        await failed.refreshInventoryNow();
        expect(errors.at(-1)).toEqual({ v: 1, state: 'error' });
        unsubscribeFailed();
        await failed.stop();
        const disabled = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false, inventoryEnabled: () => false });
        const summaries: unknown[] = [];
        const unsubscribeDisabled = disabled.subscribeSummary((summary) => summaries.push(summary));
        await disabled.refreshInventoryNow();
        expect(summaries.at(-1)).toEqual({ v: 1, state: 'disabled' });
        unsubscribeDisabled();
        await disabled.stop();
    });
    it('invalidates a ready summary when the scanner throws and recovers on the next scan', async () => {
        let failScan = false;
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a', startLoop: false, inventoryEnabled: () => true,
            scan: async () => {
                if (failScan) throw new Error('OS scan unavailable');
                return { listeners: [], processes: new Map(), workspaces: [], diagnostics: [] };
            },
        });
        const summaries: unknown[] = [];
        const unsubscribe = runtime.subscribeSummary((summary) => summaries.push(summary));
        await runtime.refreshInventoryNow();
        failScan = true;
        await expect(runtime.refreshInventoryNow()).resolves.toMatchObject({
            refreshState: 'error', diagnostics: [{ code: 'local_services_inventory_scan_failed', severity: 'error' }],
        });
        expect(summaries.at(-1)).toEqual({ v: 1, state: 'error' });
        failScan = false;
        await runtime.refreshInventoryNow();
        expect(summaries.at(-1)).toEqual({ v: 1, state: 'ready', runningCount: 0 });
        unsubscribe();
        await runtime.stop();
    });
    it('pushes one stable machine summary from the inventory and distinguishes scan failure from zero', async () => {
        const scan = vi.fn(async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }));
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', inventoryEnabled: () => true, scan, startLoop: false });
        const summaries: unknown[] = [];
        expect(runtime.subscribeSummary).toBeTypeOf('function');
        const unsubscribe = runtime.subscribeSummary((summary) => summaries.push(summary));
        await runtime.refreshInventoryNow();
        expect(summaries).toEqual([{ v: 1, state: 'unknown' }, { v: 1, state: 'ready', runningCount: 0 }]);
        const snapshot = buildSnapshot();
        runtime.inventoryRegistry.replaceSnapshot({ ...snapshot, entries: [
            ...snapshot.entries,
            { ...snapshot.entries[0]!, id: 'wildcard', address: { kind: 'wildcard', host: '::', family: 'ipv6' } },
            { ...snapshot.entries[0]!, id: 'internal', port: 3000, classification: { kind: 'happier', signals: [] } },
        ] });
        expect(summaries.at(-1)).toEqual({ v: 1, state: 'ready', runningCount: 1 });
        const last = summaries.at(-1);
        for (let index = 0; index < 17; index++) {
            runtime.inventoryRegistry.replaceSnapshot({ ...runtime.inventoryRegistry.getSnapshot(), generatedAt: 2_000 + index });
        }
        expect(summaries.at(-1)).toBe(last);
        expect(summaries).toHaveLength(3);
        runtime.inventoryRegistry.replaceSnapshot({ ...runtime.inventoryRegistry.getSnapshot(), refreshState: 'error' });
        expect(summaries.at(-1)).toEqual({ v: 1, state: 'error' });
        await runtime.refreshInventoryNow();
        expect(summaries.at(-1)).toEqual({ v: 1, state: 'ready', runningCount: 0 });
        unsubscribe();
        await runtime.stop();
    });

    it('does not scan for a passive Machine summary publisher without an inventory reader', async () => {
        vi.useFakeTimers();
        try {
            let listenerPresent = false;
            const scan = vi.fn(async () => ({ listeners: listenerPresent
                ? [{ address: '127.0.0.1', port: 5173, protocol: 'tcp' as const }] : [],
                processes: new Map(), workspaces: [], diagnostics: [] }));
            const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', inventoryEnabled: () => true, scan, refreshIntervalMs: 1_000 });
            expect(vi.getTimerCount()).toBe(0);
            await vi.advanceTimersByTimeAsync(3_000);
            expect(scan).not.toHaveBeenCalled();
            expect(runtime.subscribeSummary).toBeTypeOf('function');
            const unsubscribe = runtime.subscribeSummary(() => {});
            await vi.advanceTimersByTimeAsync(3_000);
            expect(scan).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
            // An actual read still acquires fresh facts through the same owner.
            await runtime.inventoryRoutes.getSnapshot();
            expect(scan).toHaveBeenCalledTimes(1);
            expect(runtime.getSummary()).toEqual({ v: 1, state: 'ready', runningCount: 0 });
            const watched = runtime.inventoryRoutes.watchSnapshot({
                sinceGeneratedAt: runtime.inventoryRegistry.getSnapshot().generatedAt,
            });
            await vi.advanceTimersByTimeAsync(1_000);
            expect(runtime.inventoryRoutes.watcherCount()).toBe(1);
            listenerPresent = true;
            await vi.advanceTimersByTimeAsync(1_000);
            expect((await watched).changed).toBe(true);
            expect(scan.mock.calls.length).toBeGreaterThan(1);
            expect(runtime.inventoryRoutes.watcherCount()).toBe(0);
            unsubscribe();
            const count = scan.mock.calls.length;
            expect(vi.getTimerCount()).toBe(0);
            await vi.advanceTimersByTimeAsync(3_000);
            expect(scan.mock.calls.length).toBe(count);
            const unsubscribeAgain = runtime.subscribeSummary(() => {});
            await vi.advanceTimersByTimeAsync(1_000);
            expect(scan.mock.calls.length).toBe(count);
            unsubscribeAgain();
            expect(vi.getTimerCount()).toBe(0);
            await runtime.stop();
        } finally { vi.useRealTimers(); }
    });

    it('does no native or presentation work for summary observers until an inventory reader arrives', async () => {
        vi.useFakeTimers();
        const readProcessFacts = vi.fn(async () => new Map([
            [400, { pid: 400, ppid: 1, command: 'node vite', cwd: '/repo/app' }],
        ]));
        const probe = vi.fn(async () => true);
        const title = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => new Response('<title>Local app</title>', {
            headers: { 'content-type': 'text/html' },
        }));
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a', inventoryEnabled: () => true, refreshIntervalMs: 1_000,
            scan: async () => ({ listeners: [{ address: '127.0.0.1', port: 5173, protocol: 'tcp', pid: 400 }],
                processes: new Map(), readProcessFacts, workspaces: [], diagnostics: [] }),
            endpointEnricher: createLocalServiceEndpointEnricher({ now: Date.now,
                probe }),
            pageTitleEnricher: createLocalPageTitleEnricher({ maxBodyBytes: 1_024,
                timeoutMs: 650, concurrency: 1, successTtlMs: 30_000, failureTtlMs: 10_000, fetch: title }),
        });
        const unsubscribe = runtime.subscribeSummary(() => {});
        try {
            await vi.advanceTimersByTimeAsync(2_000);
            expect(runtime.getSummary()).toEqual({ v: 1, state: 'unknown' });
            expect(readProcessFacts).not.toHaveBeenCalled();
            expect(runtime.inventoryRegistry.getSnapshot().generatedAt).toBe(0);
            expect(probe).not.toHaveBeenCalled();
            expect(title).not.toHaveBeenCalled();
            const watched = await runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: 0 });
            expect(watched.changed).toBe(true);
            expect(runtime.getSummary()).toEqual({ v: 1, state: 'ready', runningCount: 1 });
            if (!watched.changed) throw new Error('Expected the newly scanned inventory');
            expect(watched.snapshot.entries[0]?.endpoint?.probeState).toBe('ready');
            expect(watched.snapshot.entries[0]?.presentation?.pageTitle).toBe('Local app');
            expect(watched.snapshot.entries[0]?.provenance?.process?.cwd).toBe('/repo/app');
            const snapshot = await runtime.inventoryRoutes.getSnapshot();
            expect(snapshot.entries[0]?.endpoint?.probeState).toBe('ready');
            expect(snapshot.entries[0]?.presentation?.pageTitle).toBe('Local app');
            expect(probe).toHaveBeenCalled();
            expect(title).toHaveBeenCalled();
            expect(readProcessFacts).toHaveBeenCalled();
        } finally { unsubscribe(); await runtime.stop(); vi.useRealTimers(); }
    });

    it('does not treat registered preview access as evidence of a running listener', async () => {
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a', inventoryEnabled: () => true, startLoop: false,
            scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }),
        });
        const summaries: unknown[] = [];
        expect(runtime.subscribeSummary).toBeTypeOf('function');
        const unsubscribe = runtime.subscribeSummary((summary) => summaries.push(summary));
        await runtime.refreshInventoryNow();
        const registered = registerLocalServicePreview(runtime.previewRegistry, {
            previewId: 'preview-a', sessionId: 'session-a', machineId: 'machine-a',
            owner: { kind: 'session', id: 'session-a' }, target: { scheme: 'http', host: '127.0.0.1', port: 5173 },
            initialPath: { pathname: '/', search: '' }, display: { title: 'App', addressLabel: 'localhost:5173' }, originMode: 'host',
        });
        expect(registered.ok).toBe(true);
        expect(summaries.at(-1)).toEqual({ v: 1, state: 'ready', runningCount: 0 });
        runtime.inventoryRegistry.replaceSnapshot(buildSnapshot());
        expect(summaries).toHaveLength(3);
        expect(summaries.at(-1)).toEqual({ v: 1, state: 'ready', runningCount: 1 });
        runtime.inventoryRegistry.replaceSnapshot(buildSnapshot({ entries: [] }));
        expect(summaries).toHaveLength(4);
        unregisterLocalServicePreview(runtime.previewRegistry, 'preview-a');
        expect(summaries.at(-1)).toEqual({ v: 1, state: 'ready', runningCount: 0 });
        unsubscribe();
        await runtime.stop();
    });

    it('keeps the last known services when the inventory gate never resolved, without claiming to have looked', async () => {
        const scan = vi.fn(async () => ({
            listeners: [],
            processes: new Map(),
            workspaces: [],
            diagnostics: [],
        }));
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a',
            // `localServices.inventory` is server-represented, so with no snapshot the decision is
            // fail-closed and undecided (probe_failed): the daemon did not scan and therefore knows
            // nothing new. It keeps what it last saw and reports the refresh as unsuccessful — it
            // does not age those rows as if a scan had looked for them and missed them.
            resolveServerFeaturesSnapshot: () => undefined,
            scan,
            now: () => 2_000,
            startLoop: false,
        });
        runtime.inventoryRegistry.replaceSnapshot(buildSnapshot());

        const snapshot = await runtime.refreshInventoryNow();

        expect(scan).not.toHaveBeenCalled();
        expect(snapshot.entries).toHaveLength(1);
        expect(snapshot.entries[0]?.state).toBe('listening');
        expect(snapshot.refreshState).toBe('error');
        expect(snapshot.diagnostics).toEqual([
            { code: 'local_services_inventory_probe_failed', severity: 'info' },
        ]);
    });

    it('does not publish an empty inventory when the gate decision itself never resolved', async () => {
        // The fresh-daemon shape of the same false negative the scan boundary used to produce. The
        // server-features probe is a 1.5 s fetch on an event loop this daemon can stall for tens of
        // seconds; when it does not resolve, the daemon never scans and knows nothing about this
        // machine's services. Reporting that as a settled `idle` inventory with zero entries is what
        // renders a terminal "No local services detected" over running services.
        const scan = vi.fn(async () => ({
            listeners: [],
            processes: new Map(),
            workspaces: [],
            diagnostics: [],
        }));
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a',
            resolveServerFeaturesSnapshot: () => ({ status: 'error', reason: 'timeout' }),
            scan,
            now: () => 2_000,
            startLoop: false,
        });

        const snapshot = await runtime.refreshInventoryNow();

        expect(scan).not.toHaveBeenCalled();
        expect(snapshot.entries).toEqual([]);
        expect(snapshot.refreshState).toBe('error');
        expect(snapshot.diagnostics).toEqual([
            { code: 'local_services_inventory_probe_failed', severity: 'info' },
        ]);
    });

    it.each(['throw', 'diagnostic'] as const)('restores a forgotten listener after a %s scan failure, but not after disappearance', async failure => {
        let scanState: 'listening' | 'failed' | 'empty' = 'listening';
        const diagnostic = failure === 'throw'
            ? { code: 'local_services_inventory_scan_failed', severity: 'error' as const }
            : { code: 'darwin_lsof_scan_failed', severity: 'warning' as const };
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a',
            inventoryEnabled: () => true,
            scan: async () => {
                if (scanState === 'failed' && failure === 'throw') throw new Error('Scan unavailable');
                return {
                    listeners: scanState === 'listening' ? [{ address: '127.0.0.1', port: 5173, protocol: 'tcp' }] : [],
                    processes: new Map(),
                    workspaces: [],
                    diagnostics: scanState === 'failed' ? [diagnostic] : [],
                };
            },
            now: () => 2_000,
            startLoop: false,
        });
        try {
            const initial = await runtime.inventoryRoutes.refreshSnapshot();
            expect(initial.entries).toHaveLength(1);
            const id = initial.entries[0]!.id;
            const forgotten = runtime.inventoryRegistry.forgetEntry({ inventoryId: id, updatedAt: 2_000 });
            if (!forgotten.ok) throw new Error(forgotten.reason);
            scanState = 'failed';
            expect(await runtime.inventoryRoutes.refreshSnapshot()).toMatchObject({
                entries: [], refreshState: 'error', diagnostics: [diagnostic],
            });
            expect(runtime.inventoryRegistry.undoForget(forgotten.undoKey).ok).toBe(true);
            expect(runtime.inventoryRegistry.getSnapshot().entries).toEqual([
                expect.objectContaining({ id, state: 'listening' }),
            ]);

            const forgottenAgain = runtime.inventoryRegistry.forgetEntry({ inventoryId: id, updatedAt: 2_000 });
            if (!forgottenAgain.ok) throw new Error(forgottenAgain.reason);
            scanState = 'empty';
            expect(await runtime.inventoryRoutes.refreshSnapshot()).toMatchObject({
                entries: [], refreshState: 'idle', diagnostics: [],
            });
            expect(runtime.inventoryRegistry.undoForget(forgottenAgain.undoKey).ok).toBe(true);
            expect(runtime.inventoryRegistry.getSnapshot().entries).toEqual([]);
        } finally { await runtime.stop(); }
    });

    it('keeps launcher targets openable after a non-authoritative inventory scan failure', async () => {
        const server = previewServerBoundary();
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a',
            accountId: 'account-a', previewServer: server.input,
            inventoryEnabled: () => true,
            scan: async () => ({
                listeners: [],
                processes: new Map(),
                workspaces: [],
                diagnostics: [{
                    code: 'linux_procfs_scan_failed',
                    severity: 'warning' as const,
                    message: 'procfs unavailable',
                }],
            }),
            now: () => 2_000,
            startLoop: false,
        });
        runtime.inventoryRegistry.replaceSnapshot(buildSnapshot());
        const opened = await runtime.previewRoutes.openOrCreate({
            machineId: 'machine-a', inventoryEntryId: 'entry-1',
        });
        expect(opened.ok).toBe(true);
        if (!opened.ok) throw new Error(opened.reasonCode);

        await runtime.refreshInventoryNow();
        const launcherSnapshot = await runtime.launcherRoutes.getSnapshot();
        const target = launcherSnapshot.targets.find((candidate) => candidate.id === 'inventory:entry-1');

        expect(target).toMatchObject({
            state: 'available',
            browserTarget: { kind: 'localServicePreview' },
        });
        expect(target?.browserTarget).toEqual(opened.response.preview.resource.browserTarget);
        const reopened = await runtime.previewRoutes.openOrCreate({
            machineId: 'machine-a', inventoryEntryId: 'entry-1',
        });
        expect(reopened.ok).toBe(true);
        if (!reopened.ok) throw new Error(reopened.reasonCode);
        expect(reopened.response.status).toBe('existing');
        expect(reopened.response.preview.resource.previewId).toBe(opened.response.preview.resource.previewId);
        expect(reopened.response.preview.accessUrl).toBeTruthy();
        await runtime.stop();
    });

    it('runs the inventory scan when the server reports localServices inventory enabled', async () => {
        const scan = vi.fn(async () => ({
            listeners: [{ address: '127.0.0.1', port: 5173, protocol: 'tcp' as const, pid: 400 }],
            processes: new Map([
                [400, { pid: 400, ppid: 1, command: 'node server.js', cwd: '/repo/app' }],
            ]),
            workspaces: [],
            diagnostics: [],
        }));
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a',
            // Server-represented gate (default-allow): the daemon scans when the server allows it.
            resolveServerFeaturesSnapshot: () => ({
                status: 'ready',
                features: FeaturesResponseSchema.parse({
                    features: { localServices: { enabled: true, inventory: { enabled: true } } },
                    capabilities: {},
                }),
            }),
            scan,
            now: () => 2_000,
            startLoop: false,
        });

        const snapshot = await runtime.refreshInventoryNow();

        expect(scan).toHaveBeenCalledOnce();
        expect(snapshot.entries).toHaveLength(1);
        expect(snapshot.entries[0]?.state).toBe('listening');
    });

    it('does not scan when the server explicitly disables localServices inventory', async () => {
        const scan = vi.fn(async () => ({
            listeners: [],
            processes: new Map(),
            workspaces: [],
            diagnostics: [],
        }));
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a',
            // A server that sets the bit false disables inventory scanning for its users.
            resolveServerFeaturesSnapshot: () => ({
                status: 'ready',
                features: FeaturesResponseSchema.parse({
                    features: { localServices: { enabled: false, inventory: { enabled: false } } },
                    capabilities: {},
                }),
            }),
            scan,
            now: () => 2_000,
            startLoop: false,
        });
        runtime.inventoryRegistry.replaceSnapshot(buildSnapshot());

        const snapshot = await runtime.refreshInventoryNow();

        expect(scan).not.toHaveBeenCalled();
        expect(snapshot.entries).toHaveLength(1);
        expect(snapshot.entries[0]?.state).toBe('stale');
        expect(snapshot.diagnostics).toEqual([
            { code: 'local_services_inventory_feature_disabled', severity: 'info' },
        ]);
    });

    it('refreshes inventory through the scanner and normalizes listener process lineage', async () => {
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a',
            inventoryEnabled: () => true,
            scan: async () => ({
                listeners: [{ address: '127.0.0.1', port: 5173, protocol: 'tcp', pid: 400 }],
                processes: new Map([
                    [400, { pid: 400, ppid: 300, command: 'node ./node_modules/vite/bin/vite.js', cwd: '/repo/app' }],
                    [300, { pid: 300, ppid: 1, command: 'npm run dev', cwd: '/repo/app' }],
                ]),
                workspaces: [{ id: 'workspace-a', path: '/repo' }],
                diagnostics: [],
            }),
            now: () => 2_000,
            startLoop: false,
        });

        const snapshot = await runtime.refreshInventoryNow();

        expect(snapshot.entries).toHaveLength(1);
        expect(snapshot.entries[0]).toMatchObject({
            id: 'machine-a:tcp:loopback:127.0.0.1:5173:pid-400:start-unknown',
            port: 5173,
            state: 'listening',
            source: 'detected',
        });
        expect(snapshot.entries[0]?.provenance?.process).toMatchObject({ pid: 400, ppid: 300 });
    });

    it('single-flights concurrent refreshInventoryNow callers onto one coalesced scan', async () => {
        let resolveScan: () => void = () => {};
        const scanGate = new Promise<void>((resolve) => {
            resolveScan = resolve;
        });
        const scan = vi.fn(async () => {
            await scanGate;
            return {
                listeners: [{ address: '127.0.0.1', port: 5173, protocol: 'tcp' as const, pid: 400 }],
                processes: new Map([
                    [400, { pid: 400, ppid: 1, command: 'node server.js', cwd: '/repo/app' }],
                ]),
                workspaces: [],
                diagnostics: [],
            };
        });
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a',
            inventoryEnabled: () => true,
            scan,
            now: () => 2_000,
            startLoop: false,
        });

        // Three concurrent refresh requests (e.g. the loop tick + an RPC manual refresh +
        // a bare caller) must share a single in-flight scan rather than stacking machine-wide
        // scans on top of each other.
        const first = runtime.refreshInventoryNow();
        const second = runtime.refreshInventoryNow();
        const third = runtime.refreshInventoryNow();
        resolveScan();
        const [a, b, c] = await Promise.all([first, second, third]);

        expect(scan).toHaveBeenCalledTimes(1);
        expect(a).toBe(b);
        expect(b).toBe(c);
        expect(a.entries).toHaveLength(1);

        // A later refresh, once the first has settled, starts a fresh scan (the guard
        // coalesces overlapping callers, it does not cache forever).
        await runtime.refreshInventoryNow();
        expect(scan).toHaveBeenCalledTimes(2);
    });

    it('shares pending native facts before HTTP presentation but never reuses them for a later Guard read', async () => {
        let releaseWorkspace!: () => void;
        let enterHttp!: () => void;
        let releaseHttp!: () => void;
        const workspaceRead = new Promise<void>(resolve => { releaseWorkspace = resolve; });
        const httpEntered = new Promise<void>(resolve => { enterHttp = resolve; });
        const httpRead = new Promise<void>(resolve => { releaseHttp = resolve; });
        let visitors = 0;
        let scans = 0;
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false,
            inventoryEnabled: () => true, workspaceFacts: async () => { await workspaceRead; return []; },
            scan: async () => { scans += 1; return {
                listeners: [{ address: '127.0.0.1', port: 5173, protocol: 'tcp', pid: 400, establishedConnections: visitors }],
                processes: new Map([[400, { pid: 400, command: 'node server.js' }]]), workspaces: [], diagnostics: [],
            }; },
            endpointEnricher: createLocalServiceEndpointEnricher({ now: () => 2_000, probe: async ({ scheme }) => scheme === 'http' }),
            pageTitleEnricher: createLocalPageTitleEnricher({ timeoutMs: 10_000, maxBodyBytes: 1_024, concurrency: 1,
                successTtlMs: 30_000, failureTtlMs: 5_000, fetch: async () => {
                    enterHttp(); await httpRead;
                    return new Response('<title>Service</title>', { headers: { 'content-type': 'text/html' } });
                } }),
        });
        let fullSettled = false;
        let nativeSnapshot: NormalizedLocalServiceInventorySnapshot | undefined;
        const full = runtime.refreshInventoryNow().then(snapshot => { fullSettled = true; return snapshot; });
        try {
            const native = runtime.refreshInventoryNow({ stage: 'native' }).then(snapshot => { nativeSnapshot = snapshot; return snapshot; });
            visitors = 1;
            releaseWorkspace();
            await httpEntered;
            expect(nativeSnapshot?.entries[0]?.establishedConnections).toBe(1);
            expect(fullSettled).toBe(false);
            expect(runtime.inventoryRegistry.getSnapshot().entries).toHaveLength(0);
            expect(scans).toBe(1);
            visitors = 2;
            const later = runtime.refreshInventoryNow({ stage: 'native' });
            releaseHttp();
            expect((await full).entries[0]).toMatchObject({ establishedConnections: 1, presentation: { pageTitle: 'Service' } });
            expect((await native).entries[0]?.establishedConnections).toBe(1);
            expect((await later).entries[0]?.establishedConnections).toBe(2);
            expect(scans).toBe(2);
        } finally {
            releaseWorkspace(); releaseHttp();
            await full;
            await runtime.stop();
        }
    });

    it('rejects a failed native refresh and admits a later fresh owner read', async () => {
        let fail = true;
        const errors: unknown[] = [];
        const unavailable = new Error('Native socket scan unavailable');
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false,
            inventoryEnabled: () => true, onError: error => { errors.push(error); },
            scan: async () => {
                if (fail) throw unavailable;
                return { listeners: [{ address: '127.0.0.1', port: 5173, protocol: 'tcp', establishedConnections: 1 }],
                    processes: new Map(), workspaces: [], diagnostics: [] };
            },
        });
        try {
            const full = runtime.refreshInventoryNow();
            void full.catch(() => undefined);
            const native = runtime.refreshInventoryNow({ stage: 'native' });
            await expect(native).rejects.toBe(unavailable);
            await expect(full).resolves.toMatchObject({
                refreshState: 'error', diagnostics: [{ code: 'local_services_inventory_scan_failed', severity: 'error' }],
            });
            fail = false;
            expect((await runtime.refreshInventoryNow({ stage: 'native' })).entries[0]?.establishedConnections).toBe(1);
            expect(errors).toContain(unavailable);
        } finally { await runtime.stop(); }
    });

    it('admits a fresh native successor after explicitly requested presentation aborts', async () => {
        const cancellation = new AbortController();
        const errors: unknown[] = [];
        let enterProbe!: () => void;
        let releaseProbe!: () => void;
        const probeEntered = new Promise<void>(resolve => { enterProbe = resolve; });
        const probeRead = new Promise<void>(resolve => { releaseProbe = resolve; });
        let visitors = 0;
        const runtime = createLocalServicesDaemonRuntime({ machineId: 'machine-a', startLoop: false,
            inventoryEnabled: () => true, onError: error => { errors.push(error); },
            scan: async () => ({ listeners: [{ address: '127.0.0.1', port: 5173, protocol: 'tcp', establishedConnections: visitors }],
                processes: new Map(), workspaces: [], diagnostics: [] }),
            endpointEnricher: createLocalServiceEndpointEnricher({ now: () => 2_000, signal: cancellation.signal, probe: async ({ signal }) => {
                    enterProbe(); await probeRead; signal?.throwIfAborted(); return true;
                } }),
            pageTitleEnricher: { fetchTitle: async () => null },
        });
        try {
            const native = runtime.refreshInventoryNow({ stage: 'native' });
            const full = runtime.refreshInventoryNow();
            void full.catch(() => undefined);
            expect((await native).entries[0]?.establishedConnections).toBe(0);
            await probeEntered;
            visitors = 1;
            const successor = runtime.refreshInventoryNow({ stage: 'native' });
            const aborted = new Error('HTTP presentation aborted');
            cancellation.abort(aborted);
            releaseProbe();
            await expect(full).rejects.toBe(aborted);
            expect((await successor).entries[0]?.establishedConnections).toBe(1);
            expect(errors).toContain(aborted);
        } finally { releaseProbe(); await runtime.stop(); }
    });

    it('preserves accepted workspace identity over scanner context while normalizing provenance', async () => {
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a',
            inventoryEnabled: () => true,
            scan: async () => ({
                listeners: [{ address: '127.0.0.1', port: 5173, protocol: 'tcp', pid: 400 }],
                processes: new Map([
                    [400, { pid: 400, ppid: 300, command: 'node ./node_modules/vite/bin/vite.js', cwd: '/repo/app' }],
                    [300, { pid: 300, ppid: 1, command: 'npm run dev -- --token raw-secret', cwd: '/repo/app' }],
                ]),
                workspaces: [{ path: '/repo' }],
                diagnostics: [],
            }),
            workspaceFacts: () => [{ id: 'accepted-workspace', path: '/repo' }],
            now: () => 2_000,
            startLoop: false,
        });

        const snapshot = await runtime.refreshInventoryNow();

        expect(snapshot.entries[0]).toMatchObject({
            workspaceAssociationConfidence: 'high',
            provenance: {
                workspace: {
                    id: 'accepted-workspace',
                    path: '/repo',
                    association: 'cwd_containment',
                },
            },
        });
        expect(snapshot.entries[0]?.provenance?.process?.command).not.toContain('raw-secret');
    });

    it('enriches listening local services with bounded page-title presentation without changing identity', async () => {
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a',
            inventoryEnabled: () => true,
            scan: async () => ({
                listeners: [{ address: '127.0.0.1', port: 5173, protocol: 'tcp', pid: 400 }],
                processes: new Map([
                    [400, { pid: 400, command: 'node ./node_modules/vite/bin/vite.js', cwd: '/repo/app' }],
                ]),
                workspaces: [],
                diagnostics: [],
            }),
            pageTitleEnricher: {
                fetchTitle: async (url) => {
                    expect(url).toBe('http://127.0.0.1:5173/');
                    return { title: 'Local Vite App', source: 'html_title' };
                },
            },
            endpointEnricher: createLocalServiceEndpointEnricher({
                now: () => 2_000, probe: async ({ scheme }) => scheme === 'http',
            }),
            now: () => 2_000,
            startLoop: false,
        });

        const snapshot = await runtime.refreshInventoryNow();

        expect(snapshot.entries).toHaveLength(1);
        expect(snapshot.entries[0]).toMatchObject({
            id: 'machine-a:tcp:loopback:127.0.0.1:5173:pid-400:start-unknown',
            presentation: {
                displayName: 'Vite',
                pageTitle: 'Local Vite App',
                pageTitleSource: 'html_title',
                addressLabel: 'localhost:5173',
            },
        });
    });

    it('owns one registered preview registry and exposes it as a snapshot route', async () => {
        const server = previewServerBoundary();
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a',
            accountId: 'account-a', previewServer: server.input,
            inventoryEnabled: () => true,
            scan: async () => ({
                listeners: [],
                processes: new Map(),
                workspaces: [],
                diagnostics: [],
            }),
            now: () => 4_000,
            startLoop: false,
        });

        expect(runtime.previewRegistry).toBeTruthy();
        expect(runtime.previewRoutes).toBeTruthy();

        registerLocalServicePreview(runtime.previewRegistry, {
            previewId: 'preview-b',
            sessionId: 'session-b',
            machineId: 'machine-a',
            owner: { kind: 'agent', id: 'agent-b' },
            target: { scheme: 'http', host: '127.0.0.1', port: 5174 },
            initialPath: { pathname: '/b', search: '' },
            display: { title: 'B', addressLabel: 'localhost:5174' },
            originMode: 'host',
        });
        registerLocalServicePreview(runtime.previewRegistry, {
            previewId: 'preview-a',
            sessionId: 'session-a',
            machineId: 'machine-a',
            owner: { kind: 'plugin', id: 'plugin-a' },
            target: { scheme: 'http', host: '127.0.0.1', port: 5173 },
            initialPath: { pathname: '/', search: '?v=1' },
            display: { title: 'A', addressLabel: 'localhost:5173' },
            originMode: 'host',
        });

        await expect(runtime.previewRoutes.getSnapshot()).resolves.toMatchObject({
            v: 1,
            machineId: 'machine-a',
            generatedAt: 4_000,
            refreshState: 'idle',
            resources: [
                { previewId: 'preview-a' },
                { previewId: 'preview-b' },
            ],
            diagnostics: [],
        });
    });

    it('activates hosted-web static asset previews and retires a stopped listener when Home revocation fails', async ({ onTestFinished }) => {
        const server = previewServerBoundary();
        const installedRoot = await mkdtemp(join(tmpdir(), 'happier-static-preview-'));
        const assetDirectory = join(installedRoot, 'hosted-web', 'preview-web');
        onTestFinished(() => rm(installedRoot, { recursive: true, force: true }));
        await mkdir(assetDirectory, { recursive: true });
        await writeFile(join(assetDirectory, 'index.html'), '<!DOCTYPE html><title>Preview</title>');
        const runtime = createLocalServicesDaemonRuntime({
            machineId: 'machine-a',
            accountId: 'account-a', previewServer: server.input,
            inventoryEnabled: () => false,
            now: () => 5_000,
            startLoop: false,
            hostedWebStaticAssets: {
                verifyArtifact: () => ({ ok: true }),
            },
        });

        const contributions: Parameters<typeof runtime.syncHostedWebStaticAssets>[0] = [{
            pluginId: 'acme.preview',
            contributionId: 'preview-web',
            sessionId: 'session-a',
            machineId: 'machine-a',
            title: 'Preview web',
            installedRoot,
            runtimeMode: {
                kind: 'installedStaticAssets',
                artifactId: 'preview-web',
                assetRootId: 'hosted-web/preview-web',
            },
            artifactManifest: {
                version: 2,
                entries: [{
                    artifactId: 'preview-web',
                    tier: 'hostedWeb',
                    entry: 'hosted-web/preview-web/index.html',
                    files: [{
                        relativePath: 'hosted-web/preview-web/index.html',
                        digest: `sha256:${'b'.repeat(64)}`,
                        byteSize: 1,
                    }],
                    digest: `sha256:${'a'.repeat(64)}`,
                    builtWith: { staging: 'staticDirectory' },
                    hostUiApiRange: '^1.0.0',
                }],
            },
            security: {
                allowedNavigationOrigins: [],
                allowedCallbackOrigins: [],
                allowedConnectOrigins: [],
                csp: {
                    connectSrc: 'selfOnly',
                    allowDataUrls: false,
                    allowBlobUrls: false,
                    allowInlineStyles: false,
                    allowEval: false,
                },
                sourceMaps: 'disabled',
                mixedContent: 'deny',
            },
        }];

        onTestFinished(() => runtime.stop());
        const result = await runtime.syncHostedWebStaticAssets(contributions);
        expect(result).toMatchObject({ active: [expect.anything()], diagnostics: [] });
        // Explicit activation publishes the registration; observing a snapshot is read-only.
        expect(server.registrations.size).toBe(1);
        expect([...runtime.previewRegistry.previewsById.values()][0]?.accessUrl).toMatch(/^https:\/\/preview\.example\.test\/\?/);
        expect(await runtime.syncHostedWebStaticAssets([])).toMatchObject({ active: [], diagnostics: [] });
        expect(listLocalServicePreviewResources(runtime.previewRegistry)).toEqual([]);
        expect(await runtime.syncHostedWebStaticAssets(contributions)).toMatchObject({ active: [expect.anything()], diagnostics: [] });
        await runtime.previewRoutes.getSnapshot();
        expect(server.registrations.size).toBe(1);
        expect(listLocalServicePreviewResources(runtime.previewRegistry)).toEqual([
            expect.objectContaining({
                previewId: 'plugin-static:acme.preview:preview-web:session-a:machine-a',
                sessionId: 'session-a',
                owner: { kind: 'plugin', id: 'acme.preview' },
            }),
        ]);

        await runtime.syncHostedWebStaticAssets([]);
        const publish = server.input.http.post;
        server.input.http.post = async () => { throw new Error('Preview server unavailable'); };
        expect(await runtime.syncHostedWebStaticAssets(contributions)).toMatchObject({
            active: [], diagnostics: [{ code: 'static_asset_server_start_failed' }],
        });
        expect((await runtime.previewRoutes.getSnapshot()).previews).toEqual([
            expect.objectContaining({ accessUrl: null, diagnostics: [expect.objectContaining({ code: 'preview_registration_failed' })] }),
        ]);
        server.input.http.post = publish;
        expect(await runtime.syncHostedWebStaticAssets(contributions)).toMatchObject({ active: [expect.anything()], diagnostics: [] });

        const preview = (await runtime.previewRoutes.getSnapshot()).previews[0]!;
        const url = `http://127.0.0.1:${preview.resource.target.port}/`;
        const fetchAsset = () => fetch(url, { headers: { connection: 'close' } });
        const remove = server.input.http.delete;
        server.input.http.delete = async () => { throw new Error('Home unavailable'); };
        expect(await runtime.previewRoutes.revoke({ machineId: 'machine-a', previewId: preview.previewId })).toMatchObject({ ok: false });
        expect((await runtime.previewRoutes.getSnapshot()).previews).toEqual([preview]);
        expect(await (await fetchAsset()).text()).toContain('<title>Preview</title>');
        expect(await runtime.syncHostedWebStaticAssets([])).toMatchObject({
            active: [], diagnostics: [{ code: 'static_asset_server_stop_failed' }],
        });
        await expect(fetchAsset()).rejects.toThrow();
        expect(await runtime.previewRoutes.getSnapshot()).toMatchObject({ resources: [], previews: [] });
        expect(server.registrations.size).toBe(1);
        server.input.http.delete = remove;
        expect(await runtime.syncHostedWebStaticAssets(contributions)).toMatchObject({ active: [expect.anything()], diagnostics: [] });
        await runtime.stop();
        await expect(runtime.stopHostedWebStaticAssets()).resolves.toBeUndefined();
        expect(listLocalServicePreviewResources(runtime.previewRegistry)).toEqual([]);
        expect(server.registrations.size).toBe(0);
    });

    it('scans only while an inventory watch is parked, and serves an unwatched reader on demand', async () => {
        vi.useFakeTimers();
        try {
            const scan = vi.fn(async () => ({
                listeners: [],
                processes: new Map(),
                workspaces: [],
                diagnostics: [],
            }));
            let clock = 10_000;
            const runtime = createLocalServicesDaemonRuntime({
                machineId: 'machine-a',
                inventoryEnabled: () => true,
                scan,
                now: () => clock,
                refreshIntervalMs: 1_000,
            });

            // Nobody is watching: the machine-wide scan plus its TLS/HEAD probes stay off
            // (tunnels audit 4.6 — this used to run unconditionally for a consumer that never
            // subscribed).
            await vi.advanceTimersByTimeAsync(5_000);
            expect(scan).not.toHaveBeenCalled();

            const parked = runtime.inventoryRoutes.watchSnapshot({ sinceGeneratedAt: 0 });
            await Promise.resolve();
            await vi.advanceTimersByTimeAsync(1_000);
            expect(scan.mock.calls.length).toBeGreaterThanOrEqual(1);

            // The fresh initial scan closes the read/watch gap and leaves no parked demand.
            expect((await parked).changed).toBe(true);
            const scansWhileWatched = scan.mock.calls.length;
            await vi.advanceTimersByTimeAsync(5_000);
            expect(scan.mock.calls.length).toBe(scansWhileWatched);

            // A reader with no watch (an agent, or the launcher feed) still gets fresh data.
            clock += 60_000;
            await runtime.inventoryRoutes.getSnapshot();
            expect(scan.mock.calls.length).toBe(scansWhileWatched + 1);

            await runtime.stop();
        } finally {
            vi.useRealTimers();
        }
    });
});
