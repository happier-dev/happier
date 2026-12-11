import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import type { AgentTextMessage } from '@/sync/domains/messages/messageTypes';
import type {
    TranscriptForkCommon,
    TranscriptMessageDisplayCommon,
    TranscriptToolChromeCommon,
    TranscriptToolRouteCommon,
} from './transcriptSessionCommon';
import { installMessageViewCommonModuleMocks } from './messageViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installMessageViewCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                OS: 'ios',
                select: (values: Record<string, unknown>) => values?.ios ?? values?.native ?? values?.default,
            },
            View: 'View',
            Text: 'Text',
            Pressable: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
                React.createElement('Pressable', props, children),
            ActivityIndicator: 'ActivityIndicator',
            Dimensions: {
                get: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
            },
            useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    text: {
                        primary: '#f4f4f4',
                    },
                },
            },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({
            translate: (key: string, params?: { count?: number }) =>
                key === 'sessionInfo.thinkingGroupCount' ? `Thinking ×${params?.count}` : key,
        });
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock().module;
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { push: vi.fn() } }).module;
    },
});

vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: { submitMessage: vi.fn(), sendMessage: vi.fn() } }));
vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: React.PropsWithChildren<Record<string, unknown>>) =>
        React.createElement('Text', props, props.children),
}));
vi.mock('@/components/tools/shell/views/ToolView', () => ({ ToolView: () => React.createElement('ToolView') }));
vi.mock('@/components/tools/shell/views/ToolTimelineRow', () => ({
    ToolTimelineRow: () => React.createElement('ToolTimelineRow'),
}));
vi.mock('@/components/sessions/transcript/structured/StructuredMessageBlock', () => ({
    renderStructuredMessage: () => null,
    StructuredMessageBlock: () => React.createElement('StructuredMessageBlock'),
}));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => true }));
vi.mock('@/utils/sessions/discardedCommittedMessages', () => ({ isCommittedMessageDiscarded: () => false }));
vi.mock('@/utils/url/sessionFileDeepLink', () => ({ buildSessionFileDeepLink: () => '' }));
vi.mock('@/utils/system/fireAndForget', () => ({ fireAndForget: (promise: Promise<unknown>) => promise }));
vi.mock('@/components/sessions/linkedFiles/extractWorkspaceFileMentions', () => ({
    extractWorkspaceFileMentions: () => [],
}));
vi.mock('@/components/sessions/transcript/references/StructuredReferencesRow', () => ({
    StructuredReferencesRow: () => React.createElement('StructuredReferencesRow'),
}));
vi.mock('@/components/sessions/transcript/motion/TranscriptMotionContext', () => ({
    useTranscriptMotion: () => ({
        config: {
            preset: 'subtle',
            freshnessMs: 60_000,
            animateNewItemsEnabled: true,
            animateToolExpandCollapseEnabled: true,
            animateToolExpandCollapseFreshOnly: true,
            animateThinkingEnabled: true,
        },
    }),
}));

// The timeline row is a leaf rendering boundary in upstream's own harnesses; capturing its props
// here is what makes a missing or wrong group count detectable end-to-end through the real
// MessageView, instead of reading the props of a mocked MessageView.
const thinkingTimelineRowProps: Array<Record<string, unknown>> = [];
vi.mock('@/components/sessions/transcript/thinking/ThinkingTimelineRow', () => ({
    ThinkingTimelineRow: (props: React.PropsWithChildren<Record<string, unknown>>) => {
        thinkingTimelineRowProps.push(props);
        return React.createElement('ThinkingTimelineRow', props, props.children);
    },
}));
vi.mock('@/components/markdown/MarkdownView', () => ({
    MarkdownView: (props: Record<string, unknown>) => React.createElement('MarkdownView', props),
}));
vi.mock('@/sync/ops', () => ({ forkSession: vi.fn() }));
vi.mock('@/sync/domains/sessionFork/forkUiSupport', () => ({ canForkFromMessage: () => false }));
vi.mock('@/sync/domains/sessionFork/forkFromMessageSemantics', () => ({ resolveForkFromMessageSemantics: () => null }));
vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({
    createDefaultActionExecutor: () => ({ executeAction: vi.fn() }),
}));
vi.mock('@/sync/ops/sessionMachineTarget', () => ({ readMachineTargetForSession: () => null }));
vi.mock('@/utils/ui/clipboard', () => ({ setClipboardStringSafe: vi.fn(async () => true) }));

