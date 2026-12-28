import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { Message } from '@happier-dev/session-core/messages';
import { WORKFLOW_STEP_INPUT_EVENT_MESSAGE } from '@happier-dev/session-core/transcript';
import { describe, expect, it } from 'vitest';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { useTranscriptRootDerivedItems } = await import('./useTranscriptRootDerivedItems');

type Params = Parameters<typeof useTranscriptRootDerivedItems>[0];

const workflowInvocation = { runId: 'daily', invocationRecordId: 'summary' };
const tool = (id: string, seq: number): Message => ({
    kind: 'tool-call', id, localId: null, seq, createdAt: seq,
    tool: { id: `call:${id}`, name: 'tool', state: 'completed', input: {}, result: {}, description: null,
        createdAt: seq, startedAt: seq, completedAt: seq + 1 },
    children: [],
});
const personMessages: Message[] = [
    { kind: 'user-text', id: 'ask', localId: null, seq: 1, createdAt: 1, text: 'Check the release' },
    tool('person-tool', 2),
];
const workflowMessages: Message[] = [
    {
        kind: 'agent-event', id: 'step-input', seq: 3, createdAt: 3,
        localId: deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', ...workflowInvocation }),
        event: { type: 'message', message: WORKFLOW_STEP_INPUT_EVENT_MESSAGE },
    },
    tool('workflow-tool', 4),
    tool('workflow-second-tool', 5),
    { kind: 'agent-text', id: 'workflow-reply', localId: null, seq: 6, createdAt: 6, text: 'Summary ready' },
];
const sessionTurns: Params['sessionTurns'] = [
    { turnId: 'person-turn', status: 'completed', initiator: 'user', startedAt: 1, updatedAt: 2,
        transcriptAnchors: { startSeqInclusive: 1, endSeqInclusive: 2 } },
    { turnId: 'workflow-turn', status: 'completed', initiator: 'workflow', workflowInvocation, startedAt: 4, updatedAt: 6,
        transcriptAnchors: { startSeqInclusive: 4, endSeqInclusive: 6 } },
];
const messageProps = (messages: readonly Message[]) => ({
    messageIdsOldestFirst: messages.map(({ id }) => id),
    messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
});

describe('main transcript display of origin-session Workflow tools', () => {
    it.each(['all_tools_in_turn', 'consecutive_tools'] as const)(
        'keeps person and Workflow tools in separate groups through rebuild, append and late membership (%s)',
        async (toolCallsGroupStrategy) => {
            const params: Params = {
                groupingMode: 'turns', sessionId: `workflow-tools-${toolCallsGroupStrategy}`,
                ...messageProps([...personMessages, ...workflowMessages]), sessionTurns,
                fork: null, forkAwareMessageDescriptors: null, forkedTranscriptEnabled: false,
                pendingMessages: [], discardedPendingMessages: [], pendingUserActionRequests: [], triggerRuns: [],
                groupToolCalls: true, toolCallsGroupStrategy,
                externalSessionOperationPresentation: null, externalSessionOperationProgress: null, externalSessionOperationDismissal: null,
                pluginTranscriptActivities: [], dismissedPluginTranscriptActivityIds: new Set(), isPluginTranscriptActivityActionAvailable: () => true,
            };
            const expectSeparateTools = (items: ReturnType<typeof useTranscriptRootDerivedItems>['groupedItems']) => {
                expect(items.map(({ id }) => id)).toEqual(['turn:ask', 'workflow-run:daily']);
                expect(items).toMatchObject([
                    { turn: { userMessageId: 'ask', content: [{ kind: 'tool_calls', toolMessageIds: ['person-tool'] }] } },
                    {
                        workflowRun: { runId: 'daily', turnCount: 1 },
                        turn: { userMessageId: null, content: [
                            { kind: 'tool_calls', toolMessageIds: ['workflow-tool', 'workflow-second-tool'] },
                            { kind: 'message', messageId: 'workflow-reply' },
                        ] },
                    },
                ]);
            };

            const fresh = await renderHook(useTranscriptRootDerivedItems, { initialProps: params });
            expectSeparateTools(fresh.getCurrent().groupedItems);
            await fresh.unmount();

            const appending = { ...params, sessionId: `${params.sessionId}-append` };
            const appended = await renderHook<ReturnType<typeof useTranscriptRootDerivedItems>, Parameters<typeof useTranscriptRootDerivedItems>[0]>(useTranscriptRootDerivedItems, {
                initialProps: { ...appending, ...messageProps(personMessages), sessionTurns: sessionTurns.slice(0, 1) },
            });
            await appended.rerender(appending);
            expectSeparateTools(appended.getCurrent().groupedItems);
            await appended.unmount();

            const lateMembership = { ...params, sessionId: `${params.sessionId}-late` };
            const late = await renderHook<ReturnType<typeof useTranscriptRootDerivedItems>, Parameters<typeof useTranscriptRootDerivedItems>[0]>(useTranscriptRootDerivedItems, { initialProps: { ...lateMembership, sessionTurns: null } });
            expect(late.getCurrent().groupedItems.map(({ id }) => id)).toEqual(['turn:ask']);
            await late.rerender(lateMembership);
            expectSeparateTools(late.getCurrent().groupedItems);
            await late.unmount();
        },
    );
});
