import { describe, expect, it } from 'vitest';

import { normalizeRawMessages, type RawMessageNormalizationInput } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';

import { deriveSessionSubagents } from '../subagents/deriveSessionSubagents';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

import type { Message, ToolCallMessage } from "@happier-dev/session-core/messages";
import type { MessageMeta } from "@happier-dev/session-core/messages";

import { deriveAutoRecipientFromFocusedToolTranscript, deriveSessionParticipantTargets } from './deriveSessionParticipantTargets';

function createToolMessage(params: {
    id: string;
    name: string;
    state: 'running' | 'completed' | 'error';
    seq?: number;
    input?: any;
    result?: any;
    children?: Message[];
    toolExtras?: Record<string, unknown>;
    createdAt?: number;
}): ToolCallMessage {
    const now = params.createdAt ?? Date.now();
    return {
        kind: 'tool-call',
        id: params.id,
        ...(typeof params.seq === 'number' ? { seq: params.seq } : {}),
        localId: null,
        createdAt: now,
        tool: {
            name: params.name,
            state: params.state,
            input: params.input ?? {},
            createdAt: now,
            startedAt: now,
            completedAt: params.state === 'running' ? null : now + 1,
            description: null,
            ...(params.result !== undefined ? { result: params.result } : {}),
            ...(params.toolExtras ?? {}),
        },
        children: params.children ?? [],
    };
}

function createAgentTextMessage(params: { id: string; text: string; seq?: number }): Message {
    return {
        kind: 'agent-text',
        id: params.id,
        ...(typeof params.seq === 'number' ? { seq: params.seq } : {}),
        localId: null,
        createdAt: Date.now(),
        text: params.text,
    } as Message;
}

function createUserTextMessage(params: { id: string; text: string; seq?: number; meta?: MessageMeta }): Message {
    return {
        kind: 'user-text',
        id: params.id,
        ...(typeof params.seq === 'number' ? { seq: params.seq } : {}),
        localId: null,
        createdAt: Date.now(),
        text: params.text,
        ...(params.meta ? { meta: params.meta } : {}),
    } as Message;
}

