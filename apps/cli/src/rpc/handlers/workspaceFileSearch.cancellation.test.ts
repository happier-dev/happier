import { execFileSync } from 'node:child_process';
import { clearTimeout, setTimeout } from 'node:timers';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { callSocketRpc } from '@happier-dev/sync-client';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerWorkspaceFileSearchHandler } from './workspaceFileSearch';
import { localWorkspaceSource } from '@/workspaces/source/localWorkspaceSource';
import { runWithWorkspaceSource } from '@/workspaces/source/workspaceSource';

function isPidAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
}

/**
 * In-memory Socket bridge wiring real callSocketRpc (caller) -> real RpcHandlerManager (daemon)
 * with optional wire cancellation drop or caller-disconnect simulation, driving a real rg child.
 */
function createDaemonRpcBridge(options?: Readonly<{ dropCancelOnWire?: boolean; forwardTimeoutToDaemon?: boolean }>) {
    const daemonListeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const daemonSocket = {
        on(event: string, listener: (...args: unknown[]) => void) {
            let set = daemonListeners.get(event);
            if (!set) {
                set = new Set();
                daemonListeners.set(event, set);
            }
            set.add(listener);
            return daemonSocket;
        },
        emit(_event: string, _payload?: unknown) {
            return true;
        },
    };
    const emitToDaemon = (event: string, payload: unknown) => {
        for (const listener of daemonListeners.get(event) ?? []) {
            listener(payload);
        }
    };

    const manager = new RpcHandlerManager({
        scopePrefix: 'machine-1',
        encryptionMode: 'plain',
        logger: () => {},
    });
    manager.onSocketConnect(daemonSocket as unknown as Parameters<RpcHandlerManager['onSocketConnect']>[0]);

    const activeCallerRequests = new Set<string>();
    const cancelEmits: Array<{ requestId: string }> = [];
    let syntheticRequestSeq = 0;
    const callerSocket = {
        connected: true,
        emit(event: string, payload?: unknown) {
            if (event === SOCKET_RPC_EVENTS.CANCEL) {
                const requestId = (payload as { requestId?: string } | undefined)?.requestId;
                if (requestId) {
                    cancelEmits.push({ requestId });
                    if (!options?.dropCancelOnWire) {
                        activeCallerRequests.delete(requestId);
                        emitToDaemon(SOCKET_RPC_EVENTS.CANCEL, { requestId });
                    }
                }
            }
            return true;
        },
        emitWithAck(event: string, payload: { method: string; params: unknown; requestId?: string; timeoutMs?: number }) {
            if (event !== SOCKET_RPC_EVENTS.CALL) {
                return Promise.reject(new Error(`Unexpected event: ${event}`));
            }
            // Mirrors server registerSocketRpcHandlers.ts assigning a server-owned targetRequestId
            // for workspace search even when the caller omitted requestId.
            const targetRequestId = payload.requestId ?? `rpc_srv_${++syntheticRequestSeq}`;
            activeCallerRequests.add(targetRequestId);
            return manager.handleRequest({
                method: payload.method,
                params: payload.params,
                requestId: targetRequestId,
                ...(options?.forwardTimeoutToDaemon !== false && payload.timeoutMs !== undefined ? { timeoutMs: payload.timeoutMs } : {}),
            }).then((raw) => {
                activeCallerRequests.delete(targetRequestId);
                return { ok: true, result: raw };
            });
        },
        timeout(timeoutMs: number) {
            return {
                emitWithAck(event: string, payload: { method: string; params: unknown; requestId?: string }) {
                    let timer: ReturnType<typeof setTimeout> | undefined;
                    return Promise.race([
                        callerSocket.emitWithAck(event, { ...payload, timeoutMs }),
                        new Promise<never>((_resolve, reject) => {
                            timer = setTimeout(() => reject(new Error('operation has timed out')), timeoutMs);
                            timer.unref?.();
                        }),
                    ]).finally(() => {
                        if (timer !== undefined) clearTimeout(timer);
                    });
                },
            };
        },
    };

    return {
        manager,
        callerSocket,
        cancelEmits,
        simulateCallerSocketDisconnect() {
            // Mirrors server registerSocketRpcHandlers disconnect handler cancelling activeCancellations
            for (const requestId of [...activeCallerRequests]) {
                activeCallerRequests.delete(requestId);
                emitToDaemon(SOCKET_RPC_EVENTS.CANCEL, { requestId });
            }
        },
        simulateDaemonSocketDisconnect() {
            manager.onSocketDisconnect('transport close');
        },
    };
}

