import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Socket } from 'socket.io-client';
import { expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonLocalServiceInventoryLauncherWatchResponseV1Schema, DaemonLocalServiceSessionProgramSummaryWatchResponseV1Schema } from '@happier-dev/protocol/local/services/inventory/v1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { createLocalServiceInventoryRegistry } from '@/daemon/local/services/inventory/registry';
import { createLocalServiceInventoryRoutes } from '@/daemon/local/services/inventory/routes';
import { createLocalServicesDaemonRuntime } from '@/daemon/local/services/runtime';
import { registerDaemonLocalServicesMachineRpcHandlers } from './daemonLocalServices';

it('retains admitted observation through registered inventory replies and releases it on transport cancellation', async () => {
    const machineId = 'machine_1';
    const registry = createLocalServiceInventoryRegistry();
    registry.replaceSnapshot({ v: 1, machineId, generatedAt: 1_000, refreshState: 'idle', entries: [], diagnostics: [] });
    const routes = createLocalServiceInventoryRoutes({ registry, accountId: 'custodian', machineId });
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger() {},
        authorizeRequest: request => authorizeMachineRpcRequest(request, {
            machineId, resolveCustodianAccountId: async () => 'custodian', resolveInstallationId: () => 'installation_1',
            // The Home admission response is the external authorization boundary.
            verifyMachineAdmission: async () => true,
        }) });
    registerDaemonLocalServicesMachineRpcHandlers(rpc, { accountId: 'custodian', machineId, localServicesInventory: routes });
    // Socket.IO is the transport boundary; cancellation goes through the real RPC manager.
    const socket = Object.assign(new EventEmitter(), { connected: true }) as unknown as Socket;
    rpc.onSocketConnect(socket);
    const method = `${machineId}:${RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH}`;
    const machineAdmission = { actorAccountId: 'custodian', custodianAccountId: 'custodian', machineId,
        installationId: 'installation_1', role: 'manage' as const, encryptionMode: 'plain' as const };
    const observing = rpc.handleRequest({ method, machineAdmission, requestId: 'inventory-observation',
        params: { machineId, observationOnly: true } });
    try {
        await vi.waitFor(() => expect(routes.watcherCount()).toBe(1));
        for (let index = 0; index < 8; index++) {
            const value = rpc.handleRequest({ method, machineAdmission, params: { machineId, sinceGeneratedAt: registry.getSnapshot().generatedAt } });
            await vi.waitFor(() => expect(routes.watcherCount()).toBe(2));
            registry.invalidate();
            expect(await value).toMatchObject({ protocolVersion: 1, changed: true });
            expect(routes.watcherCount()).toBe(1);
        }
    } finally {
        socket.emit(SOCKET_RPC_EVENTS.CANCEL, { requestId: 'inventory-observation' });
        await observing;
    }
    expect(routes.watcherCount()).toBe(0);
});

it('carries launcher scope demand through admitted RPC and retires it on cancellation', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-launcher-rpc-demand-')));
    await mkdir(join(root, 'packages', 'child'), { recursive: true });
    const packageFile = join(root, 'package.json');
    await writeFile(packageFile, JSON.stringify({ name: 'rpc', packageManager: 'npm@10', scripts: { dev: 'serve' } }));
    const machineId = 'machine_1';
    const runtime = createLocalServicesDaemonRuntime({ machineId, startLoop: false, inventoryEnabled: () => true,
        workspaceFacts: () => ({ facts: [{ path: root }], acceptedWorkspaceRefs: [{ id: 'workspace', serverId: 'home', machineId,
            rootPath: root, createdAtMs: 1 }], diagnostics: [] }),
        scan: async () => ({ listeners: [], processes: new Map(), workspaces: [], diagnostics: [] }) });
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger() {},
        authorizeRequest: request => authorizeMachineRpcRequest(request, {
            machineId, resolveCustodianAccountId: async () => 'custodian', resolveInstallationId: () => 'installation_1',
            verifyMachineAdmission: async () => true,
        }) });
    registerDaemonLocalServicesMachineRpcHandlers(rpc, { accountId: 'custodian', machineId,
        localServicesInventory: runtime.inventoryRoutes, localServicesLauncher: runtime.launcherRoutes });
    const socket = Object.assign(new EventEmitter(), { connected: true }) as unknown as Socket;
    rpc.onSocketConnect(socket);
    const machineAdmission = { actorAccountId: 'custodian', custodianAccountId: 'custodian', machineId,
        installationId: 'installation_1', role: 'manage' as const, encryptionMode: 'plain' as const };
    const method = `${machineId}:${RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH}`;
    const initial = await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root });
    let observing = rpc.handleRequest({ method, machineAdmission, requestId: 'scoped-observation',
        params: { machineId, launcherProjection: { request: { workspaceRoot: root }, targets: initial.targets } } });
    try {
        await vi.waitFor(() => expect(runtime.inventoryRoutes.watcherCount()).toBe(1));
        await vi.waitFor(async () => expect((await runtime.launcherRoutes.getSnapshot({ workspaceRoot: root, discovery: 'cached' }))
            .targets.flatMap(target => target.sourceClass?.kind === 'package_script' ? [target.sourceClass.scriptName] : [])).toEqual(['dev']));
        await writeFile(packageFile, JSON.stringify({ name: 'rpc', packageManager: 'npm@10', scripts: { preview: 'serve' } }));
        const changed = DaemonLocalServiceInventoryLauncherWatchResponseV1Schema.parse(await observing);
        expect(changed.changed).toBe(true);
        if (!changed.changed) throw new Error('Expected changed launcher projection');
        expect(changed.snapshot.targets
            .flatMap(target => target.sourceClass?.kind === 'package_script' ? [target.sourceClass.scriptName] : []))
            .toEqual(['preview']);
        observing = rpc.handleRequest({ method, machineAdmission, requestId: 'scoped-observation',
            params: { machineId, launcherProjection: { request: { workspaceRoot: root }, targets: changed.snapshot.targets } } });
        await vi.waitFor(() => expect(runtime.inventoryRoutes.watcherCount()).toBe(1));
    } finally {
        socket.emit(SOCKET_RPC_EVENTS.CANCEL, { requestId: 'scoped-observation' });
        await observing; await runtime.stop(); await rm(root, { recursive: true, force: true });
    }
    expect(runtime.inventoryRoutes.watcherCount()).toBe(0);
});


