import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import type { Socket } from 'socket.io-client';
import { afterEach, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({ paths: [] as string[], active: new Set<import('node:fs').FSWatcher>(), failurePath: '' }));
// Instrument the genuine OS watch boundary while retaining native delivery and traversal.
vi.mock('node:fs', async importOriginal => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return { ...actual, watch: (path: string, options: import('node:fs').WatchOptionsWithStringEncoding,
        listener: import('node:fs').WatchListener<string>) => {
        boundary.paths.push(path);
        if (path === boundary.failurePath) throw Object.assign(new Error('Native watch capacity exhausted'), { code: 'ENOSPC' });
        const watcher = actual.watch(path, options, listener);
        boundary.active.add(watcher);
        watcher.once('close', () => boundary.active.delete(watcher));
        return watcher;
    } };
});
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ScmWorkspaceWatchResponseSchema } from '@happier-dev/protocol/scm';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/spawnSession';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createBeforeShutdownDrain } from '@/daemon/lifecycle/createBeforeShutdownDrain';
import { createManagedPreflightFixture } from '@/plugins/projection/registry/agentCatalogEntryHooks.managedPreflight.testkit';
import { withTempDir } from '@/testkit/fs/tempDir';
import { waitForProcessExit } from '@/testkit/process/spawn';
import { createTestGitScmBackendRegistry } from '@/scm/rpc/__tests__/testRpcHarness';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import type { WorkspaceSource } from '@/workspaces/source/workspaceSource';
import { registerScmHandlers } from './scm';

const watchMethod = 'scm.workspace.watch.v1';
afterEach(() => { boundary.paths = []; boundary.failurePath = ''; });

