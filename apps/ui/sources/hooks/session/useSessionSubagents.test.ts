import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { renderHookAndCollectValues } from '@/hooks/server/serverFeatureHookHarness.testHelpers';
import { getStorage } from '@/sync/domains/state/storage';
import { useSessionSubagents } from './useSessionSubagents';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const initialStorageState = getStorage().getState();
const externalSessionRuntimeState = {
    externalSessionLink: null as null | {
        v: 1;
        agentId: string;
        machineId: string;
        remoteSessionId: string;
        source: 'provider';
    },
    takeoverRequired: false,
    status: null as null | { runnerActive?: boolean },
    refreshNow: vi.fn(async () => null),
};
const runningExecutionRunsState = { current: [] as readonly any[] };
const useSessionRunningExecutionRunsSpy = vi.fn<(...args: any[]) => any>(() => runningExecutionRunsState.current);
const useExternalSessionRuntimeSpy = vi.fn<(...args: any[]) => any>(() => externalSessionRuntimeState);
const useFeatureEnabledSpy = vi.fn((..._args: unknown[]) => true);

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: (...args: any[]) => useFeatureEnabledSpy(...args),
}));

vi.mock('@/hooks/session/useSessionRunningExecutionRuns', () => ({
    useSessionRunningExecutionRuns: (...args: any[]) => useSessionRunningExecutionRunsSpy(...args),
    useSessionFinishedExecutionRuns: () => [],
    useSessionRunListUnanswered: () => false,
    useSessionRunListAnswered: () => false,
}));

vi.mock('@/components/sessions/model/useExternalSessionRuntime', () => ({
    useExternalSessionRuntime: (...args: any[]) => useExternalSessionRuntimeSpy(...args),
}));

beforeEach(() => {
    getStorage().setState(initialStorageState, true);
    externalSessionRuntimeState.externalSessionLink = null;
    externalSessionRuntimeState.takeoverRequired = false;
    externalSessionRuntimeState.status = null;
    runningExecutionRunsState.current = [];
    useSessionRunningExecutionRunsSpy.mockClear();
    useExternalSessionRuntimeSpy.mockClear();
    useFeatureEnabledSpy.mockClear();
});

