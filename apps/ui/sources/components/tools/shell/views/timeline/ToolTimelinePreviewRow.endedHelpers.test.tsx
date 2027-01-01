import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentSessionRuntimeEventV1Schema } from '@happier-dev/protocol';
import { buildSessionStopHoldV1, clearSessionExplicitStopV1FromMetadata, recordSessionStopHoldV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { createRuntimeTranscriptProjector } from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent';
import { buildAcpTranscriptAgentEnvelope, resolveCommittedAcpTranscriptTimestamps } from '@happier-dev/agent-session-host/transcriptPort';
import { normalizeRawMessages, type RawMessageNormalizationInput } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { deriveAgentActivityEntries, toLocalAgentActivityEntry } from '@happier-dev/session-core/transcript';

import { mergeSessionMetadataForStartup } from '../../../../../../../cli/src/agent/runtime/mergeSessionMetadataForStartup';
import { applyPreviousOwnWorkEnd, applySessionLifecycle } from '../../../../../../../cli/src/agent/runtime/identity/metadata/sessionLifecycle';

import { t } from '@/text';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { deriveSessionSubagents } from '@/sync/domains/session/subagents/deriveSessionSubagents';
import { readSessionOwnWorkEnd } from '@/sync/domains/session/control/sessionStopHold';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';
import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { resolveToolCallsGroupSummary } from '@/components/sessions/transcript/toolCalls/resolveToolCallsGroupPresentation';
import { resolveToolCallMessageForSession } from '@/components/sessions/transcript/toolCalls/units/toolCallsGroupChrome';
import { resolveToolCallsGroupRunLine } from '@/components/sessions/transcript/toolCalls/toolCallsGroupRunLine';
import { installToolShellCommonModuleMocks } from '../ToolView.testHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installToolShellCommonModuleMocks();

vi.mock('@/components/tools/catalog', () => ({
    knownTools: {},
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
}));

vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());

const { ToolTimelinePreviewRow } = await import('./ToolTimelinePreviewRow');

