import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';

import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { makeToolCall, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource, wrapWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import type { Message } from "@happier-dev/session-core/messages";
import type { NormalizedMessage } from "@happier-dev/session-core/raw";
import { createReducer, reducer } from "@happier-dev/session-core/reducer";
import {
    installTranscriptCommonModuleMocks,
    resetTranscriptCommonModuleMockState,
} from './transcriptTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const settings = {
    transcriptGroupingMode: 'linear',
    transcriptGroupToolCalls: true,
    transcriptTurnToolCallsGroupStrategy: 'consecutive_tools',
    toolViewTimelineChromeMode: 'activity_feed',
    sessionThinkingDisplayMode: 'inline',
    sessionThinkingInlinePresentation: 'summary',
    transcriptThinkingPulseStaleMs: 30_000,
} as Record<string, unknown>;

const turnViewSpy = vi.fn();
const turnViewWithCommonSpy = vi.fn();
const toolCallsGroupRowSpy = vi.fn();
const toolCallsGroupRowWithCommonSpy = vi.fn();
const toolGroupUnitHeaderSpy = vi.fn();
const toolGroupUnitToolSpy = vi.fn();
const messageViewSpy = vi.fn();
const messageViewWithCommonSpy = vi.fn();
const messageSourceSpy = vi.fn();

vi.mock('@/sync/sync', () => ({
    sync: {
        getSyncTuning: () => ({
            transcriptEstimatedItemSizePx: 120,
            transcriptMaxTurnEntriesPerListItem: 8,
        }),
    },
}));

installTranscriptCommonModuleMocks({
    storage: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');
        return createStorageModuleStub({
            useSetting: (key: string) => settings[key] ?? Reflect.get(settingsDefaults, key),
            useSessionForkSupportSource: () => null,
            useSessionMessagesById: () => ({}),
            useSessionMessagesReducerState: () => null,
            useSessionWorkspacePath: () => null,
        });
    },
});

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => false,
}));

vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const original = await importOriginal<typeof import('@legendapp/list/react-native')>();
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return createCapturingLegendListMock({ original }).module;
});

vi.mock('@/components/sessions/transcript/MessageView', async () => {
    const { useSessionTranscriptSource } = await import('./source/SessionTranscriptSourceContext');
    return {
    MessageView: (props: any) => {
        messageViewSpy(props);
        return React.createElement('MessageView', props);
    },
    MessageViewWithSessionCommon: (props: any) => {
        const source = useSessionTranscriptSource();
        messageSourceSpy({ messages: source.useMessagesById(), actions: source.actions, navigate: source.navigate, loadSidechain: source.loadSidechain, loadOlder: source.history.loadOlder });
        messageViewWithCommonSpy(props);
        return React.createElement('MessageViewWithSessionCommon', props);
    },
    };
});

vi.mock('@/components/sessions/transcript/turns/TurnView', () => ({
    TurnView: (props: any) => {
        turnViewSpy(props);
        return React.createElement('TurnView', props);
    },
    TurnViewWithSessionCommon: (props: any) => {
        turnViewWithCommonSpy(props);
        return React.createElement('TurnViewWithSessionCommon', props);
    },
}));

vi.mock('@/components/sessions/transcript/toolCalls/ToolCallsGroupRow', () => ({
    ToolCallsGroupRow: (props: any) => {
        toolCallsGroupRowSpy(props);
        return React.createElement('ToolCallsGroupRow', props);
    },
    ToolCallsGroupRowWithSessionCommon: (props: any) => {
        toolCallsGroupRowWithCommonSpy(props);
        return React.createElement('ToolCallsGroupRowWithSessionCommon', props);
    },
}));

// N2c: turn-mode tool groups render as per-unit rows.
vi.mock('@/components/sessions/transcript/toolCalls/units/ToolCallsGroupUnitHeaderRow', () => ({
    ToolCallsGroupUnitHeaderRow: (props: any) => {
        toolGroupUnitHeaderSpy(props);
        return React.createElement('ToolCallsGroupUnitHeaderRow', props);
    },
    ToolCallsGroupUnitHeaderRowWithSessionCommon: (props: any) => {
        toolGroupUnitHeaderSpy(props);
        return React.createElement('ToolCallsGroupUnitHeaderRowWithSessionCommon', props);
    },
}));