describe('deriveSessionParticipantTargets', () => {
    it('includes running execution runs derived from SubAgentRun tool calls', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'm1',
                name: 'SubAgentRun',
                state: 'running',
                input: { runId: 'run_1' },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'execution_run' && t.recipient.runId === 'run_1')).toBe(true);
    });

    it('omits execution-run participant targets when execution-run control is disabled for the current session runtime', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'm1',
                name: 'SubAgentRun',
                state: 'running',
                input: { runId: 'run_1' },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
            canControlExecutionRuns: false,
        });

        expect(targets.some((t) => t.recipient.kind === 'execution_run' && t.recipient.runId === 'run_1')).toBe(false);
    });

    it('excludes execution runs for interrupted SubAgentRun tools when there is no prior running signal', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'm1',
                name: 'SubAgentRun',
                state: 'error',
                input: { runId: 'run_1' },
                result: { error: 'Request interrupted' },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'execution_run' && t.recipient.runId === 'run_1')).toBe(false);
    });

    it('includes execution runs from external running state when transcript only shows interrupted SubAgentRun', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'm1',
                name: 'SubAgentRun',
                state: 'error',
                input: { runId: 'run_1' },
                result: { error: 'Request interrupted' },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
            activeExecutionRuns: [{ runId: 'run_1', status: 'running' }],
        });

        expect(targets.some((t) => t.recipient.kind === 'execution_run' && t.recipient.runId === 'run_1')).toBe(true);
    });

    it('includes execution runs when transcript reports run start text with run id and SubAgentRun is interrupted', () => {
        const runId = 'run_12345678';
        const messages: Message[] = [
            createToolMessage({
                id: 'm1',
                name: 'SubAgentRun',
                state: 'error',
                input: { runId },
                result: { error: 'Request interrupted' },
            }),
            createAgentTextMessage({
                id: 'agent-start-1',
                text: `The long-lived execution run has been started.\\n- Run ID: ${runId}\\n- Backend: claude`,
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'execution_run' && t.recipient.runId === runId)).toBe(true);
    });

    it('does not keep old execution-run start-text recipients alive without a matching SubAgentRun lifecycle signal', () => {
        const staleRunId = 'run_ee562033-43de-48e1-b519-1eea91454b0e';
        const activeRunId = 'run_22d45bf4-bbea-426a-a9b4-74e004272ce5';
        const messages: Message[] = [
            createAgentTextMessage({
                id: 'agent-start-stale',
                text: `Execution run started successfully.\nRun ID: ${staleRunId}\nBackend: claude`,
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
            activeExecutionRuns: [{ runId: activeRunId, status: 'running' }],
        });

        expect(targets.some((t) => t.recipient.kind === 'execution_run' && t.recipient.runId === staleRunId)).toBe(false);
        expect(targets.some((t) => t.recipient.kind === 'execution_run' && t.recipient.runId === activeRunId)).toBe(true);
    });

    it('excludes bounded execution runs from start-text fallback when interrupted transcript has no active-running confirmation', () => {
        const runId = 'run_bounded_12345678';
        const messages: Message[] = [
            createToolMessage({
                id: 'm1',
                name: 'SubAgentRun',
                state: 'error',
                input: { runId, runClass: 'bounded' },
                result: { error: 'Request interrupted' },
            }),
            createAgentTextMessage({
                id: 'agent-start-bounded-1',
                text: `Bounded execution run started and running.\nRun ID: ${runId}`,
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'execution_run' && t.recipient.runId === runId)).toBe(false);
    });

    it('includes bounded interrupted execution runs when external active-running state confirms them', () => {
        const runId = 'run_bounded_23456789';
        const messages: Message[] = [
            createToolMessage({
                id: 'm1',
                name: 'SubAgentRun',
                state: 'error',
                input: { runId, runClass: 'bounded' },
                result: { error: 'Request interrupted' },
            }),
            createAgentTextMessage({
                id: 'agent-start-bounded-2',
                text: `Bounded execution run started and running.\nRun ID: ${runId}`,
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
            activeExecutionRuns: [{ runId, status: 'running' }],
        });

        expect(targets.some((t) => t.recipient.kind === 'execution_run' && t.recipient.runId === runId)).toBe(true);
    });

    it('keeps execution runs targetable when an interrupted SubAgentRun follows a running signal for the same run', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'm1',
                name: 'SubAgentRun',
                state: 'running',
                input: { runId: 'run_1' },
            }),
            createToolMessage({
                id: 'm2',
                name: 'SubAgentRun',
                state: 'error',
                input: { runId: 'run_1' },
                result: { error: 'Request interrupted' },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'execution_run' && t.recipient.runId === 'run_1')).toBe(true);
    });

    it('excludes execution runs that were explicitly stopped via tool call', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'm1',
                name: 'SubAgentRun',
                state: 'running',
                input: { runId: 'run_1' },
            }),
            createToolMessage({
                id: 'stop-1',
                name: 'MCP: Happier Execution Run Stop',
                state: 'completed',
                input: { runId: 'run_1' },
                result: {
                    content: [
                        {
                            type: 'text',
                            text: '{"ok":true}',
                        },
                    ],
                },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'execution_run' && t.recipient.runId === 'run_1')).toBe(false);
    });

    it('excludes execution runs when stop tool result embeds escaped ok payload text', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'm1',
                name: 'SubAgentRun',
                state: 'running',
                input: { runId: 'run_escaped' },
            }),
            createToolMessage({
                id: 'stop-escaped',
                name: 'MCP: Happier Execution Run Stop',
                state: 'completed',
                input: { runId: 'run_escaped' },
                result: {
                    content: [{ type: 'text', text: '{\\"ok\\":true}' }],
                    tool_use_result: [{ type: 'text', text: '{\\"ok\\":true}' }],
                },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'execution_run' && t.recipient.runId === 'run_escaped')).toBe(false);
    });

    it('excludes execution runs when stop tool reports not running', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'm1',
                name: 'SubAgentRun',
                state: 'running',
                input: { runId: 'run_not_running' },
            }),
            createToolMessage({
                id: 'stop-not-running',
                name: 'MCP: Happier Execution Run Stop',
                state: 'completed',
                input: { runId: 'run_not_running' },
                result: {
                    content: [
                        {
                            type: 'text',
                            text: '{\\"ok\\":false,\\"error\\":\\"Not running\\",\\"errorCode\\":\\"execution_run_not_allowed\\"}',
                        },
                    ],
                    tool_use_result: [
                        {
                            type: 'text',
                            text: '{\\"ok\\":false,\\"error\\":\\"Not running\\",\\"errorCode\\":\\"execution_run_not_allowed\\"}',
                        },
                    ],
                },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'execution_run' && t.recipient.runId === 'run_not_running')).toBe(false);
    });

    it('includes claude team members and broadcast derived from AgentTeamCreate + Task teammate_spawned results', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 't1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe', description: 'x' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'task1',
                name: 'Task',
                state: 'completed',
                input: { description: 'spawn' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha@probe', team_name: 'probe', name: 'alpha' } },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'alpha@probe' && t.recipient.teamId === 'probe')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
    });

    it('includes claude team targets derived from participant_message.v1 meta when no agent-team tool calls are present', () => {
        const messages: Message[] = [
            createUserTextMessage({
                id: 'u1',
                text: 'ALPHA_DETAIL_1: please do x',
                meta: {
                    happier: {
                        kind: 'participant_message.v1',
                        payload: {
                            recipient: {
                                kind: 'agent_team_member',
                                teamId: 'probe',
                                memberId: 'alpha@probe',
                                memberLabel: 'alpha',
                            },
                        },
                    },
                },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
        expect(
            targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'alpha@probe' && t.recipient.teamId === 'probe'),
        ).toBe(true);
    });

    it.each([
        { flavor: 'claude', teammates: ['beta@probe'] },
        { flavor: 'codex', teammates: [] },
    ])('takes an ordinary subagent for no team evidence ($flavor)', ({ flavor, teammates }) => {
        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor } } as any,
            messages: [
                createUserTextMessage({
                    id: 'to-beta', seq: 1, text: 'Look at the failure.',
                    meta: { happier: { kind: 'participant_message.v1', payload: {
                        recipient: { kind: 'agent_team_member', teamId: 'probe', memberId: 'beta@probe', memberLabel: 'beta' },
                    } } },
                }),
                createToolMessage({
                    id: 'ordinary', seq: 2, name: 'SubAgent', state: 'completed',
                    input: { description: 'Find the test', prompt: 'Find the test' }, result: { content: 'Found it.' },
                }),
            ],
        });

        expect(targets.flatMap(({ recipient }) => recipient.kind === 'agent_team_member' ? [recipient.memberId] : []))
            .toEqual(teammates);
    });

    it('keeps earlier team history and offers only current teammates after older pages arrive', () => {
        const rows: RawMessageNormalizationInput[] = [];
        const now = 100_000;
        const cutoff = 60_000;
        let createdAt = 10_000;
        const push = (id: string, data: Record<string, unknown>) => {
            rows.push({ id, seq: rows.length + 1, createdAt: createdAt++,
                raw: { role: 'agent', content: { type: 'output', data }, meta: { source: 'cli' } } });
        };
        // Feed the Claude assistant and user tool records through transcript reduction.
        const call = (id: string, name: string, input: object, content: string, toolUseResult?: object) => {
            push(id, { type: 'assistant', uuid: id, message: { role: 'assistant', content: [
                { type: 'tool_use', id, name, input },
            ] } });
            push(id + '-result', { type: 'user', uuid: id + '-result', toolUseResult,
                message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } });
        };
        const team = (name: string) => call(name, 'TeamCreate', { team_name: name, description: 'The bakery team' },
            JSON.stringify({ team_name: name }), { team_name: name, lead_agent_id: 'team-lead@' + name });
        const teammate = (id: string, name: string, team: string, named: boolean) => call(id, 'Agent', {
            description: name + ' helps', prompt: 'Help in the bakery.', subagent_type: 'general-purpose',
            name, ...(named ? { team_name: team } : {}),
        }, 'Spawned successfully.', named ? {
            status: 'teammate_spawned', agent_id: name + '@' + team, teammate_id: name + '@' + team,
            team_name: team, name, color: 'blue',
        } : undefined);
        team('bakers');
        teammate('first-tom', 'Tom', 'bakers', true);
        teammate('first-mia', 'Mia', 'bakers', false);
        createdAt = 80_000;
        team('millers');
        teammate('second-ada', 'Ada', 'millers', true);
        teammate('second-tom', 'Tom', 'millers', true);

        const messages = reducer(createReducer(), normalizeRawMessages(rows)).messages;
        const session = createSessionFixture({ active: true, activeAt: now, metadata: {
            path: '/repo', host: 'host', flavor: 'claude', lifecycleState: 'running', previousOwnWorkEndedAtMs: cutoff,
        } });
        for (const transcript of [messages, [...messages.slice(3), ...messages.slice(0, 3)]]) {
            const roster = deriveSessionSubagents({ session, messages: transcript, nowMs: now });
            expect.soft(roster.filter(member => member.kind === 'agent_team_member').map(member =>
                [member.display.groupKey, member.display.title, member.status],
            ).sort()).toEqual([
                ['bakers', 'Mia', 'terminated'], ['bakers', 'Tom', 'terminated'],
                ['millers', 'Ada', 'running'], ['millers', 'Tom', 'running'],
            ]);
            const recipients = deriveSessionParticipantTargets({ session, messages: transcript })
                .flatMap(({ recipient }) => recipient.kind === 'agent_team_member' ? [recipient.memberId] : []).sort();
            expect.soft(recipients).toEqual(['Ada@millers', 'Tom@millers']);
        }
    });

    it.each(['create', 'send'] as const)('offers only the team observed in the resumed Session (%s)', (observation) => {
        const now = Date.now();
        const cutoff = now - 10_000;
        const session = createSessionFixture({ active: true, activeAt: now, metadata: {
            path: '/repo', host: 'host', flavor: 'claude', lifecycleState: 'running', previousOwnWorkEndedAtMs: cutoff,
        } });
        const old = createToolMessage({ id: 'old', seq: 1, name: 'AgentTeamCreate', state: 'completed',
            createdAt: cutoff - 2_000, input: { team_name: 'old' }, result: { ok: true } });
        const recent = observation === 'create'
            ? createToolMessage({ id: 'new', seq: 2, name: 'AgentTeamCreate', state: 'completed',
                createdAt: cutoff + 2_000, input: { team_name: 'new' }, result: { ok: true } })
            : createToolMessage({ id: 'send', seq: 2, name: 'AgentTeamSendMessage', state: 'completed',
                createdAt: cutoff + 2_000, input: { team_name: 'new', agent_id: 'beta@new', message: 'Please continue.' },
                result: { ok: true } });
        const broadcasts = (messages: readonly Message[]) => deriveSessionParticipantTargets({ session, messages })
            .flatMap(({ recipient }) => recipient.kind === 'agent_team_broadcast' ? [recipient.teamId] : []);

        expect.soft(broadcasts([old])).toEqual([]);
        expect(broadcasts([old, recent])).toEqual(['new']);
    });

    it('includes a freshly launched Claude teammate from subagent_launch.v1 meta even when prior team tool calls already exist', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'team-create',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe', description: 'x' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'task-alpha',
                name: 'Task',
                state: 'completed',
                input: { description: 'spawn alpha', team_name: 'probe', name: 'alpha' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha@probe', team_name: 'probe', name: 'alpha' } },
            }),
            createUserTextMessage({
                id: 'u-member-launch',
                text: 'Launch teammate gamma',
                meta: {
                    happier: {
                        kind: 'subagent_launch.v1',
                        payload: {
                            kind: 'agent_team_member_create',
                            teamId: 'probe',
                            memberLabel: 'gamma',
                            instructions: 'Investigate gamma and reply.',
                            runInBackground: true,
                        },
                    },
                },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
        expect(
            targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'gamma@probe' && t.recipient.teamId === 'probe'),
        ).toBe(true);
    });

    it('keeps a shut-down teammate unavailable until the transcript records a new spawn', () => {
        const session = { metadata: { flavor: 'claude' } } as Parameters<typeof deriveSessionParticipantTargets>[0]['session'];
        const launch = createUserTextMessage({
            id: 'launch',
            seq: 1,
            text: 'Launch teammate beta',
            meta: { happier: { kind: 'subagent_launch.v1', payload: {
                kind: 'agent_team_member_create', teamId: 'probe', memberLabel: 'beta',
                instructions: 'Investigate the failure.', runInBackground: true,
            } } },
        });
        const shutdown = createAgentTextMessage({ id: 'shutdown', text: '{"type":"shutdown_approved","from":"beta"}' });
        const spawn = createToolMessage({
            id: 'spawn', seq: 2, name: 'Agent', state: 'completed',
            input: { name: 'beta', team_name: 'probe' },
            result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'beta@probe', team_name: 'probe', name: 'beta' } },
            toolExtras: { id: 'toolu_beta' },
            children: [shutdown],
        });
        const messages = [launch, spawn];
        const focused = () => deriveAutoRecipientFromFocusedToolTranscript({ session, tool: spawn.tool, messages, focusedMessages: [shutdown] });
        const canSend = () => deriveSessionParticipantTargets({ session, messages })
            .some(({ recipient }) => recipient.kind === 'agent_team_member' && recipient.memberId === 'beta@probe');
        expect.soft(canSend()).toBe(false);
        expect.soft(focused()).toBeNull();
        const inferred = createToolMessage({ id: 'inferred', name: 'Agent', state: 'running', input: { name: 'beta' } });
        expect.soft(deriveAutoRecipientFromFocusedToolTranscript({ session, tool: inferred.tool, messages })).toBeNull();
        const respawn = { ...spawn, id: 'new-spawn', seq: 4, children: [], tool: { ...spawn.tool, id: 'toolu_beta_new' } };
        messages.push(respawn);
        expect(canSend()).toBe(true);
        expect(deriveAutoRecipientFromFocusedToolTranscript({ session, tool: respawn.tool, messages }))
            .toMatchObject({ kind: 'agent_team_member', memberId: 'beta@probe' });
    });

    it('infers claude team members and broadcast from AgentTeamSendMessage tool inputs when AgentTeamCreate is missing', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'send1',
                name: 'AgentTeamSendMessage',
                state: 'completed',
                input: { team_name: 'probe', agent_id: 'alpha@probe', message: 'hi' },
                result: { ok: true },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
        expect(
            targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'alpha@probe' && t.recipient.teamId === 'probe'),
        ).toBe(true);
    });

    it('infers claude team members from AgentTeamSendMessage recipient field when team was created earlier', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 't1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe', description: 'x' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'send1',
                name: 'AgentTeamSendMessage',
                state: 'completed',
                input: { type: 'message', recipient: 'alpha', content: 'hello' },
                result: { tool_use_result: { success: true, target: 'alpha' } },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
        expect(
            targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'alpha@probe' && t.recipient.teamId === 'probe'),
        ).toBe(true);
    });

    it('does not resurrect claude team targets from participant_message.v1 meta after AgentTeamDelete is observed', () => {
        const messages: Message[] = [
            createUserTextMessage({
                id: 'u1',
                text: 'To alpha (historical)',
                meta: {
                    happier: {
                        kind: 'participant_message.v1',
                        payload: {
                            recipient: {
                                kind: 'agent_team_member',
                                teamId: 'probe',
                                memberId: 'alpha@probe',
                                memberLabel: 'alpha',
                            },
                        },
                    },
                },
            }),
            createToolMessage({
                id: 'delete1',
                name: 'AgentTeamDelete',
                state: 'completed',
                input: { team_name: 'probe' },
                result: { ok: true },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(false);
        expect(
            targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'alpha@probe' && t.recipient.teamId === 'probe'),
        ).toBe(false);
    });

    it('does not resurrect a shutdown teammate from participant_message.v1 meta when a shutdown_approved sidechain event is present', () => {
        const shutdownApproved = createAgentTextMessage({
            id: 's1',
            text: "\"{\\\"type\\\":\\\"shutdown_approved\\\",\\\"from\\\":\\\"beta\\\"}\"",
        });

        const messages: Message[] = [
            createUserTextMessage({
                id: 'u1',
                text: 'To beta (historical)',
                meta: {
                    happier: {
                        kind: 'participant_message.v1',
                        payload: {
                            recipient: {
                                kind: 'agent_team_member',
                                teamId: 'probe',
                                memberId: 'beta@probe',
                                memberLabel: 'beta',
                            },
                        },
                    },
                },
            }),
            createToolMessage({
                id: 't1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe', description: 'x' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'task_beta',
                name: 'Task',
                state: 'completed',
                input: { description: 'spawn beta', team_name: 'probe', name: 'beta' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'beta@probe', team_name: 'probe', name: 'beta' } },
                toolExtras: { messages: [shutdownApproved] },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'beta@probe' && t.recipient.teamId === 'probe')).toBe(false);
    });

    it('uses AgentTeamCreate tool_use_result.team_name as the team id when it differs from input', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 't1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe', description: 'x' },
                result: {
                    content: [{ type: 'text', text: '{\"team_name\":\"actual-team\",\"team_file_path\":\"/Users/x/.claude/teams/actual-team/config.json\"}' }],
                    tool_use_result: { team_name: 'actual-team', team_file_path: '/Users/x/.claude/teams/actual-team/config.json' },
                },
            }),
            createToolMessage({
                id: 'task1',
                name: 'Task',
                state: 'completed',
                input: { description: 'spawn' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha@actual-team', team_name: 'actual-team', name: 'alpha' } },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'alpha@actual-team' && t.recipient.teamId === 'actual-team')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'actual-team')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(false);
    });

    it('includes claude team members and broadcast when the legacy flavor is missing but the runtime descriptor identifies Claude', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 't1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe', description: 'x' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'task1',
                name: 'Task',
                state: 'completed',
                input: { description: 'spawn' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha@probe', team_name: 'probe', name: 'alpha' } },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: {
                metadata: {
                    flavor: null,
                    runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
                },
            } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'alpha@probe' && t.recipient.teamId === 'probe')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
    });

    it('includes claude team members derived from Agent teammate_spawned tool results', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 't1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe', description: 'x' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'agent1',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Alpha', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha@probe', team_name: 'probe', name: 'Alpha', color: 'blue' } },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        const member = targets.find((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'alpha@probe' && t.recipient.teamId === 'probe') as any;
        expect(Boolean(member)).toBe(true);
        expect(member.accentName).toBe('blue');
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
    });

    it('includes claude team members when Agent tool result arrives as a JSON string payload', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 't1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'repo-inspectors', description: 'x' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'agent1',
                name: 'Agent',
                state: 'completed',
                input: { name: 'readme-inspector' },
                result:
                    '{"content":[{"type":"text","text":"Spawned successfully.\\nagent_id: readme-inspector@snoopy-splashing-patterson\\nname: readme-inspector\\nteam_name: snoopy-splashing-patterson\\nThe agent is now running and will receive instructions via mailbox."}],"tool_use_result":{"status":"teammate_spawned","teammate_id":"readme-inspector@snoopy-splashing-patterson","agent_id":"readme-inspector@snoopy-splashing-patterson","name":"readme-inspector","color":"blue","team_name":"snoopy-splashing-patterson"}}',
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(
            targets.some(
                (t) =>
                    t.recipient.kind === 'agent_team_member' &&
                    t.recipient.memberId === 'readme-inspector@snoopy-splashing-patterson',
            ),
        ).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'repo-inspectors')).toBe(true);
    });

    it('includes claude team members derived from Task input when tool result is missing', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 't1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe', description: 'x' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'task1',
                name: 'Task',
                state: 'completed',
                input: { team_name: 'probe', name: 'beta', description: 'Implement teammate Beta' },
                result: undefined,
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'beta@probe' && t.recipient.teamId === 'probe')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
    });

    it('includes claude team members derived from Task tool result text containing agent_id and team_name inline', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 't1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe', description: 'x' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'task1',
                name: 'Task',
                state: 'completed',
                input: { description: 'spawn' },
                result: {
                    content: [
                        {
                            type: 'text',
                            text: 'Spawned successfully. agent_id: alpha@probe name: alpha team_name: probe The agent is now running.',
                        },
                    ],
                },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'alpha@probe' && t.recipient.teamId === 'probe')).toBe(true);
    });

    it('includes a claude team broadcast derived from TeamCreate (before any teammates spawn)', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 't1',
                name: 'TeamCreate',
                state: 'completed',
                input: { team_name: 'probe', description: 'x' },
                result: { ok: true },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
    });

    it.each([
        ['working', {}, true],
        ['stopped', { active: false, metadata: { flavor: 'claude', path: '/repo', host: 'machine', sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 1 } } }, false],
        ['out of reach', { active: false, activeAt: 1, presence: 1 }, false],
    ] as const)('offers a team broadcast only while its Session can still take it (%s)', (_name, state, offered) => {
        const targets = deriveSessionParticipantTargets({
            session: createSessionFixture({
                active: true,
                activeAt: Date.now(),
                presence: 'online',
                thinking: true,
                metadata: { flavor: 'claude', path: '/repo', host: 'machine' },
                ...state,
            }),
            messages: [createToolMessage({
                id: 't1',
                name: 'TeamCreate',
                state: 'completed',
                input: { team_name: 'probe' },
                result: { ok: true },
            })],
        });

        expect(targets.some((target) => target.recipient.kind === 'agent_team_broadcast')).toBe(offered);
    });

    it('keeps the existing claude team broadcast when a later AgentTeamCreate attempt fails', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'create-initial',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'spawn-alpha',
                name: 'Agent',
                state: 'completed',
                input: { name: 'alpha', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha@probe', team_name: 'probe', name: 'alpha' } },
            }),
            createToolMessage({
                id: 'create-failed',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe-next' },
                result: {
                    content: 'Already leading team "probe". A leader can only manage one team at a time.',
                    tool_use_result: 'Error: Already leading team "probe".',
                },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe-next')).toBe(false);
        expect(
            targets.some(
                (t) =>
                    t.recipient.kind === 'agent_team_member'
                    && t.recipient.teamId === 'probe'
                    && t.recipient.memberId === 'alpha@probe',
            ),
        ).toBe(true);
    });

    it('preserves broadcast and members when AgentTeamDelete fails for the same team', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'create1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'agent1',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Alpha', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha@probe', team_name: 'probe', name: 'Alpha' } },
            }),
            createToolMessage({
                id: 'delete-failed-1',
                name: 'AgentTeamDelete',
                state: 'completed',
                input: { team_name: 'probe' },
                result: {
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                success: false,
                                message:
                                    'Cannot cleanup team with 1 active member(s): alpha@probe. Use requestShutdown to gracefully terminate teammates first.',
                                team_name: 'probe',
                            }),
                        },
                    ],
                    tool_use_result: {
                        success: false,
                        message:
                            'Cannot cleanup team with 1 active member(s): alpha@probe. Use requestShutdown to gracefully terminate teammates first.',
                        team_name: 'probe',
                    },
                },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'alpha@probe')).toBe(true);
    });

    it('removes broadcast and members after AgentTeamDelete for the same team', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'create1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'agent1',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Alpha', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha@probe', team_name: 'probe', name: 'Alpha' } },
            }),
            createToolMessage({
                id: 'delete1',
                name: 'AgentTeamDelete',
                state: 'completed',
                input: { team_name: 'probe' },
                result: { ok: true },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(false);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.teamId === 'probe')).toBe(false);
    });

    it('removes only targeted teammate when AgentTeamDelete includes teammate identity', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'create1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'agent1',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Alpha', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'Alpha@probe', team_name: 'probe', name: 'Alpha' } },
            }),
            createToolMessage({
                id: 'agent2',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Beta', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'Beta@probe', team_name: 'probe', name: 'Beta' } },
            }),
            createToolMessage({
                id: 'delete-member',
                name: 'AgentTeamDelete',
                state: 'completed',
                input: { team_name: 'probe', name: 'Beta' },
                result: { ok: true },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'Alpha@probe')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'Beta@probe')).toBe(false);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
    });

    it('removes teammate when Agent sidechain reports shutdown_approved', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'create1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'agent1',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Alpha', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'Alpha@probe', team_name: 'probe', name: 'Alpha' } },
            }),
            createToolMessage({
                id: 'agent2',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Beta', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'Beta@probe', team_name: 'probe', name: 'Beta' } },
                toolExtras: {
                    messages: [
                        {
                            kind: 'agent-text',
                            text: '{"type":"shutdown_approved","from":"Beta","timestamp":"2026-03-01T07:27:19.960Z"}',
                        },
                    ],
                },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'Alpha@probe')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'Beta@probe')).toBe(false);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
    });

    it('removes teammate when Agent sidechain shutdown_approved is emitted as tool-call children', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'create1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'agent1',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Alpha', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'Alpha@probe', team_name: 'probe', name: 'Alpha' } },
            }),
            createToolMessage({
                id: 'agent2',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Beta', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'Beta@probe', team_name: 'probe', name: 'Beta' } },
                children: [
                    {
                        kind: 'agent-text',
                        id: 'child1',
                        localId: null,
                        createdAt: Date.now(),
                        text: '{"type":"shutdown_approved","from":"Beta","timestamp":"2026-03-01T10:24:03.984Z"}',
                    },
                ],
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'Alpha@probe')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'Beta@probe')).toBe(false);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
    });

    it('removes teammate when Agent sidechain shutdown_approved is emitted as double-encoded JSON in tool-call children', () => {
        const shutdownEvent = '{"type":"shutdown_approved","from":"Beta","timestamp":"2026-03-01T10:24:03.984Z"}';
        const messages: Message[] = [
            createToolMessage({
                id: 'create1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'agent1',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Alpha', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'Alpha@probe', team_name: 'probe', name: 'Alpha' } },
            }),
            createToolMessage({
                id: 'agent2',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Beta', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'Beta@probe', team_name: 'probe', name: 'Beta' } },
                children: [
                    {
                        kind: 'agent-text',
                        id: 'child1',
                        localId: null,
                        createdAt: Date.now(),
                        text: JSON.stringify(shutdownEvent),
                    },
                ],
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'Alpha@probe')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'Beta@probe')).toBe(false);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
    });

    it('removes teammate when shutdown_approved is nested under an Agent sidechain tool-call descendant', () => {
        const messages: Message[] = [
            createToolMessage({
                id: 'create1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'agent1',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Alpha', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'Alpha@probe', team_name: 'probe', name: 'Alpha' } },
            }),
            createToolMessage({
                id: 'agent2',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Beta', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'Beta@probe', team_name: 'probe', name: 'Beta' } },
                children: [
                    createToolMessage({
                        id: 'mailbox-child',
                        name: 'MCP: Receive instruction via mailbox',
                        state: 'completed',
                        children: [
                            createAgentTextMessage({
                                id: 'shutdown-child',
                                text: '{"type":"shutdown_approved","from":"Beta","timestamp":"2026-03-01T10:24:03.984Z"}',
                            }),
                        ],
                    }),
                ],
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'Alpha@probe')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'Beta@probe')).toBe(false);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'probe')).toBe(true);
    });

    it('does not resurrect a shutdown teammate from later AgentTeamSendMessage tool calls', () => {
        const shutdownEvent = '{"type":"shutdown_approved","from":"beta","timestamp":"2026-03-01T10:24:03.984Z"}';
        const messages: Message[] = [
            createToolMessage({
                id: 'create1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'probe' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'agent2',
                name: 'Agent',
                state: 'completed',
                input: { name: 'Beta', team_name: 'probe' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'beta@probe', team_name: 'probe', name: 'Beta' } },
                children: [
                    {
                        kind: 'agent-text',
                        id: 'child1',
                        localId: null,
                        createdAt: Date.now(),
                        text: JSON.stringify(shutdownEvent),
                    },
                ],
            }),
            createToolMessage({
                id: 'send1',
                name: 'AgentTeamSendMessage',
                state: 'completed',
                input: { type: 'send_message', recipient: 'beta', content: 'Ping after shutdown' },
                result: { ok: true },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'beta@probe')).toBe(false);
    });

    it.each([
        { state: 'running', result: undefined, remains: true },
        { state: 'error', result: { content: 'Permission denied' }, remains: true },
        { state: 'completed', result: undefined, remains: true },
        { state: 'completed', result: { content: 'updated' }, remains: false },
    ] as const)('reports teammate membership after a $state config edit with result $result', ({ state, result, remains }) => {
        const messages: Message[] = [
            createToolMessage({
                id: 'create1',
                name: 'AgentTeamCreate',
                state: 'completed',
                seq: 1,
                input: { team_name: 'qa-live' },
                result: { ok: true },
            }),
            createToolMessage({
                id: 'agent-alpha',
                name: 'Agent',
                state: 'completed',
                seq: 2,
                input: { name: 'alpha', team_name: 'qa-live' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha', team_name: 'qa-live', name: 'alpha' } },
            }),
            createToolMessage({
                id: 'agent-beta',
                name: 'Agent',
                state: 'completed',
                seq: 3,
                input: { name: 'beta', team_name: 'qa-live' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'beta', team_name: 'qa-live', name: 'beta' } },
            }),
            createToolMessage({
                id: 'edit-config',
                name: 'Edit',
                state,
                seq: 4,
                input: {
                    file_path: '/Users/leeroy/.claude/teams/qa-live/config.json',
                    old_string: '{\"agentId\":\"beta@qa-live\"}',
                    new_string: '{}',
                },
                result,
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages,
        });
        const memberIds = targets
            .filter((t) => t.recipient.kind === 'agent_team_member')
            .map((t) => (t.recipient as any).memberId);

        expect(memberIds.includes('alpha')).toBe(true);
        expect(memberIds.includes('beta')).toBe(remains);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_broadcast' && t.recipient.teamId === 'qa-live')).toBe(true);
    });

    it('keeps teammate removals when transcript tool messages arrive newest-first', () => {
        const newestFirstMessages: Message[] = [
            createToolMessage({
                id: 'edit-config',
                name: 'Edit',
                state: 'completed',
                seq: 4,
                input: {
                    file_path: '/Users/leeroy/.claude/teams/qa-live/config.json',
                    old_string: '{\"agentId\":\"beta@qa-live\"}',
                    new_string: '{}',
                },
                result: { content: 'updated' },
            }),
            createToolMessage({
                id: 'agent-beta',
                name: 'Agent',
                state: 'completed',
                seq: 3,
                input: { name: 'beta', team_name: 'qa-live' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'beta', team_name: 'qa-live', name: 'beta' } },
            }),
            createToolMessage({
                id: 'agent-alpha',
                name: 'Agent',
                state: 'completed',
                seq: 2,
                input: { name: 'alpha', team_name: 'qa-live' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha', team_name: 'qa-live', name: 'alpha' } },
            }),
            createToolMessage({
                id: 'create1',
                name: 'AgentTeamCreate',
                state: 'completed',
                seq: 1,
                input: { team_name: 'qa-live' },
                result: { ok: true },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages: newestFirstMessages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'alpha')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'beta')).toBe(false);
    });

    it('keeps teammate removals when transcript has no seq and arrives newest-first', () => {
        const newestFirstMessages: Message[] = [
            createToolMessage({
                id: 'edit-config',
                name: 'Edit',
                state: 'completed',
                input: {
                    file_path: '/Users/leeroy/.claude/teams/qa-live/config.json',
                    old_string: '{\"agentId\":\"beta@qa-live\"}',
                    new_string: '{}',
                },
                result: { content: 'updated' },
            }),
            createToolMessage({
                id: 'agent-beta',
                name: 'Agent',
                state: 'completed',
                input: { name: 'beta', team_name: 'qa-live' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'beta', team_name: 'qa-live', name: 'beta' } },
            }),
            createToolMessage({
                id: 'agent-alpha',
                name: 'Agent',
                state: 'completed',
                input: { name: 'alpha', team_name: 'qa-live' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha', team_name: 'qa-live', name: 'alpha' } },
            }),
            createToolMessage({
                id: 'create1',
                name: 'AgentTeamCreate',
                state: 'completed',
                input: { team_name: 'qa-live' },
                result: { ok: true },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages: newestFirstMessages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'alpha')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'beta')).toBe(false);
    });

    it('keeps teammate removals when transcript has mixed seq availability', () => {
        const newestFirstMessages: Message[] = [
            createToolMessage({
                id: 'edit-config',
                name: 'Edit',
                state: 'completed',
                input: {
                    file_path: '/Users/leeroy/.claude/teams/qa-live/config.json',
                    old_string: '{\"agentId\":\"beta@qa-live\"}',
                    new_string: '{}',
                },
                result: { content: 'updated' },
            }),
            createToolMessage({
                id: 'agent-beta',
                name: 'Agent',
                state: 'completed',
                input: { name: 'beta', team_name: 'qa-live' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'beta', team_name: 'qa-live', name: 'beta' } },
            }),
            createToolMessage({
                id: 'agent-alpha',
                name: 'Agent',
                state: 'completed',
                input: { name: 'alpha', team_name: 'qa-live' },
                result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha', team_name: 'qa-live', name: 'alpha' } },
            }),
            createToolMessage({
                id: 'create1',
                name: 'AgentTeamCreate',
                state: 'completed',
                seq: 1,
                input: { team_name: 'qa-live' },
                result: { ok: true },
            }),
        ];

        const targets = deriveSessionParticipantTargets({
            session: { metadata: { flavor: 'claude' } } as any,
            messages: newestFirstMessages,
        });

        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'alpha')).toBe(true);
        expect(targets.some((t) => t.recipient.kind === 'agent_team_member' && t.recipient.memberId === 'beta')).toBe(false);
    });
});