it('pushes only the requested Session program count and ports without requesting a native scan', async () => {
    const machineId = 'machine_1';
    const registry = createLocalServiceInventoryRegistry();
    const snapshot = { v: 1 as const, machineId, generatedAt: 1_000, refreshState: 'idle' as const,
        entries: [], diagnostics: [], backgroundPrograms: [] };
    registry.replaceSnapshot(snapshot);
    const ensureFreshSnapshot = vi.fn(async () => {});
    const onWatcherCountChanged = vi.fn();
    const routes = createLocalServiceInventoryRoutes({ registry, accountId: 'custodian', machineId, ensureFreshSnapshot, onWatcherCountChanged });
    const rpc = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger() {},
        authorizeRequest: request => authorizeMachineRpcRequest(request, {
            machineId, resolveCustodianAccountId: async () => 'custodian', resolveInstallationId: () => 'installation_1',
            verifyMachineAdmission: async () => true,
        }) });
    registerDaemonLocalServicesMachineRpcHandlers(rpc, { accountId: 'custodian', machineId, localServicesInventory: routes });
    const socket = Object.assign(new EventEmitter(), { connected: true }) as unknown as Socket;
    rpc.onSocketConnect(socket);
    const method = `${machineId}:${RPC_METHODS.DAEMON_LOCAL_SERVICES_INVENTORY_WATCH}`;
    const machineAdmission = { actorAccountId: 'custodian', custodianAccountId: 'custodian', machineId,
        installationId: 'installation_1', role: 'manage' as const, encryptionMode: 'plain' as const };
    const sessionId = 'session-open';
    const empty = { runningCount: 0, ports: [] };
    const projection = (held?: Readonly<{ runningCount: number; ports: number[] }>) =>
        ({ machineId, sessionProgramSummary: { sessionId, ...(held ? { held } : {}) } });
    expect(await rpc.handleRequest({ method, machineAdmission, params: projection() }))
        .toEqual({ protocolVersion: 1, changed: true, summary: empty });
    await expect(rpc.handleRequest({ method, machineAdmission: { ...machineAdmission, actorAccountId: 'foreign',
        role: 'use' }, params: projection() })).resolves.toMatchObject({
            error: 'requester_credentials_unavailable', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });

    const observing = rpc.handleRequest({ method, machineAdmission, requestId: 'session-summary', params: projection(empty) });
    let settled = false;
    void observing.then(() => { settled = true; });
    const program = { id: 'bg:open:21', sessionId, workspacePath: '/repo', pid: 21, command: 'secret command', label: 'Worker', status: 'running' as const,
        ports: [5173, 9090].map(port => ({ port, address: '127.0.0.1', addressLabel: `:${port}`, protocol: 'tcp' as const,
            inventoryId: `listener-${port}` })) };
    const other = { ...program, id: 'bg:unrelated:22', sessionId: 'session-unrelated', pid: 22, ports: [] };
    try {
        // Let admitted RPC authorization settle so the held watch is parked before publication.
        await new Promise<void>(resolve => setImmediate(resolve));
        registry.replaceSnapshot({ ...snapshot, generatedAt: 1_100, backgroundPrograms: [other] });
        await Promise.resolve();
        expect(settled).toBe(false);
        registry.replaceSnapshot({ ...snapshot, generatedAt: 1_200, backgroundPrograms: [other, program], recordedProgramFailures: [
            { terminalId: 'failed-build', terminalKey: 'build', cwd: '/repo', sessionId, ended: true, exit: { exitCode: 17, signal: null } },
            { terminalId: 'foreign-build', terminalKey: 'build', cwd: '/repo', sessionId: 'session-unrelated', ended: true, exit: { exitCode: 19, signal: null } },
        ] });
        expect(DaemonLocalServiceSessionProgramSummaryWatchResponseV1Schema.parse(await observing))
            .toEqual({ protocolVersion: 1, changed: true, summary: { runningCount: 1, exitedCount: 1, ports: [5173, 9090] } });
        expect(routes.watcherCount()).toBe(0);
        expect(onWatcherCountChanged).not.toHaveBeenCalled();
        expect(ensureFreshSnapshot).not.toHaveBeenCalled();
    } finally {
        socket.emit(SOCKET_RPC_EVENTS.CANCEL, { requestId: 'session-summary' });
        await observing;
    }
});