vi.mock('@/components/sessions/transcript/toolCalls/units/ToolCallsGroupUnitToolRow', () => ({
    ToolCallsGroupUnitToolRow: (props: any) => {
        toolGroupUnitToolSpy(props);
        return React.createElement('ToolCallsGroupUnitToolRow', props);
    },
    ToolCallsGroupUnitToolRowWithSessionCommon: (props: any) => {
        toolGroupUnitToolSpy(props);
        return React.createElement('ToolCallsGroupUnitToolRowWithSessionCommon', props);
    },
}));


function createChainTestRoot(Content: typeof import('./ChainTranscriptList')['ChainTranscriptList']) {
    return function ChainTestRoot(props: React.ComponentProps<typeof Content>) {
        const [source] = React.useState(() => createTestSessionTranscriptSource({
            sessionId: props.sessionId, serverId: props.serverId, messages: props.messages,
            metadata: props.metadata, interaction: props.interaction,
            loadSidechain: async () => 'not_ready',
            history: { loadOlder: props.loadOlder ?? (async () => ({ loaded: 0, hasMore: false, status: 'not_ready' })) },
        }));
        return wrapWithSessionTranscriptSource(React.createElement(Content, props), source);
    };
}

// Collect the real Chain graph before any timed test or renderer/act lifetime.
const { ChainTranscriptList } = await import('./ChainTranscriptList');
const ChainTestRoot = createChainTestRoot(ChainTranscriptList);
const { AppSessionTranscriptSourceProvider } = await import('./source/appSessionTranscriptSource');

