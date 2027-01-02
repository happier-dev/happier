import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { useSessionAgentActivity, useSessionAgentActivityRoster } from './useSessionAgentActivity';
import type { Message } from "@happier-dev/session-core/messages";
import { act } from '@/dev/testkit';
import { resolveSessionAgentActivityPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';
import { t } from '@/text';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const sessionState = vi.hoisted(() => ({ current: null as any }));
const scopedRenderableState = vi.hoisted(() => ({ current: {} as Record<string, any> }));
const runListAnsweredState = vi.hoisted(() => ({ current: false }));
const runningRunsState = vi.hoisted(() => ({ current: [] as readonly any[] }));
const sourceMessagesState = vi.hoisted(() => ({ current: [] as readonly any[] }));
const transcriptState = vi.hoisted(() => ({ current: [] as readonly any[] }));
const reducerStateHolder = vi.hoisted(() => ({
    current: { sidechains: new Map(), permissions: new Map() } as any,
}));
const useSessionMessagesSpy = vi.hoisted(() => vi.fn());
const useSessionMessagesReducerStateSpy = vi.hoisted(() => vi.fn());
const useExternalSessionRuntimeSpy = vi.hoisted(() => vi.fn());

vi.mock('@/sync/domains/state/storage', async (importOriginal) => {
    const { createPartialStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
    return createPartialStorageModuleMock(importOriginal, {
        useSession: () => sessionState.current,
        useSessionListRenderableWithServerScope: (serverId: string | null | undefined, sessionId: string) => (
            scopedRenderableState.current[`${serverId ?? 'active'}:${sessionId}`] ?? null
        ),
        useSessionSubagentSourceMessages: () => sourceMessagesState.current,
        useSessionMessages: () => {
            useSessionMessagesSpy();
            return { messages: transcriptState.current, isLoaded: true };
        },
        useSessionMessagesReducerState: () => {
            useSessionMessagesReducerStateSpy();
            return reducerStateHolder.current;
        },
    });
});

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => true,
}));

vi.mock('@/hooks/session/useSessionRunningExecutionRuns', () => ({
    useSessionRunningExecutionRuns: () => runningRunsState.current,
    useSessionFinishedExecutionRuns: () => [],
    useSessionRunListUnanswered: () => false,
    useSessionRunListAnswered: () => runListAnsweredState.current,
}));

vi.mock('@/components/sessions/model/useExternalSessionRuntime', () => ({
    useExternalSessionRuntime: (params: unknown) => {
        useExternalSessionRuntimeSpy(params);
        return { externalSessionLink: null, status: null, refreshNow: async () => null };
    },
}));

function toolCallMessage(overrides: Readonly<{
    id: string;
    toolId: string;
    state: 'running' | 'completed';
    createdAt: number;
}>): Message {
    return {
        kind: 'tool-call',
        id: overrides.id,
        localId: null,
        createdAt: overrides.createdAt,
        tool: {
            id: overrides.toolId,
            name: 'Task',
            state: overrides.state,
            input: { description: 'Audit the auth flow' },
            createdAt: overrides.createdAt,
            startedAt: overrides.createdAt,
            completedAt: overrides.state === 'completed' ? overrides.createdAt + 10 : null,
            description: null,
        },
        children: [],
    } as unknown as Message;
}

function sessionWithHeadline(updatedAt: number, status: 'running' | 'succeeded' = 'running') {
    return {
        id: 's1',
        metadata: {
            flavor: 'claude',
            sessionAgentActivityHeadlineV1: {
                v: 1,
                backendId: 'claude',
                updatedAt,
                activeEntries: status === 'running'
                    ? [{
                        entryId: 'workflow_agent:wf_1:toolu_1',
                        kind: 'workflow_agent',
                        title: 'Audit the auth flow',
                        status: 'running',
                        updatedAt,
                    }]
                    : [],
                ...(status === 'succeeded'
                    ? {
                        recentEntries: [{
                            entryId: 'workflow_agent:wf_1:toolu_1',
                            kind: 'workflow_agent',
                            title: 'Audit the auth flow',
                            status: 'succeeded',
                            updatedAt,
                        }],
                    }
                    : {}),
            },
        },
    } as any;
}

