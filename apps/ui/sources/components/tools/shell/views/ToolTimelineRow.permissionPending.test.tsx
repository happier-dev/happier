import { renderWithSessionTranscriptSource, createTestSessionTranscriptSource } from '@/dev/testkit';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    standardCleanup,
} from '@/dev/testkit';
import { installToolShellCommonModuleMocks, makeToolCall } from './ToolView.testHelpers';
import { ApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createUseSettingMock } from '@/dev/testkit/mocks/storage';
import { settingsDefaults, type Settings } from '@/sync/domains/settings/settings';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const ensureSidechainMessagesLoadedMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/sync', () => ({
    sync: {
        ensureSidechainMessagesLoaded: ensureSidechainMessagesLoadedMock,
    },
}));

installToolShellCommonModuleMocks({
    expoRouter: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
    reactNative: async () =>
        (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
            Pressable: ({ children, ...props }: any) => React.createElement('Pressable', props, children),
            TouchableOpacity: ({ children, ...props }: any) => React.createElement('TouchableOpacity', props, children),
            ActivityIndicator: 'ActivityIndicator',
            Animated: {
                Value: class {
                    constructor(_value: unknown) {}
                    setValue(_value: unknown) {}
                    interpolate(_config: unknown) {
                        return 0;
                    }
                },
                timing: () => ({ start: (cb?: (result: { finished: boolean }) => void) => cb?.({ finished: true }) }),
                View: ({ children, ...props }: any) => React.createElement('AnimatedView', props, children),
            },
            Easing: {
                bezier: () => (t: number) => t,
                linear: (t: number) => t,
            },
        }),
    text: async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
    storage: async (importOriginal) =>
        (await import('@/dev/testkit/mocks/storage')).createStorageModuleMock({
            importOriginal,
            overrides: {
                useSetting: createUseSettingMock({ fallback: (key) => settings[key] ?? settingsDefaults[key] }),
            },
        }),
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
    Octicons: 'Octicons',
}));

vi.mock('@/components/tools/catalog', () => ({
    knownTools: {
        Bash: { title: 'Bash', extractSubtitle: ({ tool }: any) => tool.input.command ?? null },
    },
}));

vi.mock('@/components/tools/normalization/policy/toolNameInference', () => ({
    inferToolNameForRendering: ({ toolName }: any) => ({ normalizedToolName: toolName, source: 'original' }),
}));

vi.mock('@/components/tools/normalization/policy/resolveToolViewDetailLevel', () => ({
    resolveToolViewDetailLevel: () => detailLevel,
}));

vi.mock('@/components/tools/renderers/system/MCPToolView', () => ({
    formatMCPTitle: (name: string) => name,
    formatMCPSubtitle: () => null,
}));

vi.mock('@/components/tools/renderers/core/_registry', () => {
    const EmptyToolView = () => null;
    return {
        getToolViewComponent: (_toolName: string, options?: { includeUnknownFallback: boolean }) =>
            options?.includeUnknownFallback === false ? null : EmptyToolView,
    };
});

vi.mock('@/components/tools/shell/presentation/ToolSectionView', async (importOriginal) => {
    const { installToolSectionViewModuleMock } = await import('@/dev/testkit/mocks/toolSectionView');
    return installToolSectionViewModuleMock('host')(importOriginal);
});

vi.mock('@/components/ui/media/CodeView', () => ({
    CodeView: (props: any) => React.createElement('CodeView', props),
}));

vi.mock('@/components/tools/shell/presentation/ToolHeaderActionsContext', () => ({
    ToolHeaderActionsContext: { Provider: ({ children }: any) => children },
}));

vi.mock('@/components/tools/renderers/system/StructuredResultView', () => ({
    StructuredResultView: () => React.createElement('StructuredResultView'),
}));

vi.mock('@/utils/errors/toolErrorParser', () => ({
    parseToolUseError: () => ({ isToolUseError: false }),
}));

vi.mock('@/components/tools/shell/presentation/ToolError', () => ({
    ToolError: () => React.createElement('ToolError'),
}));

