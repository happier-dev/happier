import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { FILESYSTEM_BROWSER_ACTION_IDS_V1, FilesystemListDirectoryInputSchema } from '@happier-dev/protocol/actions/filesystemActionFamily';
import { DaemonFilesystemListDirectoryRequestSchema } from '@happier-dev/protocol/machines/fileBrowser';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { Socket } from 'socket.io-client';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { ScmWorkspaceWatchRequestSchema } from '@happier-dev/protocol/scm';
import { act } from 'react-test-renderer';
import { createElement, Fragment, memo, useState, type ReactElement } from 'react';
import { createHydratedPlainMachineFixture, createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { installOwnMachineApprovalReplayBoundary } from '@/dev/testkit/harness/approvalInbox';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { answerExternalActionAccountForHome, createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import type { ExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createEmptyActionAutomationPortV1 } from '../../../../../../packages/protocol/src/actions/executor/actionAutomationAdmission.testkit';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let homeSocket: Socket | undefined;
installDisconnectedServerSocketBoundary(socket => {
    homeSocket = socket;
});
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    spies: { prompt: async () => { filesystem.prompts += 1; await filesystem.promptGate; return filesystem.promptValue; },
        confirm: async () => { filesystem.prompts += 1; await filesystem.promptGate; return true; } },
}).module);
const filesystem = vi.hoisted(() => ({ paths: new Set<string>(), calls: [] as unknown[],
    response: { success: true } as unknown, error: null as unknown, nativeAsk: false,
    prompts: 0, promptValue: 'b', promptGate: null as Promise<void> | null,
    mutationGate: null as Promise<void> | null,
    fileBytes: null as Uint8Array | null, deliveredBytes: 0, carrierUnavailable: false,
    readGate: null as Promise<void> | null, placedFileRoot: null as string | null }));
// The finite carrier is the byte-network boundary. Real encryption, manifest
// verification, buffering, bounds and destination completion stay in the driver.
vi.mock('@/sync/domains/transfers/runtime/transferRuntime/plumbing/machineCarrierHttpLease', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/transfers/runtime/transferRuntime/plumbing/machineCarrierHttpLease')>(),
    resolveMachineCarrierRoute: async (_machineId: string, serverId: string) => filesystem.carrierUnavailable
        ? { kind: 'unavailable', error: 'Finite carrier unavailable', errorCode: 'machine_carrier_unavailable' }
        : ({
        kind: 'iroh_peer', serverId, carrierKind: 'browser_stream',
        acquire: async () => {
            const finiteAdmission = { homeId: 'srv_filesystem_action', accountId: 'account-a', grantId: 'verified-carrier-grant' };
            let sender: Awaited<ReturnType<typeof import('@/sync/domains/transfers/runtime/transferRuntime/plumbing/finiteTransferCrypto')['startFiniteTransfer']>> | undefined;
            return { kind: 'browser_stream', finiteAdmission, release: async () => {}, request: async (input: RequestInfo | URL, init?: RequestInit) => {
                const path = new URL(String(input)).pathname;
                const bytes = filesystem.fileBytes;
                if (!bytes) throw new Error('No fixture bytes');
                const hash = Buffer.from(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes).buffer)).toString('hex');
                if (path.endsWith('/open')) {
                    const { startFiniteTransfer } = await import('@/sync/domains/transfers/runtime/transferRuntime/plumbing/finiteTransferCrypto');
                    sender = await startFiniteTransfer({ context: { ...finiteAdmission, transferId: 'bounded-read', direction: 'download' },
                        manifest: { transferId: 'bounded-read', totalChunks: Math.ceil(bytes.length / (512 * 1024)), sizeBytes: bytes.length, manifestHash: `sha256:${hash}` },
                        recipientPublicKeyBase64: new Headers(init?.headers).get('x-happier-transfer-recipient-public-key') ?? '' });
                    return Response.json(sender.manifest);
                }
                const chunkMatch = /\/chunks\/(\d+)$/u.exec(path);
                if (chunkMatch) {
                    const sequence = Number(chunkMatch[1]);
                    const payload = bytes.slice(sequence * 512 * 1024, (sequence + 1) * 512 * 1024);
                    if (!sender) throw new Error('A chunk was requested before its manifest');
                    filesystem.deliveredBytes += payload.length;
                    return Response.json({ transferId: 'bounded-read', kind: 'chunk', sequence, payloadBase64: await sender.sealChunk(sequence, payload) });
                }
                return Response.json({ success: true });
            } };
        },
    }),
    rebaseMachineCarrierHttpEndpoint: () => { throw new Error('Browser stream must retain its carrier'); },
}));
const { holdNativeConfirmation } = await import('@/dev/testkit/harness/nativeConfirmation');
type FilesystemBoundaryRequest = { method: string; requestId?: string; serverId?: string; accountId?: string;
    machineId: string; signal?: AbortSignal | null;
    payload: { rootPath?: string; path?: string; from?: string; to?: string; offset?: number; length?: number; destination?: { destinationId: string };
        input?: { destination?: { destinationId: string } } } };

// The physical Machine filesystem remains the boundary for authenticated HTTP
// delivery, ordinary metadata RPCs and approved daemon replay.
async function receiveFilesystemRequest(request: FilesystemBoundaryRequest, invocation?: ExternalActionRequesterInvocationV1) {
        filesystem.calls.push(request);
        if (filesystem.error) throw filesystem.error;
        if (typeof filesystem.response === 'function') return filesystem.response(request);
        if (request.method === 'daemon.filesystem.writeFile' || request.method === 'daemon.filesystem.createDirectory') await filesystem.mutationGate;
        if (filesystem.fileBytes) {
            const bytes = filesystem.fileBytes;
            if (request.method === 'statFile') {
                if (filesystem.placedFileRoot && request.payload.rootPath !== filesystem.placedFileRoot) {
                    return { success: true, exists: false };
                }
                return { success: true, exists: true, kind: 'file', sizeBytes: bytes.length };
            }
            if (request.method === 'daemon.filesystem.readFile') {
                await filesystem.readGate;
                if (request.payload.length !== undefined) {
                    if (request.payload.length > 2_500_000) return { success: false, error: 'Requested range is too large to read' };
                    const offset = request.payload.offset ?? 0;
                    const range = bytes.slice(offset, offset + request.payload.length);
                    return { success: true, content: Buffer.from(range).toString('base64'), sizeBytes: bytes.length,
                        eof: offset + range.length >= bytes.length };
                }
                return bytes.length > 2_500_000
                    ? { success: false, error: 'File exceeds daemon inline read ceiling' }
                    : { success: true, content: Buffer.from(bytes).toString('base64') };
            }
            if (request.method === 'daemon.filesystem.download') {
                const hash = Buffer.from(await crypto.subtle.digest('SHA-256', Uint8Array.from(bytes).buffer)).toString('hex');
                const expiresAt = Date.now() + 60_000;
                return { success: true, status: 'accepted', operationId: 'bounded-read',
                    destinationId: (request.payload.destination ?? request.payload.input?.destination)?.destinationId,
                    prepared: { transferId: 'bounded-read', name: 'file', sizeBytes: bytes.length, manifestHash: `sha256:${hash}`, expiresAt,
                        endpointCandidates: [{ kind: 'http', url: 'http://127.0.0.1:46001/machine-transfers/direct/Ym91bmRlZC1yZWFk', expiresAt }] } };
            }
        }
        if (filesystem.nativeAsk) {
            // This is the receiving Machine boundary. Keep its strict origin
            // admission real: an uncorrelated RPC cannot create approval custody.
            const { buildApprovalExecutionOriginV1 } = await import('@happier-dev/protocol/actions/actionExecutor');
            const { ActionIdSchema } = await import('@happier-dev/protocol/actions/actionIds');
            const origin = buildApprovalExecutionOriginV1({ actionId: ActionIdSchema.parse(request.method), input: request.payload,
                targetSessionId: null, context: { surface: invocation?.surface ?? 'rpc', authority: invocation?.authority ?? 'present_user', serverId: request.serverId,
                    ...(invocation ? { actionCaller: invocation.caller } : {}),
                    runtimeAccountId: request.accountId, actionRequestId: request.requestId,
                    externalActionTarget: { kind: 'machine', machineId: request.machineId } } });
            return origin ? { kind: 'approval_request_created', artifactId: 'native-approval', actionId: request.method }
                : { ok: false, errorCode: 'approval_origin_unavailable', error: 'approval_origin_unavailable' };
        }
        if (filesystem.response && typeof filesystem.response === 'object'
            && ('ok' in filesystem.response && filesystem.response.ok === false
                || 'success' in filesystem.response && filesystem.response.success === false)) return filesystem.response;
        if (request.method === 'daemon.filesystem.createDirectory' && request.payload.path) filesystem.paths.add(request.payload.path);
        if (request.method === 'daemon.filesystem.rename' && request.payload.from && request.payload.to) {
            filesystem.paths.delete(request.payload.from); filesystem.paths.add(request.payload.to);
        }
        if (request.method === 'daemon.filesystem.delete' && request.payload.path) filesystem.paths.delete(request.payload.path);
        return filesystem.response;
}
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (request: FilesystemBoundaryRequest) => receiveFilesystemRequest(request),
}));
const { storage } = await import('@/sync/domains/state/storage');
const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
const { workspaceCreateDirectory } = await import('./directoryBrowsing');
const { workspaceListDirectory, workspaceGetDirectoryTree } = await import('./directoryBrowsing');
const { workspaceReadFile, workspaceWriteFile } = await import('./fileReadWrite');
const { workspaceRenamePath, workspaceDeletePath } = await import('./pathMetadataMutations');
type Target = Parameters<typeof workspaceCreateDirectory>[0];
const operations = [
    { actionId: 'daemon.filesystem.createDirectory' as const, run: (target: Target) => workspaceCreateDirectory(target, 'folder'), after: ['/repo/a', '/repo/folder'] },
    { actionId: 'daemon.filesystem.rename' as const, run: (target: Target) => workspaceRenamePath(target, { from: 'a', to: 'b', overwrite: false }), after: ['/repo/b'] },
    { actionId: 'daemon.filesystem.delete' as const, run: (target: Target) => workspaceDeletePath(target, { path: 'a', recursive: false }), after: [] },
];
let serverId: string;
// Every fixture target addresses its Home explicitly, as file search requires.
let target: Target & WorkspaceScopeBase;
let accountScope: ServerAccountScope;
beforeEach(async () => {
    await homes.reset(); await loadSyncSingletonForTests();
    serverId = await homes.addHome({ name: 'Filesystem Home', serverUrl: 'https://filesystem-action.test',
        serverIdentityId: 'srv_filesystem_action', accountId: 'account-a', currentAccount: true });
    await installOwnMachineApprovalReplayBoundary({ harness: homes, serverId, accountId: 'account-a', machineId: 'machine-a' });
    const { getActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
    for (const actionId of ['daemon.filesystem.readFile', 'daemon.filesystem.writeFile', 'daemon.filesystem.createDirectory',
        'daemon.filesystem.rename', 'daemon.filesystem.delete', 'daemon.filesystem.listDirectory',
        'daemon.filesystem.getDirectoryTree', 'daemon.filesystem.upload', 'daemon.filesystem.download', FILESYSTEM_BROWSER_ACTION_IDS_V1.listFiles, 'projects.open'] as const) {
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl: 'https://filesystem-action.test',
            serverIdentityId: 'srv_filesystem_action', accountId: 'account-a', machineId: 'machine-a', actionId, tokenEpoch: 0,
            ...(actionId === 'projects.open' ? { requesterInvocation: 'optional' as const } : {}),
            failure: result => {
                const failure = ActionExecuteFailureSchema.safeParse(result);
                return failure.success ? failure.data : null;
            },
            execute: async (input, context) => {
                if (actionId !== 'projects.open') expect(context.invocation).toMatchObject({ surface: 'ui', authority: 'present_user', caller: { kind: 'host' } });
                return await receiveFilesystemRequest({ method: getActionSpec(actionId).bindings?.rpcMethod ?? actionId,
                    requestId: context.requestId, serverId, accountId: 'account-a', machineId: 'machine-a',
                    signal: context.signal, payload: input as FilesystemBoundaryRequest['payload'] }, context.invocation)
                    // The receiving daemon reports its RPC failure as the Action's execution failure.
                    .catch((error: unknown) => ({ ok: false, errorCode: readRpcErrorCode(error) ?? 'action_failed',
                        error: error instanceof Error ? error.message : String(error) }));
            },
        });
        homes.answer(serverId, '/v1/machines', { body: [boundary.machine] });
        homes.answer(serverId, 'GET /v1/machines/machine-a', { body: { machine: boundary.machine } });
        for (const path of [`/v1/actions/${actionId}/execution-authorization`, `/v1/actions/${actionId}`]) {
            homes.answer(serverId, path, { select: async (_input, request) => {
                const response = await boundary.handle(new URL(request.url), request.init);
                if (!response) throw new Error(`Unhandled filesystem HTTP boundary: ${request.url}`);
                return { status: response.status, body: await response.json() };
            } });
        }
    }
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer({ token: homes.findByServerUrl('https://filesystem-action.test')!.token! });
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const restoredScope = getActiveServerAccountScope();
    if (!restoredScope) throw new Error('Expected restored filesystem Account');
    accountScope = restoredScope;
    target = { serverId, machineId: 'machine-a', rootPath: '/repo' };
    filesystem.paths.clear(); filesystem.paths.add('/repo/a'); filesystem.calls.length = 0;
    filesystem.response = { success: true }; filesystem.error = null; filesystem.nativeAsk = false;
    filesystem.prompts = 0; filesystem.promptValue = 'b'; filesystem.promptGate = null;
    filesystem.fileBytes = null; filesystem.deliveredBytes = 0; filesystem.carrierUnavailable = false; filesystem.placedFileRoot = null;
    filesystem.mutationGate = null; filesystem.readGate = null;
});
afterEach(async () => {
    vi.useRealTimers();
    await standardCleanup();
    const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
    await disconnectActiveServerConnection(); await homes.reset();
});

