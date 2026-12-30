import '@happier-dev/protocol/actions/actionApprovalPolicy';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { AskUserQuestionView } from '@/components/tools/renderers/workflow/AskUserQuestionView';
import { ToolHeaderActionsContext } from '@/components/tools/shell/presentation/ToolHeaderActionsContext';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { act, changeTextTestInstance, createRootLayoutFeaturesResponse, createTestSessionTranscriptSource,
    makeToolCall, makeToolViewProps, pressTestInstanceAsync, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { answerDiscussionThreadForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { storage } from '@/sync/domains/state/storage';

import { createConsultationActions } from './consultationActions';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();

afterEach(standardCleanup);

/** The card around a question: what the question offers beside answering stands in its head. */
function CardHead(props: Readonly<{ children: React.ReactNode }>) {
    const [actions, setHeaderActions] = React.useState<React.ReactNode | null>(null);
    const api = React.useMemo(() => ({ setHeaderActions }), []);
    return <ToolHeaderActionsContext.Provider value={api}>{actions}{props.children}</ToolHeaderActionsContext.Provider>;
}

it.each(['session', 'run'] as const)('shows %s advice below its fields, drafts once, and preserves edits when reopening or replacing the question', async kind => {
    await homes.reset();
    const serverId = await homes.addHome({ name: 'Consultations', serverUrl: 'https://join.test', accountId: 'alice', currentAccount: true });
    const scope = { serverId, accountId: 'alice' };
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'sessions.conversations', true)).toBe(true);
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const sessionId = 'join-source';
    const requestId = 'join-question';
    const runId = 'join-run';
    const origin = kind === 'session' ? { sessionId } : { runId };
    const respond = vi.fn(async () => {});
    const executionRun = kind === 'run' ? { executionRunId: runId, respond, pendingRequestIds: new Set<string>() } : undefined;
    const rawInput = { questions: ['Which city?', 'Which train?'].map(question => ({ question, options: [] })) };
    const questions = normalizeAskUserQuestionInput(rawInput)!.questions;
    const pending = (turnId: string, createdAt: number) => ({
        requests: { [requestId]: { tool: 'AskUserQuestion', kind: 'user_action' as const, arguments: rawInput, turnId, createdAt } },
        completedRequests: {},
    });
    const publishSession = (agentState: ReturnType<typeof pending>, revision: number) => {
        storage.getState().applySessions([createSessionFixture({
            id: sessionId, serverId, active: true, encryptionMode: 'plain',
            updatedAt: revision, agentStateVersion: revision, agentState,
        })]);
    };
    const initialAgentState = pending('initial-turn', 1);
    if (kind === 'session') {
        storage.getState().activateSessionLocalStateScope(scope);
        publishSession(initialAgentState, 1);
    }
    const answerUserAction = vi.fn(async () => {});
    const source = createTestSessionTranscriptSource({
        serverId, sessionId, agentState: initialAgentState,
        interaction: { canSendMessages: true, canApprovePermissions: true },
        actions: { answerUserAction, respondToPermission: async () => {}, abort: async () => {}, submitMessage: async () => {} },
    });
    const view = (turnId: string, createdAt: number) => <AppPaneProvider>
        <CardHead><AskUserQuestionView {...makeToolViewProps(makeToolCall({
            name: 'AskUserQuestion', id: requestId, state: 'running', input: rawInput,
            permission: { id: requestId, status: 'pending', turnId, date: createdAt },
        }), { serverId, sessionId: kind === 'session' ? sessionId : undefined, executionRun })} /></CardHead>
    </AppPaneProvider>;
    const screen = await renderWithSessionTranscriptSource(view('initial-turn', 1), source);
    const field = (index: number) => screen.findByProps({ testID: `ask-user-question.freeform:${index}` });
    await act(async () => changeTextTestInstance(field(1), 'My train', 'train answer'));

    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    await act(async () => {
        const asked = await createConsultationActions(scope).ask({
            adviser: { kind: 'person', accountId: 'bob', name: 'Bob' },
            items: [{ occurrence: { ...scope, ...origin, requestId, turnId: 'initial-turn', requestCreatedAt: 1 }, questions }],
            title: 'Travel', line: '', picked: [], share: false,
        });
        if (!asked.ok) throw new Error(asked.failure.errorCode);
        const root = thread.messages[0]!;
        thread.messages.push({
            ...root, id: 'travel-advice', seq: 2, localId: 'travel-advice-local', createdAt: 11,
            authorAccountId: 'bob', accountActor: { v: 1, accountId: 'bob', profile: null },
            replyTarget: { kind: 'message', messageId: root.id },
            content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: '1. Amsterdam\n2. Intercity' }] } },
        });
    });

    await vi.waitFor(() => expect(field(0).props.value).toBe('Amsterdam'));
    expect(field(1).props.value).toBe('My train');
    expect(screen.findAllByTestId('question-help.said').length).toBeGreaterThan(0);
    // The "…" of the card's head holds both; the bar keeps only the words that dismiss.
    expect(screen.findAllByTestId('ask-user-question.ask-somebody')).toHaveLength(0);
    const menu = () => screen.findAllByType(DropdownMenu)[0]!.props;
    await act(async () => menu().onOpenChange(true));
    expect(menu().items.map((item: { id: string }) => item.id)).toEqual(['ask', 'dismiss']);

    await screen.update(<></>);
    await screen.update(view('initial-turn', 1));
    await vi.waitFor(() => expect(screen.findAllByTestId('question-help.said').length).toBeGreaterThan(0));
    expect(field(0).props.value).toBe('Amsterdam');
    expect(field(1).props.value).toBe('My train');
    const use = screen.findAllByTestId('question-help.use');
    expect(use.length).toBeGreaterThan(0);
    await pressTestInstanceAsync(use[0], 'use the offered train advice');
    expect(field(1).props.value).toBe('Intercity');
    await act(async () => changeTextTestInstance(field(0), '', 'clear the advised city'));
    await screen.update(<></>);
    await screen.update(view('initial-turn', 1));
    await vi.waitFor(() => expect(screen.findAllByTestId('question-help.said').length).toBeGreaterThan(0));
    expect(field(0).props.value).toBe('');

    if (kind === 'session') {
        await act(async () => {
            const agentState = pending('replacement-turn', 2);
            publishSession(agentState, 2);
            source.update({ messages: [], metadata: null, reducerState: null, agentState });
        });
    }
    await screen.update(view('replacement-turn', 2));
    expect(field(0).props.value).toBe('');
    expect(field(1).props.value).toBe('');
    expect(screen.findAllByTestId('question-help.said')).toHaveLength(0);
    expect(answerUserAction).not.toHaveBeenCalled();
    expect(respond).not.toHaveBeenCalled();
});
