import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { parseCapabilityId } from '@happier-dev/protocol/capabilities';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { CapabilitiesInvokeRequest } from '@/sync/api/capabilities/capabilitiesProtocol';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { UpdateItem } from './items/updateItem';

const boundary = vi.hoisted(() => ({
    invoke: vi.fn<(accountId: string, request: CapabilitiesInvokeRequest) => Promise<unknown>>(),
}));

let runUpdateBatch: typeof import('./machineUpdateRuns').runUpdateBatch;
let runMachineItemUpdate: typeof import('./machineUpdateRuns').runMachineItemUpdate;
let readMachineUpdateRuns: typeof import('./machineUpdateRuns').readMachineUpdateRuns;
let observeMachineUpdateRun: typeof import('./machineUpdateRuns').observeMachineUpdateRun;

// Install the network before warming the real Sync graph; each case retains
// the same transport delegates instead of reloading them under a fake clock.
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { MACHINE_UPDATE_FACTS_CACHE_SALT } = await import('./machineUpdateFacts');
afterAll(async () => { await network.dispose(); });

// Validate the untyped daemon-network payload without replacing the capability or scope owners.
function isInvokeRequest(value: unknown): value is CapabilitiesInvokeRequest {
    return value !== null && typeof value === 'object'
        && 'id' in value && parseCapabilityId(value.id) !== null
        && 'method' in value && typeof value.method === 'string'
        && (!('params' in value) || (value.params !== null && typeof value.params === 'object' && !Array.isArray(value.params)));
}

function item(id: string, subject: UpdateItem['subject']): UpdateItem {
    return {
        id, subject, machineId: 'studio', title: id, currentVersion: '1', latestVersion: '2',
        state: 'available', progressPercent: null, step: null, managedBy: 'happier',
        action: { kind: 'run', verb: 'update' }, failure: null, skipped: false,
    };
}