vi.mock('@/components/ui/text/Text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return {
        ...createTextModuleMock(),
        Text: (props: any) => React.createElement('Text', props, props.children),
        TextSelectabilityScope: ({ children }: any) => children,
    };
});

vi.mock('../permissions/PermissionFooter', () => ({
    PermissionFooter: (props: any) => React.createElement('PermissionFooter', props),
}));

vi.mock('../approvals/ApprovalPromptCard', () => ({
    ApprovalPromptCard: (props: any) => React.createElement('ApprovalPromptCard', props),
}));

vi.mock('@/agents/catalog/catalog', () => ({
    AGENT_IDS: [],
    DEFAULT_AGENT_ID: 'claude',
    resolveAgentIdFromFlavor: () => null,
    getAgentCore: () => ({ toolRendering: { hideUnknownToolsByDefault: false } }),
}));

vi.mock('@/components/sessions/transcript/motion/TranscriptCollapsible', () => ({
    TranscriptCollapsible: ({ expanded, children }: any) =>
        expanded ? React.createElement(React.Fragment, null, children) : null,
}));

// Load the real owner after boundary setup so cold module evaluation is outside a test and its act lifetime.
const { ToolTimelineRow } = await import('./ToolTimelineRow');

let settings: Partial<Settings> = {};
var detailLevel: 'title' | 'summary' = 'summary';

