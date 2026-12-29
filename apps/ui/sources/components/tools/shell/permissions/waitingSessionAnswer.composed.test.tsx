import React from 'react';
import { View } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { createSessionFixture, makeToolCall, makeToolViewProps, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionMessagesFixture, createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createAnsweredMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { createPendingQueueEncryption, getSessionEncryptionOrThrow } from '@/sync/engine/pending/pendingQueueV2.testHelpers';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { t } from '@/text';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const SESSION_ID = 'waiting-answer';
const PERMISSION = { tool: 'Read', kind: 'permission' as const, arguments: { file_path: 'a.ts' }, createdAt: 1, turnId: 'turn-1',
    nativeChoices: { requirementId: 'permission', source: 'agent', choices: [
        { id: 'once', label: 'Allow once', decision: 'approved' as const, scope: 'once' as const, response: { approved: true } },
        { id: 'no', label: 'Reject', decision: 'denied' as const, scope: 'once' as const, response: { approved: false } },
    ] } };
const QUESTION_INPUT = { questions: [{ header: 'Build', question: 'Which build?', multiSelect: false,
    options: [{ label: 'Internal track', description: '' }, { label: 'Sideload', description: '' }] }] };
const QUESTION = { tool: 'AskUserQuestion', kind: 'user_action' as const, arguments: QUESTION_INPUT, createdAt: 1, turnId: 'turn-1' };

/** The words one part of the page shows. */
function readText(node: ReactTestInstance | string | null): string {
    if (node === null || typeof node === 'string') return node ?? '';
    return node.children.map(readText).join('');
}

let home: Awaited<ReturnType<typeof serveSessionActionHome>>;

describe('an answer the Home keeps until the computer is back', () => {
    beforeEach(async () => {
        home = await serveSessionActionHome({
            homes: [{ key: 'a', serverUrl: 'https://home-a.example.test', accountId: 'alice', profile: { name: 'Alice' } }],
            route: ({ path }) => path === '/v1/machines' ? Response.json([createPlainMachineRowFixture({ id: 'cloud', accountId: 'alice',
                machine: createAnsweredMachineFixture({ id: 'cloud', active: false, activeAt: 1 }) })]) : undefined,
        });
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().applySessions([createSessionFixture({ id: SESSION_ID, serverId: home.homes.a!.id, active: true, encryptionMode: 'e2ee',
            metadata: { machineId: 'cloud', path: '/work', host: 'cloud', homeDir: '/home/happier' },
            agentState: AgentStateSchema.parse({ requests: { permission: PERMISSION, question: QUESTION } }) })]);
    });
    afterEach(async () => {
        await standardCleanup();
        await home.dispose();
    });

    async function publish(rows: Record<string, unknown> | readonly Record<string, unknown>[] | null, encryption: Parameters<typeof import('@/sync/engine/pending/pendingQueueV2')['fetchAndApplyPendingMessagesV2']>[0]['encryption'] = null) {
        const { fetchAndApplyPendingMessagesV2 } = await import('@/sync/engine/pending/pendingQueueV2');
        await fetchAndApplyPendingMessagesV2({
            sessionId: SESSION_ID, encryption, outboxScope: { serverId: home.homes.a!.id, accountId: 'alice' },
            request: async () => Response.json({ pendingVersion: 2, pending: [rows ?? []].flat().map((row, position) => ({
                localId: 'a'.repeat(32), position, createdAt: 2, updatedAt: 2, messageRole: 'user', authorAccountId: 'alice',
                requestedAction: { v: 3, kind: 'respond_to_agent' }, status: 'queued', ...row,
            })) }),
        });
    }
    async function render(card: 'permission' | 'question') {
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const { PermissionFooter } = await import('./PermissionFooter');
        const { AskUserQuestionView } = await import('@/components/tools/renderers/workflow/AskUserQuestionView');
        const serverId = home.homes.a!.id;
        return await renderScreen(<AppPaneProvider><AppSessionTranscriptSourceProvider sessionId={SESSION_ID} serverId={serverId}>
            {card === 'permission'
                ? <PermissionFooter sessionId={SESSION_ID} serverId={serverId} toolName="Read" toolInput={PERMISSION.arguments}
                    permission={{ id: 'permission', status: 'pending', turnId: 'turn-1', nativeChoices: PERMISSION.nativeChoices }} />
                : <AskUserQuestionView {...makeToolViewProps(makeToolCall({ name: 'AskUserQuestion', state: 'running', input: QUESTION_INPUT,
                    permission: { id: 'question', status: 'pending', turnId: 'turn-1' } }), { sessionId: SESSION_ID, serverId })} />}
        </AppSessionTranscriptSourceProvider></AppPaneProvider>);
    }
    const buttons = (screen: Awaited<ReturnType<typeof render>>) => screen.findAll(node => typeof node.type === 'string'
        && node.props.accessibilityRole === 'button' && node.props.disabled !== true && typeof node.props.onPress === 'function');

    it.each([
        ['permission', RPC_METHODS.SESSION_PERMISSION_RESPOND, 'Allow once',
            { id: 'permission', turnId: 'turn-1', nativeChoice: { requirementId: 'permission', choiceId: 'once' } }],
        ['question', RPC_METHODS.SESSION_USER_ACTION_ANSWER, 'Internal track',
            { id: 'question', turnId: 'turn-1', approved: true, requestCreatedAt: 1, answers: { 'Which build?': ['Internal track'] } }],
    ] as const)('shows the given answer and asks nothing more until the %s is open again', async (card, method, answer, params) => {
        // Another device or a reopened App knows the answer only from the Home, sealed as the answering App sealed it.
        const encryption = await createPendingQueueEncryption({ sessionId: SESSION_ID });
        const c = await socketRpcCodec.encodeParams({ mode: 'e2ee', cipher: getSessionEncryptionOrThrow({ encryption, sessionId: SESSION_ID }) },
            params, { method: `${SESSION_ID}:${method}`, callId: 'a'.repeat(32) });
        for (const content of [{ t: 'plain', v: params }, { t: 'encrypted', c }]) {
            await publish({ content: SessionStoredMessageContentSchema.parse(content) }, encryption);
            const screen = await render(card);
            expect(screen.getTextContent()).toContain(answer);
            expect(screen.getTextContent()).toContain(t('session.pendingMessages.answerWaitsForComputer'));
            expect(buttons(screen)).toEqual([]);
            await screen.unmount();
        }

        // Refused while the request still waits: it can be answered again.
        await publish({ status: 'discarded', discardedAt: 3, discardedReason: 'permission_response_invalid', content: { t: 'plain', v: params } });
        const reopened = await render(card);
        expect(reopened.getTextContent()).not.toContain(t('session.pendingMessages.answerWaitsForComputer'));
        expect(buttons(reopened).length).toBeGreaterThan(0);
    });

    /** The call's row, the queue below it and the composer with its tray, as one Session page shows them. */
    async function renderPage() {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const { useSessionTranscriptSource } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
        const { ToolTimelineRow } = await import('@/components/tools/shell/views/ToolTimelineRow');
        const { AgentInput } = await import('@/components/sessions/agentInput/AgentInput');
        const { projectPendingTranscriptItems } = await import('@/components/sessions/transcript/items/projectPendingTranscriptItems');
        const { PendingMessagesTranscriptBlock } = await import('@/components/sessions/pending/PendingMessagesTranscriptBlock');
        const { useSessionPendingMessages } = await import('@/sync/store/hooks');
        const { isComposerTrayQuestion } = await import('@/components/tools/renderers/workflow/askUserQuestionCardState');
        const serverId = home.homes.a!.id;
        const messages = [
            createToolCallMessageFixture({ id: 'read-row', createdAt: 1, tool: { name: 'Read', input: PERMISSION.arguments,
                permission: { id: 'permission', status: 'pending', kind: 'permission', turnId: 'turn-1', nativeChoices: PERMISSION.nativeChoices } } }),
            createToolCallMessageFixture({ id: 'question-row', createdAt: 2, tool: { name: 'AskUserQuestion', input: QUESTION_INPUT,
                permission: { id: 'question', status: 'pending', kind: 'user_action', turnId: 'turn-1' } } }),
        ];
        const messagesById = Object.fromEntries(messages.map(message => [message.id, message]));
        const messageIdsOldestFirst = messages.map(message => message.id);
        storage.setState({ sessionMessages: { ...storage.getState().sessionMessages,
            [SESSION_ID]: createSessionMessagesFixture({ messageIdsOldestFirst, messagesById, isLoaded: true }) } });
        function Page() {
            const source = useSessionTranscriptSource();
            const { permissionRequests, userActionRequests } = source.usePendingRequests();
            const queue = useSessionPendingMessages(SESSION_ID);
            const questions = React.useMemo(() => userActionRequests.filter(isComposerTrayQuestion), [userActionRequests]);
            const items = projectPendingTranscriptItems({ items: [], messageIdsOldestFirst, messagesById,
                pendingMessages: queue.messages, discardedMessages: queue.discarded });
            return <>
                {messages.map(message => <View key={message.id} testID={`page-row:${message.tool.permission!.id}`}>
                    <ToolTimelineRow tool={message.tool} metadata={null} messageId={message.id} sessionId={SESSION_ID} serverId={serverId} />
                </View>)}
                <View testID="page-queue">{items.map(item => item.kind === 'pending-queue' ? <PendingMessagesTranscriptBlock key={item.id} sessionId={SESSION_ID}
                    serverId={serverId} pendingMessages={item.pendingMessages} discardedMessages={item.discardedMessages} /> : null)}</View>
                <View testID="page-composer"><AgentInput sessionId={SESSION_ID} value="" onChangeText={() => {}} onSend={() => {}} placeholder=""
                    autocompleteKinds={[]} autocompleteSuggestions={async () => []} messageHistory="none"
                    permissionRequests={permissionRequests} questionRequests={questions} canApprovePermissions /></View>
            </>;
        }
        return await renderScreen(<AppPaneProvider><AppSessionTranscriptSourceProvider sessionId={SESSION_ID} serverId={serverId}><Page /></AppSessionTranscriptSourceProvider></AppPaneProvider>);
    }

    it('reads once on the whole page: the answer and its wait on the call, nothing asked, sent or held elsewhere', async () => {
        await import('@/components/tools/shell/views/ToolInlineBody');
        const kept = (id: string, params: unknown) => ({ localId: id, content: { t: 'plain', v: params } });
        const permission = kept('b'.repeat(32), { id: 'permission', turnId: 'turn-1', nativeChoice: { requirementId: 'permission', choiceId: 'once' } });
        const question = kept('a'.repeat(32), { id: 'question', turnId: 'turn-1', approved: true, requestCreatedAt: 1, answers: { 'Which build?': ['Internal track'] } });
        const waits = t('session.pendingMessages.answerWaitsForComputer');
        const page = await renderPage();
        const text = (testID: string) => readText(page.findByTestId(testID));
        const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        const tray = () => page.findByTestId('agentInput.permissionRequests.chrome');

        await settle();
        expect(text('page-row:question')).toContain(t('status.waitingForYourResponse'));
        expect(tray()).toBeTruthy();

        // One answered: its row holds the answer, and the tray asks only for the other.
        await act(() => publish(question));
        await settle();
        expect(text('page-row:question')).toContain('Internal track');
        expect(text('page-row:question')).toContain(waits);
        expect(text('page-row:question')).not.toContain(t('status.waitingForYourResponse'));
        expect(text('page-queue')).toBe('');
        expect(page.findByTestId('user-action-prompt-card')).toBeNull();
        expect(text('page-composer')).not.toContain(waits);
        expect(tray()).toBeTruthy();

        // Both answered: no tray at all.
        await act(() => publish([question, permission]));
        await settle();
        expect(text('page-row:permission')).toContain('Allow once');
        expect(text('page-row:permission')).toContain(waits);
        expect(text('page-row:permission')).not.toContain(t('status.waitingForYourResponse'));
        expect(text('page-queue')).toBe('');
        expect(tray()).toBeNull();
        // Nor its cap, whose negative margin would move the text line.
        expect(page.findByTestId('agentInput.permissionRequests.fixed')).toBeNull();

        // The agent refused the question's answer: it asks again, in both places, and says why.
        await act(() => publish([{ ...question, status: 'discarded', discardedAt: 3, discardedReason: 'question_answer_mismatch' }, permission]));
        await settle();
        expect(text('page-row:question')).toContain(t('status.waitingForYourResponse'));
        expect(text('page-row:question')).not.toContain(waits);
        expect(tray()).toBeTruthy();
        expect(text('page-queue')).toContain(t('errors.questionAnswerMismatch'));
        await page.unmount();
    });

    describe('once the computer is offline and its Session inactive', () => {
        const PLAN = { tool: 'ExitPlanMode', kind: 'user_action' as const, arguments: { plan: 'Ship it' }, createdAt: 1, turnId: 'turn-1' };
        const CONFIRMATION = { tool: 'Happier Action confirmation', kind: 'user_action' as const, source: 'happier_action' as const, createdAt: 1, turnId: 'turn-1',
            arguments: { actionId: 'session.title.set', preview: { summary: 'Rename it' }, sessionId: SESSION_ID, turnId: 'turn-1' } };
        const REQUESTS = { permission: PERMISSION, question: QUESTION, plan: PLAN, confirmation: CONFIRMATION };
        const KEPT = [
            ['permission', () => 'Allow once', { nativeChoice: { requirementId: 'permission', choiceId: 'once' } }],
            ['question', () => 'Internal track', { approved: true, requestCreatedAt: 1, answers: { 'Which build?': ['Internal track'] } }],
            ['plan', () => t('tools.exitPlanMode.approve'), { approved: true }],
            ['confirmation', () => t('common.yes'), { approved: true }],
        ] as const;
        const waits = () => t('session.pendingMessages.answerWaitsForComputer');

        beforeEach(async () => {
            const { storage } = await import('@/sync/domains/state/storageStore');
            const { sync } = await import('@/sync/sync');
            await import('@/components/tools/shell/views/ToolInlineBody');
            await act(() => sync.refreshMachines());
            storage.getState().applySessions([createSessionFixture({ id: SESSION_ID, serverId: home.homes.a!.id, active: false, encryptionMode: 'e2ee',
                metadata: { machineId: 'cloud', path: '/work', host: 'cloud', homeDir: '/home/happier' },
                agentState: AgentStateSchema.parse({ requests: REQUESTS }) })]);
            await publish(KEPT.map(([id, , answer], index) => ({ localId: String(index).repeat(32),
                content: { t: 'plain', v: { id, turnId: 'turn-1', ...answer } } })));
        });

        it.each(KEPT)('still shows the kept answer to the %s on its call, in the transcript and opened', async (id, answer) => {
            const { storage } = await import('@/sync/domains/state/storageStore');
            const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
            const { useSessionMachineReachability } = await import('@/components/sessions/model/useSessionMachineReachability');
            const { deriveTranscriptInteractionFromSession } = await import('@/utils/sessions/deriveTranscriptInteraction');
            const { ToolTimelineRow } = await import('@/components/tools/shell/views/ToolTimelineRow');
            const { ToolView } = await import('@/components/tools/shell/views/ToolView');
            const { SessionMessageDetailsView } = await import('@/components/sessions/transcript/details/SessionMessageDetailsView');
            const serverId = home.homes.a!.id;
            const session = storage.getState().sessions[SESSION_ID]!;
            const { tool: name, arguments: input, createdAt, ...request } = REQUESTS[id];
            const message = createToolCallMessageFixture({ id: 'row', createdAt, tool: { name, input, permission: { id, status: 'pending', ...request } } });
            const call = { tool: message.tool, metadata: null, messageId: message.id, sessionId: SESSION_ID, serverId };
            // The chat gives its rows the computer's reach, as the opened call reads it itself.
            function Chat(props: React.PropsWithChildren) {
                const { machineReachability } = useSessionMachineReachability(SESSION_ID, serverId);
                return <AppSessionTranscriptSourceProvider sessionId={SESSION_ID} serverId={serverId}
                    interaction={deriveTranscriptInteractionFromSession(session, machineReachability)}>{props.children}</AppSessionTranscriptSourceProvider>;
            }
            for (const view of [<Chat key="row"><ToolTimelineRow {...call} /></Chat>, <Chat key="card"><ToolView {...call} /></Chat>,
                // A yes/no confirmation is asked and answered on its card only; opened, its call shows what was sent.
                ...(id === 'confirmation' ? [] : [
                    <SessionMessageDetailsView key="opened" sessionId={SESSION_ID} session={session} message={message} showComposer={false} />])]) {
                const screen = await renderScreen(<AppPaneProvider>{view}</AppPaneProvider>);
                await vi.waitFor(async () => {
                    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
                    expect(screen.getTextContent(), String(view.key)).toContain(answer());
                });
                expect(screen.getTextContent().split(waits()), String(view.key)).toHaveLength(2);
                await screen.unmount();
            }
        });

        it('still shows on a worker in Needs you the kept answers it lists', async () => {
            const { WorkNeedsYouCard } = await import('@/components/sessions/work/WorkNeedsYouCard');
            const item = { key: 'worker', title: 'Builder', agentId: null, status: { word: 'Question' } } as unknown as React.ComponentProps<typeof WorkNeedsYouCard>['item'];
            const card = await renderScreen(<AppPaneProvider><WorkNeedsYouCard item={item} onOpen={() => {}} sessionId={SESSION_ID} serverId={home.homes.a!.id} /></AppPaneProvider>);
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
            // An inactive Session lists its questions, plans and confirmations; its permissions come back with the computer.
            for (const [, answer] of KEPT.slice(1)) expect(card.getTextContent()).toContain(answer());
            expect(card.getTextContent().split(waits())).toHaveLength(4);
            await card.unmount();
        });
    });

    it('counts and heads only what is still unanswered on a worker in Needs you', async () => {
        const { WorkNeedsYouCard } = await import('@/components/sessions/work/WorkNeedsYouCard');
        const question = { localId: 'a'.repeat(32), content: { t: 'plain', v: { id: 'question', turnId: 'turn-1', approved: true, requestCreatedAt: 1, answers: { 'Which build?': ['Sideload'] } } } };
        const permission = { localId: 'b'.repeat(32), content: { t: 'plain', v: { id: 'permission', turnId: 'turn-1', nativeChoice: { requirementId: 'permission', choiceId: 'once' } } } };
        const item = { key: 'worker', title: 'Builder', agentId: null, status: { word: 'Question' } } as unknown as React.ComponentProps<typeof WorkNeedsYouCard>['item'];
        const card = await renderScreen(<AppPaneProvider><WorkNeedsYouCard item={item} onOpen={() => {}} sessionId={SESSION_ID} serverId={home.homes.a!.id} /></AppPaneProvider>);
        expect(card.getTextContent()).toContain(t('sessionWork.needsYou.questions', { count: 1 }));
        await act(() => publish([question]));
        expect(card.getTextContent()).not.toContain(t('sessionWork.needsYou.questions', { count: 1 }));
        expect(card.getTextContent()).toContain(t('sessionWork.needsYou.permissions', { count: 1 }));
        await act(() => publish([question, permission]));
        expect(card.getTextContent()).not.toContain(t('sessionWork.needsYou.permissions', { count: 1 }));
        expect(card.getTextContent()).toContain('Sideload');
        await act(() => publish(null));
        expect(card.getTextContent()).toContain(t('sessionWork.needsYou.questions', { count: 1 }));
        await card.unmount();
    });

    it('no longer asks in the composer tray, which counts and sends only the questions still open', async () => {
        await import('@/components/tools/shell/views/ToolInlineBody');
        const { QuestionTraySpecimen } = await import('@/components/dev/questionTray/QuestionTraySpecimen');
        const waiting = await renderScreen(<AppPaneProvider><QuestionTraySpecimen scene="waiting" roomPx={600} /></AppPaneProvider>);
        await vi.waitFor(async () => {
            await act(async () => { await Promise.resolve(); });
            expect(waiting.getTextContent()).toContain(t('session.pendingMessages.answerWaitsForComputer'));
        });
        expect(waiting.findByTestId('user-action-prompt-card.waits')).toBeNull();
        expect(waiting.findByTestId('ask-user-question.submit')).toBeNull();
        await waiting.unmount();
        const open = await renderScreen(<AppPaneProvider><QuestionTraySpecimen scene="note" roomPx={600} /></AppPaneProvider>);
        expect(open.findByTestId('user-action-prompt-card.waits')).toBeTruthy();
        expect(open.findByTestId('ask-user-question.submit')).toBeTruthy();
    });

    it.each(['permission', 'question'] as const)('says on the open %s that its computer sleeps, and that an answer wakes it only where the Home says so', async (card) => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { sync } = await import('@/sync/sync');
        // The Home lists the computer; whether it sleeps arrives as a push after that read.
        await act(() => sync.refreshMachines());
        let activeAt = Date.now();
        const machine = (online: boolean, managedInputRuntime: Parameters<typeof createAnsweredMachineFixture>[0]['managedInputRuntime']) => act(async () => {
            storage.getState().applyMachines([createAnsweredMachineFixture({ id: 'cloud', active: online, activeAt: ++activeAt, managedInputRuntime })],
                false, { sourceServerId: home.homes.a!.id });
        });
        const asleep = { state: 'asleep', nativeReady: false, wakeState: 'asleep' } as const;
        const wakes = t('session.pendingMessages.answerWakesComputer');
        const waits = t('session.pendingMessages.answerWaitsForSleepingComputer');
        const nextStep = t('tools.askUserQuestion.hintNextStep');

        await machine(false, { ...asleep, asleepWake: 'onSend' });
        const screen = await render(card);
        expect(screen.getTextContent()).toContain(wakes);
        expect(screen.getTextContent()).not.toContain(nextStep);
        expect(buttons(screen).length).toBeGreaterThan(0);

        // Its owner switched that off, only its managing computer can start it, or an older Home doesn't say.
        for (const asleepWake of ['off', 'waitsForController', undefined] as const) {
            await machine(false, { ...asleep, wakeState: asleepWake === 'waitsForController' ? 'asleep' : null, ...(asleepWake ? { asleepWake } : {}) });
            expect(screen.getTextContent()).toContain(waits);
            expect(screen.getTextContent()).not.toContain(wakes);
            expect(screen.getTextContent()).not.toContain(nextStep);
        }

        // Awake again: neither line stands, and the agent does pick the answer up at its next step.
        await machine(true, { state: null, nativeReady: true, wakeState: null });
        expect(screen.getTextContent()).not.toContain(waits);
        expect(screen.getTextContent()).not.toContain(wakes);
        if (card === 'question') expect(screen.getTextContent()).toContain(nextStep);

        // Answered: only the kept answer speaks.
        await machine(false, { ...asleep, asleepWake: 'onSend' });
        expect(screen.getTextContent()).toContain(wakes);
        await act(() => publish({ content: { t: 'plain', v: card === 'permission'
            ? { id: 'permission', turnId: 'turn-1', nativeChoice: { requirementId: 'permission', choiceId: 'once' } }
            : { id: 'question', turnId: 'turn-1', approved: true, requestCreatedAt: 1, answers: { 'Which build?': ['Sideload'] } } } }));
        expect(screen.getTextContent()).toContain(t('session.pendingMessages.answerWaitsForComputer'));
        expect(screen.getTextContent()).not.toContain(wakes);
    });

    it('keeps an answer to another turn of the same request out of the card', async () => {
        await publish({ content: { t: 'plain', v: { id: 'permission', turnId: 'turn-0', nativeChoice: { requirementId: 'permission', choiceId: 'once' } } } });
        expect(buttons(await render('permission'))).toHaveLength(2);
    });
});
