import { access, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MachineStoragePolicyV1Schema } from '@happier-dev/protocol/storage/storageV1';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, type WorktreeRemovedEventV1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { getHostWorktreePortsOwner } from '@/workspaces/execution/worktreePorts';
import { configuration } from '@/configuration';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import { readDaemonTerminalPtyConfig } from '@/terminal/pty/config';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createPlainProjectAccountRefRow, mockProjectAccountRowsHttpBoundary } from '@/workspaces/projectAccountRows.testkit';
import { withdrawActiveProjectAccountRowsSnapshot } from '@/workspaces/projectAccountRows';
import type { ProjectNativeToolchainIoForHost } from '@/plugins/runtime/invocation/services/exec';
import type { ProjectFiniteActionRuntime } from './projectFiniteAction';
import { prepareProjectCheckoutRemoval } from './projectCheckoutRemoval';
import { prepareProjectLaunchEnvironment } from './projectLaunchEnvironment';
import { resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';
import { logger } from '@/ui/logger';
import { createProcessCustodyFixture } from '@/testkit/processCustodyFixture';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { createNativeSessionDeleteAction } from '@/daemon/sessions/sessionDeleteAction';
import { readAgentIsolationMemberRequesterForWorkspacePath } from '@/daemon/agentIsolation/memberBindings';
import { sessionFolders } from '@/storage/categories/sessionFolders';
import { createActivityLog } from '@/daemon/guard/activityLog';
import { createBrowserRecordingDaemonService } from '@/daemon/browser/recording/service';
import { createBrowserRecordingSessionMediaWriter } from '@/daemon/recording/sessionMediaWriter';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import { createLogRetentionOwner } from '@/utils/logs/logRetention';
import { createStorageMaintenance } from '@/storage/maintenance/storageMaintenance';
import { createTrashStore, resolveTrashOsUserId } from '@/storage/trash/trashStore';

const isolated = vi.hoisted(() => {
    const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
    const { tmpdir } = require('node:os') as typeof import('node:os');
    const { join } = require('node:path') as typeof import('node:path');
    const home = mkdtempSync(join(tmpdir(), 'project-removal-home-'));
    const previousHome = process.env.HAPPIER_HOME_DIR;
    process.env.HAPPIER_HOME_DIR = home;
    return { home, previousHome };
});
afterAll(async () => {
    await rm(isolated.home, { recursive: true, force: true });
    if (isolated.previousHome === undefined) delete process.env.HAPPIER_HOME_DIR;
    else process.env.HAPPIER_HOME_DIR = isolated.previousHome;
});
afterEach(() => { vi.restoreAllMocks(); withdrawActiveProjectAccountRowsSnapshot(); });

it.skipIf(process.platform !== 'linux').each([
    'storage-delete', 'storage-trash', 'session-delete', 'maintain-own-trash', 'maintain-shared-trash', 'empty-session-trash',
] as const)(
    'settles only the selected Session allocations and Trash entries through %s',
    async entry => {
        const plugin = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: [], contributes: createResolvedContributionRegistry({}) } });
        const terminalSessions = createTerminalPtySessionManager({
            ptyProvider: { spawn() { throw new Error('Unexpected cleanup process'); } },
            config: readDaemonTerminalPtyConfig({}).sessionManager,
        });
        let disposeNative: Awaited<ReturnType<typeof createProcessCustodyFixture>> | undefined;
        try {
            disposeNative = await createProcessCustodyFixture();
            const activeServerDir = configuration.activeServerDir;
            const workspace = await mkdtemp(join(isolated.home, 'shared-agent-'));
            const bindingScope = { activeServerDir, homeServerIdentityId: 'home', machineId: 'machine', installationId: 'installation' };
            const nativeOperationRuntime = {
                readMemberFolderOwner: (directory: string) => readAgentIsolationMemberRequesterForWorkspacePath(bindingScope, directory),
                prepareNativeOperation: async () => { throw new Error('Unexpected member process'); },
            };
            const operationRuntime = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'account' });
            const environmentIo: ProjectNativeToolchainIoForHost = { resolveTool: async () => null,
                run: async () => { throw new Error('Unexpected toolchain process'); }, createInvocation: () => environmentIo };
            const runtime: ProjectFiniteActionRuntime = {
                credentials: { token: 'requester', encryption: null }, serverId: 'home',
                serverHttpBaseUrl: 'https://home.test', machineId: 'machine', accountId: 'account', operationRuntime,
                workerAdmission: createProjectWorkerAdmission({ machineId: 'machine', admissionDrain: createDaemonAdmissionDrain(),
                    readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: 1 }, source: 'default', metadataVersion: 1 }) }),
                resolveWorkspaceExecutionConfig: async () => null, nativeIo: { resolveTool: async () => null }, environmentIo, terminalSessions,
            };
            mockProjectAccountRowsHttpBoundary([]);
            const ownFolder = entry === 'maintain-own-trash' || entry === 'empty-session-trash';
            const throughTrash = ownFolder || entry === 'maintain-shared-trash';
            const owner = createManagedSessionDirectories({ activeServerDir,
                ...(ownFolder ? {} : { payloadPlacement: { root: workspace, agentUid: process.getuid!() } }),
                resolveProjectRuntime: async () => runtime, nativeOperationRuntime });
            const allocation = await owner.materializeForFreshSpawn({ sessionCreationTag: entry });
            await owner.bind({ allocationId: allocation.allocationId, sessionId: entry });
            await writeFile(join(allocation.directory, 'data'), 'selected bytes');
            await writeFile(join(workspace, 'keep'), 'other bytes');
            const scope = { accountId: 'account', machineId: 'machine' };
            const signal = new AbortController().signal;
            const ingress = { signal };
            const payloadPath = join(isolated.home, 'shared-trash');
            const categoryDeps = { happyHomeDir: isolated.home, activeServerDir, managedSessionDirectories: owner };
            const trashHome = throughTrash ? await mkdtemp(join(isolated.home, 'session-trash-')) : isolated.home;
            const policy = MachineStoragePolicyV1Schema.parse({ trashEmptyAfterDays: 1 });
            let now = Date.now();
            const activityLog = await createActivityLog({ activeServerDir: trashHome, resourceSummary: { reportAutomaticAction() {} } });
            const trash = createTrashStore({ happyHomeDir: trashHome, osUserId: await resolveTrashOsUserId(),
                target: { machineId: scope.machineId }, readVolumes: () => [{ id: 'volume', mount: isolated.home }],
                activityLog, attributionFor: accountId => ({ serverId: 'home', machineId: scope.machineId, installationId: 'installation', accountId }),
                classifyRestorePath: async () => null, readEmptyAfterDays: () => policy.trashEmptyAfterDays, nowMs: () => now,
                resolveOwnerAdapter: (_category, ownerData) => sessionFolders.adapterForEntry!(ownerData, categoryDeps),
            });
            const size = { allocatedBytes: 0, freesBytes: 0, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false };
            const movedBy = { accountId: scope.accountId, kind: 'person' } as const;
            const moveAllocation = async (target: typeof allocation) => {
                const adapter = await sessionFolders.adapterForEntry!({ kind: 'allocation', allocationId: target.allocationId }, categoryDeps);
                const prepared = await trash.prepare({ path: target.directory, batchId: entry, title: 'Session folder',
                    categoryId: 'sessionFolders', ownerData: adapter.ownerData, size, movedBy });
                await prepared.commit(({ payloadPath, beforeEffect }) => adapter.retire({ payloadPath, beforeEffect }));
                return prepared;
            };
            const trashed = throughTrash ? await moveAllocation(allocation) : undefined;
            if (entry === 'session-delete' || trashed) {
                const deleteSession = createNativeSessionDeleteAction({ machineId: scope.machineId, ingress,
                    resolveRuntime: async () => runtime, nativeOperationRuntime,
                    isSessionActive: async () => false, retireRequesterCustody: async () => true });
                let result: unknown;
                await operationRuntime.observeExecution({ actionId: 'session.delete', input: { sessionId: entry },
                    actionRequestId: entry, response: 'admission', execute: async context => {
                        const deletion = await deleteSession({ input: { sessionId: entry }, context,
                            deleteFromHome: async beforeDelete => await beforeDelete?.() ?? { ok: true, result: { success: true } } });
                        result = deletion;
                        return deletion;
                    } });
                const op = operationRuntime.store.list(scope).items[0]!;
                await operationRuntime.runner.waitForTerminal(scope, op.operationId);
                expect(result).toEqual({ ok: true, result: { success: true } });
            } else {
                const adapter = await sessionFolders.adapterForEntry!({ kind: 'allocation', allocationId: allocation.allocationId },
                    { happyHomeDir: isolated.home, activeServerDir, managedSessionDirectories: owner });
                const removalContext = { ingress, context: {}, operation: { signal,
                    operationProgress: { update() {} }, operationOwnerUpdate: { update() {} },
                    operationAcceptance: { operationId: entry, actionId: 'machines.storage.trash.empty' as const, accept() {} } } };
                if (entry === 'storage-trash') {
                    await adapter.retire({ payloadPath, removalContext });
                    expect(await readFile(join(payloadPath, 'data'), 'utf8')).toBe('selected bytes');
                    await adapter.discard({ payloadPath, removalContext });
                } else await adapter.discard({ removalContext });
            }
            await expect(access(allocation.directory)).rejects.toMatchObject({ code: 'ENOENT' });
            if (entry === 'storage-trash') await expect(access(payloadPath)).rejects.toMatchObject({ code: 'ENOENT' });
            expect((await owner.listRecords({ includeTrashed: true })).some(record => record.allocationId === allocation.allocationId)).toBe(false);
            expect(await readFile(join(workspace, 'keep'), 'utf8')).toBe('other bytes');
            if (!trashed) return;
            await expect(access(trashed.payloadPath)).rejects.toMatchObject({ code: 'ENOENT' });
            if (entry === 'empty-session-trash') {
                await expect(trash.empty({ entryIds: [trashed.entry.entryId] }, { actorAccountId: scope.accountId,
                    custodianAccountId: scope.accountId })).resolves.toEqual({
                    outcomes: [{ entryId: trashed.entry.entryId, status: 'deleted' }], freedBytes: 0,
                });
                await expect(trash.read(trashed.entry.entryId)).resolves.toBeNull();
                return;
            }
            const retained = await owner.materializeForFreshSpawn({ sessionCreationTag: `${entry}-broken` });
            const broken = await moveAllocation(retained);
            await rm(broken.payloadPath, { recursive: true });
            const otherPath = join(trashHome, 'other-account-file');
            await writeFile(otherPath, 'other account bytes');
            const other = await trash.prepare({ path: otherPath, batchId: entry, title: 'Other account file', size,
                movedBy: { ...movedBy, accountId: 'other-account' } });
            await other.commit();
            now += 86_400_000;
            const errors: unknown[] = [];
            const subscribe = () => () => {};
            const maintenance = createStorageMaintenance({ readPolicy: () => policy, subscribePolicy: subscribe,
                subscribeVolumes: subscribe, subscribeIdle: subscribe, subscribePower: subscribe,
                isIdle: () => true, isOnPower: () => true, getTrashStore: async () => trash, activityLog,
                logs: createLogRetentionOwner({ happyHomeDir: trashHome, currentLogPaths: () => [], onError: error => errors.push(error) }),
                recordings: createBrowserRecordingDaemonService({ captureAdapters: [], mediaWriter: createBrowserRecordingSessionMediaWriter({
                    workingDirectory: trashHome, pathAllowanceRegistry: createTransferPathAllowanceRegistry(),
                    resolveSessionMediaTarget: () => { throw new Error('Unexpected recording'); },
                }) }),
                runScheduledScan: async () => false, actorAccountId: scope.accountId, onError: error => errors.push(error), nowMs: () => now,
            });
            try {
                await maintenance.start();
                await expect(trash.read(trashed.entry.entryId)).resolves.toBeNull();
                await expect(access(other.payloadPath)).rejects.toMatchObject({ code: 'ENOENT' });
                await expect(trash.read(other.entry.entryId)).resolves.toBeNull();
                await expect(trash.read(broken.entry.entryId)).resolves.toMatchObject({ entryId: broken.entry.entryId });
                expect((await owner.listRecords({ includeTrashed: true })).some(record => record.allocationId === retained.allocationId)).toBe(true);
                expect(errors).toContainEqual(expect.objectContaining({ outcome: { entryId: broken.entry.entryId,
                    status: 'failed', reason: { code: 'operation_failed', detail: { cause: 'ENOENT' } } } }));
            } finally { maintenance.stop(); }
        } finally {
            try {
                await terminalSessions.dispose();
            } finally {
                // Restore the real CLI asset root before retirement reloads bundled declarations.
                try {
                    await disposeNative?.();
                } finally {
                    await plugin.dispose();
                }
            }
        }
    },
);