beforeEach(() => {
    sessionState.current = null;
    scopedRenderableState.current = {};
    runningRunsState.current = [];
    runListAnsweredState.current = false;
    actionOperationStore.reset();
    sourceMessagesState.current = [];
    transcriptState.current = [];
    reducerStateHolder.current = { sidechains: new Map(), permissions: new Map() };
    useSessionMessagesSpy.mockClear();
    useSessionMessagesReducerStateSpy.mockClear();
    useExternalSessionRuntimeSpy.mockClear();
});

describe('a Run that waits for an answer about the setup steps', () => {
    const present = (state: ReturnType<typeof useSessionAgentActivity>) => {
        const entry = state.readExecutionRunEntry('run_setup')!;
        return { entry, presentation: resolveSessionAgentActivityPresentation({ entry }) };
    };

    it('is not counted as working, and needs only the person who can answer', async () => {
        sessionState.current = { id: 's1', serverId: 'home', active: true, activeAt: Date.now(), presence: 'online', metadata: { flavor: 'codex' } };
        // One message that names a Run turns the Run list on; the list itself carries the question.
        runningRunsState.current = [{ runId: 'run_setup', status: 'running', runClass: 'bounded', intent: 'delegate', waitingFor: 'project_setup_answer' }];
        const hook = await renderHook(() => useSessionAgentActivity({ sessionId: 's1', serverId: 'home' }));

        const someone = present(hook.getCurrent());
        expect(hook.getCurrent().counts.live).toBe(0);
        expect(someone.entry.attentionKinds).toEqual([]);
        expect(someone.presentation).toMatchObject({ phase: 'idle', attention: null,
            statusLabel: t('sessionAgentActivity.setupWait.someone'), statusTone: 'neutral' });

        await act(async () => actionOperationStore.mergeSnapshots({ serverId: 'home', snapshots: [{ version: 1, operationId: 'run_setup', revision: 1,
            actionId: 'execution.run.start', state: 'running', scope: { accountId: 'me', machineId: 'm1', sessionId: 's1' }, title: 'Start execution run',
            createdAt: 1, startedAt: 1, cancellation: 'supported', setupReview: { kind: 'pendingApproval', code: 'project_setup_consent_required',
                reviewedEffectDigest: 'effect', reviewedEffect: {} } }] }));
        const you = present(hook.getCurrent());
        expect(hook.getCurrent().counts.live).toBe(0);
        expect(you.entry.status).toBe('waiting');
        expect(you.presentation).toMatchObject({ phase: 'attention', statusTone: 'attention',
            attention: { label: t('sessionAgentActivity.setupWait.you') } });

        runningRunsState.current = [{ ...runningRunsState.current[0], waitingFor: undefined }];
        await act(async () => actionOperationStore.reset());
        await hook.rerender();
        expect(hook.getCurrent().counts.live).toBe(1);
        expect(present(hook.getCurrent()).presentation).toMatchObject({ phase: 'live', attention: null });
    });
});