describe('ToolTimelineRow (permission pending)', () => {
    beforeEach(() => {
        settings = {
            toolViewDetailLevelDefault: 'summary',
            toolViewDetailLevelDefaultLocalControl: 'summary',
            toolViewDetailLevelByToolName: {},
            toolViewExpandedDetailLevelDefault: 'full',
            toolViewExpandedDetailLevelByToolName: {},
            toolViewTimelineFeedDefaultExpanded: false,
            toolViewTapAction: 'expand',
            permissionPromptSurface: 'transcript',
        };
    });

    afterEach(() => {
        standardCleanup();
    });

    it('renders PermissionFooter for pending permission requests in activity-feed rows', async () => {
        const tool: any = {
            id: 'tool-1',
            name: 'Bash',
            state: 'running',
            input: { command: 'pwd' },
            createdAt: 1,
            startedAt: 1,
            completedAt: null,
            description: 'pwd',
            result: null,
            permission: { id: 'perm1', kind: 'command', status: 'pending' },
        };

        const screen = await renderWithSessionTranscriptSource(
            <ToolTimelineRow
                tool={tool}
                metadata={null}
                sessionId="s1"
                messageId="m1"
                interaction={{ canSendMessages: true, canApprovePermissions: true }}
            />, createTestSessionTranscriptSource({ loadSidechain: (sidechainId) => ensureSidechainMessagesLoadedMock('s1', sidechainId) }),);

        expect(screen.findAllByType('PermissionFooter' as any)).toHaveLength(1);
    });

    it('shows the whole command it asks about, even where rows show only a title', async () => {
        const command = 'rm -rf build && echo this command is too long for one line of a phone';
        const tool: any = {
            id: 'tool-1', name: 'Bash', state: 'running', input: { command, description: 'Tidy up' }, createdAt: 1, startedAt: 1,
            completedAt: null, description: 'Tidy up', result: null, permission: { id: 'perm1', kind: 'command', status: 'pending' },
        };
        const render = async () => {
            const screen = await renderWithSessionTranscriptSource(
                <ToolTimelineRow tool={tool} metadata={null} sessionId="s1" messageId="m1"
                    interaction={{ canSendMessages: true, canApprovePermissions: true }} />, createTestSessionTranscriptSource());
            return screen.findAllByType('Text' as any).filter(node => node.props.children === command);
        };
        detailLevel = 'title';
        try {
            const shown = await render();
            expect(shown).toHaveLength(1);
            expect(shown[0]?.props.numberOfLines).toBeUndefined();
            settings = { ...settings, permissionPromptSurface: 'composer' };
            expect(await render()).toHaveLength(0);
        } finally {
            detailLevel = 'summary';
        }
    });

    it('renders approval prompt cards linked to the current transcript tool call', async () => {
        const tool: any = {
            id: 'tool-approval',
            name: 'session_list',
            state: 'running',
            input: { limit: 20 },
            createdAt: 1,
            startedAt: 1,
            completedAt: null,
            description: 'List sessions',
            result: null,
        };

        const screen = await renderWithSessionTranscriptSource(
            <ToolTimelineRow
                tool={tool}
                metadata={null}
                sessionId="s1"
                messageId="m-approval"
                interaction={{ canSendMessages: true, canApprovePermissions: true }}
                approvalRequests={[
                    {
                        artifact: { id: 'approval-1', header: {} } as any,
                        approval: {
                            v: 1,
                            status: 'open',
                            createdAtMs: 1,
                            updatedAtMs: 1,
                            createdBy: { surface: 'agent', sessionId: 's1' },
                            actionId: 'session.list',
                            actionArgs: {},
                            summary: 'List sessions',
                            origin: {
                                kind: 'transcript_tool_call',
                                sessionId: 's1',
                                messageId: 'm-approval',
                                toolCallId: 'tool-approval',
                                toolName: 'session_list',
                                toolInput: { limit: 20 },
                            },
                        },
                    },
                ]}
            />, createTestSessionTranscriptSource({ loadSidechain: (sidechainId) => ensureSidechainMessagesLoadedMock('s1', sidechainId) }),);

        expect(screen.findAllByType('ApprovalPromptCard' as any)).toHaveLength(1);
    });

    it('points to the composer instead of repeating an open approval card, and keeps the card once it settles', async () => {
        settings = { ...settings, permissionPromptSurface: 'composer' };
        const tool: any = {
            id: 'tool-approval',
            name: 'session_list',
            state: 'running',
            input: { limit: 20 },
            createdAt: 1,
            startedAt: 1,
            completedAt: null,
            description: 'List sessions',
            result: null,
        };
        const request = (status: 'open' | 'rejected') => ({
            artifact: { id: 'approval-1', header: {} } as any,
            approval: {
                v: 1,
                status,
                createdAtMs: 1,
                updatedAtMs: 1,
                createdBy: { surface: 'agent', sessionId: 's1' },
                actionId: 'session.list',
                actionArgs: {},
                summary: 'List sessions',
                origin: {
                    kind: 'transcript_tool_call',
                    sessionId: 's1',
                    messageId: 'm-approval',
                    toolCallId: 'tool-approval',
                    toolName: 'session_list',
                    toolInput: { limit: 20 },
                },
            },
        }) as any;
        const render = (status: 'open' | 'rejected') => renderWithSessionTranscriptSource(
            <ToolTimelineRow
                tool={tool}
                metadata={null}
                sessionId="s1"
                messageId="m-approval"
                interaction={{ canSendMessages: true, canApprovePermissions: true }}
                approvalRequests={[request(status)]}
            />, createTestSessionTranscriptSource({ loadSidechain: (sidechainId) => ensureSidechainMessagesLoadedMock('s1', sidechainId) }),);

        const waiting = await render('open');
        expect(waiting.findAllByType('ApprovalPromptCard' as any)).toHaveLength(0);
        expect(waiting.findByTestId('approval-pending-pointer')).toBeTruthy();

        const settled = await render('rejected');
        expect(settled.findAllByType('ApprovalPromptCard' as any)).toHaveLength(1);
        expect(settled.findAllByTestId('approval-pending-pointer')).toHaveLength(0);
    });

    it.each(['rejected', 'open'] as const)('shows each identical call with its own approval when the first is %s', async (firstStatus) => {
        const { listTranscriptApprovalArtifactsForSession } = await import('@/sync/domains/artifacts/approvalArtifacts');
        const { TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS } = await import('../approvals/transcriptSettledApprovalPresentations');
        const { selectToolApprovalRequestsForMessages } = await import('./toolApprovalPromptMatching');
        settings = { ...settings, permissionPromptSurface: 'composer' };
        const target = { sessionId: 's1', serverId: 'home' };
        const actionId = 'session.title.set';
        const actionArgs = { sessionId: target.sessionId, title: 'Review notes' };
        const shows = [firstStatus, firstStatus === 'open' ? 'rejected' : 'open'] as const;
        const artifacts = shows.map((status, index) => {
            const approval = ApprovalRequestV1Schema.parse({
                v: 1, status, createdAtMs: index + 1, updatedAtMs: index + 1,
                createdBy: { surface: 'agent', sessionId: target.sessionId },
                actionId, actionArgs, summary: 'Set session title',
                ...(status === 'rejected' ? { decision: { kind: 'reject', decidedAtMs: index + 1 } } : {}),
                origin: { kind: 'transcript_tool_call', sessionId: target.sessionId, mcpRequestId: String(index), toolName: 'action_execute' },
            });
            return { id: `approval-${index}`, title: approval.summary, isDecrypted: true as const, headerVersion: 1, bodyVersion: 1,
                header: buildApprovalRequestArtifactHeaderV1(approval, { legacyServerId: target.serverId }),
                body: JSON.stringify(approval), seq: index, createdAt: index + 1, updatedAt: index + 1 };
        });
        const messages = artifacts.map((artifact, index) => createToolCallMessageFixture({
            id: `message-${index}`,
            tool: makeToolCall({
                id: `call-${index}`, name: 'mcp__happier__action_execute', input: { actionId, input: actionArgs },
                result: { content: [{ type: 'text', text: JSON.stringify({
                    kind: 'approval_request_created', artifactId: artifact.id, actionId,
                }) }] },
            }),
        }));
        const requests = listTranscriptApprovalArtifactsForSession(artifacts, target, {
            settledPresentations: TRANSCRIPT_SETTLED_APPROVAL_PRESENTATIONS,
        });
        const grouped = selectToolApprovalRequestsForMessages({ requests, sessionId: target.sessionId, rowId: 'group', messages });
        for (const [index, message] of messages.entries()) {
            const screen = await renderWithSessionTranscriptSource(<ToolTimelineRow tool={message.tool}
                metadata={null} sessionId={target.sessionId} messageId={message.id}
                interaction={{ canSendMessages: true, canApprovePermissions: true }} approvalRequests={grouped} />,
                createTestSessionTranscriptSource({}));
            const declined = shows[index] === 'rejected';
            expect.soft(Boolean(screen.findByTestId('approval-pending-pointer'))).toBe(!declined);
            expect.soft(screen.findByTestId('tool-timeline-row-permission-blocked')?.props.accessibilityLabel)
                .toBe(declined ? 'approvals.status.rejected' : undefined);
            const row = selectToolApprovalRequestsForMessages({
                requests, sessionId: target.sessionId, rowId: message.id, messages: [message],
            });
            expect.soft(row.map(({ artifact }) => artifact.id)).toEqual([artifacts[index]!.id]);
            await screen.unmount();
        }
    });

    it('does not render approval prompt cards when explicit origin message points at another tool row', async () => {
        const tool: any = {
            id: 'tool-current',
            name: 'session_list',
            state: 'running',
            input: { limit: 20 },
            createdAt: 1,
            startedAt: 1,
            completedAt: null,
            description: 'List sessions',
            result: null,
        };

        const screen = await renderWithSessionTranscriptSource(
            <ToolTimelineRow
                tool={tool}
                metadata={null}
                sessionId="s1"
                messageId="m-current"
                interaction={{ canSendMessages: true, canApprovePermissions: true }}
                approvalRequests={[
                    {
                        artifact: { id: 'approval-other', header: {} } as any,
                        approval: {
                            v: 1,
                            status: 'open',
                            createdAtMs: 1,
                            updatedAtMs: 1,
                            createdBy: { surface: 'agent', sessionId: 's1' },
                            actionId: 'session.list',
                            actionArgs: {},
                            summary: 'List sessions',
                            origin: {
                                kind: 'transcript_tool_call',
                                sessionId: 's1',
                                messageId: 'm-other',
                                toolName: 'session_list',
                                toolInput: { limit: 20 },
                            },
                        },
                    },
                ]}
            />, createTestSessionTranscriptSource({ loadSidechain: (sidechainId) => ensureSidechainMessagesLoadedMock('s1', sidechainId) }),);

        expect(screen.findAllByType('ApprovalPromptCard' as any)).toHaveLength(0);
    });

    it('does not render approval prompt cards when explicit origin tool id points at another tool row', async () => {
        const tool: any = {
            id: 'tool-current',
            name: 'session_list',
            state: 'running',
            input: { limit: 20 },
            createdAt: 1,
            startedAt: 1,
            completedAt: null,
            description: 'List sessions',
            result: null,
        };

        const screen = await renderWithSessionTranscriptSource(
            <ToolTimelineRow
                tool={tool}
                metadata={null}
                sessionId="s1"
                messageId="m-current"
                interaction={{ canSendMessages: true, canApprovePermissions: true }}
                approvalRequests={[
                    {
                        artifact: { id: 'approval-other-tool', header: {} } as any,
                        approval: {
                            v: 1,
                            status: 'open',
                            createdAtMs: 1,
                            updatedAtMs: 1,
                            createdBy: { surface: 'agent', sessionId: 's1' },
                            actionId: 'session.list',
                            actionArgs: {},
                            summary: 'List sessions',
                            origin: {
                                kind: 'transcript_tool_call',
                                sessionId: 's1',
                                toolCallId: 'tool-other',
                                toolName: 'session_list',
                                toolInput: { limit: 20 },
                            },
                        },
                    },
                ]}
            />, createTestSessionTranscriptSource({ loadSidechain: (sidechainId) => ensureSidechainMessagesLoadedMock('s1', sidechainId) }),);

        expect(screen.findAllByType('ApprovalPromptCard' as any)).toHaveLength(0);
    });

    it('says on its own line that a permission answered in the composer waits for the person, also on a Next landing', async () => {
        settings = { ...settings, permissionPromptSurface: 'composer' };
        const { setPendingNavigationLanding, clearPendingNavigationState } = await import('@/activity/source/pendingNavigationRuntime');
        const tool: any = {
            id: 'tool-landed', name: 'Bash', state: 'running', input: { command: 'pwd' }, createdAt: 1, startedAt: 1,
            completedAt: null, description: 'pwd', result: null,
            permission: { id: 'perm-landed', kind: 'command', status: 'pending' },
        };
        const render = (canApprovePermissions = true) => renderWithSessionTranscriptSource(
            <ToolTimelineRow tool={tool} metadata={null} sessionId="s1" serverId="home" messageId="m-landed"
                interaction={{ canSendMessages: true, canApprovePermissions }} />,
            createTestSessionTranscriptSource({ serverId: 'home', actions: {} as never,
                interaction: { canSendMessages: true, canApprovePermissions }, loadSidechain: (sidechainId) => ensureSidechainMessagesLoadedMock('s1', sidechainId) }));
        const pointer = (screen: Awaited<ReturnType<typeof render>>) => {
            expect(screen.findAllByType('PermissionFooter' as any)).toHaveLength(0);
            // One line: the words stand in the header's own status slot, and the amber dot in the icon's place.
            const words = screen.findByTestId('tool-timeline-row-status-slot')?.findAll(node => node.props.testID === 'permission-pending-pointer' && node.props.accessibilityLabel)[0];
            return { says: words?.props.accessibilityLabel, dot: screen.findByTestId('pending-prompt-dot') !== null };
        };
        try {
            const waits = { says: 'session.transcriptNavigation.waitingForYou', dot: true };
            expect(pointer(await render())).toEqual(waits);
            // Nothing waits for someone who can't answer it.
            expect(pointer(await render(false))).toEqual({ says: 'session.sharing.permissionApprovalsDisabledTitle', dot: false });
            // A Next landing reveals the call; the composer keeps the one set of buttons.
            setPendingNavigationLanding({ serverId: 'home', sessionId: 's1' }, 'perm-landed', 'pending', 'transcript');
            expect(pointer(await render())).toEqual(waits);
        } finally { clearPendingNavigationState(); }
    });

    it('renders PermissionFooter when transcript prompts are forced even if the global setting prefers the composer', async () => {
        settings = { ...settings, permissionPromptSurface: 'composer' };

        const tool: any = {
            id: 'tool-2',
            name: 'Bash',
            state: 'running',
            input: { command: 'pwd' },
            createdAt: 1,
            startedAt: 1,
            completedAt: null,
            description: 'pwd',
            result: null,
            permission: { id: 'perm2', kind: 'command', status: 'pending' },
        };

        const screen = await renderWithSessionTranscriptSource(
            <ToolTimelineRow
                tool={tool}
                metadata={null}
                sessionId="s1"
                messageId="m2"
                interaction={{ canSendMessages: true, canApprovePermissions: true }}
                forcePermissionPromptsInTranscript={true}
            />, createTestSessionTranscriptSource({ loadSidechain: (sidechainId) => ensureSidechainMessagesLoadedMock('s1', sidechainId) }),);

        expect(screen.findAllByType('PermissionFooter' as any)).toHaveLength(1);
    });

    it('renders the tool row but does not render PermissionFooter when the session is inactive', async () => {
        const tool: any = {
            id: 'tool-inactive',
            name: 'Bash',
            state: 'running',
            input: { command: 'pwd' },
            createdAt: 1,
            startedAt: 1,
            completedAt: null,
            description: 'pwd',
            result: null,
            permission: { id: 'perm-inactive', kind: 'command', status: 'pending' },
        };

        const screen = await renderWithSessionTranscriptSource(
            <ToolTimelineRow
                tool={tool}
                metadata={null}
                sessionId="s1"
                messageId="m1"
                interaction={{ canSendMessages: false, canApprovePermissions: false, permissionDisabledReason: 'inactive' }}
            />, createTestSessionTranscriptSource({ loadSidechain: (sidechainId) => ensureSidechainMessagesLoadedMock('s1', sidechainId) }),);

        expect(screen.findAllByTestId('tool-timeline-row').length).toBeGreaterThan(0);
        expect(screen.findAllByType('PermissionFooter' as any)).toHaveLength(0);
    });

    it.each(['denied', 'canceled'] as const)('presents a person’s Shell %s decision quietly in the row', async (status) => {
        const { makeToolCall } = await import('@/dev/testkit');
        const tool = makeToolCall({ name: 'Bash', state: 'error', result: null,
            permission: { id: 'shell-permission', status, decision: status === 'denied' ? 'denied' : 'abort',
                ...(status === 'denied' ? { decisionActor: { kind: 'accountUser', accountId: 'owner', relationship: 'owner' } as const } : {}) },
        });
        const screen = await renderWithSessionTranscriptSource(<ToolTimelineRow tool={tool} metadata={null}
            sessionId="s1" messageId="shell-decision" interaction={{ canSendMessages: true, canApprovePermissions: true }} />,
            createTestSessionTranscriptSource());
        expect(screen.findByTestId('tool-timeline-row-permission-blocked')?.props.accessibilityLabel)
            .toBe(`approvals.status.${status === 'denied' ? 'rejected' : 'canceled'}`);
        const outcome = screen.tree.root.findAll(node => node.props.testID === 'tool-timeline-row-permission-blocked'
            && typeof node.props.tone === 'string')[0];
        expect(outcome?.props.tone).toBe('quiet');
    });

    it.each([
        ['plan_write_refused', 'errors.planWriteRefused'],
        ['read_only_write_refused', 'errors.readOnlyWriteRefused'],
    ])('renders the stored %s refusal in the activity feed', async (reason, label) => {
        const { AgentStateSchema } = await import('@happier-dev/session-core/state');
        const { createReducer, reducer } = await import('@happier-dev/session-core/reducer');
        const agentState = AgentStateSchema.parse({
            completedRequests: {
                'refused-write': {
                    tool: 'Write', arguments: { file_path: 'draft.txt', content: 'Draft' },
                    createdAt: 1, completedAt: 2, status: 'denied', decision: 'denied', reason,
                },
            },
        });
        const row = reducer(createReducer(), [], agentState, [], { mainHistoryStartLoaded: true })
            .messages.find(message => message.kind === 'tool-call');
        if (row?.kind !== 'tool-call') throw new Error('Expected the stored tool refusal');

        const screen = await renderWithSessionTranscriptSource(
            <ToolTimelineRow tool={row.tool} metadata={null} sessionId="s1" messageId={row.id}
                interaction={{ canSendMessages: true, canApprovePermissions: true }} />,
            createTestSessionTranscriptSource(),
        );

        expect(screen.getTextContent()).toContain(label);
        expect(screen.findByTestId('tool-timeline-row-permission-blocked')?.props.accessibilityLabel).toBe(label);
    });

    it.each(['MCP result', 'permission decision'] as const)('shows that the current title was kept after a %s', async (delivery) => {
        const { AgentStateSchema } = await import('@happier-dev/session-core/state');
        const { createReducer, reducer } = await import('@happier-dev/session-core/reducer');
        // Captured from the CLI's actual change_title MCP reply and provider permission handler.
        const result = {
            "content": [
                {
                    "type": "text",
                    "text": "{\"errorCode\":\"session_title_updates_disabled\",\"error\":\"session_title_updates_disabled\"}"
                }
            ],
            "isError": true
        };
        const completedRequest = {
            "tool": "mcp__happier__change_title",
            "kind": "permission",
            "arguments": {
                "title": "Agent title"
            },
            "createdAt": 1,
            "completedAt": 2,
            "status": "denied",
            "decision": "denied",
            "reason": "session_title_updates_disabled"
        };
        const agentState = AgentStateSchema.parse({ completedRequests: { 'title-refusal': completedRequest } });
        const denied = reducer(createReducer(), [], agentState, [], { mainHistoryStartLoaded: true })
            .messages.find(message => message.kind === 'tool-call');
        if (denied?.kind !== 'tool-call') throw new Error('Expected the stored tool refusal');
        const tool = delivery === 'permission decision' ? denied.tool : makeToolCall({
            name: 'mcp__happier__change_title', state: 'error', input: { title: 'Agent title' }, result,
        });
        const screen = await renderWithSessionTranscriptSource(
            <ToolTimelineRow tool={tool} metadata={null} sessionId="s1" messageId="title-refusal"
                interaction={{ canSendMessages: true, canApprovePermissions: true }} />,
            createTestSessionTranscriptSource(),
        );
        const statusId = delivery === 'permission decision' ? 'tool-timeline-row-permission-blocked' : 'tool-timeline-row-error';
        expect(screen.findByTestId(statusId)?.props.accessibilityLabel).toBe('toolView.actionOutcome.cause.keptCurrentTitle');
        const outcome = screen.tree.root.findAll(node => node.props.testID === statusId && typeof node.props.tone === 'string')[0];
        expect(outcome?.props.tone).toBe('quiet');
    });

    it('renders a visible and accessible denied status in an activity-feed row', async () => {
        const tool: any = {
            id: 'tool-denied',
            name: 'writeTextFile',
            state: 'error',
            input: { path: './readonly-forbidden.txt', content: 'DENIED' },
            createdAt: 1,
            startedAt: 1,
            completedAt: 2,
            description: 'Write file',
            result: null,
            permission: { id: 'perm-denied', kind: 'filesystem', status: 'denied' },
        };

        const screen = await renderWithSessionTranscriptSource(
            <ToolTimelineRow
                tool={tool}
                metadata={null}
                sessionId="s1"
                messageId="m-denied"
                interaction={{ canSendMessages: true, canApprovePermissions: true }}
            />, createTestSessionTranscriptSource({ loadSidechain: (sidechainId) => ensureSidechainMessagesLoadedMock('s1', sidechainId) }),);

        expect(screen.getTextContent()).toContain('errors.permissionDenied');
        expect(screen.findByTestId('tool-timeline-row-permission-blocked')).toMatchObject({
            props: {
                accessible: true,
                accessibilityLabel: 'errors.permissionDenied',
            },
        });
    });

    it('renders a visible and accessible failed status in an activity-feed row', async () => {
        const tool: any = {
            id: 'tool-failed',
            name: 'writeTextFile',
            state: 'error',
            input: { path: './failed.txt', content: 'FAILED' },
            createdAt: 1,
            startedAt: 1,
            completedAt: 2,
            description: 'Write file',
            // The row's head states the reason when the body has more than the reason to show.
            result: { error: 'Filesystem unavailable', path: './failed.txt' },
        };

        const screen = await renderWithSessionTranscriptSource(
            <ToolTimelineRow
                tool={tool}
                metadata={null}
                sessionId="s1"
                messageId="m-failed"
                interaction={{ canSendMessages: true, canApprovePermissions: true }}
            />, createTestSessionTranscriptSource({ loadSidechain: (sidechainId) => ensureSidechainMessagesLoadedMock('s1', sidechainId) }),);

        expect(screen.getTextContent()).toContain('Filesystem unavailable');
        const errorStatus = screen.findByTestId('tool-timeline-row-error');
        expect(errorStatus?.props.accessible).toBe(true);
        expect(errorStatus?.props.accessibilityLabel).toBe('Filesystem unavailable');
    });

    it.each([
        { status: 'rejected', nativeResult: false },
        { status: 'canceled', nativeResult: false },
        { status: 'rejected', nativeResult: true },
    ] as const)('marks a $status Action approval with a quiet decision label (native result: $nativeResult)', async ({ status, nativeResult }) => {
        const refusal = {
            errorCode: 'plugin_action_current_intent_rejected',
            error: 'The person declined. Nothing changed.',
            effectAttempted: false,
            details: { name: 'PluginError', code: 'plugin_action_current_intent_rejected', actionHandlerInvocation: 'notStarted' },
        };
        const tool = makeToolCall({
            id: 'tool-declined',
            name: nativeResult ? 'mcp__happier__action_execute' : 'writeTextFile',
            state: nativeResult ? 'error' : 'completed',
            input: nativeResult
                ? { actionId: 'action.invoke', input: { action: { pluginId: 'happier.design', localId: 'proposals/create' }, input: {} } }
                : { path: './notes.txt', content: 'hello' },
            completedAt: 2,
            result: nativeResult ? { isError: true, content: [{ type: 'text', text: JSON.stringify(refusal) }] } : null,
        });
        const screen = await renderWithSessionTranscriptSource(
            <ToolTimelineRow
                tool={tool}
                metadata={null}
                sessionId="s1"
                messageId="m-declined"
                interaction={{ canSendMessages: true, canApprovePermissions: true }}
                approvalRequests={[{
                    artifact: { id: 'approval-declined', header: {} } as any,
                    approval: {
                        v: 1,
                        status,
                        createdAtMs: 1,
                        updatedAtMs: 2,
                        createdBy: { surface: 'agent', sessionId: 's1' },
                        actionId: 'mcp.servers.signIn.start',
                        actionArgs: { serverId: 'srv' },
                        summary: 'Sign in',
                        origin: { kind: 'transcript_tool_call', sessionId: 's1', toolCallId: 'tool-declined' },
                    },
                }]}
            />, createTestSessionTranscriptSource({ loadSidechain: (sidechainId) => ensureSidechainMessagesLoadedMock('s1', sidechainId) }),);

        // The request and tool retain the same decision, with no error treatment.
        expect.soft(screen.findByTestId('tool-timeline-row-error')).toBeNull();
        expect(screen.findByTestId('tool-timeline-row-permission-blocked')?.props.accessibilityLabel).toBe(`approvals.status.${status}`);
        const decision = screen.tree.root.findAll(node => node.props.testID === 'tool-timeline-row-permission-blocked'
            && typeof node.props.tone === 'string')[0];
        expect(decision?.props.tone).toBe('quiet');
    });
});