const messageDisplayCommon = {
    sessionThinkingDisplayMode: 'inline',
    sessionThinkingInlineChrome: 'plain',
    sessionThinkingInlinePresentation: 'summary',
    transcriptMessageTimestampDisplayMode: 'never',
    transcriptStreamingMarkdownRenderingEnabled: true,
    transcriptStreamingPartialOutputEnabled: true,
    transcriptStreamingSettleDelayMs: 200,
    transcriptStreamingSmoothingEnabled: true,
    transcriptHideSuggestedRepliesAfterReply: true,
    transcriptMessageSelectionEnabled: true,
    transcriptMessageSendToSessionEnabled: false,
    debugInformationEnabled: false,
    workspacePath: null,
} satisfies TranscriptMessageDisplayCommon;

const forkCommon = {
    executionRunsEnabled: false,
    agentSwitchingEnabled: false,
    sessionForkSupportSource: null,
    sessionReplayEnabled: false,
    sessionReplayMaxSeedChars: 120_000,
    sessionReplayStrategy: 'recent_messages',
    sessionReplaySummaryRunnerV1: null,
} satisfies TranscriptForkCommon;

const toolChromeCommon = {
    toolViewTimelineChromeMode: 'cards',
    transcriptToolCallsCollapsedPreviewCount: 1,
    transcriptToolCallsGroupShowBackground: false,
} satisfies TranscriptToolChromeCommon;

const toolRouteCommon = {
    messagesById: {},
    reducerState: null,
} satisfies TranscriptToolRouteCommon;

function thinkingMessage(id: string, text: string, createdAt: number): AgentTextMessage {
    return {
        kind: 'agent-text',
        id,
        localId: null,
        createdAt,
        text,
        isThinking: true,
    };
}

describe('ChatListMessageRow grouped thinking (real MessageView)', () => {
    beforeEach(() => {
        vi.resetModules();
        thinkingTimelineRowProps.length = 0;
    });
    afterEach(() => {
        standardCleanup();
    });

    it('renders the merged thoughts through the real message view with the group count in the label', async () => {
        const storageModule = await import('@/sync/domains/state/storage');
        const store = (storageModule as unknown as { getStorage: () => { setState: (updater: unknown) => void } }).getStorage();

        const t1 = thinkingMessage('t1', 'first thought', 1);
        const t2 = thinkingMessage('t2', 'second thought', 2);
        const entry = {
            messages: [t1, t2],
            messagesById: { t1, t2 } as Record<string, AgentTextMessage>,
            messagesMap: { t1, t2 } as Record<string, AgentTextMessage>,
            messageRevisionsById: { t1: 1, t2: 1 } as Record<string, number>,
            messagesVersion: 1,
        };
        await act(async () => {
            store.setState((state: Record<string, unknown>) => ({
                ...state,
                sessionMessages: { ...(state.sessionMessages as Record<string, unknown> ?? {}), s1: entry },
            }));
        });

        const { ChatListMessageRow } = await import('./ChatListRows');
        const screen = await renderScreen(React.createElement(ChatListMessageRow, {
            sessionId: 's1',
            messageId: 't1',
            thinkingGroupMessageIds: ['t1', 't2'],
            metadata: null,
            activeThinkingMessageId: null,
            resolveThinkingExpanded: () => true,
            setThinkingExpanded: () => {},
            interaction: { kind: 'public', canSendMessages: false, canApprovePermissions: false, canFork: false, disableToolNavigation: true },
            rollbackRanges: [],
            messagePins: [],
            onToggleMessagePin: () => {},
            forkCommon,
            messageDisplayCommon,
            toolChromeCommon,
            toolRouteCommon,
        } as any));
        await flushHookEffects({ cycles: 2, turns: 2 });

        // Exactly one thinking row renders: the merged group, not one row per message.
        const rows = screen.findAllByType('ThinkingTimelineRow' as never);
        expect(rows).toHaveLength(1);

        // The merged content reaches the real renderer in chronological order…
        const markdownRows = screen.findAllByType('MarkdownView' as never);
        const markdownSources = markdownRows.map((row) => row.props.markdown).filter((text): text is string => typeof text === 'string');
        expect(markdownSources.some((text) => text.includes('first thought\n\nsecond thought'))).toBe(true);

        // …and the header label carries the presentation-only group count.
        const labels = thinkingTimelineRowProps.map((props) => props.label);
        expect(labels).toContain('Thinking ×2');
    });
});
