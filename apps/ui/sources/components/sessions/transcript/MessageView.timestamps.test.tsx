import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMessageStructuredPresentationV1 } from '@happier-dev/protocol/sessions/messages/messageStructuredPresentationV1';
import { renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { getStorage } from '@/sync/domains/state/storageStore';
import { commitPreferredLanguage } from '@/text/preferredLanguage';
import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import type {
    PluginProjectionAction,
    PluginProjectionEntry,
} from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import type { PluginContributedActionCurrentSnapshot } from '@/components/plugins/actions/pluginContributedActionController';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const platformState = vi.hoisted(() => ({
    os: 'web' as 'web' | 'ios',
}));

let timestampDisplayMode: 'hover_web_hidden_mobile' | 'always' | 'never' | 'hover_web_always_mobile' = 'hover_web_hidden_mobile';
let copyButtonsVisible = false;

function flattenStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.map((entry) => flattenStyle(entry)));
    }
    return style && typeof style === 'object' ? style as Record<string, unknown> : {};
}

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                get OS() {
                    return platformState.os;
                },
                select: (values: Record<string, unknown>) =>
                    values?.[platformState.os] ?? values?.default,
            },
        });
});
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');

async function renderScreen(element: React.ReactElement) {
    getStorage().setState({ settings: { ...settingsDefaults,
        transcriptMessageTimestampDisplayMode: timestampDisplayMode,
        sessionThinkingDisplayMode: 'inline', sessionThinkingInlinePresentation: 'summary',
        sessionThinkingInlineChrome: 'plain', toolViewTimelineChromeMode: 'cards' } });
    // The message row reads the Account's voice options for Read aloud.
    return renderWithSessionTranscriptSource(<InjectedAuthProvider credentials={null}>{element}</InjectedAuthProvider>);
}

vi.mock('@/components/markdown/MarkdownView', () => ({
    MarkdownView: (props: any) => React.createElement('MarkdownView', props),
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
    TextInput: (props: any) => React.createElement('TextInput', props, props.children),
}));

vi.mock('@/components/sessions/transcript/transcriptRowActionVisibility', () => ({
    shouldShowTranscriptRowActions: () => copyButtonsVisible,
    shouldShowTranscriptRowPinAction: () => copyButtonsVisible,
}));

vi.mock('@/components/sessions/transcript/structured/StructuredMessageBlock', () => ({
    StructuredMessageBlock: () => null,
    renderStructuredMessage: () => null,
}));

vi.mock('@/components/sessions/linkedFiles/extractWorkspaceFileMentions', () => ({
    extractWorkspaceFileMentions: () => [],
}));

vi.mock('@/components/sessions/transcript/references/StructuredReferencesRow', () => ({
    StructuredReferencesRow: () => null,
}));

vi.mock('@/components/tools/shell/views/ToolView', () => ({
    ToolView: () => null,
}));

vi.mock('@/components/tools/shell/views/ToolTimelineRow', () => ({
    ToolTimelineRow: () => null,
}));

vi.mock('@/components/sessions/transcript/thinking/ThinkingTimelineRow', () => ({
    ThinkingTimelineRow: ({ children }: any) => React.createElement(React.Fragment, null, children),
}));

vi.mock('@/components/sessions/attachments/messages/AttachmentsMessageRow', () => ({
    AttachmentsMessageRow: () => null,
}));