describe('deriveAutoRecipientFromFocusedToolTranscript', () => {
    it('returns execution_run recipient for focused SubAgentRun tool while running', () => {
        const toolMsg = createToolMessage({
            id: 'm1',
            name: 'SubAgentRun',
            state: 'running',
            input: { runId: 'run_1' },
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: toolMsg.tool,
            messages: [],
        });
        expect(auto?.kind).toBe('execution_run');
        expect((auto as any)?.runId).toBe('run_1');
    });

    it('does not reply to a finished Run from its still-open tool card', () => {
        const card = createToolMessage({
            id: 'open-card', name: 'SubAgentRun', state: 'running', input: { runId: 'run_finished' },
        });
        const session = createSessionFixture();
        expect(deriveAutoRecipientFromFocusedToolTranscript({
            session: { ...session, metadata: { ...session.metadata!, flavor: 'claude' } },
            tool: card.tool,
            messages: [card],
            activeExecutionRuns: [{ runId: 'run_finished', status: 'succeeded' }],
        })).toBeNull();
    });

    it('returns null for focused SubAgentRun tool when execution-run control is disabled for the current session runtime', () => {
        const toolMsg = createToolMessage({
            id: 'm1',
            name: 'SubAgentRun',
            state: 'running',
            input: { runId: 'run_1' },
            toolExtras: { id: 'toolu_run_1' },
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: toolMsg.tool,
            messages: [toolMsg],
            canControlExecutionRuns: false,
        });
        expect(auto).toBeNull();
    });

    it('returns null for focused SubAgentRun tool with abort-like errors when there is no prior running signal', () => {
        const toolMsg = createToolMessage({
            id: 'm1',
            name: 'SubAgentRun',
            state: 'error',
            input: { runId: 'run_1' },
            result: { error: 'Request interrupted' },
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: toolMsg.tool,
            messages: [],
        });
        expect(auto).toBeNull();
    });

    it('returns execution_run recipient for focused interrupted SubAgentRun when external running state reports run as running', () => {
        const toolMsg = createToolMessage({
            id: 'm1',
            name: 'SubAgentRun',
            state: 'error',
            input: { runId: 'run_1' },
            result: { error: 'Request interrupted' },
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: toolMsg.tool,
            messages: [],
            activeExecutionRuns: [{ runId: 'run_1', status: 'running' }],
        });
        expect(auto?.kind).toBe('execution_run');
        expect((auto as any)?.runId).toBe('run_1');
    });

    it('returns execution_run recipient for focused interrupted SubAgentRun when prior running signal exists', () => {
        const running = createToolMessage({
            id: 'm1',
            name: 'SubAgentRun',
            state: 'running',
            input: { runId: 'run_1' },
        });
        const interrupted = createToolMessage({
            id: 'm2',
            name: 'SubAgentRun',
            state: 'error',
            input: { runId: 'run_1' },
            result: { error: 'Request interrupted' },
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: interrupted.tool,
            messages: [running, interrupted],
        });
        expect(auto?.kind).toBe('execution_run');
        expect((auto as any)?.runId).toBe('run_1');
    });

    it('returns execution_run recipient for focused SubAgentRun when focused sidechain messages show running', () => {
        const focused = createToolMessage({
            id: 'm-focused',
            name: 'SubAgentRun',
            state: 'completed',
            input: { runId: 'run_sidechain_1' },
            result: { error: 'Request interrupted' },
        });
        const focusedRunningChild = createToolMessage({
            id: 'm-child',
            name: 'Task',
            state: 'running',
            input: {},
            result: { status: 'running' },
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: focused.tool,
            messages: [focused],
            focusedMessages: [focusedRunningChild],
        });
        expect(auto?.kind).toBe('execution_run');
        expect((auto as any)?.runId).toBe('run_sidechain_1');
    });

    it('returns null for focused SubAgentRun when run was explicitly stopped via tool call', () => {
        const toolMsg = createToolMessage({
            id: 'm1',
            name: 'SubAgentRun',
            state: 'running',
            input: { runId: 'run_1' },
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: toolMsg.tool,
            messages: [
                toolMsg,
                createToolMessage({
                    id: 'stop-1',
                    name: 'MCP: Happier Execution Run Stop',
                    state: 'completed',
                    input: { runId: 'run_1' },
                    result: {
                        content: [
                            {
                                type: 'text',
                                text: '{"ok":true}',
                            },
                        ],
                    },
                }),
            ],
        });
        expect(auto).toBeNull();
    });

    it('returns agent_team_member recipient for focused Task tool with teammate_spawned result (claude)', () => {
        const toolMsg = createToolMessage({
            id: 'm1',
            name: 'Task',
            state: 'completed',
            result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha@probe', team_name: 'probe', name: 'alpha' } },
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: toolMsg.tool,
            messages: [],
        });
        expect(auto?.kind).toBe('agent_team_member');
        expect((auto as any)?.teamId).toBe('probe');
        expect((auto as any)?.memberId).toBe('alpha@probe');
    });

    it('returns null for focused Task tool when focused transcript contains shutdown_approved notification (claude)', () => {
        const toolMsg = createToolMessage({
            id: 'm1',
            name: 'Task',
            state: 'completed',
            result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'beta@probe', team_name: 'probe', name: 'beta' } },
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: toolMsg.tool,
            messages: [],
            focusedMessages: [
                createAgentTextMessage({
                    id: 'shutdown',
                    text: '"{\\"type\\":\\"shutdown_approved\\",\\"from\\":\\"beta\\"}"',
                }),
            ],
        });
        expect(auto).toBeNull();
    });

    it('returns null for focused Agent tool when shutdown_approved is nested under a focused child tool-call (claude)', () => {
        const toolMsg = createToolMessage({
            id: 'm1',
            name: 'Agent',
            state: 'completed',
            result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'beta@probe', team_name: 'probe', name: 'beta' } },
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: toolMsg.tool,
            messages: [],
            focusedMessages: [
                createToolMessage({
                    id: 'mailbox-focused',
                    name: 'MCP: Receive instruction via mailbox',
                    state: 'completed',
                    children: [
                        createAgentTextMessage({
                            id: 'shutdown',
                            text: '{"type":"shutdown_approved","from":"beta","timestamp":"2026-03-01T10:24:03.984Z"}',
                        }),
                    ],
                }),
            ],
        });
        expect(auto).toBeNull();
    });

    it('returns agent_team_member recipient for focused Agent tool with teammate_spawned result (claude)', () => {
        const toolMsg = createToolMessage({
            id: 'm1',
            name: 'Agent',
            state: 'completed',
            result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha@probe', team_name: 'probe', name: 'Alpha' } },
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: toolMsg.tool,
            messages: [],
        });
        expect(auto?.kind).toBe('agent_team_member');
        expect((auto as any)?.teamId).toBe('probe');
        expect((auto as any)?.memberId).toBe('alpha@probe');
    });

    it('returns agent_team_member recipient for focused Agent tool when teammate identity is only in tool input (claude)', () => {
        const toolMsg = createToolMessage({
            id: 'm1',
            name: 'Agent',
            state: 'running',
            input: { team_name: 'probe', name: 'Alpha' },
            result: null,
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: toolMsg.tool,
            messages: [],
        });
        expect(auto?.kind).toBe('agent_team_member');
        expect((auto as any)?.teamId).toBe('probe');
        expect((auto as any)?.memberId).toBe('Alpha@probe');
        expect((auto as any)?.memberLabel).toBe('Alpha');
    });

    it('returns agent_team_member recipient for focused Agent tool when tool input uses `team` instead of `team_name` (claude)', () => {
        const toolMsg = createToolMessage({
            id: 'm1',
            name: 'Agent',
            state: 'running',
            input: { team: 'probe', name: 'Alpha' },
            result: null,
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: toolMsg.tool,
            messages: [],
        });
        expect(auto?.kind).toBe('agent_team_member');
        expect((auto as any)?.teamId).toBe('probe');
        expect((auto as any)?.memberId).toBe('Alpha@probe');
        expect((auto as any)?.memberLabel).toBe('Alpha');
    });

    it('returns agent_team_member recipient for focused Agent tool by inferring teamId from transcript when tool input omits it (claude)', () => {
        const toolMsg = createToolMessage({
            id: 'm1',
            name: 'Agent',
            state: 'running',
            input: { name: 'Alpha' },
            result: null,
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: { metadata: { flavor: 'claude' } } as any,
            tool: toolMsg.tool,
            messages: [
                createToolMessage({
                    id: 'm_team',
                    name: 'AgentTeamCreate',
                    state: 'completed',
                    input: { team_name: 'probe' },
                }),
            ],
        });
        expect(auto?.kind).toBe('agent_team_member');
        expect((auto as any)?.teamId).toBe('probe');
        expect((auto as any)?.memberId).toBe('Alpha@probe');
        expect((auto as any)?.memberLabel).toBe('Alpha');
    });

    it('returns agent_team_member for a focused Task when the legacy flavor is missing but the runtime descriptor identifies Claude', () => {
        const toolMsg = createToolMessage({
            id: 'm1',
            name: 'Task',
            state: 'completed',
            result: { tool_use_result: { status: 'teammate_spawned', agent_id: 'alpha@probe', team_name: 'probe', name: 'alpha' } },
        });
        const auto = deriveAutoRecipientFromFocusedToolTranscript({
            session: {
                metadata: {
                    flavor: null,
                    runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
                },
            } as any,
            tool: toolMsg.tool,
            messages: [],
        });
        expect(auto?.kind).toBe('agent_team_member');
        expect((auto as any)?.teamId).toBe('probe');
        expect((auto as any)?.memberId).toBe('alpha@probe');
    });
});