it('parks admitted demand, refreshes cached status after native changes and releases the shared watch on cancellation', async () => {
    await withTempDir('scm-watch-rpc-', async directory => {
        await promisify(execFile)('git', ['init', '-q', directory]);
        await writeFile(join(directory, 'file.txt'), 'before');
        const machineId = 'machine-scm';
        const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger() {},
            authorizeRequest: request => authorizeMachineRpcRequest(request, {
                machineId, resolveCustodianAccountId: async () => 'custodian', resolveInstallationId: () => 'installation',
                resolveHomeServerIdentityId: async () => 'home',
                // Home is the genuine external authorization boundary.
                verifyMachineAdmission: async () => true,
            }) });
        registerScmHandlers(rpc, directory, { machineId, registry: createTestGitScmBackendRegistry(),
            resolveRequester: async () => ({
                identity: { kind: 'owner_person', requester: { accountId: 'custodian', serverId: 'home', machineId,
                    installationId: 'installation' } },
                async dispose() {},
            }),
        });
        const socket = Object.assign(new EventEmitter(), { connected: true }) as unknown as Socket;
        rpc.onSocketConnect(socket);
        const machineAdmission = { actorAccountId: 'custodian', custodianAccountId: 'custodian', machineId,
            installationId: 'installation', role: 'use' as const, encryptionMode: 'plain' as const };
        const call = (params: unknown, requestId: string) => rpc.handleRequest({ method: `${machineId}:${watchMethod}`,
            machineAdmission, callerAuthority: 'present_user', requestId, params });
        let observationSettled = false;
        const observation = call({ directory, observationOnly: true }, 'observation').then(result => { observationSettled = true; return result; });
        const ready = await call({ directory }, 'initial');
        let peerObservation: Promise<unknown> | undefined;
        try {
            expect(ready).toMatchObject({ status: 'ready', revision: expect.any(Number) });
            expect(observationSettled).toBe(false);
            const attachedCount = boundary.paths.length;
            expect(attachedCount).toBeGreaterThan(0);
            peerObservation = call({ directory, observationOnly: true }, 'peer-observation');
            expect(await call({ directory }, 'peer-initial')).toMatchObject({ status: 'ready' });
            expect(boundary.paths).toHaveLength(attachedCount);
            // Freeze only the clock boundary: native events stay real and the
            // cache cannot pass this test merely by reaching its one-second TTL.
            vi.useFakeTimers({ toFake: ['Date'] });
            const readStatus = (requestId: string) => rpc.handleRequest({ method: `${machineId}:${RPC_METHODS.SCM_STATUS_SNAPSHOT}`,
                machineAdmission, callerAuthority: 'present_user', requestId, params: { cwd: directory } });
            expect(await readStatus('status-before')).toMatchObject({ success: true, snapshot: {
                entries: expect.arrayContaining([expect.objectContaining({ path: 'file.txt' })]),
            } });
            const revision = (ready as { revision: number }).revision;
            let changed: unknown;
            const waiting = call({ directory, sinceRevision: revision }, 'next').then(result => { changed = result; });
            await writeFile(join(directory, 'file.txt'), 'after');
            await writeFile(join(directory, 'external.txt'), 'new external file');
            await vi.waitFor(() => expect(changed).toMatchObject({ status: 'changed' }));
            await waiting;
            expect(await readStatus('status-after')).toMatchObject({ success: true, snapshot: {
                entries: expect.arrayContaining([expect.objectContaining({ path: 'external.txt' })]),
            } });
            expect(observationSettled).toBe(false);
            socket.emit(SOCKET_RPC_EVENTS.CANCEL, { requestId: 'observation' });
            await expect(observation).resolves.toEqual({ status: 'cancelled' });
            expect(boundary.active.size).toBeGreaterThan(0);

            const afterEdit = await call({ directory }, 'after-edit');
            const ignoreChanged = call({ directory, sinceRevision: (afterEdit as { revision: number }).revision }, 'ignore-change');
            try {
                await writeFile(join(directory, '.gitignore'), 'external.txt\n');
                await expect(ignoreChanged).resolves.toMatchObject({ status: 'changed' });
            } finally {
                socket.emit(SOCKET_RPC_EVENTS.CANCEL, { requestId: 'ignore-change' });
            }
        } finally {
            vi.useRealTimers();
            socket.emit(SOCKET_RPC_EVENTS.CANCEL, { requestId: 'observation' });
            socket.emit(SOCKET_RPC_EVENTS.CANCEL, { requestId: 'peer-observation' });
            socket.emit(SOCKET_RPC_EVENTS.CANCEL, { requestId: 'next' });
            await observation;
            await peerObservation;
        }
        await vi.waitFor(() => expect(boundary.active.size).toBe(0));
    });
});

it('releases parked workspace watches on final shutdown so the daemon can dispose a live managed service', async () => {
    const service = await createManagedPreflightFixture(undefined, 'probeModes');
    const caller = new AbortController();
    const admissionDrain = createDaemonAdmissionDrain();
    let response: unknown;
    let watch: Promise<unknown> | undefined;
    let shutdown: Promise<void> | undefined;
    const probe = service.adapter!.probeModesRaw!({
        cwd: service.root, timeoutMs: 30_000, accountSettings: { wait: true },
    }).catch(() => undefined);
    try {
        await promisify(execFile)('git', ['init', '-q', service.root]);
        const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger() {} });
        registerScmHandlers(rpc, service.root, { machineId: 'machine', registry: createTestGitScmBackendRegistry(), admissionDrain });
        watch = rpc.invokeLocal(watchMethod, { directory: service.root, observationOnly: true }, { signal: caller.signal })
            .then(result => { response = result; return result; });
        expect(await rpc.invokeLocal(watchMethod, { directory: service.root })).toMatchObject({ status: 'ready' });
        await service.inventory;
        const pid = service.pid()!;
        expect(process.kill(pid, 0)).toBe(true);

        const resume = admissionDrain.beginTemporaryDrain();
        await rpc.invokeLocal(watchMethod, { directory: service.root });
        expect(response).toBeUndefined();
        resume();

        shutdown = createBeforeShutdownDrain({
            admissionDrain,
            spawnAwaiterByKey: new Map(),
            spawnResultResolverByKey: new Map(),
            spawnWebhookTimeoutByKey: new Map(),
            shutdownSpawnDrainGraceMs: 10_000,
            shutdownSpawnDrainPollMs: 50,
            getApiMachineForSessions: () => ({ awaitPendingRpcRequests: () => rpc.waitForIdle() }),
            buildUnexpectedSpawnResult: errorMessage => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage }),
            disposePluginRuntimeRegistry: () => service.stop(),
        })();
        await vi.waitFor(() => expect(response, 'the watch should settle before the RPC grace elapses')
            .toMatchObject({ status: 'cancelled' }));
        expect(ScmWorkspaceWatchResponseSchema.parse(await watch)).toEqual({ status: 'cancelled' });
        await shutdown;
        expect(await waitForProcessExit(pid)).toBe(true);
        await vi.waitFor(() => expect(boundary.active.size).toBe(0));
        expect(await rpc.invokeLocal(watchMethod, { directory: service.root })).toEqual({ status: 'cancelled' });
    } finally {
        caller.abort();
        await watch;
        await shutdown;
        await service.dispose();
        await probe;
    }
}, 25_000);