describe('machine update account scope at the real RPC credential boundary', () => {
    let homeUrl: string;
    let homeNumber = 0;
    let scope: { serverId: string; accountId: string };
    beforeEach(async () => {
        boundary.invoke.mockReset();
        network.resetRequests();
        homeUrl = `https://updates-account-scope-${++homeNumber}.example.test`;
        const home = await network.addHome(homeUrl, 'account-a');
        scope = { serverId: home.id, accountId: home.accountId };
        network.setRpcResponder(async (request) => {
            if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {} };
            expect(request.serverUrl).toBe(home.serverUrl);
            expect(request.targetId).toBe('studio');
            expect(request.method).toBe(RPC_METHODS.CAPABILITIES_INVOKE);
            if (!isInvokeRequest(request.payload) || !request.token) throw new Error('Malformed daemon invoke fixture');
            const { parseToken } = await import('@/utils/auth/parseToken');
            return await boundary.invoke(parseToken(request.token), request.payload);
        });
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        await loadSyncSingletonForTests();
        const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        await upsertAndActivateServer({ serverUrl: home.serverUrl });
        await restoreConnectionToActiveServer({ token: home.token });
        ({ runUpdateBatch, runMachineItemUpdate, readMachineUpdateRuns, observeMachineUpdateRun } = await import('./machineUpdateRuns'));
    });
    afterEach(async () => {
        const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        await disconnectActiveServerConnection();
        const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
        const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
        serverScopedRpcSocketPool.resetForTests();
        resetScopedMachineTransportCacheForTests();
    });

    it('releases a detached facts refresh when its owning Account retires', async () => {
        const { refreshMachineUpdateFacts } = await import('./machineUpdateRuns');
        const { getMachineCapabilitiesCacheState } = await import('@/hooks/server/useMachineCapabilitiesCache');
        network.setRpcResponder(async (request) => {
            expect(request.method).toBe(RPC_METHODS.CAPABILITIES_DETECT);
            return await new Promise(() => {});
        });
        refreshMachineUpdateFacts(scope.serverId, 'studio', { accountScope: scope });
        await vi.waitFor(() => expect(network.requests.some(request => request.method === RPC_METHODS.CAPABILITIES_DETECT)).toBe(true));
        expect(getMachineCapabilitiesCacheState('studio', scope.serverId, MACHINE_UPDATE_FACTS_CACHE_SALT, scope.accountId)?.status).toBe('loading');
        const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        await disconnectActiveServerConnection();
        await vi.waitFor(() => expect(getMachineCapabilitiesCacheState('studio', scope.serverId, MACHINE_UPDATE_FACTS_CACHE_SALT, scope.accountId)?.status).toBe('idle'));
    });

    it('re-reads fresh latest-version facts through the capability cache after an agent update on the initiating Account', async () => {
        const { getMachineCapabilitiesCacheState } = await import('@/hooks/server/useMachineCapabilitiesCache');
        network.setRpcResponder(async (request) => {
            expect(request.serverUrl).toBe(homeUrl);
            expect(request.targetId).toBe('studio');
            if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {} };
            if (request.method === 'daemon.agents.install.start') return { ok: true, jobId: 'job-refresh' };
            if (request.method === 'daemon.agents.install.list') return { ok: true, jobs: [] };
            if (request.method === 'daemon.agents.install.read') return { ok: true, steps: [], progress: [], events: [],
                nextCursor: 0, done: true, outcome: { kind: 'succeeded', version: '2.1.283' } };
            throw new Error('Unexpected update RPC');
        });
        await runMachineItemUpdate(item('agent-fresh-facts', { kind: 'agent-cli', agentId: 'claude' }), { scope });

        await vi.waitFor(() => expect(getMachineCapabilitiesCacheState('studio', scope.serverId, MACHINE_UPDATE_FACTS_CACHE_SALT, scope.accountId)?.status).toBe('loaded'));
        const refreshes = network.requests.filter(request => request.method === RPC_METHODS.CAPABILITIES_DETECT);
        expect(refreshes).toEqual([expect.objectContaining({ serverUrl: homeUrl, targetId: 'studio', payload: expect.objectContaining({
            bypassCache: true,
            requests: expect.arrayContaining([{ id: 'cli.claude', params: { includeLatestVersion: true } }]),
        }) })]);
        expect(observeMachineUpdateRun(readMachineUpdateRuns(scope), 'agent-fresh-facts')).toMatchObject({ running: false, errorMessage: null });
    });

    it('lets each Account start an update for the same Machine on the same Home', async () => {
        const sharedTool = item('studio:tool:gh', { kind: 'installable', key: 'gh' });
        const other = { ...scope, accountId: 'account-b' };
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        let entered!: () => void;
        const firstIssued = new Promise<void>(resolve => { entered = resolve; });
        boundary.invoke.mockImplementation(async accountId => {
            if (accountId === scope.accountId) {
                entered();
                await held;
                return { ok: false, error: { code: 'update-not-verified', message: 'First update failed.' } };
            }
            return { ok: true, result: { alreadyCurrent: true } };
        });

        const first = runMachineItemUpdate(sharedTool, { scope });
        try {
            await firstIssued;
            await network.setAccount(homeUrl, other.accountId);
            expect(await runMachineItemUpdate(sharedTool, { scope: other })).toMatchObject({
                supported: true, response: { ok: true, result: { alreadyCurrent: true } },
            });
        } finally {
            release();
            await first;
        }
    });

    it('rejects a queued installable update after same-server account replacement', async () => {
        const first = item('first-installable', { kind: 'installable', key: 'gh' });
        const second = item('second-installable', { kind: 'installable', key: 'gh' });
        let release!: () => void;
        const pending = new Promise<void>((resolve) => { release = resolve; });
        let entered!: () => void;
        const firstIssued = new Promise<void>((resolve) => { entered = resolve; });
        boundary.invoke.mockImplementation(async (_accountId, request) => {
            entered();
            await pending;
            return request.method === 'start'
                ? { ok: true, result: { taskId: 'task-queued' } }
                : { ok: true, result: { protocolVersion: 1, taskId: 'task-queued', ok: true } };
        });
        const running = runUpdateBatch(scope, [first, second], (update) => runMachineItemUpdate(update, { scope }));
        await firstIssued;
        await network.setAccount(homeUrl, 'account-b');
        release();
        await running;

        expect(boundary.invoke.mock.calls.map(([accountId]) => accountId)).toEqual(['account-a']);
        expect(observeMachineUpdateRun(readMachineUpdateRuns(scope), second.id)).toMatchObject({
            running: false, errorMessage: expect.any(String),
        });
    });

    it.each(['accepted', 'outcome_unknown'] as const)('keeps a remote CLI %s reply in the initiating Account', async (outcome) => {
        const cli = item(`cli-remote-${outcome}`, { kind: 'happier-cli' });
        const other = { ...scope, accountId: 'account-b' };
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createMachineConnectionActionDeps } = await import('@/sync/ops/actions/machineConnectionActionDeps');
        const { createUpdatesAction, registerUpdatesActionOwner } = await import('./updatesActionRuntime');
        const { parseToken } = await import('@/utils/auth/parseToken');
        const account = await captureLazyActionAccountContext(scope.serverId);
        const unregister = registerUpdatesActionOwner(() => ({
            scope, machineOnly: true,
            groups: [{ id: 'machine:studio', kind: 'machine', machineId: 'studio', machineName: 'Studio', online: true,
                lastSeenAt: null, lastCliUpdateSignature: 'previous-update', items: [cli] }],
        }));
        network.setRpcResponder(async (request) => {
            if (request.method === RPC_METHODS.CAPABILITIES_DETECT) return { protocolVersion: 1, results: {} };
            expect(request.method).toBe(RPC_METHODS.MACHINES_CLI_UPDATE_REMOTE);
            expect(request).toMatchObject({ serverUrl: homeUrl, targetId: 'studio', payload: { machineId: 'studio' } });
            if (!request.token) throw new Error('Remote Update fixture requires Account credentials');
            expect(parseToken(request.token)).toBe(scope.accountId);
            if (outcome === 'accepted') return { status: 'accepted' };
            await network.setAccount(homeUrl, other.accountId);
            return { ok: false, errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN, error: 'Update admission could not be confirmed' };
        });
        const childExecutor = createActionExecutor({
            ...createMachineConnectionActionDeps({ account }),
            readActionsSettings: (context) => normalizeActionsSettingsV1(context.actionsSettings),
        } satisfies Partial<ActionExecutorDeps> as unknown as ActionExecutorDeps);
        const action = createUpdatesAction(account, (_parent, id, input, context) => childExecutor.execute(id, input, context));
        try {
            const result = action({
                actionId: 'machines.cli.update', input: { target: { kind: 'machine', machineId: 'studio' } },
                context: { surface: 'ui', authority: 'account_automation', serverId: scope.serverId,
                    runtimeAccountId: scope.accountId, bypassApprovals: true },
            });
            if (outcome === 'accepted') {
                await expect(result).resolves.toEqual({ status: 'requested' });
                expect(readMachineUpdateRuns(scope).get(cli.id)).toEqual({ status: 'accepted', baseline: 'previous-update' });
            } else {
                await expect(result).rejects.toMatchObject({ code: RPC_ERROR_CODES.OUTCOME_UNKNOWN });
                expect(readMachineUpdateRuns(scope).get(cli.id)).toMatchObject({ status: 'failed' });
            }
            expect(readMachineUpdateRuns(other).has(cli.id)).toBe(false);
        } finally {
            unregister();
            account.dispose();
        }
    });
});