describe('useSessionAgentActivity — the narrow width', () => {
    it('counts nothing for a Session out of reach, keeps its Run, and counts again when the computer is back', async () => {
        const seenAt = Date.now() - 20 * 60_000;
        // The subagent spoke after its computer's last sign of life.
        const session = { ...sessionWithHeadline(seenAt + 5_000), serverId: 'home', active: false, activeAt: seenAt, presence: seenAt };
        sourceMessagesState.current = [toolCallMessage({ id: 'm1', toolId: 'toolu_1', state: 'running', createdAt: seenAt + 5_000 })];
        sessionState.current = session;
        const hook = await renderHook(() => useSessionAgentActivity({ sessionId: 's1', serverId: 'home' }));
        expect(hook.getCurrent().counts.live).toBe(0);

        runningRunsState.current = [{ runId: 'run_own', status: 'running', runClass: 'bounded', intent: 'delegate' }];
        await hook.rerender();
        expect(hook.getCurrent().counts.live).toBe(1);

        runningRunsState.current = [];
        sessionState.current = { ...session, active: true, activeAt: Date.now(), presence: 'online' };
        await hook.rerender();
        expect(hook.getCurrent().counts.live).toBe(1);
        expect(hook.getCurrent().entries[0]?.status).toBe('running');

        sessionState.current = { ...session, archivedAt: Date.now() };
        await hook.rerender();
        expect(hook.getCurrent().entries.map((entry) => entry.status)).toEqual(['cancelled']);
    });

    it('keeps the helpers of a running Session that is only watched, before its Home has said that it is online', async () => {
        const openedAt = Date.now() - 5 * 60_000;
        // A page reads the Session from its Home: running, with the last activity time and no presence. Nothing more is sent while it stays online.
        const session = { ...sessionWithHeadline(openedAt), serverId: 'home', active: true, activeAt: openedAt };
        sourceMessagesState.current = [toolCallMessage({ id: 'm1', toolId: 'toolu_1', state: 'running', createdAt: openedAt })];
        sessionState.current = session;
        const hook = await renderHook(() => useSessionAgentActivity({ sessionId: 's1', serverId: 'home' }));
        expect(hook.getCurrent().entries[0]?.status).toBe('running');
        expect(hook.getCurrent().counts.live).toBe(1);

        sessionState.current = { ...session, active: false, presence: openedAt };
        await hook.rerender();
        expect(hook.getCurrent().entries[0]?.status).toBe('unknown');
        expect(hook.getCurrent().counts.live).toBe(0);
    });

    it('keeps two same-id Homes independently usable through the scoped list projection', async () => {
        // Multi-Home list rows intentionally permit equal raw Session ids.  The
        // raw transcript cache is active-Home scoped, while the concurrent list
        // cache is address keyed. A qualified Home-A caller must therefore use
        // Home A's cold-open headline rather than borrow (or hide behind) Home
        // B's local transcript facts.
        sessionState.current = {
            ...sessionWithHeadline(4_000),
            serverId: 'home-b',
        };
        sourceMessagesState.current = [toolCallMessage({
            id: 'home-b-run',
            toolId: 'toolu_1',
            state: 'running',
            createdAt: 1_000,
        })];
        scopedRenderableState.current = {
            'home-a:s1': {
                id: 's1',
                agentActivityHeadline: {
                    v: 1,
                    backendId: 'claude',
                    updatedAt: 3_000,
                    activeEntries: [{
                        entryId: 'workflow_agent:wf_a:toolu_a',
                        kind: 'workflow_agent',
                        title: 'Home A review',
                        status: 'running',
                        updatedAt: 3_000,
                    }],
                },
            },
        };

        const hook = await renderHook(() => ({
            homeA: useSessionAgentActivityRoster({ sessionId: 's1', serverId: 'home-a' }),
            homeB: useSessionAgentActivityRoster({ sessionId: 's1', serverId: 'home-b' }),
        }));

        expect(hook.getCurrent().homeA.entries).toEqual([
            expect.objectContaining({
                id: 'workflow_agent:wf_a:toolu_a',
                title: 'Home A review',
                provenance: 'headline',
            }),
        ]);
        expect(hook.getCurrent().homeB.entries).toEqual([
            expect.objectContaining({
                id: 'workflow_agent:wf_1:toolu_1',
                provenance: 'merged',
            }),
        ]);
        expect(hook.getCurrent().homeA.readExecutionRunEntry('run_exact1111')).toBeNull();
        expect(useExternalSessionRuntimeSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's1',
            enabled: false,
        }));
    });

    it('resolves only the canonical execution-run entry for an exact run id', async () => {
        sessionState.current = sessionWithHeadline(1_000);
        sourceMessagesState.current = [{
            kind: 'tool-call',
            id: 'msg-run',
            localId: null,
            createdAt: 1_000,
            tool: {
                id: 'toolu_run',
                name: 'SubAgentRun',
                state: 'running',
                input: { runId: 'run_exact1111', intent: 'review' },
                createdAt: 1_000,
                startedAt: 1_000,
                completedAt: null,
                description: null,
            },
            children: [],
        } as unknown as Message];

        const hook = await renderHook(() => useSessionAgentActivity({ sessionId: 's1' }));

        expect(hook.getCurrent().readExecutionRunEntry('run_exact1111')).toMatchObject({
            kind: 'execution_run',
            runId: 'run_exact1111',
        });
        expect(hook.getCurrent().readExecutionRunEntry(' run_exact1111 ')).toBeNull();
        expect(hook.getCurrent().readExecutionRunEntry('missing')).toBeNull();
    });

    it('shows a helper as ended after the reopened Run list answers without its Run', async () => {
        sessionState.current = sessionWithHeadline(4_000);
        sessionState.current.metadata!.sessionAgentActivityHeadlineV1!.activeEntries.push({
            entryId: 'subagent:expired-run:helper',
            kind: 'subagent',
            title: 'Search',
            runId: 'expired-run',
            status: 'running',
            updatedAt: 3_000,
        });
        sourceMessagesState.current = [];

        const hook = await renderHook(() => useSessionAgentActivityRoster({ sessionId: 's1' }));

        const readHelper = () => hook.getCurrent().entries.find(row => row.id === 'subagent:expired-run:helper');
        expect(readHelper()).toMatchObject({ title: 'Search', status: 'running' });

        runListAnsweredState.current = true;
        await hook.rerender();
        const entry = readHelper();
        expect(entry).toMatchObject({ title: 'Search', status: 'unknown', isActive: false });
        expect(resolveSessionAgentActivityPresentation({ entry: entry! }).statusLabel).toBe(t('usage.board.howYouWork.ended'));
        expect(hook.getCurrent().readSubagentForEntry('subagent:expired-run:helper')).toMatchObject({
            display: { title: 'Search' },
            capabilities: { canOpen: false, canSend: false, canStop: false },
        });
    });

    it('does not subscribe to the transcript, while the roster width does', async () => {
        sessionState.current = sessionWithHeadline(4_000);


        await renderHook(() => useSessionAgentActivity({ sessionId: 's1' }));
        // The whole reason two widths exist: a host that only needs a number must not re-render on
        // every streamed token.
        expect(useSessionMessagesSpy).not.toHaveBeenCalled();
        expect(useSessionMessagesReducerStateSpy).not.toHaveBeenCalled();

        await renderHook(() => useSessionAgentActivityRoster({ sessionId: 's1' }));
        expect(useSessionMessagesSpy).toHaveBeenCalled();
        expect(useSessionMessagesReducerStateSpy).toHaveBeenCalled();
    });

    it('names the agents a cold-opened session has before any transcript has arrived', async () => {
        sessionState.current = sessionWithHeadline(4_000);
        sourceMessagesState.current = [];

        const hook = await renderHook(() => useSessionAgentActivity({ sessionId: 's1' }));

        const state = hook.getCurrent();
        expect(state.entries).toHaveLength(1);
        expect(state.entries[0]).toMatchObject({
            id: 'workflow_agent:wf_1:toolu_1',
            provenance: 'headline',
            detailState: 'unloaded',
        });
        // The header glyph and the pane badge read this: a cold open used to report zero.
        expect(state.counts).toEqual({ live: 1, total: 1 });
    });

    it('joins the locally derived row to its headline entry and reports one unit of work', async () => {
        sessionState.current = sessionWithHeadline(4_000);
        sourceMessagesState.current = [toolCallMessage({
            id: 'msg-1',
            toolId: 'toolu_1',
            state: 'running',
            createdAt: 1_000,
        })];

        const hook = await renderHook(() => useSessionAgentActivity({ sessionId: 's1' }));

        const state = hook.getCurrent();
        expect(state.entries).toHaveLength(1);
        expect(state.entries[0]).toMatchObject({
            id: 'workflow_agent:wf_1:toolu_1',
            provenance: 'merged',
            detailState: 'loaded',
        });
        expect(state.counts.live).toBe(1);
    });

    it('keeps every row referentially identical when only the evidence instant advances', async () => {
        sessionState.current = sessionWithHeadline(4_000);
        sourceMessagesState.current = [toolCallMessage({
            id: 'msg-1',
            toolId: 'toolu_1',
            state: 'running',
            createdAt: 1_000,
        })];

        const hook = await renderHook(() => useSessionAgentActivity({ sessionId: 's1' }));
        const before = hook.getCurrent();
        expect(before.evidenceAtMsById.get('workflow_agent:wf_1:toolu_1')).toBe(4_000);

        // A fresh observation about the same, unchanged work: the headline republishes with a newer
        // instant and nothing else different.
        sessionState.current = sessionWithHeadline(9_000);
        await hook.rerender();
        const after = hook.getCurrent();

        // Freshness advanced...
        expect(after.evidenceAtMsById.get('workflow_agent:wf_1:toolu_1')).toBe(9_000);
        // ...and not one row was rebuilt. Folding the instant into the row would fail here, which
        // is exactly the co-memoization defect the separate index exists to prevent.
        expect(after.entries).toHaveLength(before.entries.length);
        for (let index = 0; index < before.entries.length; index += 1) {
            expect(after.entries[index]).toBe(before.entries[index]);
        }
    });

    it('lets the headline retire a row the transcript still reports as running', async () => {
        sessionState.current = sessionWithHeadline(9_000, 'succeeded');
        sourceMessagesState.current = [toolCallMessage({
            id: 'msg-1',
            toolId: 'toolu_1',
            state: 'running',
            createdAt: 1_000,
        })];

        const hook = await renderHook(() => useSessionAgentActivity({ sessionId: 's1' }));

        const state = hook.getCurrent();
        expect(state.entries[0]?.status).toBe('succeeded');
        expect(state.counts.live).toBe(0);
        // The disagreement is counted rather than quietly reconciled.
        expect(state.diagnostics.statusDivergenceCount).toBe(1);
    });
});

