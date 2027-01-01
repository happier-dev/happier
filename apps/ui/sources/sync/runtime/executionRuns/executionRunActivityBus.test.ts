import { describe, expect, it, vi } from 'vitest';
import { EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1 } from '@happier-dev/protocol/execution/runs/activityV1';
import { createExecutionRunHeaderDemand } from './executionRunHeaderReads';

it('shares the collapsed chip and panel read, ignoring sibling Runs and ordinary Session changes', async () => {
    const address = { serverId: 'home-header', sessionId: 'session-header' };
    const source = { kind: 'execution_run' as const, sessionId: address.sessionId, runId: 'question' };
    const lifetime = { scope: { serverId: address.serverId, accountId: 'asker' },
        isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const reference = { source, demanded: true, refreshKey: 'visible' };
    readHeader.mockResolvedValue({ run: { runId: source.runId, intent: 'side_question', status: 'running' } });
    const chip = createExecutionRunHeaderDemand(lifetime, () => {});
    const panel = createExecutionRunHeaderDemand(lifetime, () => {});
    try {
        chip.update([reference]);
        await vi.waitFor(() => expect(chip.read(source).loading).toBe(false));
        expect(readHeader).toHaveBeenCalledTimes(1);
        publishHomeAccountChange(address.serverId, [address.sessionId], { changeKinds: ['session'] });
        notifyExecutionRunActivity(address, { runId: 'sibling' });
        expect(readHeader).toHaveBeenCalledTimes(1);
        panel.update([reference]);
        notifyExecutionRunActivity(address, { runId: source.runId });
        await vi.waitFor(() => expect(panel.read(source).loading).toBe(false));
        expect(readHeader).toHaveBeenCalledTimes(2);
        publishHomeAccountChange(address.serverId, undefined, { source: 'connected' });
        expect(readHeader).toHaveBeenCalledTimes(3);
    } finally {
        chip.dispose();
        panel.dispose();
    }
});

const { readHeader } = vi.hoisted(() => ({ readHeader: vi.fn() }));
vi.mock('@/sync/domains/workflows/callWorkflowAction', () => ({ callWorkflowAction: readHeader }));
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';

import {
    notifyExecutionRunActivity,
    notifyExecutionRunActivityFromUpdate,
    notifyExecutionRunActivityReconnect,
    readRunningExecutionRunRosterSnapshot,
    refreshRunningExecutionRunRoster,
    subscribeExecutionRunActivity,
    subscribeRunningExecutionRunRoster,
} from './executionRunActivityBus';

describe('executionRunActivityBus', () => {
    it.each([
        { reader: 'owner (receives live Run hints)', live: true, reads: 0 },
        { reader: 'collaborator (no live Run hints)', live: false, reads: 20 },
    ])('re-reads a running roster on own-Session content pages only for a $reader', async ({ live, reads }) => {
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const address = { serverId: 'home-content', sessionId: live ? 'owned-session' : 'shared-session' };
        let calls = 0;
        const unsubscribe = subscribeRunningExecutionRunRoster(address, () => {}, async () => { calls++; return []; }, () => live);
        try {
            await vi.waitFor(() => expect(calls).toBe(1));
            // P03-SESSION-E2E: a live turn publishes a socket wake and a detailed page per message.
            for (let index = 0; index < 20; index++) {
                publishHomeAccountChange(address.serverId, [address.sessionId], { source: 'socket', changeKinds: ['session'], sessionSystemRecords: [] });
                publishHomeAccountChange(address.serverId, [address.sessionId], { feedPageConsumed: true, changeKinds: ['session'] });
                await new Promise(resolve => setTimeout(resolve, 0));
            }
            const contentReads = calls - 1;
            if (live) expect(contentReads).toBe(0); else expect(contentReads).toBeGreaterThanOrEqual(reads);
            // Access changes still re-read for every reader.
            publishHomeAccountChange(address.serverId, [address.sessionId], { changeKinds: ['share'] });
            await vi.waitFor(() => expect(calls - 1).toBe(contentReads + 1));
        } finally { unsubscribe(); }
    });

    it('keeps settled refreshes quiet while publishing changed runs, failures and recovery', async () => {
        const address = { serverId: 'home-a', sessionId: 'settled-roster' };
        const run = ExecutionRunPublicStateSchema.parse({
            runId: 'run-one', callId: 'call-one', sidechainId: 'sidechain-one', intent: 'review',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            status: 'running', startedAtMs: 123,
        });
        let response = Promise.resolve<readonly typeof run[] | null>([run]);
        const publications = vi.fn();
        const unsubscribe = subscribeRunningExecutionRunRoster(address, publications, () => response);
        try {
            expect(readRunningExecutionRunRosterSnapshot(address).loading).toBe(true);
            await response;
            const settled = readRunningExecutionRunRosterSnapshot(address);
            expect(settled).toMatchObject({ loading: false, failed: false, runs: [run] });
            publications.mockClear();
            for (let index = 0; index < 3; index++) {
                response = Promise.resolve([{ ...run }]);
                refreshRunningExecutionRunRoster(address);
                expect.soft(readRunningExecutionRunRosterSnapshot(address)).toBe(settled);
                await response;
            }
            expect.soft(publications).toHaveBeenCalledTimes(0);
            expect(readRunningExecutionRunRosterSnapshot(address)).toBe(settled);

            response = Promise.resolve([run, { ...run, runId: 'run-two' }]);
            refreshRunningExecutionRunRoster(address);
            expect.soft(readRunningExecutionRunRosterSnapshot(address).loading).toBe(false);
            await response;
            const changed = readRunningExecutionRunRosterSnapshot(address);
            expect(changed.runs.map(item => item.runId)).toEqual(['run-one', 'run-two']);
            expect(changed.runs[0]).toBe(settled.runs[0]);
            publications.mockClear();

            response = Promise.resolve(null);
            refreshRunningExecutionRunRoster(address);
            await response;
            const failed = readRunningExecutionRunRosterSnapshot(address);
            expect(failed).toMatchObject({ loading: false, failed: true });
            expect(failed.runs).toBe(changed.runs);
            expect.soft(publications).toHaveBeenCalledTimes(1);
            publications.mockClear();
            refreshRunningExecutionRunRoster(address);
            expect.soft(readRunningExecutionRunRosterSnapshot(address)).toBe(failed);
            await response;
            expect.soft(publications).toHaveBeenCalledTimes(0);

            response = Promise.resolve(changed.runs);
            notifyExecutionRunActivityReconnect(address.serverId);
            await response;
            expect(readRunningExecutionRunRosterSnapshot(address)).toMatchObject({ loading: false, failed: false });
            expect.soft(publications).toHaveBeenCalledTimes(1);
        } finally { unsubscribe(); }
    });

    it('keeps the title and result recipient of a known Run and reads the list for Runs it does not know', async () => {
        const address = { serverId: 'home-titles', sessionId: 'titled-roster' };
        const run = (runId: string, extra: object = {}) => ExecutionRunPublicStateSchema.parse({
            runId, callId: `call-${runId}`, sidechainId: `sidechain-${runId}`, intent: 'delegate',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            status: 'running', startedAtMs: 123, display: { title: `Title of ${runId}`, participantLabel: 'Reviewer' }, ...extra,
        });
        const update = (runId: string, extra: object = {}) => notifyExecutionRunActivityFromUpdate(address.serverId,
            { type: 'execution-run-updated', sessionId: address.sessionId, run: run(runId, extra) });
        const titles = () => {
            const { runs, finishedRuns } = readRunningExecutionRunRosterSnapshot(address);
            return Object.fromEntries([...runs, ...finishedRuns].map(row => [row.runId, `${row.status}: ${row.display?.title}`]));
        };
        let listed = [run('known', { resultRecipientSessionId: address.sessionId, resultOutstanding: true, resultHostMachineId: 'shop' })];
        const read = vi.fn(async () => listed);
        const unsubscribe = subscribeRunningExecutionRunRoster(address, () => {}, read, () => true);
        try {
            await vi.waitFor(() => expect(readRunningExecutionRunRosterSnapshot(address).loading).toBe(false));
            update('known', { turnInFlight: true });
            expect(titles()).toEqual({ known: 'running: Title of known' });
            expect(readRunningExecutionRunRosterSnapshot(address).runs[0]).toMatchObject({
                resultRecipientSessionId: address.sessionId, resultOutstanding: true, resultHostMachineId: 'shop',
            });
            update('known', { status: 'succeeded', finishedAtMs: 456 });
            expect(titles()).toEqual({ known: 'succeeded: Title of known' });
            expect(readRunningExecutionRunRosterSnapshot(address).finishedRuns[0]?.resultOutstanding).toBeUndefined();
            expect(read).toHaveBeenCalledTimes(1);

            listed = [run('known', { status: 'succeeded', finishedAtMs: 456 }), run('new-1'), run('new-2'), run('new-3'), run('new-4')];
            for (const runId of ['new-1', 'new-2', 'new-3', 'new-4']) update(runId);
            expect(readRunningExecutionRunRosterSnapshot(address).runs.map(row => row.runId)).toEqual(['new-1']);
            await vi.waitFor(() => expect(titles()).toEqual({ known: 'succeeded: Title of known', 'new-1': 'running: Title of new-1',
                'new-2': 'running: Title of new-2', 'new-3': 'running: Title of new-3', 'new-4': 'running: Title of new-4' }));
            await new Promise(resolve => setTimeout(resolve, 0));
            // The updates that arrive during the first read share one follow-up.
            expect(read).toHaveBeenCalledTimes(3);
        } finally { unsubscribe(); }
    });

    it('keeps the title of an open Run header through a live update', async () => {
        const address = { serverId: 'home-header-title', sessionId: 'titled-header' };
        const source = { kind: 'execution_run' as const, sessionId: address.sessionId, runId: 'titled' };
        const run = ExecutionRunPublicStateSchema.parse({
            runId: source.runId, callId: 'call', sidechainId: 'sidechain', intent: 'delegate',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            status: 'running', startedAtMs: 123, display: { title: 'Check the plan' },
        });
        readHeader.mockResolvedValue({ run });
        const demand = createExecutionRunHeaderDemand({ scope: { serverId: address.serverId, accountId: 'asker' },
            isCurrent: () => true, onRetire: () => ({ dispose() {} }) }, () => {});
        try {
            demand.update([{ source, demanded: true, refreshKey: 'visible' }]);
            await vi.waitFor(() => expect(demand.read(source).loading).toBe(false));
            notifyExecutionRunActivityFromUpdate(address.serverId,
                { type: 'execution-run-updated', sessionId: address.sessionId, run: { ...run, turnInFlight: true } });
            expect(demand.read(source).run).toMatchObject({ turnInFlight: true, display: { title: 'Check the plan' } });
        } finally { demand.dispose(); }
    });

    it('applies admitted live Run rows without refetching the list and reads again on reconnect', async () => {
        const address = { serverId: 'live-roster-home', sessionId: 'session' };
        const run = ExecutionRunPublicStateSchema.parse({
            runId: 'run-one', callId: 'call-one', sidechainId: 'sidechain-one', intent: 'review',
            backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
            retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
            status: 'running', startedAtMs: 123,
        });
        const crewRun = { ...run, runId: 'run-crew', launchOrigin: { kind: 'session' as const, sessionId: address.sessionId, crewRowId: 'scribe' } };
        const read = vi.fn(async () => [run, crewRun]);
        const unsubscribe = subscribeRunningExecutionRunRoster(address, () => {}, read, () => true);
        const push = (state: unknown) => notifyExecutionRunActivityFromUpdate(address.serverId, {
            type: 'execution-run-updated', sessionId: address.sessionId, run: state,
        });
        try {
            await vi.waitFor(() => expect(readRunningExecutionRunRosterSnapshot(address).loading).toBe(false));
            push({ ...run, turnInFlight: true });
            const active = readRunningExecutionRunRosterSnapshot(address);
            expect(active).toMatchObject({ hasRuns: true, runs: [{ runId: 'run-one', turnInFlight: true }, { runId: 'run-crew' }] });
            push({ ...run, turnInFlight: true });
            expect(readRunningExecutionRunRosterSnapshot(address)).toBe(active);
            push({ ...run, status: 'succeeded', finishedAtMs: 456 });
            expect(readRunningExecutionRunRosterSnapshot(address)).toMatchObject({ hasRuns: true, runs: [{ runId: 'run-crew' }], finishedRuns: [{ runId: 'run-one', status: 'succeeded' }] });
            push({ ...crewRun, status: 'succeeded', finishedAtMs: 456 });
            expect(readRunningExecutionRunRosterSnapshot(address)).toMatchObject({ runs: [],
                finishedRuns: [{ runId: 'run-crew', status: 'succeeded' }, { runId: 'run-one', status: 'succeeded' }] });
            expect(read).toHaveBeenCalledTimes(1);
            notifyExecutionRunActivityReconnect(address.serverId);
            await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
        } finally { unsubscribe(); }
    });

    it('wakes only the exact Machine demand and catches it up on its Home reconnect', () => {
        const own = vi.fn();
        const otherHome = vi.fn();
        const sameSessionId = vi.fn();
        const off = [subscribeExecutionRunActivity({ serverId: 'home-a', machineId: 'machine-one' }, own),
            subscribeExecutionRunActivity({ serverId: 'home-b', machineId: 'machine-one' }, otherHome),
            subscribeExecutionRunActivity({ serverId: 'home-a', sessionId: 'machine-one' }, sameSessionId)];
        try {
            notifyExecutionRunActivityFromUpdate('home-a', { type: 'execution-run-updated', machineId: 'machine-one', runId: 'run-one' });
            expect(own).toHaveBeenCalledExactlyOnceWith({ runId: 'run-one' });
            expect(otherHome).not.toHaveBeenCalled();
            expect(sameSessionId).not.toHaveBeenCalled();
            notifyExecutionRunActivityFromUpdate('home-a', { type: 'execution-run-updated', machineId: 'machine-one', sessionId: 'session-one', runId: 'run-one' });
            notifyExecutionRunActivityFromUpdate('home-a', { type: 'execution-run-updated', machineId: 'machine-one', runId: 'run-one', run: {} });
            expect(own).toHaveBeenCalledTimes(1);
            notifyExecutionRunActivityReconnect('home-a');
            expect(own).toHaveBeenLastCalledWith({ runId: null });
            expect(otherHome).not.toHaveBeenCalled();
        } finally { for (const dispose of off) dispose(); }
        own.mockClear();
        notifyExecutionRunActivityReconnect('home-a');
        expect(own).not.toHaveBeenCalled();
    });

    it('sends a detached transcript hint only to the same Run on the same Home and Machine', () => {
        const address = { serverId: 'journal-home', machineId: 'machine-one' };
        const exact = vi.fn();
        const inventory = vi.fn();
        const sibling = vi.fn();
        const otherHome = vi.fn();
        const off = [subscribeExecutionRunActivity(address, exact, 'run-one'),
            subscribeExecutionRunActivity(address, inventory),
            subscribeExecutionRunActivity(address, sibling, 'run-two'),
            subscribeExecutionRunActivity({ ...address, serverId: 'other-home' }, otherHome, 'run-one')];
        try {
            const hint = { type: 'execution-run-updated', machineId: address.machineId, runId: 'run-one' };
            notifyExecutionRunActivityFromUpdate(address.serverId, { ...hint, type: EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1 });
            expect(exact).toHaveBeenCalledExactlyOnceWith({ runId: hint.runId, transcriptChanged: true });
            expect(inventory).not.toHaveBeenCalled();
            expect(sibling).not.toHaveBeenCalled();
            expect(otherHome).not.toHaveBeenCalled();
            notifyExecutionRunActivityFromUpdate(address.serverId, hint);
            expect(inventory).toHaveBeenCalledExactlyOnceWith({ runId: hint.runId });
        } finally { for (const dispose of off) dispose(); }
    });
    it('isolates listeners for duplicate raw Session ids across Homes', () => {
        const homeAListener = vi.fn();
        const homeBListener = vi.fn();
        const unsubscribeHomeA = subscribeExecutionRunActivity(
            { serverId: 'home-a', sessionId: 'same-session' },
            homeAListener,
        );
        const unsubscribeHomeB = subscribeExecutionRunActivity(
            { serverId: 'home-b', sessionId: 'same-session' },
            homeBListener,
        );

        notifyExecutionRunActivity({ serverId: 'home-b', sessionId: 'same-session' });

        expect(homeAListener).not.toHaveBeenCalled();
        expect(homeBListener).toHaveBeenCalledTimes(1);

        unsubscribeHomeA();
        unsubscribeHomeB();
    });

    it('catches up only demanded addresses in the reconnected Home', () => {
        const homeAListener = vi.fn();
        const homeBListener = vi.fn();
        const unsubscribeA = subscribeExecutionRunActivity({ serverId: 'home-a', sessionId: 's1' }, homeAListener);
        const unsubscribeB = subscribeExecutionRunActivity({ serverId: 'home-b', sessionId: 's1' }, homeBListener);
        notifyExecutionRunActivityReconnect('home-b');
        expect(homeAListener).not.toHaveBeenCalled();
        expect(homeBListener).toHaveBeenCalledWith({ runId: null });
        unsubscribeB();
        homeBListener.mockClear();
        notifyExecutionRunActivityReconnect('home-b');
        expect(homeBListener).not.toHaveBeenCalled();
        unsubscribeA();
    });
});