describe('shared workspace filesystem Action admission', () => {
    it('acknowledges a managed write only to readers of that guest', async () => {
        const { subscribeAcknowledgedWorkspaceFileWrites } = await import('@/sync/domains/workspaces/files/workspaceFileAcknowledgements');
        const workspace = { v: 2 as const, kind: 'managed' as const, serverId: target.serverId,
            workspaceId: 'attached-checkout', managedId: 'native-guest',
            controller: { machineId: target.machineId, installationId: 'installed-controller' }, rootPath: target.rootPath };
        const guest = { ...target, accountId: accountScope.accountId, workspace };
        const writes: Record<'guest' | 'controller', Array<string | null>> = { guest: [], controller: [] };
        const disposes = [
            subscribeAcknowledgedWorkspaceFileWrites(guest, 'file.txt', write => writes.guest.push(write.hash)),
            subscribeAcknowledgedWorkspaceFileWrites({ ...target, accountId: accountScope.accountId }, 'file.txt', write => writes.controller.push(write.hash)),
        ];
        try {
            filesystem.response = { success: true, hash: 'a'.repeat(64) };
            expect(await workspaceWriteFile({ kind: 'managed', workspace }, 'file.txt', 'changed')).toMatchObject({ success: true });
            expect(writes).toEqual({ guest: ['a'.repeat(64)], controller: [] });
        } finally { disposes.forEach(dispose => dispose()); }
    });

    it('reads the managed Project root once and one directory per Files tree expansion', async () => {
        const { useWorkspaceRepositoryTreeBrowser } = await import('@/hooks/workspaces/files/useWorkspaceRepositoryTreeBrowser');
        const workspace = { v: 2, kind: 'managed', serverId, workspaceId: 'tree-expansion-project', managedId: 'native-guest',
            controller: { machineId: target.machineId, installationId: 'installed-controller' }, rootPath: target.rootPath } as const;
        const scope = { ...target, workspace };
        filesystem.response = (request: FilesystemBoundaryRequest) => ({
            success: true,
            entries: request.payload.path === workspace.rootPath
                ? [{ name: 'docs', type: 'directory' }, { name: 'src', type: 'directory' }]
                : [{ name: 'lib', type: 'directory' }, { name: 'index.ts', type: 'file' }],
        });
        const homeRequestsBeforeOpen = homes.requests.length;
        const tree = await renderHook(() => useWorkspaceRepositoryTreeBrowser({ scope, enabled: true }));
        try {
            const expectDirectories = (paths: string[]) => {
                expect(filesystem.calls).toEqual(paths.map(path => expect.objectContaining({
                    method: RPC_METHODS.LIST_DIRECTORY,
                    machineId: workspace.controller.machineId,
                    payload: { workspace, rootPath: workspace.rootPath, path, includeGitIgnore: true },
                })));
                const actionPath = `/v1/actions/${FILESYSTEM_BROWSER_ACTION_IDS_V1.browseDirectory}`;
                // This own-Machine fixture uses the admitted Machine RPC carrier.
                expect(homes.requests.slice(homeRequestsBeforeOpen).filter(request =>
                    request.method === 'POST' && request.path === actionPath)).toHaveLength(0);
            };
            const rows = () => tree.getCurrent().nodes.map(node => node.path);
            await vi.waitFor(() => expect(rows()).toEqual(['docs', 'src']));
            expectDirectories([workspace.rootPath]);
            await act(async () => { await tree.getCurrent().toggleDirectory('src'); });
            await vi.waitFor(() => expect(rows()).toEqual(['docs', 'src', 'src/lib', 'src/index.ts']));
            expectDirectories([workspace.rootPath, `${workspace.rootPath}/src`]);
        } finally {
            await tree.unmount();
        }
    });

    it.each(['restart', 'reconnect'] as const)('recovers demanded managed Files and Git after controller %s', async (scenario) => {
        const { clearMachineRequestReachabilityForMachine, recordMachineRequestFailed } =
            await import('@/sync/domains/machines/reachability/machineReachability');
        const { useWorkspaceRepositoryTreeBrowser } = await import('@/hooks/workspaces/files/useWorkspaceRepositoryTreeBrowser');
        const { ScmStatusSync } = await import('@/scm/scmStatusSync');
        const { rootPath } = target;
        const workspace = { v: 2, kind: 'managed', serverId, workspaceId: `${scenario}-project`, managedId: 'native-guest',
            controller: { machineId: target.machineId, installationId: 'installed-controller' }, rootPath } as const;
        const scope = { ...target, workspace };
        const account = accountScope;
        let epoch = scenario === 'restart' ? 'starting' : 'before';
        const methods: string[] = [];
        let disconnectWatch: () => void = () => {};
        let completeStartup: () => void = () => {};
        const controllerReady = new Promise<void>(resolve => { completeStartup = resolve; });
        filesystem.response = async (request: FilesystemBoundaryRequest) => {
            methods.push(request.method);
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
                if (epoch === 'offline') return { success: false, errorCode: 'BACKEND_UNAVAILABLE', actionErrorCode: 'admission_unavailable' };
                return { success: true, snapshot: { projectKey: rootPath, fetchedAt: Date.now(),
                    repo: { isRepo: true, rootPath }, branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
                    stashCount: 0, hasConflicts: false, entries: [],
                    totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0,
                        includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 } } };
            }
            if (request.method === RPC_METHODS.SCM_WORKSPACE_WATCH) {
                const observation = ScmWorkspaceWatchRequestSchema.parse(request.payload);
                expect(observation.workspace).toEqual(scope.workspace);
                if (!observation.observationOnly && observation.sinceRevision === undefined) {
                    if (epoch === 'starting') await controllerReady;
                    return { status: 'ready', revision: epoch === 'before' ? 1 : 2 };
                }
                return await new Promise(resolve => {
                    disconnectWatch = () => resolve({ status: 'unavailable', reason: { code: 'target_unavailable', message: 'offline' } });
                    request.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true });
                });
            }
            throw new Error(`Unexpected RPC ${request.method}`);
        };
        await answerExternalActionAccountForHome(homes, serverId, {
            machineId: workspace.controller.machineId, tokenEpoch: 0,
            actionId: 'daemon.filesystem.listDirectory',
            failure: result => {
                const failure = ActionExecuteFailureSchema.safeParse(result);
                return failure.success ? failure.data : null;
            },
            execute: input => {
                methods.push('daemon.filesystem.listDirectory');
                const list = FilesystemListDirectoryInputSchema.parse(input);
                expect(list.workspace).toEqual(scope.workspace);
                if (epoch === 'starting') return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
                return { success: true, entries: [{ name: `${epoch}.txt`, type: 'file' }] };
            },
        });
        const syncer = new ScmStatusSync();
        await syncer.getWorkspaceSync(scope).invalidateAndAwait();
        const release = syncer.retainAutoRefresh({ scope, intervalMs: 0, refreshOnRetain: false });
        const tree = await renderHook(() => useWorkspaceRepositoryTreeBrowser({ scope, enabled: true }));
        try {
            const readError = () => storage.getState().getWorkspaceScmSnapshotError(scope);
            const names = () => tree.getCurrent().nodes.map(node => node.name);
            if (scenario === 'restart') {
                await vi.waitFor(() => expect(tree.getCurrent().rootErrorCode).toBe('admission_unavailable'));
                expect(readError()).toBeNull();
                expect(methods.filter(method => method === 'daemon.filesystem.listDirectory')).toHaveLength(1);
                epoch = 'after';
                completeStartup();
                await vi.waitFor(() => {
                    expect(tree.getCurrent().rootError).toBeNull();
                    expect(names()).toEqual(['after.txt']);
                });
                expect(methods.filter(method => method === 'daemon.filesystem.listDirectory')).toHaveLength(2);
                expect(methods.filter(method => method === RPC_METHODS.SCM_WORKSPACE_WATCH)).toHaveLength(3);
                return;
            }
            await vi.waitFor(() => {
                expect(tree.getCurrent().rootError, methods.join(', ')).toBeNull();
                expect(names(), methods.join(', ')).toEqual(['before.txt']);
                expect(methods.filter(method => method === RPC_METHODS.SCM_WORKSPACE_WATCH)).toHaveLength(3);
                expect(methods.filter(method => method === RPC_METHODS.SCM_STATUS_SNAPSHOT)).toHaveLength(2);
            });
            epoch = 'offline';
            recordMachineRequestFailed({ ...account, machineId: scope.machineId });
            disconnectWatch();
            await vi.waitFor(() => expect(readError()).toMatchObject({ errorCode: 'target_unavailable' }));
            expect(names()).toEqual(['before.txt']);
            const offlineCallCount = methods.length;
            clearMachineRequestReachabilityForMachine(account, 'different-controller');
            await Promise.resolve();
            expect(methods).toHaveLength(offlineCallCount);

            epoch = 'after';
            clearMachineRequestReachabilityForMachine(account, scope.machineId);
            await vi.waitFor(() => {
                expect(readError()).toBeNull();
                expect(names()).toEqual(['after.txt']);
                expect(storage.getState().getWorkspaceScmSnapshot(scope)?.branch.head).toBe('main');
            });
            expect(methods.slice(offlineCallCount).filter(method => method === RPC_METHODS.SCM_STATUS_SNAPSHOT)).toHaveLength(1);
            expect(methods.slice(offlineCallCount).filter(method => method === RPC_METHODS.SCM_WORKSPACE_WATCH)).toHaveLength(3);
        } finally {
            completeStartup();
            release();
            await tree.unmount();
        }
        const releasedCallCount = methods.length;
        clearMachineRequestReachabilityForMachine(account, scope.machineId);
        await Promise.resolve();
        expect(methods).toHaveLength(releasedCallCount);
    });

    it.each(['controller reconnect', 'slow replacement watch', 'Start', 'ordinary Session Start', 'Code press',
        'composer Files press', 'composer Files provider refusal', 'refused press', 'other custodian', 'Ask first', 'vendor Stop in Changes',
        'Project Files native approval', 'Session Files native approval', 'Workflow native approval',
        'Code re-entry while Starting', 'pending inventory', 'denied inventory', 'failed inventory', 'missing inventory row',
        'sleeping listing before inventory'] as const)('settles presented remote workspace reads after %s', async journey => {
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        const { recordMachineRequestFailed } = await import('@/sync/domains/machines/reachability/machineReachability');
        const { useWorkspaceRepositoryTreeBrowser } = await import('@/hooks/workspaces/files/useWorkspaceRepositoryTreeBrowser');
        const { useWorkspaceEntryHistory } = await import('@/hooks/workspaces/files/useWorkspaceEntryHistory');
        const { useWorkspaceScmSnapshotController } = await import('@/hooks/workspaces/scm/useWorkspaceScmSnapshotController');
        const { encodePlainMachineStoredContent } = await import('@happier-dev/protocol/machines/machineStoredContent');
        const { resolveServerScopedMachine } = await import('@/sync/domains/machines/resolveServerScopedMachine');
        const { useWorkspaceScmRecoveryInFlight } = await import('@/sync/store/scmHooks');
        const { useManagedWorkspaceStart } = await import('@/components/settings/machines/managed/useManagedWorkspaceStart');
        const { ManagedMachinePublicFullV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { ManagedWorkspaceStartScope, SessionWorkspaceStartScope } =
            await import('@/components/workspaces/reachability/ManagedWorkspaceStartScope');
        const { usePresentedDetailNavigation, selectPresentedDetailNavigationItem } = await import('@/components/appShell/rightSidebar/usePresentedDetailNavigation');
        const { useMountedScopeActionCommand } = await import('@/components/approvals/useMountedScopeActionCommand');
        const { rootPath, machineId } = target;
        const homeId = 'srv_filesystem_action';
        const providerRefuses = journey === 'composer Files provider refusal';
        const composer = journey === 'composer Files press' || providerRefuses;
        const workflowApproval = journey === 'Workflow native approval';
        const nativeApproval = journey === 'Project Files native approval' || journey === 'Session Files native approval' || workflowApproval;
        const ordinarySession = journey === 'ordinary Session Start' || composer || journey === 'Session Files native approval' || workflowApproval;
        const enrolledScope = { ...target, machineId: 'enrolled-guest' };
        const refused = journey === 'refused press';
        const otherCustodian = journey === 'other custodian';
        const askFirst = journey === 'Ask first';
        const sleepingListing = journey === 'sleeping listing before inventory';
        const pendingInventory = journey === 'pending inventory' || sleepingListing;
        const deniedInventory = journey === 'denied inventory';
        const failedInventory = journey === 'failed inventory';
        const missingInventory = journey === 'missing inventory row';
        const inventoryUnavailable = pendingInventory || deniedInventory || failedInventory || missingInventory;
        const inventoryGate = createDeferred<void>();
        const inventoryPath = '/v1/machines/managed/actions/get';
        const { MANAGED_POWER_SET_ACTION_ID_V1 } = await import('@happier-dev/protocol/machines/managed/actionIdsV1');
        const fromPress = journey === 'Code press' || composer || refused || otherCustodian || askFirst;
        const startsStopped = journey === 'Start' || ordinarySession || fromPress || nativeApproval;
        const changesOnly = journey === 'vendor Stop in Changes';
        const slowReplacementWatch = journey === 'slow replacement watch';
        const entersDuringStart = journey === 'Code re-entry while Starting';
        const workspace = { v: 2, kind: 'managed', serverId: homeId, workspaceId: 'restarted-project', managedId: 'native-guest',
            controller: { machineId, installationId: 'test-installation' }, rootPath } as const;
        const scope = { ...target, workspace };
        const headOid = 'a'.repeat(40);
        const now = Date.now();
        const before = { status: 'running' as const, runtimeId: 'previous-runtime', pid: 1, startedAt: now - 1000 };
        const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: accountScope.accountId, machine: { active: true, activeAt: now,
            installationId: workspace.controller.installationId, daemonState: before, daemonStateVersion: 1, presenceProtocolVersion: 1 } });
        const enrolled = createHydratedPlainMachineFixture({ id: enrolledScope.machineId, accountId: accountScope.accountId,
            machine: { active: false, managedMachineRef: { homeId, managedId: workspace.managedId } } });
        storage.getState().applyMachines(ordinarySession ? [machine, enrolled] : [machine], false,
            { sourceServerId: serverId, sourceAccountId: accountScope.accountId });
        if (ordinarySession) {
            const row = { ...createPlainMachineRowFixture({ id: enrolled.id, accountId: accountScope.accountId, machine: enrolled }),
                managedMachineRef: enrolled.managedMachineRef };
            homes.answer(serverId, 'GET /v1/machines/enrolled-guest', { body: { machine: row } });
            homes.answer(serverId, 'GET /v1/machines', { body: [
                createPlainMachineRowFixture({ id: machineId, accountId: accountScope.accountId, machine }), row,
            ] });
            const session = createSessionFixture({ id: 'session-files', serverId,
                metadata: { machineId: enrolled.id, path: rootPath, host: 'guest' } });
            storage.setState(state => ({ sessions: { ...state.sessions, [session.id]: session },
                sessionListRowsByServerId: { ...state.sessionListRowsByServerId,
                    [serverId]: { [session.id]: buildSessionListRenderableFromSession(session) } } }));
        }
        expect(apiSocket.getMachineRequestScope()).toMatchObject(accountScope);
        const push = (event: string, data: unknown) => {
            const listeners = homeSocket?.listenersAny() ?? [];
            expect(listeners.length).toBeGreaterThan(0);
            for (const listener of listeners) listener(event, data);
        };
        const pushPresence = (active: boolean) => push('ephemeral', {
            type: 'machine-activity', id: machineId, active, activeAt: Date.now(),
            ...(active ? { reconnected: true } : {}),
        });

        type Phase = 'before' | 'offline' | 'authenticating' | 'ready' | 'stopped' | 'starting';
        let phase: Phase = startsStopped || sleepingListing ? 'stopped' : entersDuringStart ? 'starting' : 'before';
        let recoveryCanList = false;
        const replacementWatch = createDeferred<void>();
        let startAccepted = entersDuringStart;
        let startRefused = false;
        let powerRequests = 0;
        let directoryReads = 0;
        const starts: Phase[] = [];
        const provider = providerRefuses ? { pluginId: 'happier.machine.e2b', localId: 'e2b' }
            : { pluginId: 'happier.machine.coder', localId: 'coder' };
        const stopped = ManagedMachinePublicFullV1Schema.parse({
            id: workspace.managedId, homeId, custodianAccountId: otherCustodian ? 'account-b' : accountScope.accountId,
            ...(providerRefuses ? { homeStop: true } : { controller: workspace.controller }),
            ...(ordinarySession ? { enrolledMachineId: enrolledScope.machineId } : {}),
            allocation: 'bound', creationState: 'active', desired: 'stop', desiredWhen: 'now', intentRevision: 3,
            launch: { provider, schemaVersion: 1, name: 'Guest', choices: {} },
            resource: { contributionRef: provider, schemaVersion: 1, value: providerRefuses ? { sandboxId: 'native' } : { workspaceId: 'native' } },
            workspaceAttachment: { os: 'linux', arch: 'x64', home: '/guest' },
            retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { availability: 'present', observedAt: 1, power: 'stopped' },
        });
        if (missingInventory) {
            homes.answer(serverId, inventoryPath, { status: 404, body: { code: 'managed_not_found' } });
        } else if (deniedInventory || failedInventory) {
            homes.answer(serverId, inventoryPath, deniedInventory
                ? { status: 403, body: { code: 'permission_denied' } }
                : { status: 400, body: { code: 'managed_request_failed' } });
        } else if (startsStopped || entersDuringStart || changesOnly || pendingInventory) {
            homes.answer(serverId, inventoryPath, { select: async () => {
                if (pendingInventory) await inventoryGate.promise;
                return { body: {
                    ...stopped, ...(startRefused ? { intentRevision: 5, startRefusal: 'provider_unavailable' }
                        : startAccepted ? { desired: 'start', intentRevision: 4 } : {}),
                    ...(!providerRefuses && startAccepted && phase === 'starting' ? { submittedNativeEffect: { intent: 'start', requestId: 'pending-start',
                        intentRevision: 4, controller: workspace.controller } } : {}),
                    observation: { ...stopped.observation, observedAt: startAccepted ? 2 : 1,
                        power: phase === 'before' || phase === 'ready' ? 'running' : 'stopped' },
                } };
            } });
        }
        const approvalArtifactId = 'native-start-approval';
        let pendingApproval: import('@happier-dev/protocol/approvals/approvalRequestV1').ApprovalRequestV2 | undefined;
        const { createArtifactBodyUpdateFixture, createPlainArtifactHttpFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { approvalArtifactBodyMatchesHeaderV1, buildApprovalRequestArtifactHeaderV1 } = await import('@happier-dev/protocol/approvals/approvalArtifactHeaderV1');
        const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
        function writeNativeApproval(request: NonNullable<typeof pendingApproval>, version: number) {
            const header = buildApprovalRequestArtifactHeaderV1(ApprovalRequestV2Schema.parse(request));
            const body = JSON.stringify(request);
            expect(approvalArtifactBodyMatchesHeaderV1(header, body)?.family).toBe('built_in');
            const row = createPlainArtifactHttpFixture({ id: approvalArtifactId, title: null, header, body,
                headerVersion: version, bodyVersion: version, seq: version, createdAt: now, updatedAt: request.updatedAtMs,
                isDecrypted: true }, accountScope.accountId);
            homes.artifacts(serverId).replaceStoredRow(row);
            return row;
        }
        if (workflowApproval) homes.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [stopped] } });
        if (providerRefuses) {
            homes.answer(serverId, 'POST /v1/machines/managed/controller/admit-control', { select: input => {
                expect(input).toMatchObject({ action: MANAGED_POWER_SET_ACTION_ID_V1,
                    input: { homeId, managedId: stopped.id, intent: 'resume', when: 'now', expectedRevision: 3 } });
                powerRequests++;
                startAccepted = true;
                phase = 'starting';
                return { body: { machine: { ...stopped, desired: 'start', intentRevision: 4 }, replayed: false } };
            } });
        } else if (startsStopped) {
            const startPower = (input: unknown) => {
                powerRequests++;
                expect(input).toEqual({ homeId, managedId: stopped.id, intent: 'start', when: 'now', expectedRevision: 3 });
                if (refused) return { kind: 'refused', code: 'permission_denied' };
                startAccepted = true;
                phase = 'starting';
                return { kind: 'accepted', managedId: stopped.id, intentRevision: 4 };
            };
            const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
            // The installed controller owns the saved Ask. Substitute its provider effect at the HTTP boundary.
            const receiver = askFirst ? createActionExecutor({
                actionAutomations: createEmptyActionAutomationPortV1(accountScope.accountId),
                readActionsSettings: () => storage.getState().settings.actionsSettingsV1,
                managedMachineAction: async ({ input }) => startPower(input),
            }) : null;
            await answerExternalActionAccountForHome(homes, serverId, {
                ...workspace.controller, actionId: MANAGED_POWER_SET_ACTION_ID_V1, tokenEpoch: 0, requesterInvocation: 'optional',
                failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
                execute: async (input, { target: controller, requestId, invocation }) => {
                    if (nativeApproval) {
                        if (!requestId) throw new Error('Missing native Start approval request ID');
                        powerRequests++;
                        expect(input).toEqual({ homeId, managedId: stopped.id, intent: 'start', when: 'now', expectedRevision: 3 });
                        pendingApproval = { v: 2, status: 'open', createdAtMs: now, updatedAtMs: now,
                            createdBy: { surface: 'system' }, requestedSurface: 'ui', actionId: MANAGED_POWER_SET_ACTION_ID_V1,
                            actionArgs: input, summary: 'Start Guest',
                            executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
                                serverId, serverIdentityId: homeId, accountId: accountScope.accountId,
                                actionId: MANAGED_POWER_SET_ACTION_ID_V1, requestId } };
                        writeNativeApproval(pendingApproval, 1);
                        return { kind: 'approval_request_created', artifactId: approvalArtifactId, actionId: MANAGED_POWER_SET_ACTION_ID_V1 };
                    }
                    if (!receiver) return startPower(input);
                    const result = await receiver.execute(MANAGED_POWER_SET_ACTION_ID_V1, input, {
                        surface: 'ui', authority: 'present_user', actionCaller: invocation?.caller ?? { kind: 'host' },
                        interactivePresentation: 'unavailable', presentUserConfirmation: invocation?.presentUserConfirmation,
                        serverId: homeId, serverIdentityId: homeId, runtimeAccountId: accountScope.accountId,
                        actionRequestId: requestId, externalActionTarget: controller,
                    });
                    return result.ok ? result.result : result;
                },
            });
        }
        const stoppedCode = () => phase === 'starting' && entersDuringStart ? 'coder_agent_unavailable'
            : phase === 'stopped' || phase === 'starting' ? 'managed_power_required' : 'admission_unavailable';
        const powerChanged = () => publishHomeAccountChange(serverId, [stopped.id], {
            feedPageConsumed: true, changeKinds: ['account'], managedMachineChangedIds: [stopped.id],
        });
        let stopWatch: () => void = () => {};
        let releaseReads!: () => void;
        const holdRecoveryReads = new Promise<void>(resolve => { releaseReads = resolve; });
        let stopReadCount = 0;
        filesystem.response = async (request: FilesystemBoundaryRequest) => {
            const isReady = phase === 'before' || phase === 'ready';
            if (ordinarySession && request.method === RPC_METHODS.LIST_DIRECTORY) {
                directoryReads++;
                expect(request.machineId).toBe(enrolled.id);
                expect(request.payload).toMatchObject({ rootPath, path: rootPath });
                expect(isReady).toBe(true);
                return { success: true, entries: [{ name: `${phase}.txt`, type: 'file' }] };
            }
            if (request.method === RPC_METHODS.SCM_WORKSPACE_WATCH) {
                const observation = ScmWorkspaceWatchRequestSchema.parse(request.payload);
                expect(observation.workspace).toEqual(workspace);
                const unavailable = { status: 'unavailable', reason: { code: 'target_unavailable', message: 'controller unavailable' } };
                if (!isReady) return unavailable;
                if (!observation.observationOnly && observation.sinceRevision === undefined) {
                    starts.push(phase);
                    if (phase === 'ready' && journey === 'controller reconnect') {
                        if (!recoveryCanList) return { status: 'unavailable',
                            reason: { code: 'project_account_rows_changed', message: 'Project Account rows changed during admission' } };
                        await replacementWatch.promise;
                    }
                    if (phase === 'ready' && slowReplacementWatch) await replacementWatch.promise;
                    return { status: 'ready', revision: phase === 'before' ? 1 : 2 };
                }
                return await new Promise(resolve => {
                    if (observation.observationOnly) stopWatch = () => resolve(changesOnly ? { status: 'unavailable',
                        reason: { code: 'holder_disconnected', message: 'Guest observation ended' } } : unavailable);
                    request.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true });
                });
            }
            if (request.method === RPC_METHODS.SCM_HISTORY_ENTRIES) {
                if (!isReady) return { success: false, errorCode: 'BACKEND_UNAVAILABLE', actionErrorCode: stoppedCode() };
                return { success: true, headOid, entries: [{ path: 'sentinel.txt', kind: 'commit',
                    commit: { oid: headOid, subject: 'guest commit', authorName: 'Guest', committedAt: 1 } }] };
            }
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
                if (phase === 'stopped' && changesOnly) {
                    stopReadCount++;
                    await holdRecoveryReads;
                }
                if (phase === 'ready') await holdRecoveryReads;
                if (!isReady) return { success: false, errorCode: 'BACKEND_UNAVAILABLE', actionErrorCode: stoppedCode() };
                return { success: true, snapshot: { projectKey: rootPath, fetchedAt: Date.now(),
                    repo: { isRepo: true, rootPath }, branch: { head: 'main', headOid, upstream: null, ahead: 0, behind: 0, detached: false },
                    stashCount: 0, hasConflicts: false, entries: [],
                    totals: { includedFiles: 0, pendingFiles: 0, untrackedFiles: 0, includedAdded: 0,
                        includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0 } } };
            }
            throw new Error(`Unexpected RPC ${request.method}`);
        };
        await answerExternalActionAccountForHome(homes, serverId, {
            machineId, installationId: workspace.controller.installationId, tokenEpoch: 0, actionId: 'daemon.filesystem.listDirectory',
            ...(ordinarySession ? { additionalMachines: [{ machineId: enrolled.id, installationId: 'guest-installation' }] } : {}),
            failure: result => {
                const failure = ActionExecuteFailureSchema.safeParse(result);
                return failure.success ? failure.data : null;
            },
            execute: async (input, { target: destination }) => {
                directoryReads++;
                const request = FilesystemListDirectoryInputSchema.parse(input);
                if (ordinarySession) {
                    expect(destination.machineId).toBe(enrolled.id);
                    expect(request).toMatchObject({ rootPath, path: rootPath });
                    expect(request.workspace).toBeUndefined();
                } else expect(request.workspace).toEqual(workspace);
                if (phase !== 'before' && !(phase === 'ready' && recoveryCanList)) {
                    const errorCode = stoppedCode();
                    return { ok: false, errorCode, error: errorCode };
                }
                return { success: true, entries: [{ name: `${phase}.txt`, type: 'file' }] };
            },
        });
        if (fromPress || ordinarySession || inventoryUnavailable || nativeApproval) {
            const readCounts = () => ({
                directoryReads,
                checkoutReads: (filesystem.calls as FilesystemBoundaryRequest[]).filter(call => call.method === RPC_METHODS.LIST_DIRECTORY
                    || call.method === RPC_METHODS.SCM_STATUS_SNAPSHOT || call.method === RPC_METHODS.SCM_WORKSPACE_WATCH
                    || call.method === RPC_METHODS.SCM_HISTORY_ENTRIES).length,
            });
            let readsBeforePress = readCounts();
            const expectNoReads = () => expect(readCounts()).toEqual(readsBeforePress);
            const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
            const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
            const { useSessionFilePaneNavigation } = await import('@/components/sessions/panes/useSessionFileDetailsOpener');
            const { ManagedWorkspaceFilesBoundary } = await import('@/components/workspaces/reachability/ManagedWorkspaceStoppedState');
            const { useWorkspaceStartPresentation } = await import('@/components/workspaces/reachability/ManagedWorkspaceStartScope');
            const { RepositoryTreeRootErrorState } = await import('@/components/workspaces/files/repositoryTree/RepositoryTreeRootErrorState');
            const { useProjectShellCheckout } = await import('@/components/projects/shell/ProjectShellHeaderHost');
            const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
            const { Pressable, Text } = await import('react-native');
            const { t } = await import('@/text');
            const powerScope = ordinarySession ? enrolledScope : { ...scope, serverId: workspace.serverId };
            const { workspaceId: id, ...workspaceRef } = workspace;
            const checkout = { ...workspaceRef, id, createdAtMs: 1 };
            const paneId = 'test-files-pane';
            const code = { id: 'code', title: 'Code', icon: 'code', disabledReason: null, phonePlacement: 'none', phoneOrder: 0,
                navigation: { kind: 'page', page: 'code', desktop: 'tabs' } } as const;
            function Tree() {
                const tree = useWorkspaceRepositoryTreeBrowser({ scope: powerScope, enabled: true });
                useWorkspaceScmSnapshotController(ordinarySession || inventoryUnavailable ? null : powerScope);
                if (sleepingListing && tree.rootErrorCode) return createElement(RepositoryTreeRootErrorState, {
                    error: tree.rootErrorCode, workspaceScope: powerScope, machineName: 'Guest', onRetry: () => {},
                });
                return createElement(Text, { testID: 'ready-listing', accessibilityHint: tree.rootErrorCode ?? undefined },
                    tree.nodes.map(node => node.name).join());
            }
            function Header() {
                const { branch } = useProjectShellCheckout({ workspaceRef: checkout, activeRootPath: rootPath,
                    onSelectRootPath() {}, selection: { kind: 'builtin', page: 'code' } });
                return createElement(Text, { testID: 'checkout-branch' }, branch);
            }
            let powerConsumerRenders = 0;
            const PowerConsumer = memo(function PowerConsumer() {
                powerConsumerRenders++;
                const power = useWorkspaceStartPresentation();
                return power?.stopped ? createElement(Text, { testID: 'known-off' }) : null;
            });
            function Page({ restored }: { restored: boolean }) {
                const [page, selectPage] = useState(restored ? 'code' : 'overview');
                const pane = useAppPaneScope(paneId, state => state?.right.activeTabId);
                const navigation = usePresentedDetailNavigation({ pageKind: 'project', identity: 'test-project',
                    scope: accountScope, items: [code], activeId: page, phone: false, presented: true, selectPage });
                const execute = useMountedScopeActionCommand(accountScope);
                const { openFilesFromComposer } = useSessionFilePaneNavigation({ scopeId: paneId, sessionId: 'session-files', serverId });
                return createElement(Fragment, null,
                    createElement(PowerConsumer),
                    !ordinarySession && page === 'code' ? createElement(Header) : null,
                    createElement(Pressable, { testID: 'open-code', onPress: () => selectPresentedDetailNavigationItem(execute,
                        { items: [code], readColumn: navigation.readColumn }, 'code') }),
                    createElement(Pressable, { testID: 'open-composer-files', onPress: openFilesFromComposer }),
                    page === 'code' || pane.scopeState === 'files' ? createElement(ManagedWorkspaceFilesBoundary,
                        { scope: powerScope, workspaceName: 'Guest', children: createElement(Tree) }) : null);
            }
            const layout = (restored: boolean) => {
                const children = createElement(Page, { restored });
                return createElement(AppPaneProvider, null, ordinarySession
                    ? createElement(SessionWorkspaceStartScope, { sessionId: 'session-files', serverId, children })
                    : createElement(ManagedWorkspaceStartScope, { scope: powerScope, children }));
            };
            if (inventoryUnavailable) {
                const screen = await renderScreen(layout(true));
                try {
                    await vi.waitFor(() => expect(homes.requestsFor(inventoryPath).length).toBeGreaterThan(0));
                    expect(screen.findByTestId('known-off')).toBeNull();
                    if (sleepingListing) {
                        await vi.waitFor(() => expect(screen.findByType(SurfaceStateCard).props).toMatchObject({
                            testID: 'repository-tree-root-error', reason: t('files.pane.managedStoppedReason'), action: undefined,
                        }));
                        await act(async () => { inventoryGate.resolve(); });
                        await vi.waitFor(() => expect(screen.findByType(SurfaceStateCard).props.action?.label)
                            .toBe(t('managedMachines.actions.start')));
                    } else {
                        await vi.waitFor(() => expect(screen.findByTestId('ready-listing')?.props.children).toBe('before.txt'));
                        await vi.waitFor(() => expect(screen.findByTestId('checkout-branch')?.props.children).toBe('main'));
                    }
                    expect(directoryReads).toBeGreaterThan(0);
                    expect(homes.requestsFor(`/v1/actions/${MANAGED_POWER_SET_ACTION_ID_V1}`)).toHaveLength(0);
                } finally {
                    inventoryGate.resolve();
                    await screen.unmount();
                }
                return;
            }
            if (nativeApproval) {
                const { Modal } = await import('@/modal');
                const show = vi.mocked(Modal.show);
                const hide = vi.mocked(Modal.hide);
                show.mockClear();
                hide.mockClear();
                const workflowAction = 'start-approval-triggers-pending-reason-action';
                let view: ReactElement = layout(true);
                if (workflowApproval) {
                    const { WorkflowTriggerSection } = await import('@/components/workflows/triggers/WorkflowTriggerSection');
                    const { createWorkflowTriggerIncompleteSeed } = await import('@/components/workflows/triggers/workflowTriggerStarts');
                    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
                    const incomplete = createWorkflowTriggerIncompleteSeed({ eventSeed: {
                        eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/repository-pushed-v1' }, setupInput: {} } })!;
                    view = createElement(WorkflowTriggerSection, { testIDPrefix: 'start-approval', presentation: 'sentence',
                        accountLifetime: captureActiveServerAccountScopeLifetime(), set: null, draft: { adds: [], updates: {}, removes: [] },
                        onChangeDraft() {}, status: 'ready', onRetry() {}, stepsUnsaved: true, whereSummary: null, inputs: [],
                        whereTarget: { machineId: enrolled.id, directory: rootPath }, incomplete: { state: incomplete, onChange() {} } });
                }
                const screen = await renderScreen(view);
                const actionLabel = () => workflowApproval ? screen.findByTestId(workflowAction)?.props.accessibilityLabel
                    : screen.findByType(SurfaceStateCard).props.action?.label;
                const press = async () => {
                    if (workflowApproval) await screen.pressByTestIdAsync(workflowAction);
                    else await act(async () => { screen.findByType(SurfaceStateCard).props.action.onPress(); });
                };
                try {
                    await vi.waitFor(() => expect(actionLabel()).toBe(t('managedMachines.actions.start')));
                    readsBeforePress = readCounts();
                    await press();
                    await vi.waitFor(() => expect(pendingApproval).toBeDefined());
                    await vi.waitFor(() => expect(actionLabel(), workflowApproval ? screen.getTextContent()
                        : JSON.stringify(screen.findByType(SurfaceStateCard).props)).toBe(t('approvals.details')));
                    expectNoReads();
                    await press();
                    expect(show).toHaveBeenCalledTimes(1);
                    expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({ artifactId: approvalArtifactId, serverId: homeId }) }));
                    expect(powerRequests).toBe(1);

                    const accepted = { kind: 'accepted', managedId: stopped.id, intentRevision: 4 } as const;
                    startAccepted = true;
                    phase = 'starting';
                    const row = writeNativeApproval({ ...pendingApproval!, status: 'executed', updatedAtMs: now + 1,
                        decision: { kind: 'approve', decidedAtMs: now + 1 },
                        execution: { ok: true, executedAtMs: now + 1, result: accepted } }, 2);
                    await act(async () => {
                        const update = createArtifactBodyUpdateFixture(row, 2);
                        push('update', { ...update, body: { ...update.body,
                            header: { value: row.header, version: row.headerVersion } } });
                        powerChanged();
                    });
                    if (workflowApproval) {
                        await vi.waitFor(() => {
                            expect(actionLabel(), screen.getTextContent()).toBeUndefined();
                            expect(screen.getTextContent()).toContain(t('managedMachines.creation.starting', { name: 'tester.local · enro' }));
                        });
                    } else {
                        await vi.waitFor(() => {
                            const { kind, title, diagnosticCode } = screen.findByType(SurfaceStateCard).props;
                            expect({ kind, title, diagnosticCode }).toMatchObject({
                                kind: 'loading', title: t('files.pane.managedStartingTitle', { workspace: 'Guest' }),
                            });
                        });
                    }
                    expect(hide).toHaveBeenCalledTimes(1);
                    expect(powerRequests).toBe(1);
                    expectNoReads();
                } finally {
                    await screen.unmount();
                }
                return;
            }
            // A cold restoration renders the same pane with a manual recovery, including cross-person refusal.
            const restored = await renderScreen(layout(true));
            try {
                await vi.waitFor(() => expect(restored.findByType(SurfaceStateCard).props).toMatchObject({
                    testID: 'repository-tree-root-error',
                    ...(otherCustodian ? { action: undefined, reason: t('errors.permissionDenied') } : { action: { label: t('managedMachines.actions.start') } }),
                }));
                expect(powerRequests).toBe(0);
                expect(homes.requestsFor(`/v1/actions/${MANAGED_POWER_SET_ACTION_ID_V1}`)).toHaveLength(0);
            } finally { await restored.unmount(); }
            if (askFirst) {
                await homes.requireUiApproval(serverId, MANAGED_POWER_SET_ACTION_ID_V1);
                await storage.getState().activateSettingsScope(accountScope);
                expect(storage.getState().settings.actionsSettingsV1.actions[MANAGED_POWER_SET_ACTION_ID_V1]?.approvalRequiredSurfaces)
                    .toContain('ui');
            }
            const screen = await renderScreen(layout(!fromPress));
            try {
                expect(powerRequests).toBe(0);
                await vi.waitFor(() => expect(screen.findByTestId('known-off')).toBeTruthy());
                if (journey === 'ordinary Session Start') {
                    const settledRenders = powerConsumerRenders;
                    await screen.update(layout(true));
                    expect(powerConsumerRenders).toBe(settledRenders);
                }
                readsBeforePress = readCounts();
                const press = composer ? 'open-composer-files' : 'open-code';
                const question = askFirst ? holdNativeConfirmation() : null;
                if (fromPress) await screen.pressByTestIdAsync(press);
                else {
                    await vi.waitFor(() => expect(screen.findByType(SurfaceStateCard).props.action?.label)
                        .toBe(t('managedMachines.actions.start')));
                    await act(async () => { screen.findByType(SurfaceStateCard).props.action.onPress(); });
                }
                if (question) {
                    await vi.waitFor(() => expect(question.presented, JSON.stringify(screen.findByType(SurfaceStateCard).props)).toHaveLength(1));
                    expect(powerRequests).toBe(0);
                    expectNoReads();
                    await act(async () => { question.settle(true); });
                }
                if (otherCustodian || refused) {
                    await vi.waitFor(() => expect(screen.findByType(SurfaceStateCard).props).toMatchObject({
                        ...(otherCustodian ? { action: undefined, reason: t('errors.permissionDenied') } : { diagnosticCode: 'permission_denied' }),
                    }));
                    expect(powerRequests).toBe(otherCustodian ? 0 : 1);
                    expectNoReads();
                    return;
                }
                await vi.waitFor(() => expect(startAccepted).toBe(true));
                if (providerRefuses) {
                    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('files.pane.managedStartingTitle', { workspace: 'Guest' })));
                    // The Home withdraws the accepted wake and publishes its provider refusal on the computer record.
                    startRefused = true;
                    phase = 'stopped';
                    await act(async () => { powerChanged(); });
                    await vi.waitFor(() => {
                        expect(screen.getTextContent()).toContain(t('session.startFailure.cause.provider_unavailable'));
                        expect(screen.getTextContent()).toContain(t('managedMachines.actions.start'));
                    });
                    expect(powerRequests).toBe(1);
                    expectNoReads();
                    return;
                }
                // A second press is possible after the response, before the observation arrives.
                if (fromPress) await screen.pressByTestIdAsync(press);
                expect(powerRequests).toBe(1);
                await act(async () => { powerChanged(); });
                await vi.waitFor(() => expect(screen.findByType(SurfaceStateCard).props.kind).toBe('loading'));
                if (fromPress) await screen.pressByTestIdAsync(press);
                expect(powerRequests).toBe(1);
                expectNoReads();
                phase = 'ready';
                recoveryCanList = true;
                releaseReads();
                await act(async () => {
                    if (ordinarySession) push('ephemeral', { type: 'machine-activity', id: enrolled.id, active: true,
                        activeAt: Date.now(), reconnected: true });
                    powerChanged();
                });
                await vi.waitFor(() => {
                    const listing = screen.findByTestId('ready-listing')?.props;
                    expect(listing?.children, listing?.accessibilityHint).toBe('ready.txt');
                });
                if (fromPress) await screen.pressByTestIdAsync(press);
                expect(powerRequests).toBe(1);
                phase = 'stopped';
                await act(async () => { powerChanged(); });
                await vi.waitFor(() => expect(screen.findByType(SurfaceStateCard).props.action?.label).toBe(t('managedMachines.actions.start')));
                expect(powerRequests).toBe(1);
            } finally {
                releaseReads();
                await screen.unmount();
            }
            return;
        }
        const view = await renderHook(({ online }) => {
            const git = useWorkspaceScmSnapshotController(scope, changesOnly ? { entriesPageSize: 32 } : undefined);
            const tree = useWorkspaceRepositoryTreeBrowser({ scope, enabled: online && !changesOnly });
            const history = useWorkspaceEntryHistory({ scope, folder: '', paths: ['sentinel.txt'],
                enabled: online && !changesOnly && git.snapshot != null, headOid: git.snapshot?.branch.headOid,
                repoRootPath: git.snapshot?.repo.rootPath });
            const start = useManagedWorkspaceStart(startsStopped || entersDuringStart ? scope : target);
            return { git, tree, history, start, gitRecovering: useWorkspaceScmRecoveryInFlight(scope) };
        }, { initialProps: { online: true } });
        try {
            if (changesOnly) {
                await vi.waitFor(() => {
                    expect(view.getCurrent().git.snapshot?.branch.headOid).toBe(headOid);
                    expect(view.getCurrent().git.error).toBeNull();
                    expect(starts).toEqual(['before']);
                });
                phase = 'stopped';
                await act(async () => { stopWatch(); });
                await vi.waitFor(() => expect(stopReadCount).toBe(1));
                expect.soft(view.getCurrent().git.error).toBeNull();
                releaseReads();
                await vi.waitFor(() => expect(view.getCurrent().git.error).toMatchObject({
                    errorCode: 'managed_power_required', nextAction: { kind: 'start_workspace' },
                }));
                expect(stopReadCount).toBe(1);
                return;
            }
            if (entersDuringStart) {
                await vi.waitFor(() => {
                    const { git, tree, start } = view.getCurrent();
                    expect(git.error).toMatchObject({ errorCode: 'BACKEND_UNAVAILABLE' });
                    expect(tree.rootErrorCode).toBe('coder_agent_unavailable');
                    expect(start?.pending).toBe(true);
                });
                phase = 'ready';
                await act(async () => { powerChanged(); });
            } else if (startsStopped) {
                await vi.waitFor(() => {
                    const { git, tree, start } = view.getCurrent();
                    expect(git.error?.nextAction?.kind).toBe('start_workspace');
                    expect(tree.rootErrorCode).toBe('managed_power_required');
                    expect(start?.pending).toBe(false);
                });
                expect(powerRequests).toBe(0);
                await act(async () => { view.getCurrent().start!.start(); });
                await vi.waitFor(() => expect(startAccepted).toBe(true));
                await act(async () => { powerChanged(); });
                expect(powerRequests).toBe(1);
                expect(view.getCurrent().tree.rootErrorCode).toBe('managed_power_required');
                phase = 'ready';
                await act(async () => { powerChanged(); });
            } else {
                await vi.waitFor(() => {
                    expect(view.getCurrent().git.error).toBeNull();
                    expect(view.getCurrent().tree.nodes.map(node => node.name)).toEqual(['before.txt']);
                    expect(view.getCurrent().history).toMatchObject({ status: 'ready', stale: false, headOid });
                    expect(starts).toEqual(['before']);
                });
                phase = 'offline';
                recordMachineRequestFailed({ ...accountScope, machineId });
                stopWatch();
                await view.rerender({ online: false });
                await vi.waitFor(() => expect(storage.getState().getWorkspaceScmSnapshotError(scope)).not.toBeNull());

                phase = 'authenticating';
                const readsBeforeReturn = directoryReads;
                pushPresence(true);
                await view.rerender({ online: true });
                await vi.waitFor(() => {
                    expect(directoryReads).toBeGreaterThan(readsBeforeReturn);
                    expect(view.getCurrent().git.error).not.toBeNull();
                    expect(view.getCurrent().history.stale).toBe(true);
                });
                // A refused refresh keeps the rows the person already sees.
                expect(view.getCurrent().tree).toMatchObject({ rootErrorCode: null, nodes: [expect.objectContaining({ name: 'before.txt' })] });
                phase = 'ready';
                const replacement = { ...before, runtimeId: 'replacement-runtime', pid: 2, startedAt: now };
                push('update', { id: 'controller-running-update', seq: 1, createdAt: Date.now(),
                    body: { t: 'update-machine', machineId, daemonState: { version: 2, value: encodePlainMachineStoredContent(replacement) } } });
                await vi.waitFor(() => expect(resolveServerScopedMachine(storage.getState(), serverId, machineId))
                    .toMatchObject({ installationId: workspace.controller.installationId, daemonState: { runtimeId: replacement.runtimeId } }));
            }

            await vi.waitFor(() => expect(view.getCurrent().gitRecovering).toBe(true));
            if (slowReplacementWatch) {
                expect(view.getCurrent().git.error).toBeNull();
                replacementWatch.resolve();
            } else if (journey === 'controller reconnect') {
                expect.soft(view.getCurrent().tree).toMatchObject({ recoveryInFlight: true,
                    nodes: [expect.objectContaining({ name: 'before.txt' })] });
            }
            recoveryCanList = true;
            releaseReads();
            await vi.waitFor(() => {
                const { git, tree, history, gitRecovering } = view.getCurrent();
                expect({ gitError: git.error, filesError: tree.rootErrorCode, names: tree.nodes.map(node => node.name),
                    history, recovery: [gitRecovering, tree.recoveryInFlight] }).toMatchObject({
                    recovery: [false, false], gitError: null, filesError: null, names: ['ready.txt'],
                    history: { status: 'ready', stale: false, headOid },
                });
                expect(starts).toEqual(startsStopped || entersDuringStart ? ['ready']
                    : slowReplacementWatch ? ['before', 'ready'] : ['before', 'ready', 'ready']);
            });
        } finally { replacementWatch.resolve(); releaseReads(); await view.unmount(); }
    });

    it('preserves a workspace list refusal through search without trying a second filesystem route', async () => {
        const { searchWorkspaceFiles, workspaceFileSearchCache } = await import('@/sync/domains/workspaces/files/workspaceFileSearch');
        filesystem.response = { ok: false, errorCode: 'filesystem_identity_custody_unavailable', error: 'Filesystem admission refused',
            details: { reason: 'requester_identity_unavailable' } };
        for (const mode of [undefined, 'glob'] as const) {
            workspaceFileSearchCache.clearAll();
            filesystem.calls.length = 0;
            await expect(searchWorkspaceFiles({ scope: target, query: 'a', ...(mode ? { mode } : {}) }))
                .rejects.toMatchObject({ errorCode: 'filesystem_identity_custody_unavailable',
                    details: { reason: 'requester_identity_unavailable' } });
            expect(filesystem.calls).toHaveLength(1);
        }
    });
    it('preserves a closed filesystem admission cause through every workspace filesystem sink', async () => {
        filesystem.response = { ok: false, errorCode: 'filesystem_identity_custody_unavailable',
            error: 'Filesystem admission refused', details: { reason: 'requester_identity_unavailable' } };
        const calls = [() => workspaceReadFile(target, 'a'), () => workspaceWriteFile(target, 'a', 'unchanged'),
            () => workspaceListDirectory(target, '.'), () => workspaceGetDirectoryTree(target, '.', 1),
            ...operations.map(operation => () => operation.run(target))];
        for (const call of calls) {
            await expect(call()).resolves.toMatchObject({ success: false,
                errorCode: 'filesystem_identity_custody_unavailable', details: { reason: 'requester_identity_unavailable' } });
        }
        expect(filesystem.calls).toHaveLength(calls.length);
        expect([...filesystem.paths]).toEqual(['/repo/a']);
        filesystem.response = { ok: false, errorCode: 'filesystem_identity_custody_unavailable',
            error: 'Filesystem admission refused', details: { reason: 'requester_identity_unavailable', path: '/private' } };
        const untrustedFailure = await workspaceReadFile(target, 'a');
        expect(untrustedFailure).toMatchObject({ success: false, errorCode: 'filesystem_identity_custody_unavailable' });
        expect(untrustedFailure).not.toHaveProperty('details');
    });
    it('reads exact ranged slices of a larger file through admission, including tail and past EOF', async () => {
        const bytes = Uint8Array.from({ length: 3_000_019 }, (_, index) => index % 256);
        filesystem.fileBytes = bytes;
        filesystem.carrierUnavailable = true;
        for (const range of [
            { offset: 17, length: 300_000 },
            { offset: bytes.length - 3, length: 7 },
            { offset: bytes.length + 1, length: 7 },
        ]) {
            const expected = bytes.slice(range.offset, range.offset + range.length);
            const read = await workspaceReadFile(target, 'large.log', { range });
            expect(read.success, !read.success ? read.error : undefined).toBe(true);
            if (!read.success) throw new Error('Expected an admitted byte range');
            expect({ sizeBytes: read.sizeBytes, eof: read.eof }).toEqual({
                sizeBytes: bytes.length, eof: range.offset + expected.length >= bytes.length,
            });
            expect(Buffer.from(read.content, 'base64').equals(Buffer.from(expected))).toBe(true);
        }
        expect(filesystem.calls).not.toContainEqual(expect.objectContaining({ method: 'daemon.filesystem.download' }));
        expect(filesystem.deliveredBytes).toBe(0);
    });

    it.each([3, 300_000])('reads a requested range of %i bytes inline and retains total size and EOF through Action admission', async length => {
        const content = Buffer.alloc(length, 0xa5).toString('base64');
        filesystem.response = { success: true, content, sizeBytes: 38_000_000, eof: false };
        expect(await workspaceReadFile(target, 'large.log', { range: { offset: 17, length }, ...(length === 3 ? { maxBytes: 2_500_000 } : {}) }))
            .toEqual({ success: true, content, sizeBytes: 38_000_000, eof: false });
        expect(filesystem.calls).toContainEqual(expect.objectContaining({ method: 'daemon.filesystem.readFile',
            payload: { rootPath: '/repo', path: '/repo/large.log', offset: 17, length } }));
        expect(filesystem.calls).not.toContainEqual(expect.objectContaining({ method: 'statFile' }));
    });

    it('rejects a short ranged response unless the daemon reports EOF', async () => {
        filesystem.response = { success: true, content: 'YQ==', sizeBytes: 10, eof: false };
        expect(await workspaceReadFile(target, 'large.log', { range: { offset: 2, length: 3 } }))
            .toMatchObject({ success: false });
        filesystem.response = { success: true, content: 'YQ==', sizeBytes: 10, eof: true };
        expect(await workspaceReadFile(target, 'large.log', { range: { offset: 2, length: 3 } }))
            .toMatchObject({ success: false });
        expect(await workspaceReadFile(target, 'large.log', { range: { offset: 9, length: 3 } }))
            .toEqual({ success: true, content: 'YQ==', sizeBytes: 10, eof: true });
    });

    it.each(['unmount', 'replace'] as const)('retires a Project README read without an unhandled AbortError on %s', async retirement => {
        const { useCodeTextFile } = await import('@/components/projects/files/code/useCodeTextFile');
        filesystem.fileBytes = new TextEncoder().encode('A project README');
        let finishRead!: () => void;
        filesystem.readGate = new Promise<void>(resolve => { finishRead = resolve; });
        const hook = await renderHook(({ path }) => useCodeTextFile({ ...target, serverId }, path), {
            initialProps: { path: 'README.md' as string | null },
        });
        try {
            await vi.waitFor(() => expect(filesystem.calls).toContainEqual(expect.objectContaining({
                method: 'daemon.filesystem.readFile',
            })));
            if (retirement === 'unmount') {
                await hook.unmount();
            } else {
                filesystem.fileBytes = new TextEncoder().encode('The next README');
                filesystem.readGate = null;
                await hook.rerender({ path: 'nested/README.md' });
                await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ kind: 'ready', text: 'The next README', viewer: { kind: 'markdown' } }));
            }
            finishRead();
            await act(async () => { await new Promise<void>(resolve => setImmediate(resolve)); });
            if (retirement === 'replace') expect(hook.getCurrent()).toMatchObject({ kind: 'ready', text: 'The next README', viewer: { kind: 'markdown' } });
        } finally {
            finishRead();
            await hook.unmount();
        }
    });

    it.each(['session', 'project'] as const)('opens a tiny Search hit in the %s viewer at its seeded Find line without a finite carrier', async host => {
        const text = 'riverglassneedle first landing\nriverglassneedle second landing\nriverglassneedle third landing';
        filesystem.fileBytes = new TextEncoder().encode(text);
        filesystem.carrierUnavailable = true;
        const { activateUniversalSearchResult } = await import('@/components/appShell/search/activateUniversalSearchResult');
        const { parseSessionPaneUrlState } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
        const { createWorkspaceActionAdapter } = await import('@/components/appShell/workspace/workspaceActions');
        const { createWorkspaceNavigationAdapter } = await import('@/components/appShell/workspace/workspaceNavigationAdapter');
        const { createWorkspaceState, reduceWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
        const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { createFileFindSeedHandoff } = await import('@/components/appShell/panes/fileFindSeedHandoff');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { refreshWorkspaceFileDetails } = await import('@/components/workspaces/files/details/workspaceFileDetails/refreshWorkspaceFileDetails');
        const { FileViewerFindSurface } = await import('@/components/workspaces/files/details/FileViewerFindSurface');
        const { CodeLinesViewCore } = await import('@/components/ui/code/view/CodeLinesViewCore');
        const { buildCodeLinesFromFile } = await import('@/components/ui/code/model/buildCodeLinesFromFile');
        const handoff = createFileFindSeedHandoff();
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected admitted Account');
        const scope = { ...target, serverId: lifetime.scope.serverId };
        const destination = { host, id: 'search-destination', accountId: 'account-a', scope, path: 'riverglass.txt' };
        const anchor = { kind: 'fileLine' as const, startLine: 2 };
        const find = { query: 'riverglassneedle', options: { matchCase: false, regex: false },
            target: { kind: 'file' as const, path: destination.path, anchor } };
        let workspace = createWorkspaceState({ id: 'search-view', target: { kind: 'session',
            params: { id: destination.id, serverId: scope.serverId } }, pinned: false, preview: false });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: true, workflows: false, friends: false } });
        const navigation = createWorkspaceNavigationAdapter({ getState: () => workspace, getCatalog: () => catalog,
            getScope: () => lifetime.scope, dispatch: action => { workspace = reduceWorkspaceState(workspace, action); },
            transport: { commit: () => {} }, createId: () => 'search-file-view', onChange: () => {} });
        const execute = createWorkspaceActionAdapter({ getState: () => workspace, navigation, readCanvas: () => null,
            createId: () => 'search-file-view', chatFind: { handoff, resolveAuthority: requestedServerId =>
                requestedServerId === lifetime.scope.serverId ? lifetime : null } });
        try {
            expect(await activateUniversalSearchResult({ kind: 'workspaceFile', scope, serverId, accountId: 'account-a',
                sessionId: host === 'session' ? destination.id : null, workspaceRefId: host === 'project' ? destination.id : null,
                path: destination.path, anchor, find }, {
                push: () => { throw new Error('A file result must use the file Action'); },
                navigateToSession: () => { throw new Error('A file result must use the file Action'); },
                openProject: async () => { throw new Error('A file result must use the file Action'); },
                openFile: async ({ path, ...address }, options) => (await execute('workspace.tabs.open', {
                    file: { target: address, path, anchor: options?.anchor, anchorSource: options?.anchorSource },
                    mode: 'preview', find: options?.find,
                })).ok,
            })).toEqual({ ok: true });
            const opened = workspace.tabs[workspace.groups[workspace.focusedGroupId].activeTabId].target;
            if (host === 'session') {
                expect(parseSessionPaneUrlState(opened.params)?.details).toMatchObject({ kind: 'file', path: destination.path, anchor });
            } else {
                expect(opened).toMatchObject({ kind: 'project', params: { workspaceRefId: destination.id,
                    initialFile: destination.path, anchor: 'fileLine', startLine: '2' } });
            }
            expect(JSON.stringify(workspace)).not.toContain(find.query);
            const loaded = await refreshWorkspaceFileDetails({ scope, filePath: destination.path, diffMode: 'both', includeDiff: false });
            expect(loaded.error).toBeNull();
            expect(loaded.fileContent?.content).toBe(text);
            const seed = handoff.take(destination);
            expect(seed).toEqual(find);
            const screen = await renderScreen(createElement(FileViewerFindSurface, {
                surfaceId: 'search-file', active: true, content: { path: destination.path, mode: 'file', text: loaded.fileContent?.content ?? null },
                findSeed: seed,
                children: snapshot => createElement(CodeLinesViewCore, { lines: buildCodeLinesFromFile({ text: loaded.fileContent?.content ?? '' }),
                    virtualized: false, findRangesByLineId: snapshot.lineRanges, scrollToLineId: snapshot.lineTarget ?? undefined }),
            }));
            expect(screen.findByTestId('file-viewer-find.input')?.props.value).toBe(find.query);
            expect(screen.findAllHostsByTestId('find-match-current').map(node => node.children.join(''))).toContain(find.query);
            expect(screen.findByType(CodeLinesViewCore).props.scrollToLineId).toBe('f:2');
            expect(filesystem.deliveredBytes).toBe(0);
            expect(filesystem.calls).toContainEqual(expect.objectContaining({ method: 'daemon.filesystem.readFile' }));
            expect(filesystem.calls.filter(call => (call as { method: string }).method === 'statFile')).toHaveLength(1);
            await screen.unmount();
        } finally { handoff.dispose(); }
    });
    it('previews a guest-only file through the admitted workspace root', async () => {
        const { refreshWorkspaceFileDetails } = await import('@/components/workspaces/files/details/workspaceFileDetails/refreshWorkspaceFileDetails');
        const content = 'The controller has no copy of this guest file.';
        filesystem.placedFileRoot = target.rootPath;
        filesystem.fileBytes = new TextEncoder().encode(content);
        const preview = await refreshWorkspaceFileDetails({
            scope: target, filePath: 'guest-only.txt', diffMode: 'both', includeDiff: false,
        });
        expect(preview.error).toBeNull();
        expect(preview.fileContent?.content).toBe(content);
    });
    it('reads a Code preview of an attached workspace from its guest, not from the controller (QA cut 34)', async () => {
        // Cut 34: the managed Code README said "This file couldn't be read" because the read went to the controller's disk.
        const { useCodeTextFile } = await import('@/components/projects/files/code/useCodeTextFile');
        const workspace = { v: 2 as const, kind: 'managed' as const, serverId, workspaceId: 'attached-checkout', managedId: 'native-guest',
            controller: { machineId: target.machineId, installationId: 'installed-controller' }, rootPath: target.rootPath };
        filesystem.fileBytes = new TextEncoder().encode('# guest readme');
        const preview = await renderHook(() => useCodeTextFile({ serverId, machineId: target.machineId, rootPath: target.rootPath, workspace }, 'README.md'));
        await vi.waitFor(() => expect(filesystem.calls).toContainEqual(expect.objectContaining({ method: 'daemon.filesystem.readFile' })));
        expect(filesystem.calls).toContainEqual(expect.objectContaining({ method: 'daemon.filesystem.readFile', machineId: workspace.controller.machineId,
            payload: expect.objectContaining({ workspace }) }));
        await preview.unmount();
    });
    it('keeps a managed Review media read from routing to the controller disk', async () => {
        const { ChangedFilesReviewDiffBlock } = await import('@/components/workspaces/scm/review/ChangedFilesReviewDiffBlock');
        const { createChangedFilesReviewDiffStateSource } = await import('@/components/workspaces/scm/review/ChangedFilesReviewDiffStore');
        const { createThemeFixture } = await import('@/dev/testkit/fixtures/themeFixtures');
        const workspace = { v: 2, kind: 'managed', serverId, workspaceId: 'attached-checkout', managedId: 'native-guest',
            controller: { machineId: target.machineId, installationId: 'installed-controller' }, rootPath: target.rootPath } as const;
        const filePath = 'recording.mp4';
        const diffStateSource = createChangedFilesReviewDiffStateSource();
        diffStateSource.setDiffState(filePath, { status: 'loaded', diff: '', error: null });
        filesystem.fileBytes = new Uint8Array(2048);
        const review = await renderScreen(createElement(ChangedFilesReviewDiffBlock, {
            theme: createThemeFixture(), sessionId: 'review-session', snapshotSignature: 'review-scope',
            filePath, diffStateSource, reviewCommentsEnabled: false, reviewCommentDrafts: [],
            workspaceScope: { ...target, serverId, workspace },
        }));
        try {
            await vi.waitFor(() => expect(filesystem.calls).toContainEqual(expect.objectContaining({ method: 'statFile' })));
            const stats = filesystem.calls.filter(call => (call as FilesystemBoundaryRequest).method === 'statFile');
            expect(stats).toEqual([expect.objectContaining({ machineId: workspace.controller.machineId,
                payload: expect.objectContaining({ workspace }) })]);
        } finally {
            await review.unmount();
        }
    });
    it('keeps a cold viewer loading beyond 15 seconds and publishes the successful inline read', async () => {
        const text = 'riverglassneedle late success';
        filesystem.fileBytes = new TextEncoder().encode(text);
        filesystem.carrierUnavailable = true;
        let finishRead!: () => void;
        filesystem.readGate = new Promise(resolve => { finishRead = resolve; });
        const { useWorkspaceFileDetailsLoading } = await import('@/components/workspaces/files/details/workspaceFileDetails/useWorkspaceFileDetailsLoading');
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const viewer = await renderHook(() => useWorkspaceFileDetailsLoading({ scope: { ...target, serverId },
            filePath: 'riverglass.txt', diffMode: 'both', includeDiff: false, isActive: true, refreshFingerprint: 'cold' }));
        await vi.waitFor(() => expect(filesystem.calls).toContainEqual(expect.objectContaining({ method: 'daemon.filesystem.readFile' })));
        await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
        expect(viewer.getCurrent().error).toBeNull();
        expect(viewer.getCurrent().isLoading).toBe(true);
        expect(viewer.getCurrent().fileContent).toBeNull();
        await act(async () => { finishRead(); });
        await vi.waitFor(() => expect(viewer.getCurrent().fileContent?.content).toBe(text));
        expect(viewer.getCurrent().error).toBeNull();
        expect(viewer.getCurrent().isLoading).toBe(false);
        await viewer.unmount();
    });
    it.each(['file', 'folder'] as const)('New %s does not reveal or navigate a retired host after its mutation acknowledgement', async kind => {
        let release = () => {};
        filesystem.mutationGate = new Promise<void>(resolve => { release = resolve; });
        filesystem.promptValue = 'created';
        filesystem.response = kind === 'file' ? { success: true, hash: 'written' } : { success: true };
        storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: target.machineId, activeAt: Date.now() })] } });
        const opened: string[] = [];
        const expanded = vi.fn();
        const { WorkspaceRepositoryTreeBrowserView } = await import('@/components/projects/files/WorkspaceRepositoryTreeBrowserView');
        const props = { onOpenFile: (path: string) => opened.push(path), onExpandedPathsChange: expanded,
            scmSnapshot: null, transferEffectsEnabled: false };
        const screen = await renderScreen(createElement(WorkspaceRepositoryTreeBrowserView, { ...props, scope: { ...target, serverId } }));
        await act(async () => {
            screen.findAllByTestId('repository-tree-create-menu').find(node => typeof node.props.onSelect === 'function')!
                .props.onSelect(`repository-tree-create-${kind}`);
            await vi.waitFor(() => expect(filesystem.calls.some(call => (call as { method: string }).method ===
                (kind === 'file' ? 'daemon.filesystem.writeFile' : 'daemon.filesystem.createDirectory'))).toBe(true));
        });
        await screen.update(createElement(WorkspaceRepositoryTreeBrowserView, { ...props, scope: { ...target, serverId, rootPath: '/other' } }));
        await act(async () => { release(); await new Promise(resolve => setTimeout(resolve, 100)); });
        expect(opened).toEqual([]);
        expect(expanded).not.toHaveBeenCalled();
        await screen.unmount();
    });
    it('a large editor write waits for its question in place and sends nothing when declined', async () => {
        await homes.requireUiApproval(serverId, 'daemon.filesystem.writeFile');
        const question = holdNativeConfirmation();
        const pending = workspaceWriteFile(target, 'large.txt', 'x'.repeat(256 * 1024 + 1));
        await vi.waitFor(() => expect(question.presented).toHaveLength(1));
        expect(filesystem.calls).toEqual([]);
        question.settle(false);
        expect(await pending).toMatchObject({ success: false, errorCode: 'approval_canceled' });
        expect(filesystem.calls).toEqual([]);
        expect(homes.artifacts(serverId).list()).toEqual([]);
    });
    it.each(['upload', 'download'] as const)('a mounted %s withdrawn during its question remains effect-free with RPC allowed', async kind => {
        const actionId = `daemon.filesystem.${kind}` as const;
        await homes.requireUiApproval(serverId, actionId);
        const question = holdNativeConfirmation();
        const controller = new AbortController();
        const { callFilesystemTransferAction } = await import('@/sync/domains/transfers/runtime/transferRuntime/plumbing/filesystemTransferActionClient');
        const pending = callFilesystemTransferAction({ actionId, machineId: target.machineId, serverId, accountId: 'account-a', signal: controller.signal,
            input: kind === 'upload' ? { rootPath: '/repo', path: '/repo/file', source: { sourceId: 'reader', sizeBytes: 1 }, overwrite: false }
                : { rootPath: '/repo', path: '/repo/file', destination: { destinationId: 'destination' }, asZip: false },
        });
        void pending.catch(() => undefined);
        try {
            await vi.waitFor(() => expect(question.presented).toHaveLength(1));
            expect(filesystem.calls).toEqual([]);
        } finally { controller.abort(); question.settle(true); }
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(filesystem.calls).toEqual([]);
    });
    it('keeps the admitted 4-MB read bound above the daemon inline ceiling and refuses its over-bound neighbor', async () => {
        // RPC download is allowed to isolate the UI read contract from native
        // policy. The UI front door and bounded byte driver remain real.
        const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
            v: 1, actions: { 'daemon.filesystem.download': { disabledSurfaces: ['ui'] } },
            approvalWaivedSurfaces: { 'daemon.filesystem.download': ['rpc'] },
        }) };
        storage.getState().applySettingsForScope(accountScope, settings, 1);
        homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
        filesystem.fileBytes = new Uint8Array(3_000_000).fill(120);
        filesystem.placedFileRoot = target.rootPath;
        const read = await workspaceReadFile(target, 'file', { maxBytes: 4_000_000 });
        expect(read.success, !read.success ? read.error : undefined).toBe(true);
        if (read.success) expect(Buffer.from(read.content, 'base64').equals(Buffer.from(filesystem.fileBytes))).toBe(true);
        expect(filesystem.deliveredBytes).toBe(3_000_000);
        filesystem.deliveredBytes = 0;
        expect(await workspaceReadFile(target, 'file', { maxBytes: 2_500_000 })).toMatchObject({ success: false });
        expect(filesystem.deliveredBytes).toBe(0);
        // A changed file can outgrow the preceding stat: routing metadata must
        // never replace the final bound on the returned bytes.
        filesystem.fileBytes = new Uint8Array(300_001).fill(120);
        expect(await workspaceReadFile(target, 'file', { maxBytes: 300_000, knownSizeBytes: 94 })).toMatchObject({ success: false });
        filesystem.fileBytes = new Uint8Array([0, 255, 128]);
        expect(await workspaceReadFile(target, 'file')).toEqual({ success: true, content: 'AP+A' });
    });
    it.each(['upload', 'download'] as const)('the real %s preparation cannot reach RPC when disabled on UI', async kind => {
        const actionId = `daemon.filesystem.${kind}` as const;
        const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
            v: 1, actions: { [actionId]: { disabledSurfaces: ['ui'] } },
            approvalWaivedSurfaces: { [actionId]: ['rpc'] },
        }) };
        storage.getState().applySettingsForScope(accountScope, settings, 1);
        homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
        const { uploadDaemonWorkspaceFileFromReader, downloadDaemonWorkspaceFileToDestination } = await import('@/sync/domains/transfers/runtime/transferRuntime/families/workspaceFileTransfers');
        const readBytes = vi.fn(async () => new Uint8Array([1]));
        const written: number[] = [];
        const result = kind === 'upload'
            ? await uploadDaemonWorkspaceFileFromReader({ ...target,
                fileReader: { sizeBytes: 1, readBytes, close: async () => {} }, request: { path: 'file', sizeBytes: 1 } })
            : await downloadDaemonWorkspaceFileToDestination({ ...target, request: { path: 'file', asZip: false },
                destination: { writeBytes: async bytes => { written.push(...bytes); }, close: async () => {}, cleanup: async () => { written.length = 0; } } });
        expect(result).toMatchObject({ errorCode: 'action_disabled' });
        expect(readBytes).not.toHaveBeenCalled();
        expect(written).toEqual([]);
        expect(filesystem.calls).toEqual([]);
    });

    it('a large editor write retains writeFile admission before starting upload', async () => {
        const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
            v: 1, actions: { 'daemon.filesystem.writeFile': { disabledSurfaces: ['ui'] } },
            approvalWaivedSurfaces: { 'daemon.filesystem.upload': ['ui', 'rpc'] },
        }) };
        storage.getState().applySettingsForScope(accountScope, settings, 1);
        homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
        expect(await workspaceWriteFile(target, 'large.txt', 'x'.repeat(256 * 1024 + 1)))
            .toMatchObject({ success: false, errorCode: 'action_disabled' });
        expect(filesystem.calls).toEqual([]);
    });

    it.each((['file', 'folder'] as const).flatMap(kind => (['account', 'root', 'unmount'] as const).map(retirement => ({ kind, retirement }))))
        ('retires the real New $kind prompt on $retirement retirement', async ({ kind, retirement }) => {
        let release = () => {};
        filesystem.promptGate = new Promise<void>(resolve => { release = resolve; });
        filesystem.promptValue = 'created';
        filesystem.response = { success: true, entries: [] };
        storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: target.machineId, activeAt: Date.now() })] } });
        const opened: string[] = [];
        const { WorkspaceRepositoryTreeBrowserView } = await import('@/components/projects/files/WorkspaceRepositoryTreeBrowserView');
        const screen = await renderScreen(createElement(WorkspaceRepositoryTreeBrowserView, {
            scope: { ...target, serverId }, onOpenFile: path => opened.push(path), scmSnapshot: null, transferEffectsEnabled: false,
        }));
        await act(async () => {
            screen.findAllByTestId('repository-tree-create-menu').find(node => typeof node.props.onSelect === 'function')!
                .props.onSelect(`repository-tree-create-${kind}`);
            await vi.waitFor(() => expect(filesystem.prompts).toBe(1));
        });
        if (retirement === 'account') {
            await act(async () => {
                await homes.switchAccount(serverId, 'account-b');
                storage.getState().activateProfileScope({ serverId, accountId: 'account-b' });
            });
        } else if (retirement === 'root') {
                await screen.update(createElement(WorkspaceRepositoryTreeBrowserView, {
                    scope: { ...target, serverId, rootPath: '/other' }, onOpenFile: path => opened.push(path), scmSnapshot: null, transferEffectsEnabled: false,
                }));
        } else await screen.unmount();
        await act(async () => {
            release();
            await new Promise(resolve => setTimeout(resolve, 100));
        });
        expect(filesystem.calls.filter(call => ['daemon.filesystem.writeFile', 'daemon.filesystem.createDirectory']
            .includes((call as { method: string }).method))).toEqual([]);
        expect(opened).toEqual([]);
        expect([...filesystem.paths]).toEqual(['/repo/a']);
        if (retirement !== 'unmount') await screen.unmount();
    });
    it('Project Open preserves native approval custody through its ordinary Machine RPC', async () => {
        filesystem.nativeAsk = true;
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const result = await createDefaultActionExecutor().execute('projects.open', {
            serverId, machineId: target.machineId, source: { kind: 'folder', path: target.rootPath },
            materialization: { kind: 'attach' },
        }, { surface: 'ui', serverId });
        expect(result, JSON.stringify({ result, calls: filesystem.calls })).toMatchObject({ ok: true, result: { kind: 'approval_request_created',
            artifactId: 'native-approval', actionId: 'projects.open' } });
        expect([...filesystem.paths]).toEqual(['/repo/a']);
    });

    it.each([
        { kind: 'file', succeeds: true }, { kind: 'folder', succeeds: true },
        { kind: 'file', succeeds: false }, { kind: 'folder', succeeds: false },
    ] as const)('the real New $kind control asks once in place and settles its result (success=$succeeds)', async ({ kind, succeeds }) => {
        const actionId = kind === 'file' ? 'daemon.filesystem.writeFile' : 'daemon.filesystem.createDirectory';
        await homes.requireUiApproval(serverId, actionId);
        const machine = createMachineFixture({ id: target.machineId, activeAt: Date.now() });
        storage.setState({ machineListByServerId: { [serverId]: [machine] } });
        filesystem.promptValue = 'created.txt';
        filesystem.response = { success: true, entries: [] };
        const alerts = vi.spyOn((await import('@/modal')).Modal, 'alert');
        const opened: string[] = [];
        const expanded = vi.fn();
        const { WorkspaceRepositoryTreeBrowserView } = await import('@/components/projects/files/WorkspaceRepositoryTreeBrowserView');
        const screen = await renderScreen(createElement(WorkspaceRepositoryTreeBrowserView, {
            scope: { ...target, serverId }, onOpenFile: path => opened.push(path), onExpandedPathsChange: expanded,
            scmSnapshot: null, transferEffectsEnabled: false,
        }));
        const question = holdNativeConfirmation();
        await act(async () => {
            const menu = screen.findAllByTestId('repository-tree-create-menu').find(node => typeof node.props.onSelect === 'function');
            expect(menu).toBeDefined();
            menu!.props.onSelect(`repository-tree-create-${kind}`);
            await vi.waitFor(() => expect(question.presented).toHaveLength(1));
        });
        expect(alerts).not.toHaveBeenCalled();
        expect(filesystem.calls.filter(call => (call as { method: string }).method === actionId)).toEqual([]);
        expect(opened).toEqual([]);
        expect(expanded).not.toHaveBeenCalled();
        filesystem.response = succeeds
            ? kind === 'file' ? { success: true, hash: 'sha256:created' } : { success: true }
            : { ok: false, errorCode: 'access_denied', error: 'Filesystem permission denied' };
        await act(async () => { question.settle(true); });
        if (succeeds) {
            await vi.waitFor(() => kind === 'file' ? expect(opened).toEqual(['created.txt']) : expect(expanded).toHaveBeenCalledWith(['created.txt']));
        } else {
            await vi.waitFor(() => expect(alerts).toHaveBeenCalledWith(expect.any(String), 'Filesystem permission denied'));
            expect(opened).toEqual([]);
            expect(expanded).not.toHaveBeenCalled();
            expect([...filesystem.paths]).toEqual(['/repo/a']);
        }
        expect(filesystem.calls.filter(call => (call as { method: string }).method === actionId))
            .toEqual([expect.objectContaining({ payload: kind === 'file'
                ? { rootPath: '/repo', path: '/repo/created.txt', content: '', expectedHash: null }
                : { rootPath: '/repo', path: '/repo/created.txt' } })]);
        await screen.unmount();
    });

    it.each(operations)('$actionId retains native Ask-first custody without a cancellation signal', async operation => {
        filesystem.nativeAsk = true;
        const result = await operation.run(target);
        expect(result, JSON.stringify(result)).toMatchObject({ success: false, errorCode: 'approval_required',
            approvalArtifactId: 'native-approval' });
        expect([...filesystem.paths]).toEqual(['/repo/a']);
    });

    it('inline write retains native Ask-first custody without a cancellation signal', async () => {
        filesystem.nativeAsk = true;
        expect(await workspaceWriteFile(target, 'created.txt', 'hello')).toMatchObject({ success: false,
            errorCode: 'approval_required', approvalArtifactId: 'native-approval' });
        expect([...filesystem.paths]).toEqual(['/repo/a']);
    });

    it('opens a bounded file through the Action RPC when the machine is relay-only', async () => {
        filesystem.response = { success: true, content: 'IyBSRUFETUU=' };
        const controller = new AbortController();

        expect(await workspaceReadFile(target, 'README.md', { maxBytes: 12, signal: controller.signal })).toEqual({
            success: true,
            content: 'IyBSRUFETUU=',
        });
        expect(filesystem.calls).toEqual([expect.objectContaining({
            method: 'daemon.filesystem.readFile',
            payload: { rootPath: '/repo', path: '/repo/README.md' },
            signal: expect.any(AbortSignal),
        })]);
        expect(filesystem.calls[0]).toMatchObject({ signal: { aborted: false } });
    });

    it('keeps the caller bound on a relay Action read', async () => {
        filesystem.response = { success: true, content: 'YWJj' };

        expect(await workspaceReadFile(target, 'README.md', { maxBytes: 2 })).toEqual({
            success: false,
            error: 'File exceeds the inline file read size limit',
        });
        expect(filesystem.calls).toEqual([expect.objectContaining({
            method: 'daemon.filesystem.readFile',
            payload: { rootPath: '/repo', path: '/repo/README.md' },
        })]);
    });

    it('lists only guest entries in the Files tree and search when the controller has the same root path', async () => {
        const { listWorkspaceRepositoryDirectoryEntries } = await import('@/sync/domains/workspaces/files/workspaceRepositoryDirectory');
        const { searchWorkspaceFiles, workspaceFileSearchCache } = await import('@/sync/domains/workspaces/files/workspaceFileSearch');
        const { machineFilesystemListDirectory } = await import('@/sync/ops/machineFileBrowser');
        workspaceFileSearchCache.clearCache(target);

        const rootPath = target.rootPath;
        const guestEntries = [{ name: 'guest-only.txt', type: 'file', gitIgnored: false }] as const;
        const controllerEntries = [{ name: 'controller-only.txt', type: 'file' }] as const;
        const machine = { machineId: target.machineId, tokenEpoch: 0 };
        // The receiving Machine has a registered guest at this root. Its unrooted
        // browse Action still sees the controller filesystem at the very same path.
        await answerExternalActionAccountForHome(homes, serverId, {
            ...machine, actionId: 'daemon.filesystem.listDirectory',
            execute: (input, { target: recipient }) => {
                const request = FilesystemListDirectoryInputSchema.parse(input);
                const placed = recipient.machineId === machine.machineId && request.rootPath === rootPath;
                return { success: true, entries: request.path === rootPath ? placed ? guestEntries : controllerEntries : [],
                    gitIgnoreAvailable: true };
            },
        });
        await answerExternalActionAccountForHome(homes, serverId, {
            ...machine, actionId: FILESYSTEM_BROWSER_ACTION_IDS_V1.browseDirectory,
            execute: input => {
                const { path } = DaemonFilesystemListDirectoryRequestSchema.parse(input);
                const entries = path === rootPath ? controllerEntries.map(entry => ({ ...entry, path: `${path}/${entry.name}` })) : [];
                return { ok: true, path, entries, truncated: false };
            },
        });
        await answerExternalActionAccountForHome(homes, serverId, {
            ...machine, actionId: FILESYSTEM_BROWSER_ACTION_IDS_V1.listFiles,
            execute: () => ({ ok: false, errorCode: 'ripgrep_unavailable' }),
        });

        const controller = await machineFilesystemListDirectory(target.machineId, { path: rootPath }, { serverId });
        expect(controller).toMatchObject({ ok: true, entries: [{ name: 'controller-only.txt' }] });
        const tree = await listWorkspaceRepositoryDirectoryEntries({ scope: target, directoryPath: '' });
        expect(tree).toMatchObject({ ok: true, entries: [{ name: 'guest-only.txt', gitIgnored: false }] });
        const search = await searchWorkspaceFiles({ scope: target, query: '', resultType: 'file' });
        expect(search.map(entry => entry.fullPath)).toEqual(['guest-only.txt']);
    });

    it('routes bounded directory reads through the same Action policy choke point', async () => {
        filesystem.response = { success: true, entries: [] };
        expect(await workspaceListDirectory(target, 'src')).toEqual({ success: true, entries: [] });
        filesystem.response = { success: true, tree: { name: 'src', path: '/repo/src', type: 'directory' } };
        expect(await workspaceGetDirectoryTree(target, 'src', 2)).toMatchObject({ success: true, tree: { name: 'src' } });
        expect(filesystem.calls).toEqual([
            expect.objectContaining({ method: 'listDirectory', payload: { rootPath: '/repo', path: '/repo/src' } }),
            expect.objectContaining({ method: 'daemon.filesystem.getDirectoryTree', payload: { rootPath: '/repo', path: '/repo/src', maxDepth: 2 } }),
        ]);
    });

    it('keeps an inline file write behind Ask-first admission and executes the exact rooted bytes only after the yes', async () => {
        await homes.requireUiApproval(serverId, 'daemon.filesystem.writeFile');
        const question = holdNativeConfirmation();
        const pending = workspaceWriteFile(target, 'created.txt', 'hello');
        await vi.waitFor(() => expect(question.presented).toHaveLength(1));
        expect(filesystem.calls).toEqual([]);
        filesystem.response = { success: true, hash: 'sha256:inline' };
        question.settle(true);
        expect(await pending).toMatchObject({ success: true });
        expect(filesystem.calls).toEqual([expect.objectContaining({ method: 'daemon.filesystem.writeFile', payload: {
            rootPath: '/repo', path: '/repo/created.txt', content: 'aGVsbG8=',
        } })]);
    });

    it.each(['rename', 'delete'] as const)('retires the real %s prompt before it can borrow a newly signed-in Account', async operation => {
        let release = () => {};
        filesystem.promptGate = new Promise<void>(resolve => { release = resolve; });
        const { useWorkspaceRepositoryTreeRowActions } = await import('@/hooks/workspaces/files/useWorkspaceRepositoryTreeRowActions');
        const hook = await renderHook(() => useWorkspaceRepositoryTreeRowActions({
            workspaceScope: { ...target, serverId }, writeActionsEnabled: true,
            expandedPaths: [], onExpandedPathsChange: () => {},
        }));
        await act(async () => {
            const pending = hook.getCurrent().onSelectRowMenuItem({ path: 'a', type: 'file' }, operation === 'rename'
                ? 'repository-tree-menuitem-rename' : 'repository-tree-menuitem-delete');
            await vi.waitFor(() => expect(filesystem.prompts).toBe(1));
            await homes.switchAccount(serverId, 'account-b');
            storage.getState().activateProfileScope({ serverId, accountId: 'account-b' });
            release();
            await pending;
        });
        expect([...filesystem.paths]).toEqual(['/repo/a']);
        expect(filesystem.calls).toEqual([]);
        await hook.unmount();
    });
    it('preserves literal selected tilde-directory names and explicit rooted choices through admission', async () => {
        await workspaceRenamePath(target, { from: '~/line\nbreak ', to: '~/renamed ' });
        await workspaceDeletePath(target, { path: '~/line\nbreak ', recursive: true });
        await workspaceCreateDirectory(target, '~');
        expect(filesystem.calls).toEqual([
            expect.objectContaining({ method: 'daemon.filesystem.rename', payload: {
                rootPath: '/repo', from: '/repo/~/line\nbreak ', to: '/repo/~/renamed ', overwrite: false,
            } }),
            expect.objectContaining({ method: 'daemon.filesystem.delete', payload: {
                rootPath: '/repo', path: '/repo/~/line\nbreak ', recursive: true,
            } }),
            expect.objectContaining({ method: 'daemon.filesystem.createDirectory', payload: { rootPath: '/repo', path: '/repo/~' } }),
        ]);
    });
    it('preserves a typed missing-method failure from the actual Machine boundary', async () => {
        filesystem.error = Object.assign(new Error('Method not found'), { rpcErrorCode: 'RPC_METHOD_NOT_FOUND' });
        const result = await workspaceCreateDirectory(target, 'folder');
        expect(result, JSON.stringify(result)).toMatchObject({ success: false, errorCode: 'RPC_METHOD_NOT_FOUND' });
        expect([...filesystem.paths]).toEqual(['/repo/a']);
    });
    it('refuses an invalid Machine response rather than reporting a completed folder', async () => {
        filesystem.response = null;
        const result = await workspaceCreateDirectory(target, 'folder');
        expect(result).toMatchObject({ success: false, error: expect.any(String) });
    });
    it('the real rename control settles the directory expansion only after the yes', async () => {
        await homes.requireUiApproval(serverId, 'daemon.filesystem.rename');
        const { useWorkspaceRepositoryTreeRowActions } = await import('@/hooks/workspaces/files/useWorkspaceRepositoryTreeRowActions');
        const alerts = vi.spyOn((await import('@/modal')).Modal, 'alert');
        const refresh = vi.fn();
        const expanded = vi.fn();
        const hook = await renderHook(() => useWorkspaceRepositoryTreeRowActions({
            workspaceScope: { ...target, serverId }, writeActionsEnabled: true,
            expandedPaths: ['a', 'a/sub', 'other'], onExpandedPathsChange: expanded, onRequestRefresh: refresh,
        }));
        const question = holdNativeConfirmation();
        let renaming: Promise<unknown> = Promise.resolve();
        await act(async () => {
            renaming = Promise.resolve(hook.getCurrent().onSelectRowMenuItem({ path: 'a', type: 'directory' }, 'repository-tree-menuitem-rename'));
            await vi.waitFor(() => expect(question.presented).toHaveLength(1));
        });
        expect(alerts).not.toHaveBeenCalled();
        expect(refresh).not.toHaveBeenCalled();
        expect(expanded).not.toHaveBeenCalled();
        expect([...filesystem.paths]).toEqual(['/repo/a']);
        await act(async () => { question.settle(true); await renaming; });
        expect([...filesystem.paths]).toEqual(['/repo/b']);
        expect(expanded).toHaveBeenCalledWith(['b', 'b/sub', 'other']);
        expect(refresh).toHaveBeenCalledOnce();
        await hook.unmount();
    });
    it.each(['rename', 'delete'] as const)('shows the filesystem refusal when a confirmed tree %s fails', async operation => {
        const actionId = operation === 'rename' ? 'daemon.filesystem.rename' : 'daemon.filesystem.delete';
        await homes.requireUiApproval(serverId, actionId);
        const { useWorkspaceRepositoryTreeRowActions } = await import('@/hooks/workspaces/files/useWorkspaceRepositoryTreeRowActions');
        const alerts = vi.spyOn((await import('@/modal')).Modal, 'alert');
        const refresh = vi.fn();
        const expanded = vi.fn();
        const hook = await renderHook(() => useWorkspaceRepositoryTreeRowActions({
            workspaceScope: { ...target, serverId }, writeActionsEnabled: true,
            expandedPaths: ['a', 'a/sub', 'other'], onExpandedPathsChange: expanded, onRequestRefresh: refresh,
        }));
        filesystem.response = { ok: false, errorCode: 'access_denied', error: 'Filesystem permission denied' };
        await act(async () => { await hook.getCurrent().onSelectRowMenuItem({ path: 'a', type: 'file' },
            operation === 'rename' ? 'repository-tree-menuitem-rename' : 'repository-tree-menuitem-delete'); });
        await hook.unmount();
        expect(filesystem.calls.filter(call => (call as { method: string }).method === actionId)).toHaveLength(1);
        expect([...filesystem.paths]).toEqual(['/repo/a']);
        expect(refresh).not.toHaveBeenCalled();
        expect(expanded).not.toHaveBeenCalled();
        expect(alerts).toHaveBeenCalledWith(expect.any(String), 'Filesystem permission denied');
    });
    it.each(operations)('$actionId cannot reach the machine when UI-disabled', async operation => {
        const scope = accountScope;
        const settings = { ...storage.getState().settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({
            v: 1, actions: { [operation.actionId]: { disabledSurfaces: ['ui'] } },
        }) };
        storage.getState().applySettingsForScope(scope, settings, 1);
        homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
        const result = await operation.run(target);
        expect(result, JSON.stringify(result)).toMatchObject({ success: false, errorCode: 'action_disabled' });
        expect([...filesystem.paths]).toEqual(['/repo/a']);
        expect(filesystem.calls).toEqual([]);
    });

    it.each(operations)('$actionId holds its exact rooted effect until the person says yes', async operation => {
        await homes.requireUiApproval(serverId, operation.actionId);
        // The real sync owner can reactivate this Account between publication
        // and admission. Its persisted revision must retain the Ask-first policy.
        await storage.getState().activateSettingsScope(accountScope);
        expect(storage.getState().settings.actionsSettingsV1.actions[operation.actionId]?.approvalRequiredSurfaces).toContain('ui');
        const question = holdNativeConfirmation();
        const pending = operation.run(target);
        await vi.waitFor(() => expect(question.presented).toHaveLength(1));
        expect([...filesystem.paths]).toEqual(['/repo/a']);
        expect(filesystem.calls).toEqual([]);
        question.settle(true);
        expect(await pending).toMatchObject({ success: true });
        expect([...filesystem.paths].sort()).toEqual(operation.after);
        expect(filesystem.calls).toEqual([expect.objectContaining({ serverId, accountId: 'account-a', machineId: 'machine-a',
            method: operation.actionId, payload: expect.objectContaining({ rootPath: '/repo' }) })]);
    });

    it.each(operations)('$actionId keeps the ordinary allowed operation usable', async operation => {
        const result = await operation.run(target);
        expect(result, JSON.stringify(result)).toMatchObject({ success: true });
        expect([...filesystem.paths].sort()).toEqual(operation.after);
    });
});