it('preserves native watcher capacity refusal through the registered Machine handler', async () => {
    await withTempDir('scm-watch-unavailable-', async directory => {
        await promisify(execFile)('git', ['init', '-q', directory]);
        boundary.failurePath = await realpath(directory);
        const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger() {} });
        registerScmHandlers(rpc, directory, { machineId: 'machine', registry: createTestGitScmBackendRegistry() });
        expect(await rpc.invokeLocal(watchMethod, { directory })).toMatchObject({ status: 'unavailable', reason: { code: 'ENOSPC' } });
        await vi.waitFor(() => expect(boundary.active.size).toBe(0));
    });
});

it('invalidates cached status from before native watch enrollment', async () => {
    await withTempDir('scm-watch-enrollment-', async directory => {
        await promisify(execFile)('git', ['init', '-q', directory]);
        await writeFile(join(directory, 'before.txt'), 'before enrollment');
        const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger() {} });
        registerScmHandlers(rpc, directory, { machineId: 'machine', registry: createTestGitScmBackendRegistry() });
        vi.useFakeTimers({ toFake: ['Date'] });
        const controller = new AbortController();
        let observation: Promise<unknown> | undefined;
        try {
            expect(await rpc.invokeLocal(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: directory })).toMatchObject({ success: true,
                snapshot: { entries: expect.arrayContaining([expect.objectContaining({ path: 'before.txt' })]) } });
            await writeFile(join(directory, 'between.txt'), 'external edit before native demand');
            observation = rpc.invokeLocal(watchMethod, { directory, observationOnly: true }, { signal: controller.signal });
            expect(await rpc.invokeLocal(watchMethod, { directory })).toMatchObject({ status: 'ready' });
            expect(await rpc.invokeLocal(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: directory })).toMatchObject({ success: true,
                snapshot: { entries: expect.arrayContaining([expect.objectContaining({ path: 'between.txt' })]) } });
        } finally {
            controller.abort();
            await observation;
            vi.useRealTimers();
        }
        await vi.waitFor(() => expect(boundary.active.size).toBe(0));
    });
});

it('refuses a workspace outside the receiving Machine filesystem policy', async () => {
    await withTempDir('scm-watch-policy-', async directory => {
        const allowed = join(directory, 'allowed');
        const denied = join(directory, 'denied');
        await Promise.all([mkdir(allowed), mkdir(denied)]);
        const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger() {} });
        registerScmHandlers(rpc, allowed, { machineId: 'machine', accessPolicy: { kind: 'restrictedRoots', roots: [allowed] } });
        const result = await rpc.invokeLocal(watchMethod, { directory: denied });
        expect(result).toMatchObject({ status: 'unavailable', reason: { code: 'path_not_allowed' } });
    });
});