it('reuses the helper row when its Run transcript arrives', async () => {
    sessionState.current = sessionWithHeadline(1_000);
    const id = 'subagent:run_parent:child-thread';
    sessionState.current.metadata.sessionAgentActivityHeadlineV1.activeEntries = [
        { entryId: id, kind: 'subagent', runId: 'run_parent', title: 'Scout', status: 'running', updatedAt: 1_000 },
    ];
    runningRunsState.current = [{ runId: 'run_parent', status: 'running', runClass: 'bounded', intent: 'delegate' }];
    const hook = await renderHook(() => useSessionAgentActivityRoster({ sessionId: 's1' }));
    const rows = () => hook.getCurrent().entries.filter(entry => entry.kind === 'subagent');
    const parent = hook.getCurrent().readExecutionRunEntry('run_parent');
    expect(parent).not.toBeNull();
    expect(rows()).toMatchObject([{ id, parentId: parent?.id, status: 'running', detailState: 'unloaded' }]);

    const launch = toolCallMessage({ id: 'msg-helper', toolId: 'provider-tool-id', state: 'running', createdAt: 1_001 });
    if (launch.kind !== 'tool-call') throw new Error('Expected tool call fixture');
    sourceMessagesState.current = [{ ...launch, tool: { ...launch.tool, name: 'SubAgent', input: { sidechainId: 'child-thread', nickname: 'Scout' } } }];
    await hook.rerender();
    expect(rows()).toMatchObject([{ id, parentId: parent?.id, status: 'running', detailState: 'loaded' }]);
    expect(hook.getCurrent().readSubagentForEntry(id)?.capabilities.canOpen).toBe(true);
});