describe.skipIf(process.platform === 'win32')('workspaceFileSearch end-to-end real rg cancellation paths', () => {
    let root: string;
    let fifo: string;
    let spawnedPids: number[];

    beforeEach(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-ws-search-cancel-e2e-'));
        fifo = join(root, 'stall.fifo');
        await mkdir(root, { recursive: true });
        execFileSync('mkfifo', [fifo]);
        spawnedPids = [];
    });

    afterEach(async () => {
        for (const pid of spawnedPids) {
            try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ }
        }
        await rm(root, { recursive: true, force: true });
    });

    function createObservedStallSource() {
        let onPid: ((pid: number) => void) | undefined;
        const pidPromise = new Promise<number>((resolve) => { onPid = resolve; });
        const source = {
            ...localWorkspaceSource,
            toolLaunch: (request: Parameters<typeof localWorkspaceSource.toolLaunch>[0]) => {
                if (request.tool === 'ripgrep') {
                    return localWorkspaceSource.toolLaunch({ ...request, args: request.args.slice(0, -1).concat(fifo) });
                }
                return localWorkspaceSource.toolLaunch(request);
            },
            spawn: (request: Parameters<typeof localWorkspaceSource.spawn>[0]) => {
                const child = localWorkspaceSource.spawn(request);
                if (typeof child.pid === 'number') {
                    spawnedPids.push(child.pid);
                    onPid?.(child.pid);
                }
                return child;
            },
        };
        return { source, pidPromise };
    }

    async function awaitRgPid(pidPromise: Promise<number>, callPromise: Promise<unknown>): Promise<number> {
        return await Promise.race([
            pidPromise,
            callPromise.then((settled) => {
                const err = settled && typeof settled === 'object' && 'error' in settled ? (settled as { error: unknown }).error : undefined;
                const detail = err instanceof Error ? `${err.name}: ${err.message}` : JSON.stringify(settled);
                throw new Error(`RPC settled before rg spawned: ${detail}`);
            }),
        ]);
    }

    it('kills real rg child when App page closes or new query aborts the caller signal', async () => {
        const bridge = createDaemonRpcBridge();
        registerWorkspaceFileSearchHandler(bridge.manager, root);
        const { source, pidPromise } = createObservedStallSource();
        const pageController = new AbortController();

        const callPromise = runWithWorkspaceSource(source, () => callSocketRpc({
            socket: bridge.callerSocket,
            target: { kind: 'machine', id: 'machine-1' },
            method: RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH,
            params: { rootPath: root, query: 'old plan names' },
            content: { mode: 'plain' },
            signal: pageController.signal,
            timeoutMs: null,
        })).then((value) => ({ value }), (error) => ({ error }));

        const rgPid = await awaitRgPid(pidPromise, callPromise);
        expect(isPidAlive(rgPid)).toBe(true);

        const abortedAt = Date.now();
        pageController.abort();

        const settled = await callPromise;
        expect('error' in settled && settled.error instanceof Error && settled.error.name === 'AbortError').toBe(true);
        await vi.waitFor(() => { expect(isPidAlive(rgPid)).toBe(false); }, { timeout: 2_000 });
        expect(Date.now() - abortedAt).toBeLessThan(2_000);
    }, 15_000);

    it('kills real rg child when Agent turn witness signal aborts', async () => {
        const bridge = createDaemonRpcBridge();
        registerWorkspaceFileSearchHandler(bridge.manager, root);
        const { source, pidPromise } = createObservedStallSource();
        const mcpController = new AbortController();
        const turnWitnessController = new AbortController();
        // Mirrors createActionToolExecutorBridge combining params.options.signal + witness.signal
        const combinedSignal = AbortSignal.any([mcpController.signal, turnWitnessController.signal]);

        const callPromise = runWithWorkspaceSource(source, () => callSocketRpc({
            socket: bridge.callerSocket,
            target: { kind: 'machine', id: 'machine-1' },
            method: RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH,
            params: { rootPath: root, query: 'old plan names' },
            content: { mode: 'plain' },
            signal: combinedSignal,
            timeoutMs: 20_000,
        })).then((value) => ({ value }), (error) => ({ error }));

        const rgPid = await awaitRgPid(pidPromise, callPromise);
        expect(isPidAlive(rgPid)).toBe(true);

        const abortedAt = Date.now();
        turnWitnessController.abort(new Error('Agent turn stopped'));

        const settled = await callPromise;
        expect('error' in settled && settled.error instanceof Error && settled.error.name === 'AbortError').toBe(true);
        await vi.waitFor(() => { expect(isPidAlive(rgPid)).toBe(false); }, { timeout: 2_000 });
        expect(Date.now() - abortedAt).toBeLessThan(2_000);
    }, 15_000);

    it('kills real rg child when caller socket disconnects', async () => {
        const bridge = createDaemonRpcBridge();
        registerWorkspaceFileSearchHandler(bridge.manager, root);
        const { source, pidPromise } = createObservedStallSource();

        const callPromise = runWithWorkspaceSource(source, () => callSocketRpc({
            socket: bridge.callerSocket,
            target: { kind: 'machine', id: 'machine-1' },
            method: RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH,
            params: { rootPath: root, query: 'old plan names' },
            content: { mode: 'plain' },
            timeoutMs: null,
        })).then((value) => ({ value }), (error) => ({ error }));

        const rgPid = await awaitRgPid(pidPromise, callPromise);
        expect(isPidAlive(rgPid)).toBe(true);

        const disconnectedAt = Date.now();
        bridge.simulateCallerSocketDisconnect();

        await callPromise;
        await vi.waitFor(() => { expect(isPidAlive(rgPid)).toBe(false); }, { timeout: 2_000 });
        expect(Date.now() - disconnectedAt).toBeLessThan(2_000);
    }, 15_000);

    it('kills real rg child when daemon socket disconnects', async () => {
        const bridge = createDaemonRpcBridge();
        registerWorkspaceFileSearchHandler(bridge.manager, root);
        const { source, pidPromise } = createObservedStallSource();

        const callPromise = runWithWorkspaceSource(source, () => callSocketRpc({
            socket: bridge.callerSocket,
            target: { kind: 'machine', id: 'machine-1' },
            method: RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH,
            params: { rootPath: root, query: 'old plan names' },
            content: { mode: 'plain' },
            timeoutMs: null,
        })).then((value) => ({ value }), (error) => ({ error }));

        const rgPid = await awaitRgPid(pidPromise, callPromise);
        expect(isPidAlive(rgPid)).toBe(true);

        const disconnectedAt = Date.now();
        bridge.simulateDaemonSocketDisconnect();

        await callPromise;
        await vi.waitFor(() => { expect(isPidAlive(rgPid)).toBe(false); }, { timeout: 2_000 });
        expect(Date.now() - disconnectedAt).toBeLessThan(2_000);
    }, 15_000);

    it('kills real rg child when caller RPC times out locally (via rpc-cancel)', async () => {
        // Do not forward timeoutMs to the daemon so only the caller's rpc-cancel stops rg.
        const bridge = createDaemonRpcBridge({ forwardTimeoutToDaemon: false });
        registerWorkspaceFileSearchHandler(bridge.manager, root);
        const { source, pidPromise } = createObservedStallSource();

        const startedAt = Date.now();
        const callPromise = runWithWorkspaceSource(source, () => callSocketRpc({
            socket: bridge.callerSocket,
            target: { kind: 'machine', id: 'machine-1' },
            method: RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH,
            params: { rootPath: root, query: 'old plan names' },
            content: { mode: 'plain' },
            // Both App (machineWorkspaceFileSearch) and Agent/CLI (callExactMachineRpc) pass a signal,
            // which opts the call into requestId cancellation custody.
            signal: new AbortController().signal,
            timeoutMs: 250,
        })).then((value) => ({ value }), (error) => ({ error }));

        const rgPid = await awaitRgPid(pidPromise, callPromise);
        expect(isPidAlive(rgPid)).toBe(true);

        const settled = await callPromise;
        expect('error' in settled).toBe(true);
        expect(bridge.cancelEmits).toHaveLength(1);
        await vi.waitFor(() => { expect(isPidAlive(rgPid)).toBe(false); }, { timeout: 2_000 });
        expect(Date.now() - startedAt).toBeLessThan(2_000);
    }, 15_000);

    it('kills real rg child via daemon RPC deadline even if wire rpc-cancel is dropped', async () => {
        const bridge = createDaemonRpcBridge({ dropCancelOnWire: true });
        registerWorkspaceFileSearchHandler(bridge.manager, root);
        const { source, pidPromise } = createObservedStallSource();

        const startedAt = Date.now();
        const callPromise = runWithWorkspaceSource(source, () => callSocketRpc({
            socket: bridge.callerSocket,
            target: { kind: 'machine', id: 'machine-1' },
            method: RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH,
            params: { rootPath: root, query: 'old plan names' },
            content: { mode: 'plain' },
            // Both App (machineWorkspaceFileSearch) and Agent/CLI (callExactMachineRpc) pass a signal,
            // which opts the call into requestId cancellation custody.
            signal: new AbortController().signal,
            timeoutMs: 250,
        })).then((value) => ({ value }), (error) => ({ error }));

        const rgPid = await awaitRgPid(pidPromise, callPromise);
        expect(isPidAlive(rgPid)).toBe(true);

        await callPromise;
        await vi.waitFor(() => { expect(isPidAlive(rgPid)).toBe(false); }, { timeout: 2_000 });
        expect(Date.now() - startedAt).toBeLessThan(2_000);
    }, 15_000);
});