it.each(['surviving waiter', 'last waiter cancels', 'failed scan'] as const)('settles shared status demand for %s', async mode => {
    await withTempDir('scm-status-demand-', async directory => {
        await promisify(execFile)('git', ['init', '-q', directory]);
        await writeFile(join(directory, 'pending.txt'), 'pending');
        const scans: Array<{ complete(code?: number): Promise<void>; stopped: boolean }> = [];
        const source: WorkspaceSource = {
            ...localWorkspaceSource,
            spawn(request) {
                if (!request.args.includes('--porcelain=v2')) return localWorkspaceSource.spawn(request);
                // Hold only the OS process boundary. Successful output comes from Git itself.
                const child = Object.assign(new EventEmitter(), {
                    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
                    pid: undefined, exitCode: null as number | null, signalCode: null, killed: false,
                    kill: () => false,
                    async terminateTree() {
                        scan.stopped = true;
                        finish(-1);
                    },
                });
                function finish(code: number, output = '') {
                    if (child.exitCode !== null) return;
                    child.exitCode = code;
                    child.stdout.end(output);
                    child.stderr.end();
                    child.emit('exit', code, null);
                    child.emit('close', code, null);
                }
                const scan = {
                    stopped: false,
                    async complete(code = 0) {
                        if (child.exitCode !== null) return;
                        const output = code === 0
                            ? (await promisify(execFile)(request.command, [...request.args], { cwd: request.cwd })).stdout
                            : '';
                        finish(code, output);
                    },
                };
                scans.push(scan);
                // The OS double implements only the process and stream events SCM consumes.
                return child as unknown as ReturnType<WorkspaceSource['spawn']>;
            },
        };
        const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger() {} });
        registerScmHandlers(rpc, directory, { machineId: 'machine', registry: createTestGitScmBackendRegistry(),
            selectWorkspaceSource: async () => source });
        const first = new AbortController();
        const second = new AbortController();
        const read = (signal?: AbortSignal) => rpc.invokeLocal(RPC_METHODS.SCM_STATUS_SNAPSHOT, { cwd: directory }, { signal });
        const successful = { success: true, snapshot: { entries: expect.arrayContaining([expect.objectContaining({ path: 'pending.txt' })]) } };
        const a = read(first.signal);
        const b = read(second.signal);
        let retry: Promise<unknown> | undefined;
        try {
            await vi.waitFor(() => {
                expect(scans).toHaveLength(1);
                expect(rpc.getActiveHandlerExecutions()).toHaveLength(2);
            });
            if (mode === 'failed scan') {
                await scans[0].complete(128);
                await expect(b).resolves.toMatchObject({ success: false });
            } else {
                let firstResult: unknown;
                void a.then(result => { firstResult = result; });
                first.abort();
                await vi.waitFor(() => expect(firstResult).toMatchObject({ success: false, errorCode: 'COMMAND_CANCELLED' }));
                expect(scans[0].stopped).toBe(false);
                if (mode === 'surviving waiter') {
                    await scans[0].complete();
                    await expect(b).resolves.toMatchObject(successful);
                    await expect(read()).resolves.toMatchObject(successful);
                    expect(scans).toHaveLength(1);
                    return;
                }
                second.abort();
                await expect(b).resolves.toMatchObject({ success: false, errorCode: 'COMMAND_CANCELLED' });
                await vi.waitFor(() => expect(scans[0].stopped).toBe(true));
            }
            retry = read();
            await vi.waitFor(() => expect(scans).toHaveLength(2));
            await scans[1].complete();
            await expect(retry).resolves.toMatchObject(successful);
        } finally {
            first.abort();
            second.abort();
            await Promise.all(scans.map(scan => scan.complete()));
            await Promise.allSettled([a, b, retry]);
        }
    });
});