vi.mock('@/components/sessions/attachments/messages/AttachmentsInlineImages', () => ({
    AttachmentsInlineImages: () => null,
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => false,
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
await import('./MessageView');

describe('MessageView timestamps', () => {
    beforeEach(() => {
        platformState.os = 'web';
        timestampDisplayMode = 'hover_web_hidden_mobile';
        copyButtonsVisible = false;
        vi.spyOn(Date.prototype, 'toLocaleString').mockReturnValue('legacy locale string');
        vi.spyOn(Intl, 'DateTimeFormat').mockImplementation((function DateTimeFormat() {
            return { format: () => 'May 19, 2026, 4:30 PM' };
        }) as unknown as typeof Intl.DateTimeFormat);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        standardCleanup();
        commitPreferredLanguage(null);
        getStorage().setState(getStorage().getInitialState(), true);
    });

    it('does not render message timestamps by default before web hover actions are visible', async () => {
        const { MessageView } = await import('./MessageView');

        const screen = await renderScreen(
            <MessageView
                sessionId="s1"
                metadata={null}
                message={{ kind: 'user-text', id: 'm1', localId: 'local-1', createdAt: 1, text: 'hello' }}
            />,
        );

        expect(screen.findAllByTestId('transcript-message-timestamp:m1')).toHaveLength(0);
    });

    it('projects eligible whole-message Actions through user, assistant, and structured MessageActionRows', async () => {
        // A web row mounts its Actions once revealed; timestamps are off so this does not warm the formatter.
        copyButtonsVisible = true;
        timestampDisplayMode = 'never';
        const { MessageView } = await import('./MessageView');
        const {
            createPluginMessageActionHost,
            PluginMessageActionHostProvider,
        } = await import('./messageActions/PluginMessageActions');
        const action: PluginProjectionAction = {
            id: 'open-preview',
            occurrenceId: null,
            title: 'Open preview',
            description: null,
            icon: null,
            scopes: ['message'],
            surfaces: ['ui'],
            placementBindings: ['rowAction'],
            inputHints: null,
            priority: null,
            dangerLevel: 'safe',
            confirmation: null,
            available: true,
        };
        const entry: PluginProjectionEntry = {
            pluginId: 'acme.preview',
            title: 'Preview',
            description: null,
            version: '1.0.0',
            enabled: true,
            generation: 7,
            generationLabel: '7',
            status: null,
            provenance: null,
            diagnostics: [],
            actions: [action],
            resources: [],
            editableSettingsGroups: [],
        };
        const actionSnapshot: PluginContributedActionCurrentSnapshot = {
            pluginProjectionById: { 'acme.preview': entry },
            host: {
                machineId: 'machine-1',
                serverId: 'server-1',
                sessionId: 's1',
                isCurrent: () => true,
            },
        };
        // A Machine's plugin Actions are offered to people who can manage that Machine.
        const machine = createMachineFixture({ id: 'machine-1',
            access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } });
        getStorage().setState({ machines: { [machine.id]: machine }, machineListByServerId: { 'server-1': [machine] } });
        const host = createPluginMessageActionHost({
            resolveCurrent: () => actionSnapshot,
            sessionId: 's1',
        });

        const rows = [
            {
                kind: 'user-text' as const,
                id: 'user-row',
                localId: 'local-user-row',
                createdAt: 1,
                text: 'user message',
            },
            {
                kind: 'agent-text' as const,
                id: 'assistant-row',
                localId: 'local-assistant-row',
                createdAt: 2,
                text: 'assistant message',
            },
            {
                kind: 'agent-text' as const,
                id: 'structured-row',
                localId: 'local-structured-row',
                createdAt: 3,
                text: '',
                structuredPresentation: createMessageStructuredPresentationV1({
                    owner: { pluginId: 'acme.preview', contributionLocalId: 'report-card' },
                    snapshot: { kind: 'status', label: 'Report', value: 'Ready' },
                }),
            },
        ];

        for (const row of rows) {
            const screen = await renderScreen(
                <PluginMessageActionHostProvider host={host}>
                    <MessageView
                        sessionId="s1"
                        metadata={null}
                        message={{
                            ...row,
                            messageActionReference: {
                                v: 1,
                                sessionId: 's1',
                                messageId: row.id,
                                observedRevision: 'revision-1',
                            },
                        }}
                    />
                </PluginMessageActionHostProvider>,
            );

            expect(screen.findByTestId('plugin-message-action:acme.preview/open-preview')).toBeTruthy();
        }
    });

    it('renders message timestamps with web hover actions in the default mode', async () => {
        copyButtonsVisible = true;
        const { MessageView } = await import('./MessageView');

        const userScreen = await renderScreen(
            <MessageView
                sessionId="s1"
                metadata={null}
                message={{ kind: 'user-text', id: 'u1', localId: 'local-u1', createdAt: 1, text: 'hello' }}
            />,
        );
        const agentScreen = await renderScreen(
            <MessageView
                sessionId="s1"
                metadata={null}
                message={{ kind: 'agent-text', id: 'a1', localId: 'local-a1', createdAt: 2, text: 'reply' }}
            />,
        );

        expect(userScreen.findByTestId('transcript-message-timestamp:u1')?.props.children).toBe('May 19, 2026, 4:30 PM');
        expect(agentScreen.findByTestId('transcript-message-timestamp:a1')?.props.children).toBe('May 19, 2026, 4:30 PM');
        expect(Intl.DateTimeFormat).toHaveBeenCalledWith(getAppFormattingLocale(), {
            dateStyle: 'medium',
            timeStyle: 'short',
        });
    });

    it('renders always-visible web timestamps after hover action space', async () => {
        timestampDisplayMode = 'always';
        copyButtonsVisible = false;
        const { MessageView } = await import('./MessageView');

        const screen = await renderScreen(
            <MessageView
                sessionId="s1"
                metadata={null}
                message={{ kind: 'user-text', id: 'always-u1', localId: 'local-u1', createdAt: 1, text: 'hello' }}
            />,
        );

        const timestamp = screen.findByTestId('transcript-message-timestamp:always-u1');
        const row = screen.findByTestId('transcript-message-actions-row:always-u1');
        const actionContainer = screen.findByTestId('transcript-message-actions:always-u1');

        expect(timestamp?.props.children).toBe('May 19, 2026, 4:30 PM');
        expect(row?.props.style).toEqual(expect.arrayContaining([expect.objectContaining({ flexDirection: 'row-reverse' })]));
        expect(actionContainer?.props.accessibilityElementsHidden).toBeUndefined();
        expect(flattenStyle(actionContainer?.props.style).pointerEvents).toBe('none');
    });

    it('updates a visible message timestamp when the app language changes', async () => {
        timestampDisplayMode = 'always';
        commitPreferredLanguage('en');
        vi.mocked(Intl.DateTimeFormat).mockImplementation((function DateTimeFormat(locale: Intl.LocalesArgument) {
            return { format: () => locale === 'de' ? '19.05.2026, 16:30' : 'May 19, 2026, 4:30 PM' };
        }) as unknown as typeof Intl.DateTimeFormat);
        const { MessageView } = await import('./MessageView');
        const screen = await renderScreen(
            <MessageView
                sessionId="s1"
                metadata={null}
                message={{ kind: 'user-text', id: 'switch-u1', localId: 'local-u1', createdAt: 1, text: 'hello' }}
            />,
        );
        const time = () => screen.findByTestId('transcript-message-timestamp:switch-u1')?.props.children;
        expect(time()).toBe('May 19, 2026, 4:30 PM');

        await React.act(async () => commitPreferredLanguage('de'));

        expect(time()).toBe('19.05.2026, 16:30');
    });

    it('does not render message timestamps in never mode even when actions are visible', async () => {
        timestampDisplayMode = 'never';
        copyButtonsVisible = true;
        const { MessageView } = await import('./MessageView');

        const screen = await renderScreen(
            <MessageView
                sessionId="s1"
                metadata={null}
                message={{ kind: 'user-text', id: 'never-u1', localId: 'local-u1', createdAt: 1, text: 'hello' }}
            />,
        );

        expect(screen.findAllByTestId('transcript-message-timestamp:never-u1')).toHaveLength(0);
    });

    it('omits invalid message timestamps instead of throwing during render', async () => {
        timestampDisplayMode = 'always';
        vi.restoreAllMocks();
        const { MessageView } = await import('./MessageView');

        const screen = await renderScreen(
            <MessageView
                sessionId="s1"
                metadata={null}
                message={{ kind: 'user-text', id: 'u1', localId: 'local-u1', createdAt: 1e100, text: 'hello' }}
            />,
        );

        expect(screen.findAllByTestId('transcript-message-timestamp:u1')).toHaveLength(0);
    });

    it('shows a thought\'s actions and time only while it is open, so a folded thought joins its run (#996)', async () => {
        platformState.os = 'ios';
        timestampDisplayMode = 'hover_web_always_mobile';
        copyButtonsVisible = true;
        const { MessageView } = await import('./MessageView');
        const thought = { kind: 'agent-text' as const, id: 'thought-1', localId: null, createdAt: 1, text: 'Reading the config', isThinking: true };

        const folded = await renderScreen(<MessageView sessionId="s1" metadata={null} message={thought}
            thinkingExpanded={false} onThinkingExpandedChange={() => {}} />);
        expect(folded.findByTestId('transcript-message-timestamp:thought-1')).toBeNull();
        expect(folded.findByTestId('transcript-message-copy:thought-1')).toBeNull();
        standardCleanup();

        const opened = await renderScreen(<MessageView sessionId="s1" metadata={null} message={thought}
            thinkingExpanded onThinkingExpandedChange={() => {}} />);
        expect(opened.findByTestId('transcript-message-timestamp:thought-1')?.props.children).toBe('May 19, 2026, 4:30 PM');
        expect(opened.findByTestId('transcript-message-copy:thought-1')).toBeTruthy();
    });

    it('renders native message actions inline so text selection does not depend on long press', async () => {
        platformState.os = 'ios';
        timestampDisplayMode = 'hover_web_always_mobile';
        copyButtonsVisible = true;
        const { MessageView } = await import('./MessageView');

        const screen = await renderScreen(
            <MessageView
                sessionId="s1"
                metadata={null}
                message={{ kind: 'user-text', id: 'native-u1', localId: 'local-u1', createdAt: 1, text: 'hello' }}
            />,
        );

        expect(screen.findByTestId('transcript-message-timestamp:native-u1')?.props.children).toBe('May 19, 2026, 4:30 PM');
        expect(screen.findByTestId('transcript-message-copy:native-u1')).toBeTruthy();
    });

    it('renders timestamps from parent-provided transcript session common', async () => {
        const { MessageViewWithSessionCommon } = await import('./MessageView');

        const screen = await renderScreen(
            <MessageViewWithSessionCommon
                sessionId="s1"
                metadata={null}
                message={{ kind: 'user-text', id: 'parent-common-u1', localId: 'local-u1', createdAt: 1, text: 'hello' }}
                messageDisplayCommon={{
                    sessionThinkingDisplayMode: 'inline',
                    sessionThinkingInlineChrome: 'plain',
                    sessionThinkingInlinePresentation: 'summary',
                    transcriptMessageTimestampDisplayMode: 'always',
                    transcriptMessageSelectionEnabled: false,
                    transcriptMessageCopyActionEnabled: true,
                    transcriptMessageForkActionEnabled: true,
                    transcriptMessageRollbackActionEnabled: true,
                    transcriptMessagePinActionEnabled: true,
                    transcriptMessageSavePromptActionEnabled: true,
                    transcriptMessageMakeRepeatableActionEnabled: true,
                    transcriptMessagePluginActionsEnabled: true,
                    transcriptMessageSendToSessionEnabled: false,
                    transcriptStreamingMarkdownRenderingEnabled: false,
                    transcriptStreamingPartialOutputEnabled: true,
                    transcriptStreamingSettleDelayMs: 0,
                    transcriptStreamingSmoothingEnabled: false,
                    transcriptHideSuggestedRepliesAfterReply: true,
                    debugInformationEnabled: false,
                    workspacePath: null,
                }}
                forkCommon={{
                    agentSwitchingEnabled: false,
                    executionRunsEnabled: false,
                    sessionForkSupportSource: null,
                    sessionReplayEnabled: false,
                    sessionReplayMaxSeedChars: 120_000,
                    sessionReplayStrategy: 'recent_messages',
                    sessionReplaySummaryRunnerV1: null,
                }}
                toolChromeCommon={{
                    toolViewTimelineChromeMode: 'cards',
                    transcriptToolCallsCollapsedPreviewCount: 1,
                    transcriptToolCallsGroupShowBackground: false,
                }}
                toolRouteCommon={{
                    reducerState: null,
                }}
            />,
        );

        expect(screen.findByTestId('transcript-message-timestamp:parent-common-u1')?.props.children).toBe('May 19, 2026, 4:30 PM');
    });
});
