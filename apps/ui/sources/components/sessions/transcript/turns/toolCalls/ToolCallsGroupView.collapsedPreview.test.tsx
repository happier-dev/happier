import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createToolCallMessageFixture,
    createTestSessionTranscriptSource,
    renderToolCallsGroupView,
    standardCleanup,
} from '@/dev/testkit';
import type { ToolCallMessage } from "@happier-dev/session-core/messages";
import { createReducer } from "@happier-dev/session-core/reducer";
import { installToolCallsGroupViewCommonModuleMocks } from './toolCallsGroupViewTestHelpers';
import { createUseSettingMock } from '@/dev/testkit/mocks/storage';

// Loaded at the assertion, not at the top: an eager import would evaluate the spinner's module
// graph before this file's mocks and per-test setup have run.
const loadActivitySpinner = async () => (await import('@/components/ui/feedback/ActivitySpinner')).ActivitySpinner;

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let collapsedPreviewCount: number | null = 1;
let pinActionEnabled = true;
const stableMessagesById = {};
const stableReducerState = createReducer();
const storageHookCalls = vi.hoisted(() => [] as string[]);
const messageViewMockState = vi.hoisted(() => ({
    messageViewCalls: [] as Array<Record<string, unknown>>,
    messageViewWithCommonCalls: [] as Array<Record<string, unknown>>,
}));

installToolCallsGroupViewCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            AppState: { addEventListener: () => ({ remove: () => {} }) },
            Platform: { OS: 'ios', select: (values: any) => values?.ios ?? values?.default ?? null },
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    text: {
                        secondary: '#555555',
                    },
                },
            },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key: string) => key,
        });
    },
    storage: async (importOriginal) => {
        const { createStorageModuleMock } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleMock({
            importOriginal,
            overrides: {
                useSetting: createUseSettingMock({ fallback: (key) => {
                    storageHookCalls.push(`useSetting:${key}`);
                    if (key === 'transcriptMessagePinActionEnabled') return pinActionEnabled;
                    if (key === 'toolViewTimelineChromeMode') return 'activity_feed';
                    if (key === 'transcriptToolCallsCollapsedPreviewCount') return collapsedPreviewCount;
                    return null;
                } }),
                useSessionMessagesById: () => {
                    storageHookCalls.push('useSessionMessagesById');
                    return stableMessagesById;
                },
                useSessionMessagesReducerState: () => {
                    storageHookCalls.push('useSessionMessagesReducerState');
                    return stableReducerState;
                },
            },
        });
    },
});

vi.mock('@/components/sessions/transcript/MessageView', () => ({
    MessageView: (props: Record<string, unknown>) => {
        messageViewMockState.messageViewCalls.push(props);
        return React.createElement('MessageView', props);
    },
    MessageViewWithSessionCommon: (props: Record<string, unknown>) => {
        messageViewMockState.messageViewWithCommonCalls.push(props);
        return React.createElement('MessageViewWithSessionCommon', props);
    },
}));

vi.mock('@/components/tools/shell/views/ToolView', () => ({
    ToolView: () => null,
}));

vi.mock('@/components/tools/shell/views/ToolTimelineRow', () => ({
    ToolTimelineRow: (props: React.ComponentProps<typeof import('@/components/tools/shell/views/ToolTimelineRow').ToolTimelineRow>) =>
        React.createElement('ToolTimelineRow', props, props.headerAction?.node),
}));

vi.mock('@/components/tools/shell/views/timeline/ToolTimelinePreviewRow', () => ({
    ToolTimelinePreviewRow: (props: any) => React.createElement('ToolTimelinePreviewRow', props),
}));

vi.mock('@/components/sessions/transcript/motion/TranscriptEnterWrapper', () => ({
    TranscriptEnterWrapper: (props: any) => {
        const initialId = React.useRef(props.id).current;
        return React.createElement('TranscriptEnterWrapper', { ...props, initialId }, props.children);
    },
}));

