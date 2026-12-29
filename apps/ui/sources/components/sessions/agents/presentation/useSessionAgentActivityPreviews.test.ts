import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentActivityEntry } from '@/sync/domains/session/agentActivity';
import { deriveExecutionRunSubagents } from '@/sync/domains/session/subagents/executionRuns/deriveExecutionRunSubagents';
import type { SessionSubagent } from '@/sync/domains/session/subagents/types';
import { storage } from '@/sync/domains/state/storageStore';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import { createDeferred, flushHookEffects, renderHook } from '@/dev/testkit';

import type { SessionAgentActivityRow } from './sessionAgentActivityRows';

// Boundaries: sidechain transport and persisted preferences. Messages pass through the real store.
const previewLimit = vi.hoisted(() => ({ current: 1 as number | null }));
const ensureSidechainMessagesLoaded = vi.hoisted(() =>
    vi.fn<(sessionId: string, sidechainId: string) => Promise<'loaded' | 'not_ready' | 'in_flight'>>(async () => 'loaded'),
);

vi.mock('@/sync/sync', () => ({
    sync: {
        ensureSidechainMessagesLoaded,
        getSyncTuning: () => ({ sidechainDemandHydrationConcurrencyLimit: 2 }),
    },
}));
vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    return createPartialStorageModuleMock(importOriginal, {
        useSetting: (key: string) => (key === 'transcriptToolCallsCollapsedPreviewCount' ? previewLimit.current : null),
    });
});
vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeResolution: () => ({ kind: 'resolving' }),
}));
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

function row(id: string, sidechainId: string, kind: SessionSubagent['kind'] = 'agent_team_member'): SessionAgentActivityRow {
    const subagent = {
        id,
        kind,
        status: 'running',
        display: { title: id },
        transcript: { sidechainId, toolId: sidechainId },
        recipient: null,
        capabilities: { canOpen: true, canSend: false, canStop: false, canLaunchChild: false, canDelete: false, canOpenAdvancedRun: false },
        timestamps: {},
    } as unknown as SessionSubagent;
    return { entry: { id } as unknown as AgentActivityEntry, subagent };
}

const ALPHA = row('agent_team_member:team-1:alpha', 'toolu_1');
const RUN = row('execution_run:run_1', 'call_2', 'execution_run');