describe('ToolTimelinePreviewRow (ended helpers)', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('keeps ended helpers stopped across resume, computer loss and reconnect', async () => {
        const sessionId = 'helper-session';
        const now = Date.now();
        const stopAt = now - 20_000;
        const metadata = { path: '/repo', host: 'host', flavor: 'claude' };
        const rows = new Map<string, RawMessageNormalizationInput>();
        let sequence = 0;
        const project = createRuntimeTranscriptProjector();
        const runtime: Parameters<typeof project>[0]['session'] = {
            sessionId,
            async enqueueAgentMessageCommitted(provider, body, opts) {
                rows.set(opts.localId, {
                    id: opts.localId, localId: opts.localId,
                    createdAt: resolveCommittedAcpTranscriptTimestamps(opts).createdAt,
                    raw: buildAcpTranscriptAgentEnvelope({ provider, body, meta: opts.meta ?? {} }),
                });
                return { persisted: true, delivered: true };
            },
        };
        const publish = (turnId: string, emittedAtMs: number, event: object) => project({
            session: runtime, provider: 'claude',
            event: AgentSessionRuntimeEventV1Schema.parse({
                sessionId, turnId, sequence: ++sequence, emittedAtMs, ...event,
            }),
        });
        const launch = async (turnId: string, at: number, id: string, description: string) => {
            await publish(turnId, at, {
                kind: 'tool-call', toolCallId: id, toolName: 'Agent',
                input: { description, prompt: description, subagent_type: 'general-purpose', run_in_background: true },
            });
            await publish(turnId, at + 1, {
                kind: 'tool-result', toolCallId: id,
                output: { isAsync: true, status: 'async_launched', agentId: id, description },
            });
        };
        const start = (turnId: string, at: number, id: string, description: string) => publish(turnId, at, {
            kind: 'tool-call', toolCallId: id, toolName: 'Agent',
            input: { description, prompt: description, subagent_type: 'general-purpose' },
        });
        await start('earlier-turn', stopAt - 3000, 'old-helper', 'Check the bread list');
        await launch('cancelled-turn', stopAt - 2000, 'waiting-helper', 'Check the flour list');
        await publish('cancelled-turn', stopAt - 1000, { kind: 'turn-cancelled', cause: 'user' });
        await launch('finished-turn', stopAt - 900, 'finished-helper', 'Check the oven');
        await publish('finished-turn', stopAt - 800, {
            kind: 'tool-result', toolCallId: 'finished-helper', output: { status: 'completed', result: 'Ready' },
        });
        await launch('failed-turn', stopAt - 700, 'failed-helper', 'Check the orders');
        await publish('failed-turn', stopAt - 600, {
            kind: 'tool-result', toolCallId: 'failed-helper', isError: true, output: { status: 'failed', error: 'Unavailable' },
        });

        await publish('team-turn', stopAt - 500, {
            kind: 'tool-call', toolCallId: 'team-create', toolName: 'TeamCreate',
            input: { team_name: 'bakers', description: 'The bakery team' },
        });
        await publish('team-turn', stopAt - 400, {
            kind: 'tool-result', toolCallId: 'team-create',
            output: { team_name: 'bakers', lead_agent_id: 'team-lead@bakers' },
        });
        await publish('team-turn', stopAt - 300, {
            kind: 'tool-call', toolCallId: 'team-member', toolName: 'Agent',
            input: { team_name: 'bakers', name: 'Lea', description: 'Check the deliveries', subagent_type: 'general-purpose' },
        });
        await publish('team-turn', stopAt - 200, {
            kind: 'tool-result', toolCallId: 'team-member',
            output: { tool_use_result: { status: 'teammate_spawned', agent_id: 'Lea@bakers', teammate_id: 'Lea@bakers',
                team_name: 'bakers', name: 'Lea', color: 'blue' } },
        });

        const session = createSessionFixture({ id: sessionId, active: true, activeAt: stopAt - 1000, metadata });
        const stop = buildSessionStopHoldV1({
            rawSession: session, stopIntent: 'explicit_stop', requestId: 'stop', requestedAtMs: stopAt,
        });
        if (stop.kind !== 'hold') throw new Error('Expected the person’s Stop to hold the Session');
        const stopped = { ...session, active: false, metadata: applySessionLifecycle(
            recordSessionStopHoldV1(metadata, stop.stop), 'stopped', stopAt,
        ) };
        const startup = mergeSessionMetadataForStartup({
            current: stopped.metadata, next: metadata, nowMs: stopAt + 5000, replacesOwnWork: true,
        });
        const resumed = { ...session, activeAt: now, metadata: clearSessionExplicitStopV1FromMetadata(startup, stop.stop.requestId) };
        const beforeResume = reducer(createReducer(), normalizeRawMessages([...rows.values()])).messages;
        await start('new-turn', now - 1000, 'new-helper', 'Check the next batch');
        const afterResume = reducer(createReducer(), normalizeRawMessages([...rows.values()])).messages;
        const calls = (messages: typeof afterResume) => messages.filter(message => message.kind === 'tool-call');
        const chat = async (value: typeof session, messages: typeof afterResume, reachable: boolean) => {
            const interaction = deriveTranscriptInteractionFromSession(value, reachable ? 'reachable' : 'unreachable');
            const toolMessages = calls(messages)
                .filter(message => ['old-helper', 'waiting-helper', 'team-member', 'new-helper'].includes(message.tool.id ?? ''))
                .map(message => resolveToolCallMessageForSession(message, interaction));
            const screen = await renderScreen(
                <AppSessionTranscriptSourceProvider sessionId={sessionId} interaction={interaction}>
                    {toolMessages.map(message => <ToolTimelinePreviewRow key={message.id} toolMessage={message} metadata={null} />)}
                </AppSessionTranscriptSourceProvider>,
            );
            return {
                stopped: screen.findAllByTestId('tool-timeline-preview-row-stopped').flatMap(node =>
                    typeof node.props.accessibilityLabel === 'string' ? [node.props.accessibilityLabel] : []),
                group: resolveToolCallsGroupSummary({ toolMessages, ...interaction }).status,
                running: toolMessages.filter(message => message.tool.state === 'running').map(message => message.tool.id),
                runningLine: resolveToolCallsGroupRunLine({
                    toolMessages, metadata: null, density: 'full', expanded: false, previewCount: 0, showToolCalls: true,
                }).running?.id ?? null,
            };
        };
        const work = (value: typeof session, messages: typeof afterResume) => {
            const ownWorkEnd = readSessionOwnWorkEnd(value, now);
            const local = deriveSessionSubagents({ session: value, messages, ownWorkEnd })
                .map(subagent => toLocalAgentActivityEntry({ subagent, attentionKinds: [] }));
            return Object.fromEntries(deriveAgentActivityEntries({ headline: null, local, ownWorkEnd }).entries
                .map(entry => [entry.title, entry.status]));
        };

        expect.soft((await chat(session, beforeResume, true)).stopped).toContain(t('toolView.outcome.nativeHelperStopUnconfirmed'));
        const ended = { 'Check the bread list': 'cancelled', 'Check the flour list': 'cancelled',
            'Check the oven': 'succeeded', 'Check the orders': 'failed', Lea: 'cancelled' };
        expect.soft(work(stopped, beforeResume)).toEqual(ended);
        const stoppedChat = await chat(stopped, beforeResume, true);
        expect.soft(stoppedChat.stopped).toEqual([t('machineGuard.session.stopped'), t('machineGuard.session.stopped'), t('machineGuard.session.stopped')]);

        const resumedChat = await chat(resumed, afterResume, true);
        expect.soft(resumedChat.stopped).toEqual([t('machineGuard.session.stopped'), t('machineGuard.session.stopped'), t('machineGuard.session.stopped')]);
        expect.soft(resumedChat.group).toBe('running');
        expect.soft(resumedChat.running).toEqual(['new-helper']);
        expect.soft(resumedChat.runningLine).toBe(calls(afterResume).find(message => message.tool.id === 'new-helper')?.id);
        expect.soft(await chat(resumed, beforeResume, true)).toMatchObject({ group: 'stopped', running: [], runningLine: null });
        expect.soft(work(resumed, afterResume)).toEqual({ ...ended, 'Check the next batch': 'running' });

        // Only the Agent's process was lost: the Session stayed online, without a Stop or a Resume.
        const agentLost = { ...session, activeAt: now, metadata: applyPreviousOwnWorkEnd(metadata, stopAt) };
        expect.soft(await chat(agentLost, beforeResume, true)).toEqual({ ...stoppedChat, group: 'stopped', running: [], runningLine: null });
        expect.soft(await chat(agentLost, afterResume, true)).toEqual(resumedChat);
        expect.soft(work(agentLost, afterResume)).toEqual({ ...ended, 'Check the next batch': 'running' });

        const away = { ...resumed, active: false, activeAt: 1, presence: 1 };
        expect.soft(await chat(away, afterResume, false)).toMatchObject({
            group: 'machine_offline',
            stopped: [t('machineGuard.session.stopped'), t('machineGuard.session.stopped'), t('machineGuard.session.stopped')],
        });
        expect.soft(work(away, afterResume)).toEqual({ ...ended, 'Check the next batch': 'unknown' });
        expect.soft(await chat(resumed, afterResume, true)).toEqual(resumedChat);
        expect.soft(work(resumed, afterResume)).toEqual({ ...ended, 'Check the next batch': 'running' });
    });
});