describe('ChainTranscriptList presentation parity', () => {
    beforeEach(() => {
        resetTranscriptCommonModuleMockState();
        settings.transcriptGroupingMode = 'linear';
        settings.transcriptGroupToolCalls = true;
        settings.transcriptTurnToolCallsGroupStrategy = 'consecutive_tools';
        settings.toolViewTimelineChromeMode = 'activity_feed';
        settings.sessionThinkingDisplayMode = 'inline';
        settings.sessionThinkingInlinePresentation = 'summary';
        settings.transcriptThinkingPulseStaleMs = 30_000;
        delete settings.transcriptMessageTimestampDisplayMode;
        delete settings.transcriptToolCalls;
        turnViewSpy.mockReset();
        turnViewWithCommonSpy.mockReset();
        toolCallsGroupRowSpy.mockReset();
        toolCallsGroupRowWithCommonSpy.mockReset();
        toolGroupUnitHeaderSpy.mockReset();
        toolGroupUnitToolSpy.mockReset();
        messageViewSpy.mockReset();
        messageViewWithCommonSpy.mockReset();
        messageSourceSpy.mockReset();
    });

    it('keeps a waiting approval visible with Hidden tool calls in a side conversation', async () => {
        settings.transcriptToolCalls = 'hidden';
        const sessionId = 'approval-session';
        const serverId = 'server-a';
        const approval = ApprovalRequestV1Schema.parse({
            v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId }, requestedSurface: 'agent',
            actionId: 'session.list', actionArgs: {}, summary: 'List Sessions',
            origin: { kind: 'transcript_tool_call', sessionId, toolCallId: 'waiting-call', toolName: 'action_execute' },
        });
        const artifactId = '11111111-1111-4111-8111-111111111912';
        const previous = storage.getState();
        storage.setState({ isDataReady: true });
        storage.getState().applyArtifacts([{
            id: artifactId, title: approval.summary, isDecrypted: true,
            header: buildApprovalRequestArtifactHeaderV1(approval, { legacyServerId: serverId }),
            body: JSON.stringify(approval), headerVersion: 1, bodyVersion: 1,
            seq: 1, createdAt: 1, updatedAt: 1,
        }]);
        try {
            const interaction = { canSendMessages: true, canApprovePermissions: true };
            const messages: Message[] = [
                { kind: 'user-text', id: 'question', localId: null, createdAt: 1, text: 'List my Sessions' },
                { kind: 'tool-call', id: 'waiting', localId: null, createdAt: 2, children: [],
                    tool: makeToolCall({ id: 'waiting-call', name: 'action_execute', input: { actionId: 'session.list', input: {} }, createdAt: 2 }) },
                { kind: 'tool-call', id: 'ordinary', localId: null, createdAt: 3, children: [],
                    tool: makeToolCall({ id: 'ordinary-call', name: 'Read', input: { file: 'a.ts' }, createdAt: 3 }) },
            ];
            const screen = await renderScreen(
                <AppSessionTranscriptSourceProvider sessionId={sessionId} serverId={serverId} interaction={interaction}>
                    <ChainTranscriptList sessionId={sessionId} serverId={serverId} datasetKey="side-question"
                        metadata={null} interaction={interaction} messages={messages} />
                </AppSessionTranscriptSourceProvider>,
            );
            try {
                expect(messageViewWithCommonSpy).toHaveBeenCalledWith(expect.objectContaining({
                    message: expect.objectContaining({ id: 'waiting' }),
                    approvalRequests: expect.arrayContaining([expect.objectContaining({ artifact: expect.objectContaining({ id: artifactId }) })]),
                }));
                expect(messageViewWithCommonSpy).not.toHaveBeenCalledWith(expect.objectContaining({
                    message: expect.objectContaining({ id: 'ordinary' }),
                }));
            } finally { await screen.unmount(); }
        } finally { storage.setState(previous); }
    });

    it('renews the thinking pulse on a delta to the same sidechain row and then lets it expire', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(3_000);
        settings.transcriptThinkingPulseStaleMs = 1_000;
        const transcript = (updatedAtMs: number, content: string) => {
            const message: Message = {
                kind: 'agent-text', id: 'thinking-row', localId: null,
                createdAt: 1_000, text: content, isThinking: true,
                meta: { happierStreamSegmentV1: {
                    v: 1, segmentKind: 'thinking', segmentLocalId: 'sidechain-thinking',
                    segmentState: 'streaming', updatedAtMs,
                } },
            };
            return <ChainTestRoot sessionId="s1" datasetKey="side-question" messages={[message]}
                metadata={null} interaction={{ canSendMessages: false, canApprovePermissions: false }} />;
        };
        const expectPulse = (activeThinkingMessageId: string | null) => {
            expect(messageViewWithCommonSpy.mock.lastCall?.[0]).toMatchObject({
                message: { id: 'thinking-row' }, activeThinkingMessageId,
            });
        };
        try {
            const screen = await renderScreen(transcript(1_000, 'First thought'));
            try {
                expectPulse(null);
                await screen.update(transcript(3_000, 'First thought continues'));
                expectPulse('thinking-row');
                await React.act(async () => { await vi.advanceTimersByTimeAsync(1_001); });
                expectPulse(null);
            } finally {
                await screen.unmount();
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('renews the Run thinking pulse when another ACP thinking chunk is merged into its existing row', async () => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        vi.setSystemTime(1_000);
        settings.transcriptThinkingPulseStaleMs = 1_000;

        const runId = 'subagent_run_thinking';
        const state = createReducer();
        reducer(state, [{
            id: 'run-tool', localId: null, seq: 1, createdAt: 900, role: 'agent', isSidechain: false,
            content: [{ type: 'tool-call', id: runId, name: 'SubAgentRun', input: { intent: 'plan' }, description: null, uuid: 'run', parentUUID: null }],
        }]);
        const childrenAfterChunk = (seq: number, thinking: string): Message[] => {
            const chunk: NormalizedMessage = {
                id: `thought-${seq}`, localId: null, seq, createdAt: Date.now(), role: 'agent', isSidechain: true, sidechainId: runId,
                content: [{ type: 'thinking', thinking, uuid: `thought-${seq}`, parentUUID: null }],
            };
            const runTool = reducer(state, [chunk]).messages.find(message => message.kind === 'tool-call');
            if (runTool?.kind !== 'tool-call') throw new Error('Expected the Run transcript');
            return runTool.children;
        };
        const transcript = (messages: Message[]) => <ChainTestRoot sessionId="s1" datasetKey={runId}
            messages={messages} metadata={null} interaction={{ canSendMessages: false, canApprovePermissions: false }} />;

        try {
            const first = childrenAfterChunk(2, 'First thought');
            expect(first).toHaveLength(1);
            const firstId = first[0]!.id;
            const expectPulse = (activeThinkingMessageId: string | null) =>
                expect(messageViewWithCommonSpy.mock.lastCall?.[0]).toMatchObject({
                    message: { id: firstId, createdAt: 1_000 }, activeThinkingMessageId,
                });

            const screen = await renderScreen(transcript(first));
            try {
                expectPulse(firstId);
                await React.act(async () => { await vi.advanceTimersByTimeAsync(1_001); });
                expectPulse(null);
                const second = childrenAfterChunk(3, ' continues');
                expect(second).toEqual([expect.objectContaining({ id: firstId, text: 'First thought continues' })]);
                await screen.update(transcript(second));
                expectPulse(firstId);
                await React.act(async () => { await vi.advanceTimersByTimeAsync(1_001); });
                expectPulse(null);
            } finally {
                await screen.unmount();
            }
        } finally {
            vi.useRealTimers();
        }
    });

    it('renders the Run chain transcript with tool calls shown', async () => {
        settings.transcriptToolCalls = 'shown';
        settings.transcriptGroupToolCalls = false;
        const toolMessage: Message = {
            kind: 'tool-call',
            id: 'run-tool',
            localId: null,
            createdAt: 1,
            tool: makeToolCall({ id: 'read-file', name: 'Read', input: { file: 'a.ts' }, createdAt: 1 }),
            children: [],
        };

        await renderScreen(<ChainTestRoot
            sessionId="s1"
            datasetKey="run-chain"
            messages={[toolMessage]}
            metadata={null}
            interaction={{ canSendMessages: false, canApprovePermissions: false }}
        />);

        expect(messageViewWithCommonSpy).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.objectContaining({ id: 'run-tool' }),
            toolChromeCommon: expect.objectContaining({ showToolCalls: true }),
        }));
    });

    it('keeps sidechain snapshots isolated and never elevates a read-only parent capability', async () => {
        settings.transcriptGroupToolCalls = false;
        const message: Message = { kind: 'agent-text', id: 'snapshot-child', localId: null, createdAt: 1, text: 'Shared child', isThinking: false };
        const source = createTestSessionTranscriptSource({ sessionId: 's1', messages: [] });
        const loadOlder = vi.fn(async () => ({ loaded: 0, hasMore: false, status: 'not_ready' as const }));
        await renderWithSessionTranscriptSource(React.createElement(ChainTranscriptList, {
            sessionId: 's1', datasetKey: 'shared-child', messages: [message], metadata: null,
            interaction: { canSendMessages: true, canApprovePermissions: true }, loadOlder,
        }), source);
        expect(messageSourceSpy).toHaveBeenCalledWith({ messages: { 'snapshot-child': message }, actions: null, navigate: null, loadSidechain: null, loadOlder: null });
        expect(loadOlder).not.toHaveBeenCalled();
    });

    it('renders linear messages through parent-provided transcript session common', async () => {
        settings.transcriptGroupToolCalls = false;
        settings.toolViewTimelineChromeMode = 'cards';
        settings.transcriptMessageTimestampDisplayMode = 'always';

        const agentMessage: Message = {
            kind: 'agent-text',
            id: 'agent-1',
            localId: null,
            createdAt: 1,
            text: 'Done',
            isThinking: false,
        };

        await renderScreen(React.createElement(ChainTestRoot, {
            sessionId: 's1',
            datasetKey: JSON.stringify(['s1', 'test-sidechain']),
            messages: [agentMessage],
            metadata: null,
            interaction: { canSendMessages: true, canApprovePermissions: true },
        }));

        expect(messageViewSpy).not.toHaveBeenCalled();
        expect(messageViewWithCommonSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                sessionId: 's1',
                message: expect.objectContaining({ id: 'agent-1' }),
                messageDisplayCommon: expect.objectContaining({
                    transcriptMessageTimestampDisplayMode: 'always',
                }),
                toolChromeCommon: expect.objectContaining({
                    toolViewTimelineChromeMode: 'cards',
                }),
            }),
        );
    });

    it('groups consecutive tool calls the same way as the main transcript when grouping is enabled', async () => {
        const toolMessageOne: Message = {
            kind: 'tool-call',
            id: 'tool-msg-1',
            localId: null,
            createdAt: 1,
            tool: makeToolCall({ id: 'tool-1', name: 'Read', input: { file: 'a.ts' }, createdAt: 1 }),
            children: [],
        };
        const toolMessageTwo: Message = {
            kind: 'tool-call',
            id: 'tool-msg-2',
            localId: null,
            createdAt: 2,
            tool: makeToolCall({ id: 'tool-2', name: 'Read', input: { file: 'b.ts' }, createdAt: 2 }),
            children: [],
        };

        await renderScreen(React.createElement(ChainTestRoot, {
                    sessionId: 's1',
                    datasetKey: JSON.stringify(['s1', 'test-sidechain']),
                    messages: [toolMessageOne, toolMessageTwo],
                    metadata: null,
                    interaction: { canSendMessages: true, canApprovePermissions: true },
                }));

        expect(toolCallsGroupRowSpy).not.toHaveBeenCalled();
        expect(toolCallsGroupRowWithCommonSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                sessionId: 's1',
                toolMessageIds: ['tool-msg-1', 'tool-msg-2'],
                toolChromeCommon: expect.objectContaining({
                    toolViewTimelineChromeMode: 'activity_feed',
                }),
            }),
        );
        expect(messageViewSpy).not.toHaveBeenCalled();
    });

    it('keeps a long turn-level tool run as one semantic group in turn layout', async () => {
        settings.transcriptGroupingMode = 'turns';
        settings.transcriptTurnToolCallsGroupStrategy = 'all_tools_in_turn';

        const userMessage: Message = {
            kind: 'user-text',
            id: 'user-1',
            localId: null,
            createdAt: 1,
            text: 'Run the audit',
        };
        const toolMessages: Message[] = Array.from({ length: 200 }, (_, index) => ({
            kind: 'tool-call',
            id: `tool-msg-${index + 1}`,
            localId: null,
            createdAt: index + 2,
            tool: makeToolCall({
                id: `tool-${index + 1}`,
                name: 'Read',
                input: { file: `file-${index + 1}.ts` },
                createdAt: index + 2,
            }),
            children: [],
        }));

        await renderScreen(React.createElement(ChainTestRoot, {
                    sessionId: 's1',
                    datasetKey: JSON.stringify(['s1', 'test-sidechain']),
                    messages: [userMessage, ...toolMessages],
                    metadata: null,
                    interaction: { canSendMessages: true, canApprovePermissions: true },
                }));

        // N2c per-unit rows: ONE semantic group = ONE header..footer span. The header
        // carries the full 200-tool membership — no every-N size splits (R5).
        expect(toolCallsGroupRowWithCommonSpy).not.toHaveBeenCalled();
        const headerGroupIds = new Set(toolGroupUnitHeaderSpy.mock.calls.map(([props]) => props?.groupId));
        expect(headerGroupIds.size).toBe(1);
        const headerToolIds = toolGroupUnitHeaderSpy.mock.calls[0]?.[0]?.toolMessages?.map((message: any) => message.id);
        expect(headerToolIds).toEqual(toolMessages.map((message) => message.id));
    });

    it('uses turn layout in tool transcripts when transcript layout is set to turns', async () => {
        settings.transcriptGroupingMode = 'turns';

        const userMessage: Message = {
            kind: 'user-text',
            id: 'user-1',
            localId: null,
            createdAt: 1,
            text: 'Start a task',
        };
        const toolMessage: Message = {
            kind: 'tool-call',
            id: 'tool-msg-1',
            localId: null,
            createdAt: 2,
            tool: makeToolCall({ id: 'tool-1', name: 'Read', input: { file: 'a.ts' }, createdAt: 2 }),
            children: [],
        };

        await renderScreen(React.createElement(ChainTestRoot, {
                    sessionId: 's1',
                    datasetKey: JSON.stringify(['s1', 'test-sidechain']),
                    messages: [userMessage, toolMessage],
                    metadata: null,
                    interaction: { canSendMessages: true, canApprovePermissions: true },
                }));

        expect(turnViewSpy).not.toHaveBeenCalled();
        // N2c: the turn decomposes into per-unit rows — the user message renders as a
        // message row carrying the parent-provided session common, and the turn's tool
        // run renders as a tool-group unit span.
        expect(messageViewWithCommonSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                message: expect.objectContaining({ id: 'user-1' }),
                messageDisplayCommon: expect.objectContaining({
                    sessionThinkingDisplayMode: 'inline',
                }),
            }),
        );
        expect(toolGroupUnitHeaderSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                toolMessages: [expect.objectContaining({ id: 'tool-msg-1' })],
            }),
        );
    });

    it('passes forced transcript permission prompts through to turn layouts', async () => {
        settings.transcriptGroupingMode = 'turns';

        const userMessage: Message = {
            kind: 'user-text',
            id: 'user-1',
            localId: null,
            createdAt: 1,
            text: 'Start a subagent',
        };

        const toolMessage: Message = {
            kind: 'tool-call',
            id: 'tool-msg-1',
            localId: null,
            createdAt: 2,
            tool: makeToolCall({ id: 'tool-1', name: 'Read', input: { file: 'a.ts' }, createdAt: 2 }),
            children: [],
        };

        await renderScreen(React.createElement(ChainTestRoot, {
                    sessionId: 's1',
                    datasetKey: JSON.stringify(['s1', 'test-sidechain']),
                    messages: [userMessage, toolMessage],
                    metadata: null,
                    interaction: { canSendMessages: true, canApprovePermissions: true },
                    forcePermissionPromptsInTranscript: true,
                }));

        // N2c: forced permission prompts flow to the decomposed rows — the message row
        // and the per-unit tool row.
        expect(messageViewWithCommonSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                forcePermissionPromptsInTranscript: true,
            }),
        );
        expect(toolGroupUnitToolSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                message: expect.objectContaining({ id: 'tool-msg-1' }),
                forcePermissionPromptsInTranscript: true,
            }),
        );
    });

});