describe('useSessionAgentActivityPreviews', () => {
    const previousState = storage.getState();
    afterEach(() => storage.setState(previousState));

    beforeEach(() => {
        previewLimit.current = 1;
        ensureSidechainMessagesLoaded.mockReset();
        ensureSidechainMessagesLoaded.mockResolvedValue('loaded');
    });

    it('updates the latest step as sidechain messages arrive without redrawing for the main transcript', async () => {
        const sessionId = 'live-work-preview';
        const rows = [ALPHA];
        function arrival(seq: number, text: string, sidechainId?: string): NormalizedMessage {
            const id = `activity-${seq}`;
            return {
                id, seq, localId: null, createdAt: seq, role: 'agent', isSidechain: sidechainId !== undefined, sidechainId,
                content: [{ type: 'text', text, uuid: id, parentUUID: null }],
            };
        }
        storage.getState().applyMessages(sessionId, [arrival(1, 'Validating changes', 'toolu_1')]);
        const { useSessionAgentActivityPreviews } = await import('./useSessionAgentActivityPreviews');
        const preview = vi.fn(() => useSessionAgentActivityPreviews({ sessionId, serverId: null, session: null, rows }));
        const hook = await renderHook(preview);
        try {
            expect(hook.getCurrent().get(ALPHA.subagent.id)).toBe('Validating changes');
            preview.mockClear();
            await act(async () => {
                for (let seq = 2; seq < 7; seq += 1) storage.getState().applyMessages(sessionId, [arrival(seq, 'Main transcript')]);
            });
            const mainTranscriptRenders = preview.mock.calls.length;
            await act(async () => {
                storage.getState().applyMessages(sessionId, [arrival(7, 'Running tests', 'toolu_1')]);
            });
            expect(hook.getCurrent().get(ALPHA.subagent.id)).toBe('Running tests');
            expect(mainTranscriptRenders).toBe(0);
        } finally {
            await hook.unmount();
        }
    });

    it('keeps the existing sidechain request budget when a kept Run already has its answer in the list', async () => {
        const listRun = {
            runId: 'kept', status: 'running', runClass: 'long_lived', turnInFlight: false, intent: 'agent',
            inputTurns: { occurrenceId: 'occurrence', last: {
                turnId: 'turn', inputIds: ['input'], state: 'completed' as const,
                error: { code: 'agent_turn_output_limit' }, result: { kind: 'text' as const, value: 'Partial answer' },
            } },
        };
        const [subagent] = deriveExecutionRunSubagents({ messages: [], activeExecutionRuns: [listRun] });
        const rows = [{ ...RUN, subagent: { ...subagent, transcript: RUN.subagent.transcript } }, ALPHA];
        const { useSessionAgentActivityPreviews } = await import('./useSessionAgentActivityPreviews');
        const hook = await renderHook(() => useSessionAgentActivityPreviews({
            sessionId: 'shared-run-list', serverId: null, session: null, rows,
        }));
        try {
            await flushHookEffects();
            expect(ensureSidechainMessagesLoaded.mock.calls).toEqual([['shared-run-list', 'toolu_1']]);
        } finally {
            await hook.unmount();
        }
    });

    it('reads a limited bounded Run answer from the existing sidechain and ignores other activity', async () => {
        const sessionId = 'limited-bounded-run';
        const [run] = deriveExecutionRunSubagents({ messages: [], activeExecutionRuns: [{
            runId: 'bounded', status: 'failed', runClass: 'bounded', intent: 'agent',
            error: { code: 'agent_turn_output_limit' },
        }] });
        const rows = [{ ...RUN, subagent: { ...run, transcript: RUN.subagent.transcript } }, ALPHA];
        function arrival(seq: number, role: 'agent' | 'user', text: string): NormalizedMessage {
            const id = `limited-${seq}`;
            const base = { id, seq, localId: null, createdAt: seq, isSidechain: true, sidechainId: 'call_2' };
            return role === 'agent'
                ? { ...base, role, content: [{ type: 'text', text, uuid: id, parentUUID: null }] }
                : { ...base, role, content: { type: 'text', text } };
        }
        storage.getState().applyMessages(sessionId, [arrival(1, 'agent', 'The partial answer'), arrival(2, 'user', 'An unrelated follow-up')]);
        const { useSessionAgentActivityPreviews } = await import('./useSessionAgentActivityPreviews');
        const hook = await renderHook(() => useSessionAgentActivityPreviews({ sessionId, serverId: null, session: null, rows }));
        try {
            await flushHookEffects();
            expect(hook.getCurrent().get(run.id)).toBe('The partial answer');
            expect(ensureSidechainMessagesLoaded.mock.calls).toEqual([[sessionId, 'call_2']]);
        } finally {
            await hook.unmount();
        }
    });

    it('hydrates only the first rows in draw order, up to the preview setting, and says Loading meanwhile', async () => {
        const request = createDeferred<'loaded' | 'not_ready' | 'in_flight'>();
        ensureSidechainMessagesLoaded.mockReturnValue(request.promise);
        const { useSessionAgentActivityPreviews } = await import('./useSessionAgentActivityPreviews');
        const hook = await renderHook(() => useSessionAgentActivityPreviews({
            sessionId: 's1', serverId: null, session: null, rows: [ALPHA, RUN],
        }));
        await flushHookEffects();

        expect(ensureSidechainMessagesLoaded).toHaveBeenCalledTimes(1);
        expect(ensureSidechainMessagesLoaded).toHaveBeenCalledWith('s1', 'toolu_1');
        expect(hook.getCurrent().get(ALPHA.subagent.id)).toBe('common.loading');
        expect(hook.getCurrent().has(RUN.subagent.id)).toBe(false);

        await act(async () => {
            request.resolve('loaded');
            await request.promise;
        });
    });
});
