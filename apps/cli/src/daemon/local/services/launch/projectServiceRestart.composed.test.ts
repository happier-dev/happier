import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import { createLocalServiceActionConfirmationNonceV1, isLocalServiceActionConfirmationNonceV1 } from '@happier-dev/protocol/local/services/actions/v1';
import { LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';
import { createManagedServicesOwner, type WorkspaceProjectManagedServiceSupervisionInput } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { createManagedServiceProcessSupervisorHost } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { MANAGED_SERVICE_NUMERIC_CONTRACT } from '@/plugins/runtime/invocation/services/managedServiceSpecNormalization';
import { authorizeResolvedProjectExecLaunchForHost, createProjectNativeToolchainIoForHost } from '@/plugins/runtime/invocation/services/exec';
import { createLocalServiceInventoryRegistry } from '../inventory/registry';
import { createLocalServicePreviewRegistry } from '../preview/registry';
import { createLocalServicePreviewRoutes } from '../preview/routes';
import { localServicePreviewDirectBindingV1 } from '@happier-dev/protocol/local/services/preview/v1';
import { createLocalServiceActionRoutes } from '../actions/routes';
import { createLocalServiceLauncherFeed } from './feed';
import { captureProcessBirthWitness, inspectProcessBirthWitness } from '@/daemon/processIdentity';

const serviceChildren = vi.hoisted(() => [] as ChildProcess[]);
// Keep real process execution. Retain the output supervisor handle for exit
// evidence and to close the old daemon's readers in the restart cases.
vi.mock('node:child_process', async importOriginal => {
    const original = await importOriginal<typeof import('node:child_process')>();
    return { ...original, spawn: (...args: Parameters<typeof original.spawn>) => {
        const child = original.spawn(...args);
        if (args[1]?.some(arg => arg.includes('SERVICE_RESTART_IO'))) serviceChildren.push(child);
        return child;
    } };
});

describe('Project Service daemon restart reconciliation', () => {
    it.each(['stop', 'cancel'] as const)('terminates the actual service worker on %s through native output custody', async transition => {
        const directory = await mkdtemp(join(tmpdir(), 'project-service-termination-'));
        const pidFile = join(directory, 'worker.pid');
        const owner = createManagedServicesOwner({
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            dependencies() { throw new Error('No dependencies'); }, resolveScope() { return null; },
        });
        const workspace = { id: 'workspace-one', serverId: 'home', machineId: 'machine-one', rootPath: directory, createdAtMs: 1 };
        const controller = new AbortController();
        const cancel = transition === 'cancel';
        const started = owner.superviseProject({
            kind: 'workspace', workspace, cwd: directory, serviceId: 'project:worker', specIdentity: 'reviewed-worker',
            declaration: { workspaceRefId: workspace.id, selection: { kind: 'manifest', name: 'worker' } },
            requester: { serverId: workspace.serverId, machineId: workspace.machineId, accountId: 'account-one', installationId: 'install-one' },
            signal: controller.signal, isCurrent: () => true,
            processSpec: { mode: cancel
                ? { kind: 'managedSpawn', endpointDetection: { kind: 'detectAfterLaunch', minimumConfidence: 'high' } }
                : { kind: 'managedSpawn', endpointNone: true } },
            authorizeLaunch: async () => ({ command: process.execPath, env: {}, cwd: directory, release() {},
                args: ['-e', '/* SERVICE_RESTART_IO */ require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000);', pidFile] }),
        });
        const startFailure = started.then(() => null, error => error);
        try {
            const worker = await vi.waitFor(async () => {
                const pid = Number(await readFile(pidFile, 'utf8'));
                const witness = await captureProcessBirthWitness(pid);
                if (!witness) throw new Error('Service worker has no live native identity');
                return witness;
            }, { timeout: 5_000 });
            const supervisor = serviceChildren.shift();
            if (!supervisor) throw new Error('Native output supervisor was not spawned');
            expect(supervisor.spawnargs).toContain('service-io');
            expect(supervisor.pid).not.toBe(worker.pid);
            if (cancel) {
                // The worker never opens a listener, so Start still owns endpoint discovery.
                controller.abort();
                expect(await startFailure).toMatchObject({ code: 'plugin_operation_aborted' });
            } else {
                const handle = await started;
                const routes = createLocalServiceActionRoutes({ machineId: workspace.machineId,
                    projectManagedServices: owner, inventoryRegistry: createLocalServiceInventoryRegistry(),
                    verifyConfirmationNonce: isLocalServiceActionConfirmationNonceV1 });
                const request = { requestId: 'stop-worker', action: 'stop_managed' as const, force: false,
                    target: { kind: 'managed_service' as const, machineId: workspace.machineId, managedServiceId: handle.instanceId } };
                expect(await routes.execute({ ...request, confirmationNonce: createLocalServiceActionConfirmationNonceV1(request) }))
                    .toMatchObject({ status: 'succeeded' });
            }
            await vi.waitFor(async () => {
                expect(await inspectProcessBirthWitness(worker), 'native child exited before owner disposal')
                    .toMatchObject({ status: 'absent' });
                expect(supervisor.exitCode ?? supervisor.signalCode, 'output supervisor exited before owner disposal').not.toBeNull();
            }, { timeout: 5_000 });
        } finally {
            controller.abort();
            try { await owner.dispose(); }
            finally { await rm(directory, { recursive: true, force: true }); }
        }
    });

    it.each(['alive', 'gone'] as const)('settles Preview Open as the first request after daemon pipe loss when the process is %s', async condition => {
        const directory = await mkdtemp(join(tmpdir(), 'project-service-restart-'));
        const createOwner = () => createManagedServicesOwner({
            projectServiceStateDirectory: directory,
            processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            dependencies() { throw new Error('Project services do not acquire plugin dependencies'); },
            resolveScope() { return null; },
        });
        const before = createOwner();
        const workspace = { id: 'workspace-one', serverId: 'home', machineId: 'machine-one', rootPath: process.cwd(), createdAtMs: 1 };
        const declaration = { workspaceRefId: workspace.id, selection: { kind: 'manifest' as const, name: 'web' } };
        const feed = (owner: ReturnType<typeof createOwner>) => createLocalServiceLauncherFeed({
            machineId: workspace.machineId, projectManagedServices: owner,
            inventoryRegistry: createLocalServiceInventoryRegistry(), previewRegistry: createLocalServicePreviewRegistry(),
        });
        let after: ReturnType<typeof createOwner> | undefined;
        let handle: Awaited<ReturnType<typeof before.superviseProject>> | undefined;
        try {
            const start = {
                kind: 'workspace', workspace, declaration, cwd: workspace.rootPath,
                requester: { serverId: workspace.serverId, machineId: workspace.machineId, accountId: 'account-one', installationId: 'install-one' },
                serviceId: 'project:web', specIdentity: 'reviewed-web', isCurrent: () => true,
                authorizeLaunch: ({ signal, endpoint }) => authorizeResolvedProjectExecLaunchForHost({
                    signal, assertCurrent() {},
                    projectLaunch: { status: 'ready', reviewedEffectDigest: 'reviewed-web', toolchain: {
                        selection: { kind: 'host' }, root: workspace.rootPath, platform: process.platform,
                        io: createProjectNativeToolchainIoForHost({ resolveTool: async () => null }),
                    } },
                    launch: { command: process.execPath,
                        args: ['-e', `/* SERVICE_RESTART_IO */ require('node:http').createServer((req,res)=>{process.stderr.write('request\\n'); res.end('ready')}).listen(${endpoint!.port},'127.0.0.1')`],
                        cwd: workspace.rootPath, env: {}, release() {} },
                }),
                processSpec: { mode: { kind: 'managedSpawn', host: '127.0.0.1' },
                    healthCheck: { kind: 'http', target: { kind: 'serverPath', path: '/' },
                        timeoutMs: MANAGED_SERVICE_NUMERIC_CONTRACT.healthTimeoutMs.defaultValue } },
            } satisfies WorkspaceProjectManagedServiceSupervisionInput;
            handle = await before.superviseProject(start);
            await handle.waitUntilHealthy();
            const request = { projection: 'managed_bindings' as const, workspaceRoot: workspace.rootPath };
            const running = LocalServiceLauncherSnapshotV1Schema.parse(await feed(before).getSnapshot(request));
            const original = running.targets[0]!;
            expect(original).toMatchObject({ serviceState: 'healthy', sourceClass: { managedServiceId: handle.instanceId } });
            await before.dispose({ preserveProjectServices: true });
            for (const child of serviceChildren.splice(0)) {
                child.stdout?.destroy();
                child.stderr?.destroy();
            }
            // This is the same owner-retirement boundary used by registry reload.
            // A real process survives; no ready flag or recovered handle is supplied.
            if (condition === 'gone') await handle.stop();
            after = createOwner();
            const previews = createLocalServicePreviewRoutes({ machineId: workspace.machineId,
                accountId: 'account-one', registry: createLocalServicePreviewRegistry(), projectManagedServices: after,
                server: { token: 'fixture-token', serverBaseUrl: 'https://home.example.test', http: {
                    async post(_url, body) { return { data: { resource: body, accessUrl: 'https://preview.example.test/', expiresAt: 61_000 } }; },
                    async delete() { return { data: { ok: true } }; },
                } },
            });
            const openRequest = { machineId: workspace.machineId,
                serviceTarget: { kind: 'managed_service', machineId: workspace.machineId, managedServiceId: handle.instanceId,
                    cwd: workspace.rootPath, declaration } } as const;
            // A launcher read also restores retained services and could hide a broken direct Open.
            const opened = await previews.openOrCreate(openRequest);
            const settled = LocalServiceLauncherSnapshotV1Schema.parse(await feed(after).getSnapshot(request));
            expect(settled.targets).toEqual([expect.objectContaining({
                id: handle.serviceId, serviceState: condition === 'alive' ? 'running' : 'stopped',
                sourceClass: { kind: 'managed_service', managedServiceId: handle.instanceId },
            })]);
            expect(settled.targets[0]).not.toHaveProperty('unavailableReason');
            if (condition === 'alive') {
                expect(settled.targets[0]!.endpointUrl).toBe(original.endpointUrl);
                expect(settled.targets[0]!.actions).toEqual(['manage', 'register_preview']);
                if (!opened.ok) throw new Error(opened.reasonCode);
                await previews.resolveApplication(localServicePreviewDirectBindingV1(opened.response.preview.resource));
                expect(await (await fetch(original.endpointUrl!)).text()).toBe('ready');
                expect((await feed(after).getSnapshot(request)).targets[0]?.serviceState).toBe('running');
                expect(await previews.openOrCreate(openRequest)).toMatchObject({ ok: true, response: { status: 'existing' } });
                const revoked = await previews.revoke({ machineId: workspace.machineId, previewId: opened.response.preview.resource.previewId,
                    serviceTarget: opened.response.preview.resource.serviceTarget });
                if (!revoked.ok) throw new Error(revoked.reasonCode);
                expect(await (await fetch(original.endpointUrl!)).text()).toBe('ready');
            } else {
                expect(opened).toEqual({ ok: false, reasonCode: 'preview_target_unresolved' });
                expect((await previews.getSnapshot()).previews).toEqual([]);
                expect(settled.targets[0]).not.toHaveProperty('endpointUrl');
                expect(settled.targets[0]!.actions).toEqual([]);
            }
            const routes = createLocalServiceActionRoutes({ machineId: workspace.machineId,
                projectManagedServices: after, inventoryRegistry: createLocalServiceInventoryRegistry(),
                verifyConfirmationNonce: isLocalServiceActionConfirmationNonceV1 });
            const stopRequest = { requestId: 'stop-after-restart', action: 'stop_managed' as const, force: false,
                target: { kind: 'managed_service' as const, machineId: workspace.machineId, managedServiceId: handle.instanceId } };
            const stop = { ...stopRequest, confirmationNonce: createLocalServiceActionConfirmationNonceV1(stopRequest) };
            const foreignExecution = { actionContext: { surface: 'cli' as const, serverId: workspace.serverId },
                ingress: { signal: new AbortController().signal, machineAdmission: {
                    actorAccountId: 'another-account', custodianAccountId: 'custodian', machineId: workspace.machineId,
                    installationId: 'install-one', role: 'use' as const, encryptionMode: 'plain' as const,
                } } };
            expect(await routes.execute(stop, foreignExecution)).toMatchObject({ status: 'denied' });
            expect((await feed(after).getSnapshot({ ...request,
                requesterManagedServices: { serverId: workspace.serverId, accountId: 'another-account' } })).targets).toEqual([]);
            expect(await routes.execute(stop)).toMatchObject({ status: 'succeeded' });
            expect((await feed(after).getSnapshot(request)).targets).toEqual([expect.objectContaining({ serviceState: 'stopped' })]);
            expect(await routes.execute(stop)).toMatchObject({ status: 'succeeded' });
            const replacement = await after.superviseProject(start);
            await replacement.waitUntilHealthy();
            expect(replacement.instanceId).not.toBe(handle.instanceId);
            expect((await feed(after).getSnapshot(request)).targets).toEqual([expect.objectContaining({
                serviceState: 'healthy', sourceClass: { kind: 'managed_service', managedServiceId: replacement.instanceId },
            })]);
        } finally {
            await after?.dispose();
            await handle?.stop();
            await before.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('returns a typed visible refusal for a truly unknown instance', async () => {
        const owner = createManagedServicesOwner({ processSupervisorHost: createManagedServiceProcessSupervisorHost({ custodyOwner: 'daemon' }),
            dependencies() { throw new Error('No dependencies'); }, resolveScope() { return null; } });
        try {
            const routes = createLocalServiceActionRoutes({ machineId: 'machine-one', projectManagedServices: owner,
                inventoryRegistry: createLocalServiceInventoryRegistry() });
            expect(await routes.execute({ requestId: 'stop-unknown', action: 'stop_managed', force: false,
                target: { kind: 'managed_service', machineId: 'machine-one', managedServiceId: 'unknown-instance' } }))
                .toMatchObject({ status: 'denied', reasonCode: 'unknown_managed_service' });
        } finally { await owner.dispose(); }
    });
});
