import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook } from '@/dev/testkit';
import { HappyError } from '@/utils/errors/errors';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc/errors';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

// Machine RPC and the dispatch of the admitted Remote Update are the system boundaries.
const rpc = vi.hoisted(() => ({
    invoke: vi.fn(),
    detect: vi.fn(async (..._args: unknown[]) => ({ supported: true, response: { protocolVersion: 1, results: {} } })),
    jobs: new Map<string, import('@happier-dev/protocol/daemon/agent-install-jobs').AgentInstallJob[]>(),
    jobOutcome: { kind: 'succeeded', version: '2.1.283' } as import('@happier-dev/protocol/daemon/agent-install-jobs').AgentInstallJobOutcome,
    machineRpc: vi.fn(),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(rpc.machineRpc);
});

vi.mock('@/sync/ops', () => ({
    machineCapabilitiesInvoke: (...args: unknown[]) => rpc.invoke(...args),
    // The capability cache owner's detect RPC: the facts re-read after an update.
    machineCapabilitiesDetect: (...args: unknown[]) => rpc.detect(...args),
}));

import type { UpdateItem } from './items/updateItem';
import { buildAgentCliUpdateItem, buildRemoteCliUpdateItem } from './items/buildMachineUpdateItems';
import { planUpdateAll } from './items/buildUpdatesSummary';

const runs = await import('./machineUpdateRuns');
let testSequence = 0;
let serverA = '';

const remoteCli: UpdateItem = {
    id: 'studio:happier-cli',
    subject: { kind: 'happier-cli' },
    machineId: 'studio',
    title: 'Happier CLI',
    currentVersion: '0.2.12',
    latestVersion: '0.2.14',
    state: 'available',
    progressPercent: null,
    step: null,
    managedBy: 'happier',
    action: { kind: 'run', verb: 'update' },
    failure: null,
    skipped: false,
};

function observeCliUpdate(dispatch: () => Promise<void> = async () => {}) {
    return runs.observeRemoteCliUpdate({ serverId: serverA, accountId: 'account-a' }, remoteCli.id, 'studio', '', dispatch);
}

describe('runMachineItemUpdate — a remote CLI update is started, then observed', () => {

    it('keeps a failed machine ordered and the batch observable until another started machine settles on the initiating account', async () => {
        vi.useRealTimers();
        const scope = { serverId: serverA, accountId: 'original-batch-account' };
        const other = { ...scope, accountId: 'other-batch-account' };
        const agent: UpdateItem = { ...remoteCli, id: 'ordered:agent:codex', machineId: 'ordered', subject: { kind: 'agent-cli', agentId: 'codex' } };
        const cli: UpdateItem = { ...remoteCli, id: 'ordered:happier-cli', machineId: 'ordered' };
        const parallel: UpdateItem = { ...agent, id: 'parallel:agent:claude', machineId: 'parallel', subject: { kind: 'agent-cli', agentId: 'claude' } };
        let release!: () => void;
        const pending = new Promise<void>((resolve) => { release = resolve; });
        const transport = rpc.machineRpc.getMockImplementation()!;
        rpc.machineRpc.mockImplementation(async (request) => {
            if (request.method === 'daemon.agents.install.read') {
                if (request.payload.jobId === 'job-claude') await pending;
                if (request.payload.jobId === 'job-codex') return { ok: true, steps: [], progress: [], events: [], nextCursor: 0, done: true,
                    outcome: { kind: 'failed', code: 'install_failed', stepId: 'cli', message: 'Failed.' } };
            }
            return transport(request);
        });
        const startCliUpdate = vi.fn(async () => {});
        const execute = (item: UpdateItem) => item.id === cli.id
            ? runs.observeRemoteCliUpdate(scope, item.id, 'ordered', '', startCliUpdate)
            : runs.runMachineItemUpdate(item, { scope });
        const initial = await renderHook(() => runs.useUpdateBatch(scope, [cli, agent, parallel], execute));
        let completion!: Promise<void>;
        await act(async () => { completion = initial.getCurrent().updateAll(); });
        expect(initial.getCurrent().batch).toEqual({ done: 2, total: 3, stopping: false });
        await initial.unmount();
        const switched = await renderHook(() => runs.useUpdateBatch(other, [], execute));
        expect(switched.getCurrent().batch).toBeNull();
        await act(async () => { switched.getCurrent().stopAfterCurrent(); });
        const original = await renderHook(() => runs.useUpdateBatch(scope, [], execute));
        expect(original.getCurrent().batch).toEqual({ done: 2, total: 3, stopping: false });
        const actions = () => rpc.machineRpc.mock.calls.filter(([request]) => request.method === 'daemon.agents.install.start');
        expect(actions().map(([request]) => request.payload.agentId)).toEqual(['codex', 'claude']);
        expect(runs.readMachineUpdateRuns(scope).get(cli.id)).toMatchObject({ status: 'accepted' });
        await act(async () => { release(); await completion; });
        expect(original.getCurrent().batch).toBeNull();
        for (const [request] of actions()) expect(request.serverId).toBe(scope.serverId);
        expect(runs.readUnseenUpdateCompletions(scope).get(parallel.id)).toBe('done');
        expect(runs.readUnseenUpdateCompletions(other).size).toBe(0);
        expect(runs.observeMachineUpdateRun(runs.readMachineUpdateRuns(scope), agent.id)).toMatchObject({
            running: false, errorMessage: 'agentInstallJob.failedBody machineAgents.failedKept',
        });
        await switched.unmount();
        await original.unmount();
    });

    it('shares disjoint groups but rejects another presentation of an already planned machine', async () => {
        vi.useRealTimers();
        const scope = { serverId: serverA, accountId: 'group-batch-account' };
        const first: UpdateItem = { ...remoteCli, id: 'group-one:agent:codex', machineId: 'group-one', subject: { kind: 'agent-cli', agentId: 'codex' } };
        const second: UpdateItem = { ...first, id: 'group-two:agent:claude', machineId: 'group-two', subject: { kind: 'agent-cli', agentId: 'claude' } };
        let release!: () => void;
        const pending = new Promise<void>((resolve) => { release = resolve; });
        const transport = rpc.machineRpc.getMockImplementation()!;
        rpc.machineRpc.mockImplementation(async (request) => {
            if (request.method === 'daemon.agents.install.read') await pending;
            return transport(request);
        });
        const execute = (item: UpdateItem) => runs.runMachineItemUpdate(item, { scope });
        const hook = await renderHook(() => runs.useUpdateBatch(scope, [first, second], execute));
        let firstCompletion!: Promise<void>;
        let secondCompletion!: Promise<void>;
        await act(async () => {
            firstCompletion = hook.getCurrent().updateGroup({ id: 'one', items: [first] });
            secondCompletion = hook.getCurrent().updateGroup({ id: 'two', items: [second] });
        });
        const snapshot = hook.getCurrent().batch;
        expect(snapshot).toEqual({ done: 0, total: 2, stopping: false });
        expect(runs.readUpdateBatch(scope)).toBe(snapshot);
        expect(runs.readUpdateBatch(scope)).toBe(snapshot);
        await act(async () => {
            await hook.getCurrent().updateGroup({ id: 'another-presentation', items: [{ ...second, id: 'group-one:agent:claude', machineId: first.machineId }] });
            await hook.getCurrent().updateAll();
        });
        expect(hook.getCurrent().batch).toBe(snapshot);
        const starts = rpc.machineRpc.mock.calls.filter(([request]) => request.method === 'daemon.agents.install.start');
        expect(starts.map(([request]) => request.machineId)).toEqual(['group-one', 'group-two']);
        await hook.unmount();
        const reopened = await renderHook(() => runs.useUpdateBatch(scope, [], execute));
        expect(reopened.getCurrent().batch).toBe(snapshot);
        await act(async () => { release(); await Promise.all([firstCompletion, secondCompletion]); });
        expect(reopened.getCurrent().batch).toBeNull();
        await reopened.unmount();
    });

    it.each(['all', 'group'] as const)('reopening adopts the %s plan and Stop prevents the next update through the real install owner', async (action) => {
        vi.useRealTimers();
        const scope = { serverId: serverA, accountId: 'batch-owner' };
        const first: UpdateItem = { ...remoteCli, id: 'queued:agent:codex', machineId: 'queued', subject: { kind: 'agent-cli', agentId: 'codex' } };
        const second: UpdateItem = { ...first, id: 'queued:agent:claude', subject: { kind: 'agent-cli', agentId: 'claude' } };
        const items = [first, second];
        const group = { id: 'machine:queued', items };
        let release!: () => void;
        const pending = new Promise<void>((resolve) => { release = resolve; });
        const transport = rpc.machineRpc.getMockImplementation()!;
        rpc.machineRpc.mockImplementation(async (request) => {
            if (request.method === 'daemon.agents.install.read' && request.payload.jobId === 'job-codex') await pending;
            return transport(request);
        });
        const execute = (item: UpdateItem) => runs.runMachineItemUpdate(item, { scope });
        const open = () => renderHook(() => runs.useUpdateBatch(scope, items, execute));
        const initial = await open();
        let completion!: Promise<void>;
        await act(async () => {
            completion = action === 'all' ? initial.getCurrent().updateAll() : initial.getCurrent().updateGroup(group);
        });
        await initial.unmount();
        const reopened = await open();
        expect(reopened.getCurrent().batch).toEqual({ done: 0, total: 2, stopping: false });
        await act(async () => {
            await reopened.getCurrent().updateGroup(group);
            await reopened.getCurrent().updateAll();
            reopened.getCurrent().stopAfterCurrent();
        });
        expect(reopened.getCurrent().batch?.stopping).toBe(true);
        await act(async () => { release(); await completion; });
        expect(reopened.getCurrent().batch).toBeNull();
        const starts = rpc.machineRpc.mock.calls.filter(([request]) => request.method === 'daemon.agents.install.start');
        expect(starts.map(([request]) => request.payload.agentId)).toEqual(['codex']);
        expect(starts[0]?.[0]).toMatchObject({ serverId: scope.serverId, machineId: 'queued' });
        expect(runs.readUnseenUpdateCompletions(scope).get(first.id)).toBe('done');
        await reopened.unmount();
    });
    beforeEach(() => {
        serverA = `server-a-${++testSequence}`;
        vi.useFakeTimers();
        rpc.invoke.mockReset();
        rpc.jobs = new Map();
        rpc.jobOutcome = { kind: 'succeeded', version: '2.1.283' };
        rpc.machineRpc.mockReset().mockImplementation(async (request: { machineId: string; serverId: string; method: string; payload: { agentId?: string; intent?: 'install' | 'update'; jobId?: string } }) => {
            if (request.method === 'daemon.agents.install.start') {
                const jobId = `job-${request.payload.agentId}`;
                const jobs = rpc.jobs.get(request.machineId) ?? [];
                jobs.push({ jobId, agentId: request.payload.agentId!, intent: request.payload.intent!, startedAt: 1, steps: [], progress: [], done: false, outcome: null });
                rpc.jobs.set(request.machineId, jobs);
                return { ok: true, jobId };
            }
            if (request.method === 'daemon.agents.install.list') return { ok: true, jobs: rpc.jobs.get(request.machineId) ?? [] };
            if (request.method === 'daemon.agents.install.read') return { ok: true, steps: [], progress: [], events: [], nextCursor: 0, done: true, outcome: rpc.jobOutcome };
            const response = await rpc.invoke(request.machineId, request.payload, { serverId: request.serverId });
            return response.supported ? response.response : { error: 'machine unavailable' };
        });
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('an asynchronous refusal shows its failure and never "waiting to reconnect"', async () => {
        const terminal = createDeferred<void>();
        const error = new HappyError('Unsupported', false, { code: 'cli_remote_update_unsupported' });
        const read = () => runs.observeMachineUpdateRun(runs.readMachineUpdateRuns({ serverId: serverA, accountId: 'account-a' }), remoteCli.id, { lastUpdateSignature: '' });
        const refused = expect(observeCliUpdate(() => terminal.promise)).rejects.toBe(error);
        expect(read().step).toBe('installing');
        terminal.reject(error);
        await refused;
        expect(read()).toMatchObject({ running: false, errorMessage: 'updates.row.remoteUnsupported' });
    });

    it('enters "waiting to reconnect" when the machine accepts the update', async () => {
        const terminal = createDeferred<void>();
        const read = () => runs.observeMachineUpdateRun(runs.readMachineUpdateRuns({ serverId: serverA, accountId: 'account-a' }), remoteCli.id, { lastUpdateSignature: '' });
        const done = observeCliUpdate(() => terminal.promise);
        expect(read()).toMatchObject({ running: true, step: 'installing' });
        terminal.resolve();
        await done;
        expect(read()).toMatchObject({ running: true, step: 'reconnecting' });
    });

    it('exposes a changed failed outcome after admission even when the target version is current', async () => {
        vi.useRealTimers();
        await observeCliUpdate();
        const lastUpdate = { targetVersion: '0.2.14', outcome: 'failed', at: 2, message: 'Restoring the old daemon failed.' } as const;
        const task = runs.observeMachineUpdateRun(runs.readMachineUpdateRuns({ serverId: serverA, accountId: 'account-a' }), remoteCli.id, { lastUpdateSignature: runs.signatureOfLastUpdate(lastUpdate) });
        expect(task.running).toBe(false);
        const row = buildRemoteCliUpdateItem({
            machineId: 'studio', title: 'Happier CLI', online: true, platform: 'linux', happyCliVersion: '0.2.14', remoteUpdateAdvertised: true, task,
            facts: { currentVersion: '0.2.14', latestVersion: '0.2.14', channel: 'stable', installSource: 'managed', updateCommand: 'happier self update', canUpdateRemotely: true, lastUpdate },
        });
        expect(row).toMatchObject({ state: 'failed', failure: { kind: 'message', message: lastUpdate.message }, action: { kind: 'run', verb: 'retry' } });
    });

    it('another update holding the lock is a retryable refusal, never "installing" (its lock may not be this update)', async () => {
        vi.useRealTimers();
        const read = () => runs.observeMachineUpdateRun(runs.readMachineUpdateRuns({ serverId: serverA, accountId: 'account-a' }), remoteCli.id, { lastUpdateSignature: '' });
        const error = new HappyError('Busy', true, { code: 'cli_update_in_progress' });
        await expect(observeCliUpdate(async () => { throw error; })).rejects.toBe(error);
        expect(read()).toMatchObject({ running: false, errorMessage: 'updates.row.anotherUpdateRunning' });
        await observeCliUpdate();
        expect(read()).toMatchObject({ running: true, step: 'reconnecting', errorMessage: null });
    });

    it('losing the machine before the task confirmed admission is "outcome unknown" (Retry), never admitted', async () => {
        vi.useRealTimers();
        const read = () => runs.observeMachineUpdateRun(runs.readMachineUpdateRuns({ serverId: serverA, accountId: 'account-a' }), remoteCli.id, { lastUpdateSignature: '' });
        const error = new HappyError('Admission could not be confirmed', false, { code: RPC_ERROR_CODES.OUTCOME_UNKNOWN });
        await expect(observeCliUpdate(async () => { throw error; })).rejects.toBe(error);
        expect(read()).toMatchObject({ running: false, errorMessage: 'updates.row.outcomeUnknown' });
        expect(runs.readUnseenUpdateCompletions({ serverId: serverA, accountId: 'account-a' }).size).toBe(0);
        await observeCliUpdate();
        expect(read()).toMatchObject({ running: true, step: 'reconnecting', errorMessage: null });
        expect(runs.readUnseenUpdateCompletions({ serverId: serverA, accountId: 'account-a' }).get(remoteCli.id)).toBe('pendingRemote');
    });

    it('a machine\'s unseen "Updated" belongs to its server: opening Updates on another server keeps it', async () => {
        await observeCliUpdate();
        const visible = [{ ...remoteCli, updateCompleted: true }];
        runs.markUpdateCompletionsSeen({ serverId: 'server-b', accountId: 'account-a' }, visible);
        expect(runs.readUnseenUpdateCompletions({ serverId: serverA, accountId: 'account-a' }).get(remoteCli.id)).toBe('pendingRemote');
        expect(runs.readUnseenUpdateCompletions({ serverId: 'server-b', accountId: 'account-a' }).size).toBe(0);
        runs.markUpdateCompletionsSeen({ serverId: serverA, accountId: 'account-a' }, visible);
        expect(runs.readUnseenUpdateCompletions({ serverId: serverA, accountId: 'account-a' }).size).toBe(0);
    });

    it('shows the extraction size failure from the real typed install-job path', async () => {
        vi.useRealTimers();
        rpc.jobOutcome = { kind: 'failed', code: 'archive_expanded_byte_limit', stepId: 'cli', message: '[release-runtime] archive exceeds expanded-byte limit' };
        const codex: UpdateItem = { ...remoteCli, id: 'studio:agent:codex', subject: { kind: 'agent-cli', agentId: 'codex' }, title: 'Codex' };
        const scope = { serverId: serverA, accountId: 'account-a' };
        await runs.runMachineItemUpdate(codex, { scope });
        expect(runs.observeMachineUpdateRun(runs.readMachineUpdateRuns({ serverId: serverA, accountId: 'account-a' }), codex.id)).toMatchObject({
            running: false,
            errorMessage: 'agentInstallJob.archiveExpandedByteLimitBody machineAgents.failedKept',
        });
        expect(runs.readUnseenUpdateCompletions(scope).has(codex.id)).toBe(false);
    });

    it('raw installer output never becomes the row\'s sentence; typed failures are localized', async () => {
        rpc.invoke.mockImplementation(async () => ({
            supported: true,
            response: { ok: false, error: { message: 'npm ERR! code E404\nnpm ERR! 404 Not Found - GET https://registry.npmjs.org/x', code: 'install-failed' }, logPath: '/logs/codex.log' },
        }));
        rpc.jobOutcome = { kind: 'failed', code: 'install_failed', stepId: 'cli', message: 'npm ERR! code E404\nnpm ERR! 404 Not Found' };
        const codex: UpdateItem = { ...remoteCli, id: 'studio:agent:codex', subject: { kind: 'agent-cli', agentId: 'codex' }, title: 'Codex' };
        await runs.runMachineItemUpdate(codex, { scope: { serverId: serverA, accountId: 'account-a' } });
        expect(runs.observeMachineUpdateRun(runs.readMachineUpdateRuns({ serverId: serverA, accountId: 'account-a' }), codex.id)).toMatchObject({
            running: false,
            errorMessage: 'agentInstallJob.failedBody machineAgents.failedKept',
        });
    });

    it('an in-flight update stays attached to the server it started on, even after switching servers', async () => {
        await observeCliUpdate();
        expect(runs.observeMachineUpdateRun(runs.readMachineUpdateRuns({ serverId: serverA, accountId: 'account-a' }), remoteCli.id, { lastUpdateSignature: '' }).running).toBe(true);
        expect(runs.observeMachineUpdateRun(runs.readMachineUpdateRuns({ serverId: 'server-b', accountId: 'account-a' }), remoteCli.id, { lastUpdateSignature: '' }).running).toBe(false);
    });

    it('an explicit press runs the vendor updater without asking again, and shows the runtime\'s own reason', async () => {
        rpc.invoke.mockImplementation(async () => ({
            supported: true,
            response: { ok: false, error: { message: 'npm won’t install a release less than a day old.', code: 'update-not-verified' } },
        }));
        rpc.jobOutcome = { kind: 'failed', code: 'verification_failed', stepId: 'cli', message: 'npm won’t install a release less than a day old.' };
        const codex: UpdateItem = { ...remoteCli, id: 'studio:agent:codex', subject: { kind: 'agent-cli', agentId: 'codex' }, title: 'Codex' };
        await runs.runMachineItemUpdate(codex, { scope: { serverId: serverA, accountId: 'account-a' } });

        expect(rpc.machineRpc).toHaveBeenCalledWith(expect.objectContaining({
            method: 'daemon.agents.install.start', payload: { agentId: 'codex', intent: 'update', consent: { vendorRecipe: true } },
        }));
        expect(runs.observeMachineUpdateRun(runs.readMachineUpdateRuns({ serverId: serverA, accountId: 'account-a' }), codex.id)).toMatchObject({
            running: false,
            errorMessage: 'agentInstallJob.verificationBody machineAgents.failedKept',
        });
    });

    it('offers the same Agent in Update all again when an already-current version pair changes', async () => {
        const scope = { serverId: serverA, accountId: 'account-a' };
        const row = (version: string, latestVersion: string) => buildAgentCliUpdateItem({
            machineId: 'studio', online: true,
            agent: { agentId: 'claude', title: 'Claude', installed: true, version, latestVersion,
                updateAvailable: true, update: { supported: true, command: null }, stale: false, platform: { supported: true } },
            task: runs.observeMachineUpdateRun(runs.readMachineUpdateRuns(scope), 'studio:agent:claude'),
        })!;
        await runs.runMachineItemUpdate(row('2.1.283', '2.1.284'), { scope });
        const unchanged = row('2.1.283', '2.1.284');
        expect(unchanged).toMatchObject({ state: 'upToDate', alreadyCurrent: true, action: { kind: 'none' } });
        expect(planUpdateAll([unchanged]).total).toBe(0);
        expect(runs.readUnseenUpdateCompletions(scope).size).toBe(0);

        for (const changed of [row('2.1.283', '2.1.285'), row('2.1.282', '2.1.284')]) {
            expect(changed).toMatchObject({ state: 'available', action: { kind: 'run', verb: 'update' } });
            expect(planUpdateAll([changed]).machines).toEqual([{ machineId: 'studio', itemIds: [unchanged.id] }]);
        }
    });
});
