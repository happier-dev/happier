import { describe, expect, it } from 'vitest';

import { listExecutionRunPublicStatesFromHistoryRows } from './executionRunPublicStatesFromHistory';

describe('listExecutionRunPublicStatesFromHistoryRows', () => {
    it('does not treat a historical running result as current liveness evidence', () => {
        expect(listExecutionRunPublicStatesFromHistoryRows([{
            id: 'running-result', createdAt: 10, role: 'agent',
            raw: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: {
                type: 'tool-result', callId: 'running-call',
                output: {
                    _happier: { canonicalToolName: 'SubAgentRun' },
                    runId: 'running-run', intent: 'agent', status: 'running',
                    backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                    permissionMode: 'read_only', retentionPolicy: 'resumable',
                    runClass: 'long_lived', ioMode: 'streaming',
                },
            } } },
        }])).toEqual([]);
    });

    it('does not turn an unpaired transcript call into live lifecycle authority', () => {
        expect(listExecutionRunPublicStatesFromHistoryRows([{
            id: 'interrupted-call', createdAt: 10, role: 'agent',
            raw: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: {
                type: 'tool-call', name: 'SubAgentRun', callId: 'interrupted-call',
                input: {
                    runId: 'interrupted-run', intent: 'agent',
                    backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                    permissionMode: 'read_only', retentionPolicy: 'resumable',
                    runClass: 'long_lived', ioMode: 'streaming',
                },
            } } },
        }])).toEqual([]);
    });

    it('keeps the name and the Crew row a Run was started with', () => {
        const row = (id: string, createdAt: number, data: Record<string, unknown>) => ({
            id, createdAt, role: 'agent' as const,
            raw: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: { callId: 'named-call', ...data } } },
        });
        const [run] = listExecutionRunPublicStatesFromHistoryRows([
            row('call', 10, { type: 'tool-call', name: 'SubAgentRun', input: {
                runId: 'named-run', intent: 'delegate', display: { title: 'Finder' },
                launchOrigin: { kind: 'session', sessionId: 'worker', crewRowId: 'finder-row' },
                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
            } }),
            row('result', 20, { type: 'tool-result', output: {
                _happier: { canonicalToolName: 'SubAgentRun' }, runId: 'named-run', status: 'succeeded',
            } }),
        ]);
        expect(run?.display).toEqual({ title: 'Finder' });
        // Without its row, a finished Run of a stopped Session reads as a Crew member nobody started.
        expect(run?.launchOrigin).toEqual({ kind: 'session', sessionId: 'worker', crewRowId: 'finder-row' });
    });

    it('reconstructs canonical timestamps when a tool result row arrives before an older tool call row', () => {
        const runs = listExecutionRunPublicStatesFromHistoryRows([
            {
                id: 'result-row',
                createdAt: 20,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-result',
                            callId: 'call_hist_1',
                            output: {
                                _happier: {
                                    canonicalToolName: 'SubAgentRun',
                                },
                                runId: 'run_hist_1',
                                callId: 'call_hist_1',
                                sidechainId: 'call_hist_1',
                                intent: 'plan',
                                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                                status: 'succeeded',
                                startedAtMs: 10,
                                finishedAtMs: 20,
                            },
                        },
                    },
                },
            },
            {
                id: 'call-row',
                createdAt: 10,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-call',
                            callId: 'call_hist_1',
                            name: 'SubAgentRun',
                            input: {
                                runId: 'run_hist_1',
                                callId: 'call_hist_1',
                                sidechainId: 'call_hist_1',
                                intent: 'plan',
                                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                            },
                        },
                    },
                },
            },
        ]);

        expect(runs).toEqual([
            {
                runId: 'run_hist_1',
                callId: 'call_hist_1',
                sidechainId: 'call_hist_1',
                intent: 'plan',
                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                permissionMode: 'workspace_write',
                retentionPolicy: 'ephemeral',
                runClass: 'bounded',
                ioMode: 'request_response',
                status: 'succeeded',
                startedAtMs: 10,
                finishedAtMs: 20,
            },
        ]);
    });

    it('reconstructs backendTarget from a legacy built-in backendId when only a tool-result row is available', () => {
        const runs = listExecutionRunPublicStatesFromHistoryRows([
            {
                id: 'result-row',
                createdAt: 20,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-result',
                            callId: 'call_hist_legacy_builtin',
                            output: {
                                _happier: {
                                    canonicalToolName: 'SubAgentRun',
                                },
                                runId: 'run_hist_legacy_builtin',
                                callId: 'call_hist_legacy_builtin',
                                sidechainId: 'call_hist_legacy_builtin',
                                intent: 'plan',
                                backendId: 'claude',
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                                status: 'succeeded',
                                startedAtMs: 10,
                                finishedAtMs: 20,
                            },
                        },
                    },
                },
            },
        ]);

        expect(runs).toEqual([
            {
                runId: 'run_hist_legacy_builtin',
                callId: 'call_hist_legacy_builtin',
                sidechainId: 'call_hist_legacy_builtin',
                intent: 'plan',
                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                permissionMode: 'workspace_write',
                retentionPolicy: 'ephemeral',
                runClass: 'bounded',
                ioMode: 'request_response',
                status: 'succeeded',
                startedAtMs: 10,
                finishedAtMs: 20,
            },
        ]);
    });

    it('prefers configured legacy provenance fields when reconstructing backendTarget from legacy ids', () => {
        const runs = listExecutionRunPublicStatesFromHistoryRows([
            {
                id: 'result-row',
                createdAt: 20,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-result',
                            callId: 'call_hist_legacy_configured_hint',
                            output: {
                                _happier: {
                                    canonicalToolName: 'SubAgentRun',
                                },
                                runId: 'run_hist_legacy_configured_hint',
                                callId: 'call_hist_legacy_configured_hint',
                                sidechainId: 'call_hist_legacy_configured_hint',
                                intent: 'plan',
                                backendId: 'claude',
                                sourceKind: 'configured',
                                configuredBackendId: 'review-bot',
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                                status: 'succeeded',
                                startedAtMs: 10,
                                finishedAtMs: 20,
                            },
                        },
                    },
                },
            },
        ]);

        expect(runs).toEqual([
            {
                runId: 'run_hist_legacy_configured_hint',
                callId: 'call_hist_legacy_configured_hint',
                sidechainId: 'call_hist_legacy_configured_hint',
                intent: 'plan',
                backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
                permissionMode: 'workspace_write',
                retentionPolicy: 'ephemeral',
                runClass: 'bounded',
                ioMode: 'request_response',
                status: 'succeeded',
                startedAtMs: 10,
                finishedAtMs: 20,
            },
        ]);
    });

    it('reconstructs backendTarget from a legacy configured ACP backendId when only a tool-result row is available', () => {
        const runs = listExecutionRunPublicStatesFromHistoryRows([
            {
                id: 'result-row',
                createdAt: 20,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-result',
                            callId: 'call_hist_legacy_acp',
                            output: {
                                _happier: {
                                    canonicalToolName: 'SubAgentRun',
                                },
                                runId: 'run_hist_legacy_acp',
                                callId: 'call_hist_legacy_acp',
                                sidechainId: 'call_hist_legacy_acp',
                                intent: 'review',
                                backendId: 'review-bot',
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                                status: 'succeeded',
                                startedAtMs: 10,
                                finishedAtMs: 20,
                            },
                        },
                    },
                },
            },
        ]);

        expect(runs).toEqual([
            {
                runId: 'run_hist_legacy_acp',
                callId: 'call_hist_legacy_acp',
                sidechainId: 'call_hist_legacy_acp',
                intent: 'review',
                backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
                permissionMode: 'workspace_write',
                retentionPolicy: 'ephemeral',
                runClass: 'bounded',
                ioMode: 'request_response',
                status: 'succeeded',
                startedAtMs: 10,
                finishedAtMs: 20,
            },
        ]);
    });

    it('normalizes BackendTargetRefV2 payloads back into the public V1 history contract', () => {
        const runs = listExecutionRunPublicStatesFromHistoryRows([
            {
                id: 'result-row',
                createdAt: 20,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-result',
                            callId: 'call_hist_v2_acp',
                            output: {
                                _happier: {
                                    canonicalToolName: 'SubAgentRun',
                                },
                                runId: 'run_hist_v2_acp',
                                callId: 'call_hist_v2_acp',
                                sidechainId: 'call_hist_v2_acp',
                                intent: 'review',
                                backendTarget: {
                                    kind: 'backend',
                                    backendId: 'review-bot',
                                    configuredBackendId: 'review-bot',
                                    sourceKind: 'configured',
                                },
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                                status: 'succeeded',
                                startedAtMs: 10,
                                finishedAtMs: 20,
                            },
                        },
                    },
                },
            },
        ]);

        expect(runs).toEqual([
            {
                runId: 'run_hist_v2_acp',
                callId: 'call_hist_v2_acp',
                sidechainId: 'call_hist_v2_acp',
                intent: 'review',
                backendTarget: { kind: 'configuredAcpBackend', backendId: 'review-bot' },
                permissionMode: 'workspace_write',
                retentionPolicy: 'ephemeral',
                runClass: 'bounded',
                ioMode: 'request_response',
                status: 'succeeded',
                startedAtMs: 10,
                finishedAtMs: 20,
            },
        ]);
    });

    it('does not reconstruct backendTarget from an ambiguous legacy customAcp backendId', () => {
        const runs = listExecutionRunPublicStatesFromHistoryRows([
            {
                id: 'result-row',
                createdAt: 20,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-result',
                            callId: 'call_hist_legacy_custom_acp',
                            output: {
                                _happier: {
                                    canonicalToolName: 'SubAgentRun',
                                },
                                runId: 'run_hist_legacy_custom_acp',
                                callId: 'call_hist_legacy_custom_acp',
                                sidechainId: 'call_hist_legacy_custom_acp',
                                intent: 'review',
                                backendId: 'customAcp',
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                                status: 'succeeded',
                                startedAtMs: 10,
                                finishedAtMs: 20,
                            },
                        },
                    },
                },
            },
        ]);

        expect(runs).toEqual([]);
    });

    it('does not accept an explicit builtIn customAcp backendTarget from history rows', () => {
        const runs = listExecutionRunPublicStatesFromHistoryRows([
            {
                id: 'result-row',
                createdAt: 20,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-result',
                            callId: 'call_hist_explicit_custom_acp',
                            output: {
                                _happier: {
                                    canonicalToolName: 'SubAgentRun',
                                },
                                runId: 'run_hist_explicit_custom_acp',
                                callId: 'call_hist_explicit_custom_acp',
                                sidechainId: 'call_hist_explicit_custom_acp',
                                intent: 'review',
                                backendTarget: { kind: 'builtInAgent', agentId: 'customAcp' },
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                                status: 'succeeded',
                                startedAtMs: 10,
                                finishedAtMs: 20,
                            },
                        },
                    },
                },
            },
        ]);

        expect(runs).toEqual([]);
    });

    it('reports no start when the history carries no usable start instant, rather than borrowing the end', () => {
        // `minNumber` deliberately skips non-finite candidates, so a row whose creation instant is
        // unusable contributes no start evidence. With the finish instant present and the start
        // absent, the honest answer is the unknown sentinel 0 — never the finish, which would report
        // the run as having taken zero time (D-8).
        const runs = listExecutionRunPublicStatesFromHistoryRows([
            {
                id: 'result-row',
                createdAt: Number.NaN,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-result',
                            callId: 'call_hist_no_start',
                            output: {
                                _happier: {
                                    canonicalToolName: 'SubAgentRun',
                                },
                                runId: 'run_hist_no_start',
                                callId: 'call_hist_no_start',
                                sidechainId: 'call_hist_no_start',
                                intent: 'review',
                                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                                status: 'succeeded',
                                finishedAtMs: 20_000,
                            },
                        },
                    },
                },
            },
        ]);

        expect(runs).toHaveLength(1);
        expect(runs[0]?.startedAtMs).toBe(0);
        expect(runs[0]?.finishedAtMs).toBe(20_000);
    });

    it('still uses a genuinely recorded start instant', () => {
        const runs = listExecutionRunPublicStatesFromHistoryRows([
            {
                id: 'result-row',
                createdAt: Number.NaN,
                role: 'agent',
                raw: {
                    role: 'agent',
                    content: {
                        type: 'acp',
                        agentId: 'claude',
                        data: {
                            type: 'tool-result',
                            callId: 'call_hist_known_start',
                            output: {
                                _happier: {
                                    canonicalToolName: 'SubAgentRun',
                                },
                                runId: 'run_hist_known_start',
                                callId: 'call_hist_known_start',
                                sidechainId: 'call_hist_known_start',
                                intent: 'review',
                                backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
                                permissionMode: 'workspace_write',
                                retentionPolicy: 'ephemeral',
                                runClass: 'bounded',
                                ioMode: 'request_response',
                                status: 'succeeded',
                                startedAtMs: 4_000,
                                finishedAtMs: 20_000,
                            },
                        },
                    },
                },
            },
        ]);

        expect(runs[0]?.startedAtMs).toBe(4_000);
    });
});