it.each([
    { associated: true, externallyRemoved: false, publisherFails: false, registeredRoot: 'physical' },
    { associated: false, externallyRemoved: false, publisherFails: false, registeredRoot: 'alias' },
    { associated: true, externallyRemoved: true, publisherFails: false, registeredRoot: 'alias' },
    { associated: false, externallyRemoved: true, publisherFails: false, registeredRoot: 'alias' },
    { associated: true, externallyRemoved: false, publisherFails: true, registeredRoot: 'alias' },
])('releases only the captured physical assignment through an alias (Workspace $associated, externally removed $externallyRemoved, publisher unavailable $publisherFails)', async ({ associated, externallyRemoved, publisherFails, registeredRoot }) => {
    const privatePublicationError = 'private-requester-publication-sentinel';
    const warnings = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const directory = await mkdtemp(join(tmpdir(), 'project-removal-physical-'));
    const physical = join(directory, 'physical');
    const alias = join(directory, 'alias');
    const sibling = join(directory, 'sibling');
    await Promise.all([mkdir(physical), mkdir(sibling)]);
    await symlink(physical, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const acceptedRoot = registeredRoot === 'physical' ? physical : alias;
    const post = mockProjectAccountRowsHttpBoundary(associated ? [createPlainProjectAccountRefRow({ id: 'workspace', serverId: 'home',
        machineId: 'machine', rootPath: acceptedRoot, projectKey: 'project', createdAtMs: 1 })] : []);
    const plugin = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        runtimeOptions: { pluginIds: [], contributes: createResolvedContributionRegistry({}) } });
    const services = plugin.registry.projectManagedServices;
    if (!services) throw new Error('Missing canonical Project service owner');
    let nativeStopped = false;
    const service = await services.superviseProject({ kind: 'workspace',
        workspace: { id: 'service-workspace', serverId: 'home', machineId: 'machine', rootPath: physical, createdAtMs: 1 },
        declaration: { workspaceRefId: 'service-workspace', selection: { kind: 'manifest', name: 'worker' } },
        requester: { serverId: 'home', accountId: 'account', machineId: 'machine', installationId: 'installation' },
        cwd: physical, serviceId: 'removal-worker', specIdentity: 'reviewed-worker', isCurrent: () => true,
        authorizeLaunch: async () => ({ command: 'unused-native-starter', args: [], cwd: physical, env: {}, release() {} }),
        // The native service adapter is the OS boundary; custody and activity stay real.
        processSpec: { mode: { kind: 'native', builtinLifecycle: {
            inspect: async () => ({ phase: nativeStopped ? 'stopped' : 'running', readiness: 'not_reported', endpoint: null }),
            stop: async () => { nativeStopped = true; return { status: 'stopped' }; },
        } } },
    });
    const broker = plugin.registry.stableEventsBroker;
    if (!broker) throw new Error('Missing real host event broker');
    const statePath = join(configuration.happyHomeDir, 'worktree-ports.json');
    const ports = getHostWorktreePortsOwner();
    const terminalSessions = createTerminalPtySessionManager({
        // No process may start during skipped cleanup; the native PTY is the OS boundary.
        ptyProvider: { spawn() { throw new Error('Unexpected cleanup process'); } },
        config: readDaemonTerminalPtyConfig({}).sessionManager,
    });
    const operationRuntime = createHostActionOperationRuntime({ machineId: 'machine', resolveAccountId: async () => 'account',
        supportsCoreCancellation: () => true });
    const environmentIo: ProjectNativeToolchainIoForHost = { resolveTool: async () => null,
        run: async () => { throw new Error('Unexpected toolchain process'); }, createInvocation: () => environmentIo };
    // Publication is an external output boundary; its error text can contain
    // private requester data and cannot change the settled filesystem effect.
    const runtime: ProjectFiniteActionRuntime = {
        ...(publisherFails ? { publishMachineServiceObservation() { throw new Error(privatePublicationError); } } : {}),
        credentials: { token: 'requester', encryption: null }, serverId: 'home',
        serverHttpBaseUrl: 'https://home.test', machineId: 'machine', accountId: 'account', operationRuntime,
        workerAdmission: createProjectWorkerAdmission({ machineId: 'machine', admissionDrain: createDaemonAdmissionDrain(),
            readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: 1 }, source: 'default', metadataVersion: 1 }) }),
        resolveWorkspaceExecutionConfig: async () => null, nativeIo: { resolveTool: async () => null }, environmentIo, terminalSessions };
    const removals: WorktreeRemovedEventV1[] = [];
    const observation = broker.subscribeHost({
        target: { eventId: MACHINE_SERVICE_OBSERVED_HOST_EVENT_V1, scope: { kind: 'account' } },
        isCurrent: () => true,
        listener(event) { if ('kind' in event.payload && event.payload.kind === 'worktreeRemoved' && 'removal' in event.payload) removals.push(event.payload.removal); },
    });
    try {
        expect(await ports.assign({ rootPath: physical, slots: 1, listenerKeys: [] })).toMatchObject({ kind: 'ready' });
        expect(await ports.assign({ rootPath: sibling, slots: 1, listenerKeys: [] })).toMatchObject({ kind: 'ready' });
        const captured = resolveCanonicalAbsolutePath(await realpath(physical))!.comparisonKey;
        const retainedSibling = resolveCanonicalAbsolutePath(await realpath(sibling))!.comparisonKey;
        const before = JSON.parse(await readFile(statePath, 'utf8'));
        expect(before.assignments[captured]).toMatchObject({ ports: [expect.any(Number)] });
        expect(before.assignments[retainedSibling]).toMatchObject({ ports: [expect.any(Number)] });
        let admittedLaunch: unknown;
        const launch = await prepareProjectLaunchEnvironment({ workspace: { rootPath: alias }, requirements: [], originalEnvironment: {},
            service: { project: { serverId: 'home', projectId: 'project' }, serviceId: 'worker',
                executionPlacement: { mode: 'spawn', machineId: 'machine' }, assignedPorts: {},
                async prepareServiceLaunchEnvironments(input) { admittedLaunch = input; return []; } } });
        expect(launch.kind).toBe('prepared');
        expect(admittedLaunch).toMatchObject({ physicalRootIdentity: captured });
        const signal = new AbortController().signal;
        const result = await operationRuntime.observeExecution({ actionId: 'scm.worktree.remove', input: { cwd: directory,
            worktreePath: alias }, actionContext: { executionRunWorkflowRunId: 'removal-workflow',
            actionCaller: { kind: 'workflowRun', runId: 'removal-workflow',
                authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'yolo' } } },
            rpcContext: { signal }, execute: async operation => {
            await expect(prepareProjectCheckoutRemoval({ runtime, ingress: { signal }, context: {}, operation,
                worktreePath: join(directory, 'missing'), skipCleanup: true })).rejects.toMatchObject({ code: 'project_worktree_root_unavailable' });
            // A retained backend registration supplies this capture after an external
            // deletion; a plain missing input above must still fail unavailable.
            if (externallyRemoved) await rm(physical, { recursive: true });
            const removalInput = { runtime, ingress: { signal }, context: {}, operation,
                worktreePath: alias, ...(externallyRemoved
                    ? { missingWorktree: { physicalRootPath: captured, alreadyAbsent: true as const } }
                    : { skipCleanup: true }) };
            if (associated && !externallyRemoved) {
                const transport = post.getMockImplementation()!;
                post.mockResolvedValue({ status: 503, data: { error: 'private-response-sentinel upstream text' } });
                const unavailable = await prepareProjectCheckoutRemoval(removalInput).then(() => null, (error: unknown) => error);
                expect(unavailable).toMatchObject({ code: 'project_account_rows_unavailable', response: { status: 503 } });
                expect(JSON.stringify(unavailable)).not.toContain('private-response-sentinel');
                expect(await realpath(alias)).toBe(await realpath(physical));
                post.mockImplementation(transport);
            }
            const refusal = await prepareProjectCheckoutRemoval(removalInput).then(() => null, (error: unknown) => error);
            // The live Action receiver classifies the original thrown exception.
            // Operation-store diagnostics alone do not reach that receiver.
            expect(normalizeActionExecutorThrownError(refusal)).toMatchObject({ errorCode: 'workspace_root_in_use' });
            expect(removals).toEqual([]);
            expect(JSON.parse(await readFile(statePath, 'utf8')).assignments[captured]).toEqual(before.assignments[captured]);
            expect(await service.stop()).toEqual({ status: 'stopped' });
            expect(nativeStopped).toBe(true);
            const removal = await prepareProjectCheckoutRemoval({ runtime, ingress: { signal }, context: {}, operation,
                worktreePath: alias, ...(externallyRemoved
                    ? { missingWorktree: { physicalRootPath: captured, alreadyAbsent: true as const } }
                    : { skipCleanup: true }) });
            expect(removal.cleanup).toBe(associated ? 'skipped' : 'unassociated');
            if (!externallyRemoved) await rm(physical, { recursive: true });
            await rm(alias);
            removal.settle('deleted');
            return { ok: true, result: {} };
        } });
        expect(result).toMatchObject({ ok: true });
        if (publisherFails) {
            expect(removals).toEqual([]);
            expect(JSON.stringify(warnings.mock.calls)).not.toContain(privatePublicationError);
            expect(warnings).toHaveBeenCalledWith(expect.any(String), {
                code: 'automation_event_host_evidence_unavailable',
            });
        } else await vi.waitFor(() => expect(removals).toEqual([expect.objectContaining({
            workspace: associated ? expect.objectContaining({ workspaceId: 'workspace', rootPath: acceptedRoot }) : null,
            worktreePath: captured, originRunId: 'removal-workflow',
        })]));
        await vi.waitFor(async () => {
            const after = JSON.parse(await readFile(statePath, 'utf8'));
            expect(after.assignments[captured]).toBeUndefined();
            expect(after.assignments[retainedSibling]).toEqual(before.assignments[retainedSibling]);
        });
    } finally {
        await observation.dispose();
        await terminalSessions.dispose();
        await plugin.dispose();
        await rm(directory, { recursive: true, force: true });
    }
});