describe('useSessionSubagents', () => {
    it('returns an empty subagent model without crashing when execution runs are disabled', async () => {
        const seen = await renderHookAndCollectValues(() =>
            useSessionSubagents({
                sessionId: 'session-1',
                session: null,
                messages: [],
            }),
        );

        expect(seen.at(-1)).toMatchObject({
            subagents: [],
            participantTargets: [],
            sidechainIds: [],
        });
    });

    it('downgrades execution-run send and stop capabilities for linked direct sessions that are not locally controlled', async () => {
        externalSessionRuntimeState.externalSessionLink = {
            v: 1,
            agentId: 'claude',
            machineId: 'machine-1',
            remoteSessionId: 'remote-session-1',
            source: 'provider',
        };
        externalSessionRuntimeState.takeoverRequired = true;
        externalSessionRuntimeState.status = { runnerActive: true };

        const now = Date.now();
        const seen = await renderHookAndCollectValues(() =>
            useSessionSubagents({
                sessionId: 'session-1',
                session: {
                    id: 'session-1',
                    metadata: {
                        flavor: 'claude',
                        externalSessionV1: externalSessionRuntimeState.externalSessionLink,
                    },
                } as any,
                messages: [{
                    kind: 'tool-call',
                    id: 'tool-call-1',
                    localId: null,
                    createdAt: now,
                    tool: {
                        id: 'toolu_run_1',
                        name: 'SubAgentRun',
                        state: 'running',
                        input: { runId: 'run_1' },
                        createdAt: now,
                        startedAt: now,
                        completedAt: null,
                        description: null,
                    },
                    children: [],
                }],
            }),
        );

        expect(seen.at(-1)).toMatchObject({
            subagents: [expect.objectContaining({
                id: 'execution_run:run_1',
                capabilities: expect.objectContaining({
                    canSend: false,
                    canStop: false,
                }),
            })],
            participantTargets: [],
            sidechainIds: ['toolu_run_1'],
        });
    });

    it('normalizes session ids before delegating to subagent child hooks', async () => {
        const seen = await renderHookAndCollectValues(() =>
            useSessionSubagents({
                sessionId: '  session-1  ',
                session: {
                    id: 'session-1',
                    metadata: null,
                } as any,
                messages: [],
            }),
        );

        expect(useSessionRunningExecutionRunsSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'session-1',
            enabled: expect.any(Boolean),
        }));
        expect(useExternalSessionRuntimeSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'session-1',
            metadata: null,
        }));
        expect(seen.at(-1)).toMatchObject({
            subagents: [],
            participantTargets: [],
            sidechainIds: [],
        });
    });

    it('keeps execution-run discovery and direct-runtime hydration on the exact Session Home', async () => {
        await renderHookAndCollectValues(() =>
            useSessionSubagents({
                sessionId: 'same-session',
                serverId: 'home-b',
                session: {
                    id: 'same-session',
                    serverId: 'home-b',
                    metadata: null,
                } as any,
                messages: [],
            }),
        );

        expect(useFeatureEnabledSpy).toHaveBeenCalledWith('execution.runs', {
            scopeKind: 'spawn',
            serverId: 'home-b',
        });
        expect(useSessionRunningExecutionRunsSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'same-session',
            serverId: 'home-b',
        }));
        expect(useExternalSessionRuntimeSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'same-session',
            serverId: 'home-b',
        }));
    });

    it('does not enable an internal direct-session runtime when one is already provided', async () => {
        const providedRuntime = {
            externalSessionLink: {
                v: 1,
                agentId: 'claude',
                machineId: 'machine-1',
                remoteSessionId: 'remote-session-1',
                source: 'provider',
            },
            takeoverRequired: true,
            status: { runnerActive: true },
            refreshNow: vi.fn(async () => null),
            sessionServerId: 'server-1',
        };

        await renderHookAndCollectValues(() =>
            useSessionSubagents({
                sessionId: 'session-1',
                session: {
                    id: 'session-1',
                    metadata: {
                        flavor: 'claude',
                        externalSessionV1: providedRuntime.externalSessionLink,
                    },
                } as any,
                messages: [],
                externalSessionRuntime: providedRuntime as any,
            }),
        );

        expect(useExternalSessionRuntimeSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 'session-1',
            enabled: false,
        }));
    });


    it('keeps participant target collections stable when equivalent running execution-run polls arrive', async () => {
        const now = Date.now();
        const messages: readonly any[] = [{
            kind: 'tool-call',
            id: 'tool-call-1',
            localId: null,
            createdAt: now,
            tool: {
                id: 'toolu_run_1',
                name: 'SubAgentRun',
                state: 'running',
                input: { runId: 'run_1' },
                createdAt: now,
                startedAt: now,
                completedAt: null,
                description: null,
            },
            children: [],
        }];
        runningExecutionRunsState.current = [{
            runId: 'run_1',
            status: 'running',
        }];

        const hook = await renderHook((tick: number) =>
            useSessionSubagents({
                sessionId: 'session-1',
                session: {
                    id: 'session-1',
                    metadata: {
                        flavor: 'claude',
                    },
                } as any,
                messages,
                externalSessionRuntime: externalSessionRuntimeState as any,
            }), {
                initialProps: 1,
            });

        const first = hook.getCurrent();
        runningExecutionRunsState.current = [{
            runId: 'run_1',
            status: 'running',
        }];
        await hook.rerender(2);
        const second = hook.getCurrent();

        expect(second.participantTargets).toBe(first.participantTargets);
        expect(second.sidechainIds).toBe(first.sidechainIds);
        await hook.unmount();
    });

    it('preserves referential stability without serializing metadata or subagent rosters via JSON.stringify', async () => {
        const now = Date.now();
        const messages: readonly any[] = [{
            kind: 'tool-call',
            id: 'tool-call-1',
            localId: null,
            createdAt: now,
            tool: {
                id: 'toolu_run_1',
                name: 'SubAgentRun',
                state: 'running',
                input: { runId: 'run_1' },
                createdAt: now,
                startedAt: now,
                completedAt: null,
                description: null,
            },
            children: [],
        }];
        runningExecutionRunsState.current = [{ runId: 'run_1', status: 'running' }];
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const hook = await renderHook(
                (props: { flavor: string; runStatus: string }) => {
                    runningExecutionRunsState.current = [{ runId: 'run_1', status: props.runStatus }];
                    return useSessionSubagents({
                        sessionId: 'session-1',
                        session: {
                            id: 'session-1',
                            metadata: { flavor: props.flavor },
                        } as any,
                        messages,
                        externalSessionRuntime: externalSessionRuntimeState as any,
                    });
                },
                { initialProps: { flavor: 'claude', runStatus: 'running' } },
            );
            const first = hook.getCurrent();
            stringifySpy.mockClear();

            // Rerender with structurally equal cloned metadata and run poll -> 0 JSON.stringify calls, identical refs.
            await hook.rerender({ flavor: 'claude', runStatus: 'running' });
            const second = hook.getCurrent();
            expect(stringifySpy).toHaveBeenCalledTimes(0);
            expect(second.subagents).toBe(first.subagents);
            expect(second.ownWorkEnd).toBe(first.ownWorkEnd);
            expect(second.participantTargets).toBe(first.participantTargets);
            expect(second.endedRecipients).toBe(first.endedRecipients);
            expect(second.sidechainIds).toBe(first.sidechainIds);

            // Real change must propagate immediately.
            await hook.rerender({ flavor: 'claude', runStatus: 'succeeded' });
            const third = hook.getCurrent();
            expect(third.subagents).not.toBe(first.subagents);
            await hook.unmount();
        } finally {
            stringifySpy.mockRestore();
        }
    });
});