vi.mock('@/components/sessions/transcript/motion/TranscriptCollapsible', () => ({
    TranscriptCollapsible: (props: any) => React.createElement(
        'TranscriptCollapsible',
        props,
        props.expanded ? props.children : null,
    ),
}));

// Match the unit-header harness: collect the real host graph outside an active
// render so slow source transforms cannot outlive a test's React lifetime.
await import('./ToolCallsGroupView');

describe('ToolCallsGroupView (collapsed preview)', () => {
    beforeEach(() => {
        storageHookCalls.length = 0;
        messageViewMockState.messageViewCalls = [];
        messageViewMockState.messageViewWithCommonCalls = [];
    });

    afterEach(standardCleanup);

    it('honors the Pin setting for a tool in a collapsed whole group', async () => {
        collapsedPreviewCount = 1;
        const tool = createToolCallMessageFixture({ id: 'pin-candidate', seq: 9 });
        const mount = () => renderToolCallsGroupView({
            toolMessages: [tool],
            expanded: false,
            onToggleToolPin: vi.fn(),
        });
        const enabled = await mount();
        expect(enabled.findByTestId('transcript-tool-call-pin:pin-candidate')).toBeTruthy();
        await enabled.unmount();
        pinActionEnabled = false;
        try {
            const disabled = await mount();
            expect(disabled.findByTestId('transcript-tool-call-pin:pin-candidate')).toBeNull();
            await disabled.unmount();
        } finally {
            pinActionEnabled = true;
        }
    });

    it('does not allocate hidden body rows for large collapsed tool groups', async () => {
        collapsedPreviewCount = 3;

        const toolMessages = Array.from({ length: 200 }, (_, index) =>
            createToolCallMessageFixture({ id: `tool-${index + 1}`, createdAt: index + 1 }),
        );

        const screen = await renderToolCallsGroupView({
            toolMessages,
            expanded: false,
            setExpanded: vi.fn(),
        });

        expect(screen.findAllByTestId('transcript-tool-calls-preview-row')).toHaveLength(3);
        expect(screen.findAllByTestId('transcript-tool-calls-tool-row')).toHaveLength(0);
    });

    it('keeps expanded child identity attached to the logical tool when rows reorder', async () => {
        collapsedPreviewCount = 2;

        const toolMessages = [
            createToolCallMessageFixture({ id: 'm1', createdAt: 1 }),
            createToolCallMessageFixture({ id: 'm2', createdAt: 2 }),
            createToolCallMessageFixture({ id: 'm3', createdAt: 3 }),
        ];

        const screen = await renderToolCallsGroupView({
            toolMessages,
            expanded: true,
            setExpanded: vi.fn(),
        });

        const { ToolCallsGroupView } = await import('./ToolCallsGroupView');
        await screen.update(React.createElement(ToolCallsGroupView, {
            id: 'toolCalls:1',
            status: 'running',
            toolMessages: [toolMessages[2]!, toolMessages[1]!, toolMessages[0]!],
            metadata: null,
            sessionId: 's1',
            expanded: true,
            setExpanded: vi.fn(),
            interaction: { canSendMessages: true, canApprovePermissions: true },
        }));

        expect(screen.findAllByType('TranscriptEnterWrapper').map((node) => ({
            current: node.props.id,
            initial: node.props.initialId,
        }))).toEqual([
            { current: 'm3', initial: 'm3' },
            { current: 'm2', initial: 'm2' },
            { current: 'm1', initial: 'm1' },
        ]);
    });

    it('renders with parent-provided transcript session common without row-local session storage subscriptions', async () => {
        const { renderWithSessionTranscriptSource: renderScreen } = await import('@/dev/testkit');
        const { ToolCallsGroupViewWithSessionCommon } = await import('./ToolCallsGroupView');
        const reducerState = createReducer();
        const toolMessages: ToolCallMessage[] = [
            {
                ...createToolCallMessageFixture({ id: 'structured-tool', createdAt: 1 }),
                meta: {
                    happier: {
                        kind: 'review_findings.v1',
                        payload: { findings: [] },
                    },
                },
            } as ToolCallMessage,
        ];
        const forkCommon = {
            agentSwitchingEnabled: false,
            executionRunsEnabled: true,
            sessionForkSupportSource: null,
            sessionReplayEnabled: true,
            sessionReplayMaxSeedChars: 1000,
            sessionReplayStrategy: 'summary_plus_recent',
            sessionReplaySummaryRunnerV1: null,
        } as const;
        const messageDisplayCommon = {
            sessionThinkingDisplayMode: 'inline',
            sessionThinkingInlineChrome: 'plain',
            sessionThinkingInlinePresentation: 'full',
            transcriptMessageTimestampDisplayMode: 'always',
            transcriptStreamingMarkdownRenderingEnabled: true,
            transcriptStreamingPartialOutputEnabled: true,
            transcriptStreamingSettleDelayMs: 0,
            transcriptStreamingSmoothingEnabled: true,
            transcriptHideSuggestedRepliesAfterReply: true,
            transcriptMessageSelectionEnabled: true,
            transcriptMessageCopyActionEnabled: true,
            transcriptMessageForkActionEnabled: true,
            transcriptMessageRollbackActionEnabled: true,
            transcriptMessagePinActionEnabled: true,
            transcriptMessageSavePromptActionEnabled: true,
            transcriptMessageMakeRepeatableActionEnabled: true,
            transcriptMessagePluginActionsEnabled: true,
            transcriptMessageSendToSessionEnabled: false,
            debugInformationEnabled: false,
            workspacePath: null,
        } as const;
        const toolChromeCommon = {
            toolViewTimelineChromeMode: 'activity_feed',
            transcriptToolCallsCollapsedPreviewCount: 1,
            transcriptToolCallsGroupShowBackground: false,
        } as const;
        const toolRouteCommon = {
            messagesById: {},
            reducerState,
        } as const;

        await renderScreen(
            <ToolCallsGroupViewWithSessionCommon
                id="toolCalls:1"
                status="completed"
                toolMessages={toolMessages}
                metadata={null}
                sessionId="s1"
                interaction={{ canSendMessages: true, canApprovePermissions: true }}
                expanded={true}
                setExpanded={vi.fn()}
                forkCommon={forkCommon}
                messageDisplayCommon={messageDisplayCommon}
                toolChromeCommon={toolChromeCommon}
                toolRouteCommon={toolRouteCommon}
            />,
        );

        expect(storageHookCalls).toEqual([]);
        expect(messageViewMockState.messageViewCalls).toHaveLength(0);
        expect(messageViewMockState.messageViewWithCommonCalls).toHaveLength(1);
        expect(messageViewMockState.messageViewWithCommonCalls[0]).toMatchObject({
            forkCommon,
            messageDisplayCommon,
            toolChromeCommon,
            toolRouteCommon: { messageRouteId: 'structured-tool' },
        });
    });

    it('renders the last N tool previews when collapsed', async () => {
        collapsedPreviewCount = 2;

        const toolMessages = [
            createToolCallMessageFixture({ id: 'm1', createdAt: 1 }),
            createToolCallMessageFixture({ id: 'm2', createdAt: 2 }),
            createToolCallMessageFixture({ id: 'm3', createdAt: 3 }),
        ];

        const screen = await renderToolCallsGroupView({
            toolMessages,
            setExpanded: vi.fn(),
        });

        const previews = screen.findAllByTestId('transcript-tool-calls-preview-row');
        expect(previews).toHaveLength(2);

        const previewIds = previews.map((p) => (p.props as any).children?.props?.messageId).filter(Boolean);
        expect(previewIds).toEqual(['m2', 'm3']);

        const moreRows = screen.findAllHostsByTestId('transcript-tool-calls-preview-more');
        expect(moreRows).toHaveLength(1);

        const order = screen.findAll((node) =>
            typeof node.type === 'string' && (
                node.props.testID === 'transcript-tool-calls-preview-more' ||
                node.props.testID === 'transcript-tool-calls-preview-row'
            ),
        )
            .map((n) => (n.props as any).testID);
        expect(order).toEqual([
            'transcript-tool-calls-preview-row',
            'transcript-tool-calls-preview-row',
            'transcript-tool-calls-preview-more',
        ]);
    });

    it('keeps stable web prepend anchors inside each collapsed preview row', async () => {
        collapsedPreviewCount = 2;

        const toolMessages = [
            createToolCallMessageFixture({ id: 'm1', createdAt: 1 }),
            createToolCallMessageFixture({ id: 'm2', createdAt: 2 }),
            createToolCallMessageFixture({ id: 'm3', createdAt: 3 }),
        ];

        const screen = await renderToolCallsGroupView({
            toolMessages,
            setExpanded: vi.fn(),
        });

        expect(screen.findAllByTestId('transcript-anchor-tool-call-m2')).toHaveLength(1);
        expect(screen.findAllByTestId('transcript-anchor-tool-call-m3')).toHaveLength(1);
        expect(screen.findAllByTestId('transcript-tool-calls-preview-row')).toHaveLength(2);
    });

    it('defaults to the newest three tool previews when the setting is unavailable', async () => {
        collapsedPreviewCount = null;

        const toolMessages = [
            createToolCallMessageFixture({ id: 'm1', createdAt: 1 }),
            createToolCallMessageFixture({ id: 'm2', createdAt: 2 }),
            createToolCallMessageFixture({ id: 'm3', createdAt: 3 }),
            createToolCallMessageFixture({ id: 'm4', createdAt: 4 }),
        ];

        const screen = await renderToolCallsGroupView({
            toolMessages,
            setExpanded: vi.fn(),
        });

        const previewIds = screen
            .findAllByTestId('transcript-tool-calls-preview-row')
            .map((p) => (p.props as any).children?.props?.messageId)
            .filter(Boolean);

        expect(previewIds).toEqual(['m2', 'm3', 'm4']);
        expect(screen.findAllHostsByTestId('transcript-tool-calls-preview-more')).toHaveLength(1);
    });

    it('updates collapsed previews to the newest tools when a tool is appended', async () => {
        const { ToolCallsGroupView } = await import('./ToolCallsGroupView');
        collapsedPreviewCount = 2;

        const initialToolMessages = [
            createToolCallMessageFixture({ id: 'm1', createdAt: 1 }),
            createToolCallMessageFixture({ id: 'm2', createdAt: 2 }),
        ];
        const nextToolMessages = [
            ...initialToolMessages,
            createToolCallMessageFixture({ id: 'm3', createdAt: 3 }),
        ];

        const screen = await renderToolCallsGroupView({
            toolMessages: initialToolMessages,
            expanded: false,
            setExpanded: vi.fn(),
        });

        const initialPreviewIds = screen
            .findAllByTestId('transcript-tool-calls-preview-row')
            .map((p) => (p.props as any).children?.props?.messageId)
            .filter(Boolean);
        expect(initialPreviewIds).toEqual(['m1', 'm2']);

        await act(async () => {
            await screen.update(
                <ToolCallsGroupView
                    id="toolCalls:1"
                    status="running"
                    toolMessages={nextToolMessages}
                    metadata={null}
                    sessionId="s1"
                    interaction={{ canSendMessages: true, canApprovePermissions: true }}
                    expanded={false}
                    setExpanded={vi.fn()}
                />,
            );
        });

        const previewIds = screen
            .findAllByTestId('transcript-tool-calls-preview-row')
            .map((p) => (p.props as any).children?.props?.messageId)
            .filter(Boolean);
        expect(previewIds).toEqual(['m2', 'm3']);
        expect(screen.findAllHostsByTestId('transcript-tool-calls-preview-more')).toHaveLength(1);
    });

    it('renders only a pressable header at zero previews and expands every tool', async () => {
        collapsedPreviewCount = 0;

        const toolMessages = [
            createToolCallMessageFixture({ id: 'm1', createdAt: 1 }),
            createToolCallMessageFixture({ id: 'm2', createdAt: 2 }),
        ];

        const { ToolCallsGroupView } = await import('./ToolCallsGroupView');
        function ControlledGroup() {
            const [expanded, setExpanded] = React.useState(false);
            return <ToolCallsGroupView id="toolCalls:zero" status="running" toolMessages={toolMessages}
                metadata={null} sessionId="s1" interaction={{ canSendMessages: true, canApprovePermissions: true }}
                expanded={expanded} setExpanded={setExpanded} />;
        }
        const { renderWithSessionTranscriptSource } = await import('@/dev/testkit');
        const screen = await renderWithSessionTranscriptSource(<ControlledGroup />);
        expect(screen.findAllByTestId('transcript-tool-calls-preview-row')).toHaveLength(0);
        expect(screen.findAllHostsByTestId('transcript-tool-calls-preview-more')).toHaveLength(0);
        expect(screen.findAllByTestId('transcript-tool-calls-tool-row')).toHaveLength(0);
        await screen.pressByTestIdAsync('transcript-tool-calls-header');
        expect(screen.findAllByTestId('transcript-tool-calls-tool-row')).toHaveLength(2);
        expect(screen.findAllHostsByTestId('transcript-tool-calls-preview-more')).toHaveLength(0);
        await screen.pressByTestIdAsync('transcript-tool-calls-header');
        expect(screen.findAllByTestId('transcript-tool-calls-tool-row')).toHaveLength(0);
    });

    it('clamps preview count to 15', async () => {
        collapsedPreviewCount = 999;

        const toolMessages = Array.from({ length: 20 }, (_, i) =>
            createToolCallMessageFixture({ id: `m${i + 1}`, createdAt: i + 1 }),
        );

        const screen = await renderToolCallsGroupView({
            toolMessages,
            setExpanded: vi.fn(),
        });

        const previews = screen.findAllByTestId('transcript-tool-calls-preview-row');
        expect(previews).toHaveLength(15);
    });

    it('uses the neutral loading color for a running tool group header', async () => {
        collapsedPreviewCount = 1;

        const toolMessages = [
            createToolCallMessageFixture({ id: 'm1', createdAt: 1 }),
        ];

        const screen = await renderToolCallsGroupView({
            toolMessages,
            status: 'running',
            setExpanded: vi.fn(),
        });

        // The header owns which colour its running spinner gets; how the spinner draws it depends on
        // the user's loading indicator style.
        const spinner = screen.findAllByType(await loadActivitySpinner())[0];
        expect(spinner?.props?.color).toBe('#555555');
    });

    it('requests expansion via setExpanded(true) when tapping the +N more row', async () => {
        collapsedPreviewCount = 1;

        const toolMessages = [
            createToolCallMessageFixture({ id: 'm1', createdAt: 1 }),
            createToolCallMessageFixture({ id: 'm2', createdAt: 2 }),
        ];
        const setExpanded = vi.fn();

        const screen = await renderToolCallsGroupView({
            toolMessages,
            setExpanded,
        });

        await act(async () => {
            screen.pressByTestId('transcript-tool-calls-preview-more');
        });

        expect(setExpanded).toHaveBeenCalledWith(true);
    });

    it('requests expansion when tapping the header while collapsed and hidden rows remain', async () => {
        collapsedPreviewCount = 1;

        const toolMessages = [
            createToolCallMessageFixture({ id: 'm1', createdAt: 1 }),
            createToolCallMessageFixture({ id: 'm2', createdAt: 2 }),
        ];
        const setExpanded = vi.fn();

        const screen = await renderToolCallsGroupView({
            toolMessages,
            expanded: false,
            setExpanded,
        });

        await screen.pressByTestIdAsync('transcript-tool-calls-header');
        expect(setExpanded).toHaveBeenCalledWith(true);
    });

    it('drops the held running line when the Machine goes offline', async () => {
        const { ToolCallsGroupView } = await import('./ToolCallsGroupView');
        collapsedPreviewCount = 0;
        const running = createToolCallMessageFixture({ id: 'm1', tool: { ...createToolCallMessageFixture().tool, state: 'running' } });
        const props = {
            id: 'toolCalls:1', metadata: null, sessionId: 's1', expanded: false, setExpanded: vi.fn(),
            interaction: { canSendMessages: true, canApprovePermissions: true },
        };
        const screen = await renderToolCallsGroupView({ ...props, status: 'running', toolMessages: [running] });
        expect(screen.findByTestId('transcript-tool-calls-running')).not.toBeNull();
        await screen.update(<ToolCallsGroupView {...props} status="completed"
            toolMessages={[{ ...running, tool: { ...running.tool, state: 'completed' } }]} />);
        expect(screen.findByTestId('transcript-tool-calls-running')).not.toBeNull();
        await screen.update(<ToolCallsGroupView {...props} status="machine_offline" toolMessages={[running]}
            interaction={{ ...props.interaction, machineOffline: true }} />);
        expect(screen.findByTestId('tool-calls-group-status:machine_offline')).not.toBeNull();
        expect(screen.findByTestId('transcript-tool-calls-running')).toBeNull();
        expect(screen.findByTestId('transcript-tool-calls-header')?.props.accessibilityLabel).toBe('session.toolCalls: 1');
    });

    it('preserves nested route identities while the source withholds navigation', async () => {
        const { ToolCallsGroupView } = await import('./ToolCallsGroupView');
        collapsedPreviewCount = 2;

        const toolMessages = [
            createToolCallMessageFixture({ id: 'm1', createdAt: 1 }),
            createToolCallMessageFixture({ id: 'm2', createdAt: 2 }),
            createToolCallMessageFixture({ id: 'm3', createdAt: 3 }),
        ];

        const screen = await renderToolCallsGroupView({
            toolMessages,
            interaction: { canSendMessages: true, canApprovePermissions: true },
            source: createTestSessionTranscriptSource({ messages: toolMessages, navigate: null }),
            setExpanded: vi.fn(),
        });

        const previewRows = screen.findAllByType('ToolTimelineRow');
        expect(previewRows.length).toBeGreaterThan(0);
        expect(previewRows.every((node) => typeof node.props.messageId === 'string' && node.props.messageId.length > 0)).toBe(true);

        await act(async () => {
            await screen.update(
                <ToolCallsGroupView
                    id="toolCalls:1"
                    status="running"
                    toolMessages={toolMessages}
                    metadata={null}
                    sessionId="s1"
                    interaction={{ canSendMessages: true, canApprovePermissions: true }}
                    expanded={true}
                    setExpanded={vi.fn()}
                />,
            );
        });

        const expandedRows = screen.findAllByType('ToolTimelineRow');
        expect(expandedRows.length).toBe(toolMessages.length);
        expect(expandedRows.every((node) => typeof node.props.messageId === 'string' && node.props.messageId.length > 0)).toBe(true);
    });

    it('passes stable route ids to grouped tool rows when server ids exist', async () => {
        collapsedPreviewCount = 2;

        const toolMessages: ToolCallMessage[] = [
            {
                ...createToolCallMessageFixture({ id: 'internal-1', createdAt: 1 }),
                realID: 'server-msg-1',
                tool: { ...createToolCallMessageFixture({ id: 'internal-1', createdAt: 1 }).tool, id: 'call_read_1' },
            } as ToolCallMessage,
            {
                ...createToolCallMessageFixture({ id: 'internal-2', createdAt: 2 }),
                realID: 'server-msg-2',
                tool: { ...createToolCallMessageFixture({ id: 'internal-2', createdAt: 2 }).tool, id: 'call_read_2' },
            } as ToolCallMessage,
        ];

        const screen = await renderToolCallsGroupView({
            toolMessages,
            expanded: true,
            setExpanded: vi.fn(),
        });

        const rows = screen.findAllByType('ToolTimelineRow');
        expect(rows).toHaveLength(2);
        expect(rows.map((node) => node.props.messageId)).toEqual(['server:server-msg-1', 'server:server-msg-2']);
    });
});
