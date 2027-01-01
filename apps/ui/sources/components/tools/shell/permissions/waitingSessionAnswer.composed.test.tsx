import React from 'react';
import { View } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PENDING_NATIVE_ANSWER_REQUESTED_ACTION } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { SessionUserActionAnswerRpcParamsV1Schema } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { createDeferred, createSessionAccessFixture, createSessionFixture, createSessionViewerFixture, makeToolCall, makeToolViewProps, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionMessagesFixture, createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { createAnsweredMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { createPendingQueueEncryption, getSessionEncryptionOrThrow } from '@/sync/engine/pending/pendingQueueV2.testHelpers';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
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

const deviceType = vi.hoisted(() => ({ current: 'desktop' as 'desktop' | 'phone' }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/platform/responsive')>()), useDeviceType: () => deviceType.current }));

const SESSION_ID = 'waiting-answer';
const PERMISSION = { tool: 'Read', kind: 'permission' as const, arguments: { file_path: 'a.ts' }, createdAt: 1, turnId: 'turn-1',
    nativeChoices: { requirementId: 'permission', source: 'agent', choices: [
        { id: 'once', label: 'Allow once', decision: 'approved' as const, scope: 'once' as const, response: { approved: true } },
        { id: 'no', label: 'Reject', decision: 'denied' as const, scope: 'once' as const, response: { approved: false } },
    ] } };
const QUESTION_INPUT = { questions: [{ header: 'Build', question: 'Which build?', multiSelect: false,
    options: [{ label: 'Internal track', description: '' }, { label: 'Sideload', description: '' }] }] };
const SECOND_INPUT = { questions: [{ header: 'Release notes', question: 'Where are the notes?', multiSelect: false,
    options: [{ label: 'In the wiki', description: '' }, { label: 'In the repository', description: '' }] }] };
const QUESTION = { tool: 'AskUserQuestion', kind: 'user_action' as const, arguments: QUESTION_INPUT, createdAt: 1, turnId: 'turn-1' };

/** The words one part of the page shows. */
function readText(node: ReactTestInstance | string | null): string {
    if (node === null || typeof node === 'string') return node ?? '';
    return node.children.map(readText).join('');
}

let home: Awaited<ReturnType<typeof serveSessionActionHome>>;
/** What the Home keeps in the Session's queue, for a reader that asks it. */
let homeKeeps: readonly Record<string, unknown>[] = [];
let homeVersion = 2;
let queueReads = 0;
let queueReply: ReturnType<typeof createDeferred<Response>> | undefined;
/** Holds back, or replaces, what the Home says of its computers. */
let machinesReply: Promise<Response> | undefined;

describe('an answer the Home keeps until the computer is back', () => {
    beforeEach(async () => {
        homeKeeps = [];
        homeVersion = 2;
        queueReads = 0;
        queueReply = undefined;
        machinesReply = undefined;
        home = await serveSessionActionHome({
            homes: [{ key: 'a', serverUrl: 'https://home-a.example.test', accountId: 'alice', profile: { name: 'Alice' } }],
            route: ({ path }) => {
                if (path === `/v2/sessions/${SESSION_ID}/pending`) {
                    queueReads += 1;
                    return queueReply?.promise ?? Response.json({ pendingVersion: homeVersion, pending: homeKeeps });
                }
                return path === '/v1/machines' ? machinesReply ?? Response.json([createPlainMachineRowFixture({ id: 'cloud', accountId: 'alice',
                machine: createAnsweredMachineFixture({ id: 'cloud', active: false, activeAt: 1 }) })]) : undefined;
            },
        });
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().applySessions([createSessionFixture({ id: SESSION_ID, serverId: home.homes.a!.id, active: true, encryptionMode: 'e2ee',
            metadata: { machineId: 'cloud', path: '/work', host: 'cloud', homeDir: '/home/happier' },
            agentState: AgentStateSchema.parse({ requests: { permission: PERMISSION, question: QUESTION } }) })]);
    });
    afterEach(async () => {
        queueReply?.resolve(Response.json({ pendingVersion: homeVersion, pending: homeKeeps }));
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
    async function render(card: 'permission' | 'question', input: Record<string, unknown> = QUESTION_INPUT,
        viewer?: ServerAccountScopeLifetime | null) {
        const { SessionViewerSourceAccountScopeProvider } = await import('@/components/sessions/viewer/SessionViewerSourceAccountScope');
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const { PermissionFooter } = await import('./PermissionFooter');
        const { AskUserQuestionView } = await import('@/components/tools/renderers/workflow/AskUserQuestionView');
        const serverId = home.homes.a!.id;
        function Viewer({ children }: React.PropsWithChildren) {
            return viewer !== undefined
                ? <SessionViewerSourceAccountScopeProvider accountLifetime={viewer}>{children}</SessionViewerSourceAccountScopeProvider> : <>{children}</>;
        }
        return await afterFirstRead(await renderScreen(<AppPaneProvider><Viewer><AppSessionTranscriptSourceProvider sessionId={SESSION_ID} serverId={serverId}>
            {card === 'permission'
                ? <PermissionFooter sessionId={SESSION_ID} serverId={serverId} toolName="Read" toolInput={PERMISSION.arguments}
                    permission={{ id: 'permission', status: 'pending', turnId: 'turn-1', requestCreatedAt: 1, nativeChoices: PERMISSION.nativeChoices }} />
                : <AskUserQuestionView {...makeToolViewProps(makeToolCall({ name: 'AskUserQuestion', state: 'running', input,
                    permission: { id: 'question', status: 'pending', turnId: 'turn-1' } }), { sessionId: SESSION_ID, serverId })} />}
        </AppSessionTranscriptSourceProvider></Viewer></AppPaneProvider>));
    }
    /** What the person could press to answer: the buttons, and the question's choices. */
    const answerable = (screen: Awaited<ReturnType<typeof renderScreen>>) => screen.findAll(node => typeof node.type === 'string'
        && /^(ask-user-question\.(option|dismiss|submit)|permission-footer)/.test(node.props.testID ?? '')
        && node.props.disabled !== true && typeof node.props.onPress === 'function');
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

    /** Its queue was read once: until then no card takes an answer. A page that asks nothing never reads it. */
    async function afterFirstRead<Screen>(screen: Screen): Promise<Screen> {
        const { storage } = await import('@/sync/domains/state/storageStore');
        if (queueReply || machinesReply) return screen;
        const turn = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        const read = () => {
            const queue = storage.getState().sessionPending[SESSION_ID];
            return queue?.isLoaded === true || queue?.readState === 'error';
        };
        for (let turns = 0; turns < 20 && !read(); turns += 1) await turn();
        if (queueReads > 0) await vi.waitFor(async () => { await turn(); expect(read()).toBe(true); });
        return screen;
    }

    /** The call's row, the queue below it and the composer with its tray, as one Session page shows them. */
    async function renderPage(twoQuestions = false) {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const { useSessionTranscriptSource } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
        const { ToolTimelineRow } = await import('@/components/tools/shell/views/ToolTimelineRow');
        const { AgentInput } = await import('@/components/sessions/agentInput/AgentInput');
        const { projectPendingTranscriptItems } = await import('@/components/sessions/transcript/items/projectPendingTranscriptItems');
        const { PendingMessagesTranscriptBlock } = await import('@/components/sessions/pending/PendingMessagesTranscriptBlock');
        const { useSessionPendingMessages } = await import('@/sync/store/hooks');
        const { listComposerTrayQuestions } = await import('@/components/tools/renderers/workflow/askUserQuestionCardState');
        const serverId = home.homes.a!.id;
        const messages = [
            createToolCallMessageFixture({ id: 'question-row', createdAt: 2, tool: { name: 'AskUserQuestion', input: QUESTION_INPUT,
                permission: { id: 'question', status: 'pending', kind: 'user_action', turnId: 'turn-1', requestCreatedAt: 1 } } }),
            twoQuestions
                ? createToolCallMessageFixture({ id: 'second-question-row', createdAt: 3, tool: { name: 'AskUserQuestion', input: SECOND_INPUT,
                    permission: { id: 'second-question', status: 'pending', kind: 'user_action', turnId: 'turn-1', requestCreatedAt: 2 } } })
                : createToolCallMessageFixture({ id: 'read-row', createdAt: 1, tool: { name: 'Read', input: PERMISSION.arguments,
                    permission: { id: 'permission', status: 'pending', kind: 'permission', turnId: 'turn-1', requestCreatedAt: 1, nativeChoices: PERMISSION.nativeChoices } } }),
        ].sort((a, b) => a.createdAt - b.createdAt);
        const messagesById = Object.fromEntries(messages.map(message => [message.id, message]));
        const messageIdsOldestFirst = messages.map(message => message.id);
        storage.setState({ sessionMessages: { ...storage.getState().sessionMessages,
            [SESSION_ID]: createSessionMessagesFixture({ messageIdsOldestFirst, messagesById, isLoaded: true }) } });
        function Page() {
            const source = useSessionTranscriptSource();
            const { permissionRequests, userActionRequests } = source.usePendingRequests();
            const interaction = source.useInteraction();
            const queue = useSessionPendingMessages(SESSION_ID);
            const questions = React.useMemo(() => listComposerTrayQuestions(userActionRequests, interaction), [interaction, userActionRequests]);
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
                    permissionRequests={permissionRequests} questionRequests={questions}
                    canApprovePermissions={interaction.canApprovePermissions} permissionDisabledReason={interaction.permissionDisabledReason} /></View>
            </>;
        }
        return await afterFirstRead(await renderScreen(<AppPaneProvider><AppSessionTranscriptSourceProvider sessionId={SESSION_ID} serverId={serverId}><Page /></AppSessionTranscriptSourceProvider></AppPaneProvider>));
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
        expect(text('page-row:question').split('Which build?')).toHaveLength(2);
        expect(text('page-row:question')).toContain(t('tools.askUserQuestion.answeringBelow'));
        expect(text('page-row:question')).not.toContain(t('status.waitingForYourResponse'));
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
        expect(text('page-row:question').split('Which build?')).toHaveLength(2);
        expect(text('page-row:question')).toContain(t('tools.askUserQuestion.answeringBelow'));
        expect(text('page-row:question')).not.toContain(t('status.waitingForYourResponse'));
        expect(text('page-row:question')).not.toContain(waits);
        expect(tray()).toBeTruthy();
        expect(text('page-queue')).toContain(t('errors.questionAnswerMismatch'));
        await page.unmount();
    });

    it('does not ask again or show Held while the retained answer opens on the Session page', async () => {
        await import('@/components/tools/shell/views/ToolInlineBody');
        const encryption = await createPendingQueueEncryption({ sessionId: SESSION_ID });
        const c = await socketRpcCodec.encodeParams(
            { mode: 'e2ee', cipher: getSessionEncryptionOrThrow({ encryption, sessionId: SESSION_ID }) },
            { id: 'question', turnId: 'turn-1', approved: true, requestCreatedAt: 1, answers: { 'Which build?': ['Internal track'] } },
            { method: `${SESSION_ID}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`, callId: 'a'.repeat(32) },
        );
        const row = { content: { t: 'encrypted', c } };
        await publish(row);
        const page = await renderPage();
        const text = (testID: string) => readText(page.findByTestId(testID));
        const tray = () => page.findByTestId('agentInput.permissionRequests.chrome');
        const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        try {
            await settle();
            expect(text('page-queue')).toContain(t('common.loading'));
            expect(text('page-queue')).not.toContain(t('session.pendingMessages.deliveryStatus.held'));
            expect(text('page-row:question')).not.toContain(t('tools.askUserQuestion.answeringBelow'));
            expect(tray()).toBeNull();

            await act(() => publish(row, encryption));
            await settle();
            expect(text('page-row:question')).toContain('Internal track');
            expect(text('page-row:question')).toContain(t('session.pendingMessages.answerWaitsForComputer'));
            expect(text('page-queue')).toBe('');
            expect(tray()).toBeTruthy(); // The unrelated permission is available again.
            expect(page.findByTestId('user-action-prompt-card')).toBeNull();
        } finally {
            await page.unmount();
        }
    });

    it('gives a person who can only read one whole question and one whole permission, each with its reason', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        await import('@/components/tools/shell/views/ToolInlineBody');
        const session = storage.getState().sessions[SESSION_ID]!;
        storage.getState().applySessions([{ ...session, access: { ...session.access!, level: 'view',
            capabilities: { ...session.access!.capabilities, submitAgentInput: false, approveRuntimePermissions: false } } }]);
        const page = await renderPage();
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        const text = (testID: string) => readText(page.findByTestId(testID));
        const waits = t('session.sharing.permissionApprovalsDisabledTitle');
        const reason = t('session.sharing.permissionApprovalsDisabledReadOnly');

        // The question stands in its own row alone; the composer has no second, disabled form of it.
        // It waits for an answer, and whoever can steer may give it; only the permission takes an approval.
        expect(text('page-row:question')).not.toContain(waits);
        for (const words of ['Which build?', t('session.sharing.questionWaitsForAnswer'), t('session.sharing.questionAnswerReadOnly')]) expect(text('page-row:question').split(words), words).toHaveLength(2);
        expect(page.findByTestId('user-action-prompt-card')).toBeNull();
        // The permission stands above the composer; its row only names the wait.
        expect(text('page-row:permission')).toContain(waits);
        expect(text('page-composer').split(reason)).toHaveLength(2);
        for (const words of [t('status.waitingForYourResponse'), t('tools.askUserQuestion.answeringBelow')]) {
            expect(page.getTextContent()).not.toContain(words);
        }
        await page.unmount();
    });

    it('leaves the question and its wait to the tray on a phone, where the row is right above it', async () => {
        await import('@/components/tools/shell/views/ToolInlineBody');
        deviceType.current = 'phone';
        try {
            const page = await renderPage();
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
            const row = readText(page.findByTestId('page-row:question'));
            expect(row).toContain(t('tools.askUserQuestion.answeringBelow'));
            expect(row).not.toContain('Which build?');
            expect(row).not.toContain(t('status.waitingForYourResponse'));
            expect(readText(page.findByTestId('page-composer'))).toContain('Which build?');
            await page.unmount();
        } finally { deviceType.current = 'desktop'; }
    });

    describe('once the computer is offline and its Session inactive', () => {
        const PLAN = { tool: 'ExitPlanMode', kind: 'user_action' as const, arguments: { plan: 'Ship it' }, createdAt: 1, turnId: 'turn-1' };
        const CONFIRMATION = { tool: 'Happier Action confirmation', kind: 'user_action' as const, source: 'happier_action' as const, createdAt: 1, turnId: 'turn-1',
            arguments: { actionId: 'session.title.set', preview: { summary: 'Rename it' }, sessionId: SESSION_ID, turnId: 'turn-1' } };
        const REQUESTS = { permission: PERMISSION, question: QUESTION, plan: PLAN, confirmation: CONFIRMATION };
        const KEPT = [
            ['permission', () => 'Allow once', { requestCreatedAt: 1, nativeChoice: { requirementId: 'permission', choiceId: 'once' } }],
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
            homeKeeps = KEPT.map(([id, , answer], index) => ({ localId: String(index).repeat(32), position: index, createdAt: 2, updatedAt: 2,
                messageRole: 'user', authorAccountId: 'alice', requestedAction: { v: 3, kind: 'respond_to_agent' }, status: 'queued',
                content: { t: 'plain', v: { id, turnId: 'turn-1', ...answer } } }));
            await publish(homeKeeps);
        });

        it('keeps the chosen answer on the question through the reconnect before delivery', async () => {
            const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
            const { AskUserQuestionView } = await import('@/components/tools/renderers/workflow/AskUserQuestionView');
            const { storage } = await import('@/sync/domains/state/storageStore');
            const { sync } = await import('@/sync/sync');
            const serverId = home.homes.a!.id;
            const permission = { id: 'question', turnId: 'turn-1', requestCreatedAt: 1, kind: 'user_action' as const };
            const running = makeToolCall({ name: QUESTION.tool, input: QUESTION_INPUT, state: 'running',
                permission: { ...permission, status: 'pending' } });
            const interrupted = { ...running, state: 'error' as const, completedAt: 3,
                permission: { ...permission, status: 'canceled' as const } };
            const page = (tool: typeof running) => <AppPaneProvider>
                <AppSessionTranscriptSourceProvider sessionId={SESSION_ID} serverId={serverId}>
                    <AskUserQuestionView {...makeToolViewProps(tool, { sessionId: SESSION_ID, serverId })} />
                </AppSessionTranscriptSourceProvider>
            </AppPaneProvider>;
            const screen = await renderScreen(page(running));
            const expectWaiting = () => {
                expect(screen.getTextContent()).toContain('Internal track');
                expect(screen.getTextContent()).toContain(waits());
                expect(screen.findByTestId('ask-user-question.withdrawn')).toBeNull();
            };
            await vi.waitFor(expectWaiting);

            // The computer reconnects and publishes the interrupted call before consuming the Home's queued answer.
            machinesReply = Promise.resolve(Response.json([createPlainMachineRowFixture({ id: 'cloud', accountId: 'alice',
                machine: createAnsweredMachineFixture({ id: 'cloud', active: true, activeAt: Date.now() }) })]));
            await act(() => sync.refreshMachines());
            const session = storage.getState().sessions[SESSION_ID]!;
            await act(async () => storage.getState().applySessions([{ ...session,
                agentState: AgentStateSchema.parse({ requests: { permission: PERMISSION } }) }]));
            await screen.update(page(running));
            expectWaiting();
            await screen.update(page(interrupted));
            expectWaiting();

            // The same occurrence records the answer, then the Home removes the queued copy.
            await screen.update(page({ ...running, state: 'completed', completedAt: 4, permission: { ...permission,
                status: 'approved', questionAnswer: { answers: { 'Which build?': ['Internal track'] } } } }));
            homeKeeps = homeKeeps.filter(row => row.position !== 1);
            await act(() => publish(homeKeeps));
            expect(screen.getTextContent()).toContain('Internal track');
            expect(screen.getTextContent()).not.toContain(waits());
            await screen.unmount();
        });

        it.each(KEPT)('keeps the unsent answer to the %s on its call once the agent stopped waiting, and says so once', async (id, answer) => {
            const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
            const { ToolTimelineRow } = await import('@/components/tools/shell/views/ToolTimelineRow');
            const { ToolView } = await import('@/components/tools/shell/views/ToolView');
            const serverId = home.homes.a!.id;
            const { tool: name, arguments: input, createdAt, ...request } = REQUESTS[id];
            const message = createToolCallMessageFixture({ id: 'row', createdAt, tool: { name, input, state: 'error', completedAt: 3,
                permission: { id, status: 'canceled', requestCreatedAt: createdAt, ...request } } });
            const call = { tool: message.tool, metadata: null, messageId: message.id, sessionId: SESSION_ID, serverId };
            const views = [['row', <ToolTimelineRow key="row" {...call} />], ['card', <ToolView key="card" {...call} />]] as const;
            async function read(view: React.ReactElement) {
                const screen = await renderScreen(<AppPaneProvider><AppSessionTranscriptSourceProvider sessionId={SESSION_ID} serverId={serverId}>
                    {view}</AppSessionTranscriptSourceProvider></AppPaneProvider>);
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
                const text = screen.getTextContent();
                await screen.unmount();
                return text;
            }
            const unsent = t('session.pendingMessages.answerNoLongerAwaited');
            homeKeeps = homeKeeps.map((row, index) => ({ ...row, status: 'discarded', discardedAt: 3, discardedReason: 'permission_request_not_found',
                content: { t: 'plain', v: { id: KEPT[index]![0], turnId: 'turn-1', requestCreatedAt: createdAt, ...KEPT[index]![2] } } }));
            await publish(homeKeeps);
            for (const [where, view] of views) {
                const text = await read(view);
                expect(text, where).toContain(answer());
                expect(text.split(unsent), where).toHaveLength(2);
                expect(text, where).not.toContain(t('approvals.status.canceled'));
                expect(text, where).not.toContain(waits());
                if (id === 'question') expect(text, where).toContain('Which build?');
            }
            // Somebody else's answer came first: this person's own stands beside it, with that reason.
            const overtaken = { ...call, tool: { ...message.tool, state: 'completed' as const, result: '', permission: { ...message.tool.permission!,
                status: 'approved' as const, ...(id === 'question' ? { questionAnswer: { answers: { 'Which build?': ['Sideload'] } } } : {}) } } };
            for (const [where, view] of [['row', <ToolTimelineRow key="row" {...overtaken} />], ['card', <ToolView key="card" {...overtaken} />]] as const) {
                const text = await read(view);
                expect(text, where).toContain(answer());
                expect(text.split(t('tools.askUserQuestion.anotherAnswerFirst')), where).toHaveLength(2);
                expect(text, where).not.toContain(unsent);
                if (id === 'question') expect(text, where).toContain('Sideload');
            }
            // Without an unsent answer the call says itself that it was canceled.
            homeKeeps = [];
            await publish(null);
            expect(await read(views[0][1])).not.toContain(unsent);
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

        it.each([
            ['Start', { choiceId: 'once' }, () => t('tools.exitPlanMode.approve'), true],
            ['Don\u2019t do this', { choiceId: 'no' }, () => t('session.planOutput.decline'), false],
            ['a written change', { choiceId: 'no', feedback: 'Open the sale on Saturday.' }, () => t('tools.exitPlanMode.requestChanges'), false],
        ] as const)('names %s while the agent\u2019s own offered answer to a plan waits', async (_name, choice, words, starts) => {
            const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
            const { ExitPlanToolView } = await import('@/components/tools/renderers/workflow/ExitPlanToolView');
            const serverId = home.homes.a!.id;
            // The Home keeps a native answer with the compatibility bit older computers need; it says nothing about the choice.
            await publish([{ ...homeKeeps[2], content: { t: 'plain', v: { id: 'plan', turnId: 'turn-1', approved: false, requestCreatedAt: 1,
                nativeChoice: { requirementId: 'permission', ...choice } } } }]);
            const screen = await renderScreen(<AppPaneProvider><AppSessionTranscriptSourceProvider sessionId={SESSION_ID} serverId={serverId}>
                <ExitPlanToolView {...makeToolViewProps(makeToolCall({ name: 'ExitPlanMode', state: 'running', input: PLAN.arguments,
                    permission: { id: 'plan', status: 'pending', kind: 'user_action', turnId: 'turn-1', nativeChoices: PERMISSION.nativeChoices } }),
                { sessionId: SESSION_ID, serverId })} />
            </AppSessionTranscriptSourceProvider></AppPaneProvider>);
            await vi.waitFor(async () => {
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
                expect(screen.getTextContent()).toContain(`${t('tools.askUserQuestion.answered')}: ${words()}`);
            });
            expect(screen.getTextContent().includes(t('session.planOutput.startQueued'))).toBe(starts);
        });

        it.each([
            ['names it by the choices the plan offered', PERMISSION.nativeChoices, true],
            ['names no answer when the choices are gone', undefined, false],
        ] as const)('says of an unsent native answer to a plan that it was not sent, and %s', async (_name, nativeChoices, names) => {
            const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
            const { ExitPlanToolView } = await import('@/components/tools/renderers/workflow/ExitPlanToolView');
            const serverId = home.homes.a!.id;
            await publish([{ ...homeKeeps[2], status: 'discarded', discardedAt: 3, discardedReason: 'permission_request_not_found',
                content: { t: 'plain', v: { id: 'plan', turnId: 'turn-1', approved: false, requestCreatedAt: 1,
                    nativeChoice: { requirementId: 'permission', choiceId: 'once' } } } }]);
            const screen = await renderScreen(<AppPaneProvider><AppSessionTranscriptSourceProvider sessionId={SESSION_ID} serverId={serverId}>
                <ExitPlanToolView {...makeToolViewProps(makeToolCall({ name: 'ExitPlanMode', state: 'error', input: PLAN.arguments,
                    permission: { id: 'plan', status: 'canceled', kind: 'user_action', turnId: 'turn-1', requestCreatedAt: 1, ...(nativeChoices ? { nativeChoices } : {}) } }),
                { sessionId: SESSION_ID, serverId })} />
            </AppSessionTranscriptSourceProvider></AppPaneProvider>);
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
            const text = screen.getTextContent();
            expect(text.split(t('session.pendingMessages.answerNoLongerAwaited'))).toHaveLength(2);
            expect(text.includes(t('tools.exitPlanMode.approve'))).toBe(names);
            expect(text).not.toContain(t('session.planOutput.decline'));
        });

        it('still shows on a worker in Needs you the kept answers it lists', async () => {
            const { WorkNeedsYouCard } = await import('@/components/sessions/work/WorkNeedsYouCard');
            const item = { key: 'worker', title: 'Builder', agentId: null, status: { word: 'Question' } } as unknown as React.ComponentProps<typeof WorkNeedsYouCard>['item'];
            const card = await renderScreen(<AppPaneProvider><WorkNeedsYouCard item={item} onOpen={() => {}} sessionId={SESSION_ID} serverId={home.homes.a!.id} /></AppPaneProvider>);
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
            for (const [, answer] of KEPT) expect(card.getTextContent()).toContain(answer());
            expect(card.getTextContent().split(waits())).toHaveLength(5);
            await card.unmount();
        });
    });

    describe('before an answer, while the Session is inactive', () => {
        const PLAN = { tool: 'ExitPlanMode', kind: 'user_action' as const, arguments: { plan: 'Ship it' }, createdAt: 1, turnId: 'turn-1' };
        const waits = () => t('session.pendingMessages.answerWaitsForComputer');
        const notGranted = () => t('session.sharing.permissionApprovalsDisabledNotGranted');
        type SessionInput = Parameters<typeof createSessionFixture>[0];

        /** Its computer is off, unless `online`: then only the Session's own process ended. */
        async function goInactive(session: SessionInput = {}, online = false, requests: Record<string, unknown> = { permission: PERMISSION, question: QUESTION }) {
            const { storage } = await import('@/sync/domains/state/storageStore');
            const { sync } = await import('@/sync/sync');
            await import('@/components/tools/shell/views/ToolInlineBody');
            await act(() => sync.refreshMachines());
            await act(async () => {
                if (online) storage.getState().applyMachines([createAnsweredMachineFixture({ id: 'cloud', active: true, activeAt: Date.now() })],
                    false, { sourceServerId: home.homes.a!.id });
                storage.getState().applySessions([createSessionFixture({ id: SESSION_ID, serverId: home.homes.a!.id, active: false, encryptionMode: 'e2ee',
                    metadata: { machineId: 'cloud', path: '/work', host: 'cloud', homeDir: '/home/happier' },
                    agentState: AgentStateSchema.parse({ requests }), ...session })]);
            });
        }
        const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        /** Chooses the question's first answer; only then can it be sent. */
        const choose = (screen: Awaited<ReturnType<typeof render>>) => act(async () => {
            screen.findHostByTestId('ask-user-question.option:0:0')?.props.onPress?.({ stopPropagation: () => {} });
        });
        /** The permission's two choices, or what sends the question. */
        const choices = (screen: Awaited<ReturnType<typeof render>>) => buttons(screen).filter(node =>
            /Allow once|Reject/.test(readText(node)) || node.props.testID === 'ask-user-question.submit');

        it('can still be answered on its call and above the composer while the computer is off', async () => {
            await goInactive();
            const page = await renderPage();
            await settle();
            expect(readText(page.findByTestId('page-row:permission'))).toContain(t('session.transcriptNavigation.waitingForYou'));
            expect(readText(page.findByTestId('page-row:question'))).toContain(t('tools.askUserQuestion.answeringBelow'));
            const composer = readText(page.findByTestId('page-composer'));
            // One at a time: the question first, the permission after it.
            for (const text of ['Internal track', waits()]) expect(composer).toContain(text);
            expect(page.getTextContent()).not.toContain(notGranted());
            expect(page.getTextContent()).not.toContain(t('session.permissionUnreachable.detail'));
            await page.unmount();
            for (const card of ['permission', 'question'] as const) {
                const screen = await render(card);
                await choose(screen);
                expect(choices(screen), card).toHaveLength(card === 'permission' ? 2 : 1);
                expect(screen.getTextContent().split(waits()), card).toHaveLength(2);
                expect(screen.getTextContent(), card).not.toContain(t('tools.askUserQuestion.hintNextStep'));
                await screen.unmount();
            }
        });

        it('says before an answer that it waits for a resume once its computer was shut down', async () => {
            await goInactive({ metadata: { machineId: 'cloud', path: '/work', host: 'cloud', homeDir: '/home/happier', lifecycleState: 'stopped' } } as unknown as SessionInput);
            const screen = await render('question');
            await choose(screen);
            expect(choices(screen)).toHaveLength(1);
            expect(screen.getTextContent()).toContain(t('session.pendingMessages.answerWaitsForResume'));
            expect(screen.getTextContent()).not.toContain(waits());
        });

        it.each([
            ['its process ended on a computer that is reachable', {}, true],
            ['a person stopped it', { metadata: { machineId: 'cloud', path: '/work', host: 'cloud', homeDir: '/home/happier',
                sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 2 } } }, false],
            ['it is archived', { archivedAt: 5 }, false, () => t('tools.askUserQuestion.withdrawn')],
        ] as const)('stays closed, with the real reason, when %s', async (_why, session, online, reason = () => t('errors.sessionNotRunning')) => {
            await goInactive(session as unknown as SessionInput, online);
            for (const card of ['permission', 'question'] as const) {
                const screen = await render(card);
                await choose(screen);
                expect(choices(screen), card).toEqual([]);
                if (card === 'question') expect(screen.getTextContent()).toContain(reason());
                expect(screen.getTextContent(), card).not.toContain(notGranted());
                expect(screen.getTextContent(), card).not.toContain(waits());
                await screen.unmount();
            }
        });

        it.each([
            ['a person stopped the Session', { sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 2 } }, true],
            ['its computer was shut down', { lifecycleState: 'stopped' }, false],
            ['its computer was shut down and is on again', { lifecycleState: 'stopped' }, true],
        ])('waits for a resume, not for its computer, when after the answer was kept %s', async (_why, ended, online) => {
            await goInactive({ metadata: { machineId: 'cloud', path: '/work', host: 'cloud', homeDir: '/home/happier', ...ended } } as unknown as SessionInput, online);
            homeKeeps = [{ localId: '1'.repeat(32), position: 1, createdAt: 2, updatedAt: 2, messageRole: 'user', authorAccountId: 'alice', status: 'queued',
                requestedAction: { v: 3, kind: 'respond_to_agent' }, content: { t: 'plain', v: { id: 'question', turnId: 'turn-1', approved: true,
                    requestCreatedAt: 1, answers: { 'Which build?': ['Internal track'] } } } }];
            await publish(homeKeeps);
            const screen = await render('question');
            await settle();
            expect(screen.getTextContent()).toContain('Internal track');
            expect(screen.getTextContent()).toContain(t('session.pendingMessages.answerWaitsForResume'));
            expect(screen.getTextContent()).not.toContain(waits());
        });

        const LOST = { latestTurnId: 'turn-1', latestTurnStatus: 'failed', lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed',
            code: 'session_host_lost', source: 'stream_error', occurredAt: 2 } } as const satisfies SessionInput;
        const STOP = { metadata: { machineId: 'cloud', path: '/work', host: 'cloud', homeDir: '/home/happier',
            sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 2 } } } as unknown as SessionInput;
        const resumes = () => t('session.pendingMessages.answerWaitsForResume');
        const VIEWER = { latestFailureSeq: null, readState: { state: 'tracking', lastViewedSessionSeq: 1, unreadSince: null },
            relevance: { relevant: true, reasons: ['owned_by_me'] }, follow: { follows: false, notificationLevel: null },
            notification: { level: 'important', source: 'owner' }, attention: { needsAttention: true,
                reasons: ['permission_required', 'user_action_required'], primary: 'permission_required', presentation: 'full' } } as SessionInput['viewer'];

        it.each([
            // The answer starts it then, so the card promises no wait.
            { why: 'its process was lost and its computer is reachable', session: LOST, online: true, answered: ['question'] },
            { why: 'its process was lost and this person may not start it', session: { ...LOST, access: createSessionAccessFixture('edit'),
                viewer: { ...VIEWER!, follow: { follows: true, notificationLevel: null } } },
                online: true, answered: ['question'], says: resumes },
            { why: 'its process was lost and its computer is away', session: LOST, online: false, answered: ['question'], says: resumes },
            { why: 'only its computer is away', session: {}, online: false, answered: ['permission', 'question'], says: waits },
            { why: 'its turn failed for another reason', online: true, answered: [],
                session: { ...LOST, lastRuntimeIssue: { ...LOST.lastRuntimeIssue, code: 'provider_error' } } },
            { why: 'its turn was cancelled', session: { ...LOST, latestTurnStatus: 'cancelled' }, online: true, answered: [] },
            { why: 'it was stopped after its process was lost', session: { ...LOST, ...STOP }, online: true, answered: [] },
            { why: 'it was archived after its process was lost', session: { ...LOST, archivedAt: 5 }, online: false, answered: [] },
        ] as readonly { why: string; session: SessionInput; online: boolean; answered: readonly string[]; says?: () => string }[],
        )('agrees between list, card, Inbox and notification when $why', async ({ session, online, answered, says }) => {
            await goInactive({ viewer: VIEWER, ...session }, online);
            const { storage } = await import('@/sync/domains/state/storageStore');
            const { listPendingSessionRequests, withRequestsHeldByAwayMachine } = await import('@/sync/domains/session/pending/listPendingSessionRequests');
            const { applyInboxPendingRequestRead } = await import('@/activity/presentation/buildInboxSessionPresentation');
            const { planPendingNavigationRoute } = await import('@/activity/source/navigateToPendingRequest');
            const stored = storage.getState().sessions[SESSION_ID]!;
            const machineReachability = online ? 'reachable' as const : 'unreachable' as const;
            const requests = listPendingSessionRequests(withRequestsHeldByAwayMachine(stored, !online && stored.archivedAt == null), []);
            const details = { kind: 'available' as const, session: stored, machineReachability, messages: [], requests };
            const inbox = applyInboxPendingRequestRead({ candidate: { personalAttention: VIEWER!.attention } } as unknown as
                Parameters<typeof applyInboxPendingRequestRead>[0], details);
            const inboxIds = [...inbox.pendingPermissions, ...inbox.pendingUserActions].map(request => request.id);
            const page = await renderPage();
            await settle();
            const composer = readText(page.findByTestId('page-composer'));
            expect(composer.includes('Internal track'), 'composer').toBe(answered.includes('question'));
            await page.unmount();
            for (const card of ['permission', 'question'] as const) {
                const request = { permission: PERMISSION, question: QUESTION }[card];
                const listed = requests.some(({ id }) => id === card);
                const route = planPendingNavigationRoute({ details, nowMs: 20, target: { address: { serverId: home.homes.a!.id, sessionId: SESSION_ID },
                    requestId: card, requestKind: request.kind, requestClass: 'other', createdAt: 1 } });
                const screen = await render(card);
                await choose(screen);
                const open = answered.includes(card);
                expect(choices(screen).length > 0, `${card} card`).toBe(open);
                expect(inboxIds.includes(card), `${card} Inbox`).toBe(open);
                expect(route.kind === 'route' && route.state === 'pending', `${card} notification`).toBe(open);
                if (open) expect(listed, `${card} list`).toBe(true);
                if (card === 'permission') expect(listed, 'permission list').toBe(open);
                for (const text of [resumes(), waits()]) expect(screen.getTextContent().includes(text), `${card}: ${text}`).toBe(open && says?.() === text);
                await screen.unmount();
            }
        });

        const questions = { question: QUESTION, second: { ...QUESTION, arguments: { questions: [{ ...QUESTION_INPUT.questions[0]!, question: 'Which store?' }] } } };
        const kept = (id: string, position: number, answer: Record<string, unknown>) => ({ localId: String(position).repeat(32), position,
            createdAt: 2, updatedAt: 2, messageRole: 'user', authorAccountId: 'alice', status: 'queued',
            requestedAction: { v: 3, kind: 'respond_to_agent' }, content: { t: 'plain', v: { id, turnId: 'turn-1', requestCreatedAt: 1, ...answer } } });

        it.each([
            ['computer is away', {}, false, 1],
            ['process was lost', LOST, true, 1],
            ['agent runs', { active: true }, true, 1],
        ] as const)('asks on a card only for what no other device answered, read once while the %s', async (_when, session, online, reads) => {
            const { WorkNeedsYouCard } = await import('@/components/sessions/work/WorkNeedsYouCard');
            homeKeeps = [kept('question', 1, { approved: true, answers: { 'Which build?': ['Sideload'] } })];
            await goInactive({ ...session, encryptionMode: 'plain', viewer: VIEWER, pendingVersion: 2 }, online, questions);
            const item = { key: 'worker', title: 'Builder', agentId: null, status: { word: 'Question' } } as unknown as React.ComponentProps<typeof WorkNeedsYouCard>['item'];
            const card = await renderScreen(<AppPaneProvider><WorkNeedsYouCard item={item} onOpen={() => {}} sessionId={SESSION_ID} serverId={home.homes.a!.id} /></AppPaneProvider>);
            await vi.waitFor(async () => {
                await settle();
                const asked = card.findAll(node => typeof node.type === 'string' && node.props.testID === 'ask-user-question.option:0:0'
                    && node.props.disabled !== true && typeof node.props.onPress === 'function');
                expect(asked).toHaveLength(1);
            });
            expect(card.getTextContent()).toContain('Which store?');
            expect(queueReads).toBe(reads);
            await card.unmount();
        });

        it('does not offer a quick answer in the Inbox to what another device answered', async () => {
            homeKeeps = [kept('question', 1, { approved: true, answers: { 'Which build?': ['Sideload'] } })];
            // One tap answers only a question whose choices say what they do.
            const quick = Object.fromEntries(Object.entries(questions).map(([id, request]) => [id, { ...request, arguments: {
                questions: request.arguments.questions.map(question => ({ ...question, options: question.options.map(option => ({ ...option, description: 'Ship it there' })) })) } }]));
            await goInactive({ encryptionMode: 'plain', viewer: VIEWER, pendingVersion: 2 }, false, quick);
            const { storage } = await import('@/sync/domains/state/storageStore');
            const { listPendingSessionRequests, withRequestsHeldByAwayMachine } = await import('@/sync/domains/session/pending/listPendingSessionRequests');
            const { useQuickQuestionAnswer } = await import('@/hooks/inbox/useQuickQuestionAnswer');
            const requests = listPendingSessionRequests(withRequestsHeldByAwayMachine(storage.getState().sessions[SESSION_ID]!, true), []);
            expect(requests).toHaveLength(2);
            const phases: Record<string, string> = {};
            function Quick({ id }: Readonly<{ id: string }>) {
                phases[id] = useQuickQuestionAnswer({ serverId: home.homes.a!.id, sessionId: SESSION_ID, request: requests.find(request => request.id === id)! }).phase;
                return null;
            }
            await renderScreen(<><Quick id="question" /><Quick id="second" /></>);
            await vi.waitFor(async () => {
                await settle();
                expect(phases).toEqual({ question: 'waiting_for_computer', second: 'idle' });
            });
            expect(queueReads).toBe(1);
        });

        it('does not ask on Home again what was answered after its process was lost, and asks the next question', async () => {
            homeKeeps = [kept('question', 1, { approved: true, answers: { 'Which build?': ['Sideload'] } })];
            const facts = { serverId: home.homes.a!.id, encryptionMode: 'plain' as const, viewer: VIEWER, pendingUserActionRequestCount: 1, agentStateVersion: 1 };
            await goInactive({ ...LOST, ...facts, pendingVersion: 2 }, true, { question: QUESTION });
            const { storage } = await import('@/sync/domains/state/storageStore');
            const { useHomeAttention } = await import('@/hooks/inbox/useHomeAttention');
            const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
            const asked: Array<string | undefined> = [];
            function Probe() {
                asked.push(useHomeAttention().question?.address.sessionId);
                return null;
            }
            await act(async () => {
                storage.getState().applySessions([createSessionFixture({ ...facts, id: 'asks-later', active: true,
                    metadata: { machineId: 'cloud', path: '/work', host: 'cloud', homeDir: '/home/happier' },
                    agentState: AgentStateSchema.parse({ requests: { later: { ...QUESTION, createdAt: 5 } } }) })]);
                storage.setState({ isDataReady: true, ordinarySessionListMembershipByServerId: { [facts.serverId]: [SESSION_ID, 'asks-later'] } });
                storage.getState().applySettingsLocal({ inboxShowFirst: 'oldest' });
            });
            await renderScreen(<InboxSummaryProvider><Probe /></InboxSummaryProvider>);
            await vi.waitFor(async () => {
                await settle();
                expect(queueReads).toBe(1);
                expect(asked).toContain(SESSION_ID);
                expect(asked.at(-1)).toBe('asks-later');
            });
        });

        describe('in Needs you after its process was lost', () => {
            const RESUME = 'inbox.session_attention.resume';
            async function renderRow(requests: Record<string, unknown>, opened = true) {
                await goInactive({ ...LOST, encryptionMode: 'plain', viewer: VIEWER, pendingVersion: homeVersion, pendingUserActionRequestCount: Object.keys(requests).length }, true, requests);
                const { storage } = await import('@/sync/domains/state/storageStore');
                const { listPendingSessionRequests } = await import('@/sync/domains/session/pending/listPendingSessionRequests');
                const { applyInboxPendingRequestRead } = await import('@/activity/presentation/buildInboxSessionPresentation');
                const { InboxSessionAttentionGroupCard } = await import('@/components/inbox/sessionAttention/InboxSessionAttentionGroupCard');
                const session = storage.getState().sessions[SESSION_ID]!;
                const entry = applyInboxPendingRequestRead({ candidate: { personalAttention: VIEWER!.attention } } as unknown as
                    Parameters<typeof applyInboxPendingRequestRead>[0], { kind: 'available', session, machineReachability: 'reachable', messages: [],
                    requests: listPendingSessionRequests(session, []) });
                if (!opened) {
                    const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
                    const row = { ...buildSessionListRenderableFromSession(session), metadataLayoutVersion: 1 };
                    await act(async () => storage.setState({ sessions: {}, sessionListRowsByServerId: { [home.homes.a!.id]: { [SESSION_ID]: row } } }));
                }
                const screen = await renderScreen(<AppPaneProvider><InboxSessionAttentionGroupCard session={session} requestSession={entry.requestSession}
                    serverId={home.homes.a!.id} identityDisplay="none" connected={false} permissionRequests={entry.pendingPermissions}
                    userActionRequests={entry.pendingUserActions} /></AppPaneProvider>);
                await settle();
                return screen;
            }

            it('says that the Session has to be resumed when nothing it asked can be answered', async () => {
                const row = await renderRow({ plan: PLAN });
                expect(row.getTextContent()).toContain(t('errors.sessionNotRunning'));
                expect(row.findByTestId(RESUME)).not.toBeNull();
            });

            it('promises no wait for an answer that starts the Session, also while only the list knows the Session', async () => {
                const row = await renderRow({ question: QUESTION }, false);
                await vi.waitFor(async () => {
                    await settle();
                    expect(readText(row.findByTestId('ask-user-question.option:0:0'))).toContain('Internal track');
                });
                expect(row.getTextContent()).not.toContain(resumes());
            });

            it('keeps a request closed that also asks for a secret, whose answer is never kept', async () => {
                const input = { questions: [...QUESTION_INPUT.questions, { id: 'token', question: 'Which token?', options: [], isSecret: true }] };
                const row = await renderRow({ question: { ...QUESTION, arguments: input } });
                expect(row.getTextContent()).toContain(t('errors.sessionNotRunning'));
                expect(row.findByTestId(RESUME)).not.toBeNull();
                expect(choices(row)).toEqual([]);
                await row.unmount();
                const card = await render('question', input);
                await choose(card);
                expect(choices(card)).toEqual([]);
                expect(card.getTextContent()).toContain(t('errors.sessionNotRunning'));
                expect(card.getTextContent()).not.toContain(resumes());
            });

            it('offers no resume when only a Session of the same ID in another Account was answered', async () => {
                const row = await renderRow({ question: QUESTION });
                const { storage } = await import('@/sync/domains/state/storageStore');
                await act(async () => storage.getState().upsertPendingMessage(SESSION_ID, { id: 'other', localId: 'other', createdAt: 2, updatedAt: 2,
                    source: 'server_pending', pendingOutboxScope: { serverId: home.homes.a!.id, accountId: 'somebody-else' },
                    pendingRequestedAction: { v: 3, kind: 'respond_to_agent' }, text: '', rawRecord: null,
                    pendingNativeAnswer: { id: 'question', turnId: 'turn-1', requestCreatedAt: 1, approved: true, answers: { 'Which build?': ['Sideload'] } } }));
                await settle();
                expect(row.findByTestId(RESUME)).toBeNull();
            });

            it('asks until every question is answered or dismissed, also when the answers came from another device', async () => {
                const first = kept('question', 1, { approved: true, answers: { 'Which build?': ['Sideload'] } });
                homeKeeps = [first];
                const asking = await renderRow(questions);
                await vi.waitFor(() => expect(asking.getTextContent()).toContain(resumes()));
                expect(asking.getTextContent()).toContain('Internal track');
                expect(asking.getTextContent()).not.toContain(t('errors.sessionNotRunning'));
                expect(asking.findByTestId(RESUME)).toBeNull();
                await asking.unmount();
                homeKeeps = [first, kept('second', 2, { approved: false })];
                homeVersion = 3;
                const done = await renderRow(questions);
                await vi.waitFor(() => expect(done.getTextContent()).toContain(t('errors.sessionNotRunning')));
                expect(done.findByTestId(RESUME)).not.toBeNull();
                expect(choices(done)).toEqual([]);
                // Only the answer goes to the agent; a dismissed question just closes.
                expect(done.getTextContent()).toContain(t('tools.askUserQuestion.dismissed'));
                expect(done.getTextContent().split(resumes())).toHaveLength(2);
            });
        });

        it('says for an answer given before the process was lost what still happens to it', async () => {
            await goInactive(LOST, true);
            for (const [card, params, text] of [
                ['question', { approved: true, requestCreatedAt: 1, answers: { 'Which build?': ['Internal track'] } }, resumes()],
                ['permission', { nativeChoice: { requirementId: 'permission', choiceId: 'once' } }, t('session.pendingMessages.answerNoLongerAwaited')],
            ] as const) {
                await act(() => publish({ content: { t: 'plain', v: { id: card, turnId: 'turn-1', ...params } } }));
                const screen = await render(card);
                expect(screen.getTextContent()).toContain(text);
                expect(screen.getTextContent()).not.toContain(waits());
                expect(buttons(screen)).toEqual([]);
                await screen.unmount();
            }
        });

        it.each([
            ['permission', { level: 'edit', approveRuntimePermissions: false }, notGranted],
            ['question', { level: 'view', approveRuntimePermissions: false, submitAgentInput: false },
                () => t('session.sharing.questionAnswerReadOnly')],
        ] as const)('keeps a %s closed for a person without the right, who reads that', async (card, { level, ...capabilities }, reason) => {
            const access = createSessionFixture({}).access!;
            await goInactive({ access: { ...access, level, capabilities: { ...access.capabilities, ...capabilities } } } as SessionInput);
            const screen = await render(card);
            await choose(screen);
            expect(choices(screen)).toEqual([]);
            expect(screen.getTextContent()).toContain(reason());
            expect(screen.getTextContent()).not.toContain(waits());
            await screen.unmount();
        });

        it('offers no answer the Home could not match to one exact request', async () => {
            const { createdAt: _permissionTime, ...permission } = PERMISSION;
            const { createdAt: _questionTime, ...question } = QUESTION;
            await goInactive({}, false, { permission, question });
            for (const card of ['permission', 'question'] as const) {
                const screen = await render(card);
                await choose(screen);
                expect(choices(screen), card).toEqual([]);
                expect(screen.getTextContent(), card).not.toContain(waits());
                await screen.unmount();
            }
        });

        it('keeps a plan closed, whose approval also sets how the running agent goes on', async () => {
            await goInactive({}, false, { plan: PLAN });
            const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
            const { ExitPlanToolView } = await import('@/components/tools/renderers/workflow/ExitPlanToolView');
            const serverId = home.homes.a!.id;
            const screen = await renderScreen(<AppPaneProvider><AppSessionTranscriptSourceProvider sessionId={SESSION_ID} serverId={serverId}>
                <ExitPlanToolView {...makeToolViewProps(makeToolCall({ name: 'ExitPlanMode', state: 'running', input: PLAN.arguments,
                    permission: { id: 'plan', status: 'pending', kind: 'user_action', turnId: 'turn-1' } }), { sessionId: SESSION_ID, serverId })} />
            </AppSessionTranscriptSourceProvider></AppPaneProvider>);
            expect(screen.getTextContent()).toContain(t('session.permissionUnreachable.detail'));
            expect(buttons(screen).map(readText)).not.toContain(t('tools.exitPlanMode.approve'));
        });

        it('keeps a plan closed that the agent asks as a permission', async () => {
            await goInactive({}, false, { plan: { ...PLAN, kind: 'permission', nativeChoices: PERMISSION.nativeChoices } });
            const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
            const { PermissionFooter } = await import('./PermissionFooter');
            const serverId = home.homes.a!.id;
            const screen = await renderScreen(<AppPaneProvider><AppSessionTranscriptSourceProvider sessionId={SESSION_ID} serverId={serverId}>
                <PermissionFooter sessionId={SESSION_ID} serverId={serverId} toolName="ExitPlanMode" toolInput={PLAN.arguments}
                    permission={{ id: 'plan', status: 'pending', turnId: 'turn-1', nativeChoices: PERMISSION.nativeChoices }} />
            </AppSessionTranscriptSourceProvider></AppPaneProvider>);
            expect(choices(screen)).toEqual([]);
            expect(screen.getTextContent()).toContain(t('session.permissionUnreachable.detail'));
            expect(screen.getTextContent()).not.toContain(waits());
        });

        it('marks the phone tab that holds the ask until it is answered or the Session is ended', async () => {
            await goInactive({}, false, { permission: PERMISSION });
            const { useSessionCockpitTabDefinitions } = await import('@/components/navigation/mobile/chrome/bars/SessionCockpitTabBar');
            const { resolveSessionCockpitMobileCatalog } = await import('@/components/workspaceCockpit/session/sessionCockpitMobileCatalog');
            const { storage } = await import('@/sync/domains/state/storageStore');
            const catalog = resolveSessionCockpitMobileCatalog({ terminalTabAvailable: false, sessionSharingAvailable: false, browserFeatureEnabled: false });
            let badge: unknown;
            function Tabs() {
                const tabs = useSessionCockpitTabDefinitions({ sessionId: SESSION_ID, serverId: home.homes.a!.id, catalog, openDetailsTabCount: 0 });
                badge = catalog.map(entry => tabs.tabForEntry(entry)).find(tab => tab.id === 'companion')?.badge;
                return null;
            }
            await renderScreen(<AppPaneProvider><Tabs /></AppPaneProvider>);
            await settle();
            expect(badge).toEqual({ kind: 'attention' });
            await act(() => publish({ content: { t: 'plain', v: { id: 'permission', turnId: 'turn-1', nativeChoice: { requirementId: 'permission', choiceId: 'once' } } } }));
            expect(badge).toBeUndefined();
            await act(() => publish(null));
            expect(badge).toEqual({ kind: 'attention' });
            await act(async () => { storage.getState().applySessions([{ ...storage.getState().sessions[SESSION_ID]!, archivedAt: 5 }]); });
            expect(badge).toBeUndefined();
        });

        it('asks on a worker in Needs you and in a voice conversation too', async () => {
            await goInactive();
            const { WorkNeedsYouCard } = await import('@/components/sessions/work/WorkNeedsYouCard');
            const { useSessionPendingPrompts } = await import('@/components/voice/presence/VoiceNeedsYouPrompts');
            const { useSessionSummaryModel } = await import('@/components/sessions/companion/summary/useSessionSummaryModel');
            const { storage } = await import('@/sync/domains/state/storageStore');
            const serverId = home.homes.a!.id;
            const item = { key: 'worker', title: 'Builder', agentId: null, status: { word: 'Question' } } as unknown as React.ComponentProps<typeof WorkNeedsYouCard>['item'];
            const card = await renderScreen(<AppPaneProvider><WorkNeedsYouCard item={item} onOpen={() => {}} sessionId={SESSION_ID} serverId={serverId} /></AppPaneProvider>);
            await vi.waitFor(() => expect(card.findHostByTestId('ask-user-question.option:0:0')).not.toBeNull());
            await choose(card);
            expect(choices(card)).toHaveLength(3);
            expect(card.getTextContent()).toContain(waits());
            await card.unmount();
            const read: { voice?: number; companion?: unknown } = {};
            function Reader() {
                const { prompts } = useSessionPendingPrompts({ serverId, sessionId: SESSION_ID });
                read.voice = (prompts?.permissions.length ?? 0) + (prompts?.userActions.length ?? 0);
                const summary = useSessionSummaryModel({ session: storage.getState().sessions[SESSION_ID]!, serverId } as Parameters<typeof useSessionSummaryModel>[0]);
                read.companion = { first: summary.needsYou?.request.id, more: summary.needsYou?.moreCount };
                return null;
            }
            await renderScreen(<AppPaneProvider><Reader /></AppPaneProvider>);
            await settle();
            expect(read).toEqual({ voice: 2, companion: { first: expect.stringMatching(/^(permission|question)$/), more: 1 } });
        });
    });

    it('counts and heads only what is still unanswered on a worker in Needs you', async () => {
        const { WorkNeedsYouCard } = await import('@/components/sessions/work/WorkNeedsYouCard');
        const question = { localId: 'a'.repeat(32), content: { t: 'plain', v: { id: 'question', turnId: 'turn-1', approved: true, requestCreatedAt: 1, answers: { 'Which build?': ['Sideload'] } } } };
        const permission = { localId: 'b'.repeat(32), content: { t: 'plain', v: { id: 'permission', turnId: 'turn-1', nativeChoice: { requirementId: 'permission', choiceId: 'once' } } } };
        const item = { key: 'worker', title: 'Builder', agentId: null, status: { word: 'Question' } } as unknown as React.ComponentProps<typeof WorkNeedsYouCard>['item'];
        const card = await afterFirstRead(await renderScreen(<AppPaneProvider><WorkNeedsYouCard item={item} onOpen={() => {}} sessionId={SESSION_ID} serverId={home.homes.a!.id} /></AppPaneProvider>));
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

        await machine(false, { ...asleep, asleepWake: 'onSend' });
        const screen = await render(card);
        expect(screen.getTextContent()).toContain(wakes);
        expect(buttons(screen).length).toBeGreaterThan(0);

        // Its owner switched that off, only its managing computer can start it, or an older Home doesn't say.
        for (const asleepWake of ['off', 'waitsForController', undefined] as const) {
            await machine(false, { ...asleep, wakeState: asleepWake === 'waitsForController' ? 'asleep' : null, ...(asleepWake ? { asleepWake } : {}) });
            expect(screen.getTextContent()).toContain(waits);
            expect(screen.getTextContent()).not.toContain(wakes);
        }

        // Awake again: neither line stands.
        await machine(true, { state: null, nativeReady: true, wakeState: null });
        expect(screen.getTextContent()).not.toContain(waits);
        expect(screen.getTextContent()).not.toContain(wakes);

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
    it('does not reoffer the kept question while its exact queue read is pending after reopen', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        await import('@/components/tools/shell/views/ToolInlineBody');
        const session = storage.getState().sessions[SESSION_ID]!;
        queueReply = createDeferred<Response>();
        homeKeeps = [{ localId: 'c'.repeat(32), position: 0, createdAt: 3, updatedAt: 3, messageRole: 'user',
            authorAccountId: 'alice', requestedAction: { v: 3, kind: 'respond_to_agent' }, status: 'queued',
            content: { t: 'plain', v: { id: 'second-question', turnId: 'turn-1', requestCreatedAt: 2, approved: true,
                answers: { 'Where are the notes?': ['In the wiki'] } } } }];
        storage.setState({ sessionPending: {} });
        storage.getState().applySessions([{ ...session, encryptionMode: 'plain', pendingVersion: homeVersion,
            pendingUserActionRequestCount: 2, viewer: createSessionViewerFixture({ remainingNativeRequestCountsV1: {
                permission: 0, userAction: 1, sharedActionConfirmation: 0, pendingVersion: homeVersion, agentStateVersion: session.agentStateVersion,
            } }), agentState: AgentStateSchema.parse({ requests: {
                question: QUESTION, 'second-question': { ...QUESTION, arguments: SECOND_INPUT, createdAt: 2 },
            } }) }]);

        const page = await renderPage(true);
        const composer = () => readText(page.findByTestId('page-composer'));
        expect(composer()).toContain('Which build?');
        expect(answerable(page)).toEqual([]);
        await vi.waitFor(() => expect(queueReads).toBeGreaterThan(0));
        await act(() => queueReply!.resolve(Response.json({ pendingVersion: homeVersion, pending: homeKeeps })));
        await vi.waitFor(() => {
            expect(composer()).toContain('Which build?');
            expect(composer()).not.toContain('Where are the notes?');
            expect(readText(page.findByTestId('page-row:second-question'))).toContain('In the wiki');
        });
        await page.unmount();
    });

    describe('until the first read of its queue', () => {
        type Card = 'permission' | 'question';
        const LOST = { active: false, latestTurnId: 'turn-1', latestTurnStatus: 'failed', lastRuntimeIssue: { v: 1, scope: 'primary_session',
            status: 'failed', code: 'session_host_lost', source: 'stream_error', occurredAt: 2 } } as const;
        const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        const shape = (screen: Awaited<ReturnType<typeof render>>) => screen.findAll(node => typeof node.type === 'string')
            .map(node => [node.type, node.props.testID, node.props.accessibilityLabel]);
        async function open(session: Record<string, unknown> = {}) {
            const { storage } = await import('@/sync/domains/state/storageStore');
            await act(async () => { storage.getState().applySessions([{ ...storage.getState().sessions[SESSION_ID]!, pendingVersion: homeVersion, ...session }]); });
            return storage;
        }

        it.each([
            ['permission', 'of a running agent', { encryptionMode: 'plain' }],
            ['question', 'of a running agent', { encryptionMode: 'plain' }],
            // The Home can't match a sealed answer to one of two requests, so it counts both.
            ['question', 'of an encrypted Session with two open requests', { encryptionMode: 'e2ee', pendingUserActionRequestCount: 1, pendingPermissionRequestCount: 1,
                viewer: createSessionViewerFixture({ remainingNativeRequestCountsV1: { permission: 1, userAction: 1, sharedActionConfirmation: 0,
                    pendingVersion: 2, agentStateVersion: 0 } }) }],
            ['question', 'whose process was lost', { encryptionMode: 'plain', ...LOST }],
        ] as const)('takes no answer to the %s %s until the first read settles', async (card: Card, _where, session) => {
            queueReply = createDeferred<Response>();
            await open(session);
            const screen = await render(card);
            await vi.waitFor(async () => { await settle(); expect(queueReads).toBe(1); });
            expect(answerable(screen)).toEqual([]);
            expect(screen.getTextContent()).toContain(card === 'question' ? 'Which build?' : 'Allow once');
            const heldPermission = card === 'permission' ? { words: screen.getTextContent(), shape: shape(screen) } : null;
            if (card === 'question') {
                expect(screen.findByTestId('ask-user-question.answer-loading')).toBeTruthy();
                expect(screen.findByTestId('ask-user-question.submit')).toBeNull();
            }

            await act(async () => queueReply!.resolve(Response.json({ pendingVersion: homeVersion, pending: [] })));
            await vi.waitFor(async () => { await settle(); expect(answerable(screen).length).toBeGreaterThan(0); });
            if (heldPermission) {
                expect({ words: screen.getTextContent(), shape: shape(screen) }).toEqual(heldPermission);
            } else {
                expect(screen.findByTestId('ask-user-question.answer-loading')).toBeNull();
            }

            // Read once, it never closes again, whatever is read later.
            queueReply = createDeferred<Response>();
            const { sync } = await import('@/sync/sync');
            let later: Promise<unknown> | undefined;
            await act(async () => { later = sync.fetchPendingMessages(SESSION_ID); await new Promise(resolve => setTimeout(resolve, 0)); });
            expect(answerable(screen).length).toBeGreaterThan(0);
            await act(async () => {
                queueReply!.resolve(Response.json({ pendingVersion: homeVersion, pending: [] }));
                await later;
            });
            await screen.unmount();
        });

        it.each(['transcript', 'composer'] as const)('shows only loading for a kept question in the %s on a second tab until the Home returns its answer', async (placement) => {
            const { sync } = await import('@/sync/sync');
            await act(() => sync.refreshMachines());
            queueReply = createDeferred<Response>();
            await open({ active: false, encryptionMode: 'plain', pendingCount: 1 });
            const answer = SessionUserActionAnswerRpcParamsV1Schema.parse({
                id: 'question', turnId: QUESTION.turnId, requestCreatedAt: QUESTION.createdAt, approved: true,
                answers: { 'Which build?': ['Internal track'] },
            });
            homeKeeps = [{
                localId: 'c'.repeat(32), position: 0, createdAt: 2, updatedAt: 2, messageRole: 'user',
                authorAccountId: 'alice', requestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION, status: 'queued',
                content: SessionStoredMessageContentSchema.parse({ t: 'plain', v: answer }),
            }];
            if (placement === 'composer') await import('@/components/tools/shell/views/ToolInlineBody');
            const screen = placement === 'composer' ? await renderPage() : await render('question');
            await vi.waitFor(() => expect(queueReads).toBe(1));
            const hasControl = (testID: string) => screen.findByTestId(testID) !== null;
            expect(hasControl('ask-user-question.submit')).toBe(false);
            expect(hasControl('ask-user-question.option:0:0')).toBe(false);
            if (placement === 'composer') {
                const composer = screen.findByTestId('page-composer')!;
                expect(composer.findAllByProps({ testID: 'ask-user-question.answer-loading' }).length).toBeGreaterThan(0);
                expect(readText(composer)).toContain('Which build?');
            } else {
                expect(hasControl('ask-user-question.answer-loading')).toBe(true);
                expect(screen.getTextContent()).toContain('Which build?');
            }

            await act(() => queueReply!.resolve(Response.json({ pendingVersion: homeVersion, pending: homeKeeps })));
            const questionText = () => placement === 'composer'
                ? readText(screen.findByTestId('page-row:question')) : screen.getTextContent();
            await vi.waitFor(() => expect(questionText()).toContain(t('session.pendingMessages.answerWaitsForComputer')));
            expect(hasControl('ask-user-question.answer-loading')).toBe(false);
            expect(hasControl('ask-user-question.submit')).toBe(false);
            expect(hasControl('ask-user-question.option:0:0')).toBe(false);
            expect(questionText()).toContain('Internal track');
            expect(questionText()).not.toContain('Sideload');
            if (placement === 'composer') expect(readText(screen.findByTestId('page-composer'))).not.toContain('Which build?');
            await screen.unmount();
        });

        it('waits for the signed-in Account to read a queue previously read for another Account', async () => {
            const { fetchAndApplyPendingMessagesV2 } = await import('@/sync/engine/pending/pendingQueueV2');
            await open({ encryptionMode: 'plain' });
            await fetchAndApplyPendingMessagesV2({
                sessionId: SESSION_ID,
                encryption: null,
                outboxScope: { serverId: home.homes.a!.id, accountId: 'previous-account' },
                isOutboxScopeCurrent: () => true,
                request: async () => Response.json({ pendingVersion: homeVersion, pending: [] }),
            });
            queueReply = createDeferred<Response>();
            const screen = await render('question');
            expect(answerable(screen)).toEqual([]);
            await vi.waitFor(async () => { await settle(); expect(queueReads).toBe(1); });

            await act(async () => queueReply!.resolve(Response.json({ pendingVersion: homeVersion, pending: [] })));
            await vi.waitFor(async () => { await settle(); expect(answerable(screen).length).toBeGreaterThan(0); });
            await screen.unmount();
        });

        it('takes an answer again after that read failed', async () => {
            queueReply = createDeferred<Response>();
            await open({ encryptionMode: 'plain' });
            const screen = await render('question');
            await vi.waitFor(async () => { await settle(); expect(queueReads).toBe(1); });
            expect(answerable(screen)).toEqual([]);
            await act(async () => queueReply!.reject(new Error('The Home did not answer')));
            await vi.waitFor(async () => { await settle(); expect(answerable(screen).length).toBeGreaterThan(0); });
            await screen.unmount();
        });
    });

    it('does not wait for a read that cannot start', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        await act(async () => { storage.getState().applySessions([{ ...storage.getState().sessions[SESSION_ID]!, encryptionMode: 'plain' }]); });
        // This device holds no sign-in for that Account.
        const screen = await render('question', QUESTION_INPUT, { scope: { serverId: 'home-without-sign-in', accountId: 'alice' },
            isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) } as unknown as ServerAccountScopeLifetime);
        expect(answerable(screen).length).toBeGreaterThan(0);
        expect(queueReads).toBe(0);
        await screen.unmount();
    });

    describe('until the state of its computer is read', () => {
        const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        const over = () => t('errors.sessionNotRunning');
        const row = createPlainMachineRowFixture({ id: 'cloud', accountId: 'alice', machine: createAnsweredMachineFixture({ id: 'cloud', active: false, activeAt: 1 }) });

        it('settles an inactive question when its viewer has no Machine inventory authority', async () => {
            const { storage } = await import('@/sync/domains/state/storageStore');
            const machines = createDeferred<Response>();
            machinesReply = machines.promise;
            await act(async () => {
                storage.setState({ machines: {}, machineListByServerId: {}, machineRecordsByServerId: {}, machineListStatusByServerId: {} });
                storage.getState().applySessions([{ ...storage.getState().sessions[SESSION_ID]!, active: false, encryptionMode: 'plain' }]);
            });
            try {
                const screen = await render('question', QUESTION_INPUT, null);
                await settle();
                expect(screen.getTextContent()).toContain('Which build?');
                expect(screen.getTextContent()).toContain(over());
                expect(answerable(screen)).toEqual([]);
                expect(queueReads).toBe(0);
                await screen.unmount();
            } finally {
                await act(async () => machines.resolve(Response.json([])));
            }
        });

        it.each([
            ['is away', () => Response.json([row]), true],
            ['was removed', () => Response.json([]), false],
            ['can not be read', () => Response.json({ error: 'forbidden' }, { status: 403 }), false],
        ] as const)('says nothing of the question being over, which it says only of a computer that %s', async (_state, reply, staysOpen) => {
            const { storage } = await import('@/sync/domains/state/storageStore');
            const machines = createDeferred<Response>();
            machinesReply = machines.promise;
            await act(async () => {
                storage.setState({ machines: {}, machineListByServerId: {}, machineRecordsByServerId: {}, machineListStatusByServerId: {} });
                storage.getState().applySessions([{ ...storage.getState().sessions[SESSION_ID]!, active: false, encryptionMode: 'plain' }]);
            });
            const screen = await render('question');
            await settle();
            expect(screen.getTextContent()).toContain('Which build?');
            expect(screen.getTextContent()).not.toContain(over());
            expect(answerable(screen)).toEqual([]);

            const answer = reply();
            machinesReply = Promise.resolve(answer.clone());
            await act(async () => machines.resolve(answer));
            await vi.waitFor(async () => {
                await settle();
                expect(answerable(screen).length > 0).toBe(staysOpen);
                expect(screen.getTextContent().includes(over()), screen.getTextContent()).toBe(!staysOpen);
            });
            await screen.unmount();
        });
    });

    it.each(['plain', 'e2ee'] as const)('keeps only the second %s question on its card and leaves the first in the tray', async (mode) => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        await import('@/components/tools/shell/views/ToolInlineBody');
        const session = storage.getState().sessions[SESSION_ID]!;
        storage.getState().applySessions([{ ...session, encryptionMode: mode, agentState: AgentStateSchema.parse({
            requests: { question: QUESTION, 'second-question': { ...QUESTION, arguments: SECOND_INPUT, createdAt: 2 } },
        }) }]);
        const localId = 'c'.repeat(32);
        const answer = { id: 'second-question', turnId: 'turn-1', requestCreatedAt: 2, approved: true,
            answers: { 'Where are the notes?': ['In the wiki'] } };
        const encryption = mode === 'e2ee' ? await createPendingQueueEncryption({ sessionId: SESSION_ID }) : null;
        const content = encryption ? { t: 'encrypted', c: await socketRpcCodec.encodeParams(
            { mode: 'e2ee', cipher: getSessionEncryptionOrThrow({ encryption, sessionId: SESSION_ID }) }, answer,
            { method: `${SESSION_ID}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`, callId: localId },
        ) } : { t: 'plain', v: answer };

        const page = await renderPage(true);
        await act(() => publish({ localId, content }, encryption));
        const text = (testID: string) => readText(page.findByTestId(testID));
        const wait = t('session.pendingMessages.answerWaitsForComputer');
        expect(text('page-row:second-question')).toContain('In the wiki');
        expect(text('page-row:second-question')).toContain(wait);
        expect(text('page-row:question')).not.toContain(wait);
        expect(text('page-composer')).toContain('Which build?');
        expect(text('page-composer')).not.toContain('Where are the notes?');
        expect(text('page-composer')).not.toContain(wait);
        // The one question left is asked like any single one, without a count.
        expect(page.findByTestId('question-group-progress')).toBeNull();
        expect(page.findHostByTestId('ask-user-question.submit')?.props.accessibilityState).toMatchObject({ busy: false, disabled: true });
        expect(text('page-queue')).toBe('');
        await page.unmount();
    });

    it.each(['plain', 'e2ee'] as const)('places a %s Home answer only on its exact card, including after withdrawal', async (mode) => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { projectPendingTranscriptItems } = await import('@/components/sessions/transcript/items/projectPendingTranscriptItems');
        const encryption = mode === 'e2ee' ? await createPendingQueueEncryption({ sessionId: SESSION_ID }) : null;
        const session = storage.getState().sessions[SESSION_ID]!;
        storage.getState().applySessions([{ ...session, encryptionMode: mode }]);
        const localId = 'c'.repeat(32);
        const answer = { id: 'question', turnId: 'turn-1', requestCreatedAt: 1, approved: true, answers: { 'Which build?': ['Sideload'] } };
        const content = encryption ? { t: 'encrypted', c: await socketRpcCodec.encodeParams(
            { mode: 'e2ee', cipher: getSessionEncryptionOrThrow({ encryption, sessionId: SESSION_ID }) }, answer,
            { method: `${SESSION_ID}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`, callId: localId },
        ) } : { t: 'plain', v: answer };
        const card = (requestCreatedAt: number, status: 'pending' | 'canceled' | 'approved') => createToolCallMessageFixture({
            id: 'question-row', createdAt: requestCreatedAt, tool: { name: 'AskUserQuestion', input: QUESTION_INPUT,
                permission: { id: 'question', kind: 'user_action', status, turnId: 'turn-1', requestCreatedAt } },
        });
        function project(message?: ReturnType<typeof card>) {
            const queue = storage.getState().sessionPending[SESSION_ID]!;
            return projectPendingTranscriptItems({ items: [], messageIdsOldestFirst: message ? [message.id] : [],
                messagesById: message ? { [message.id]: message } : {}, pendingMessages: queue.messages, discardedMessages: queue.discarded });
        }

        await publish({ localId, content }, encryption);
        expect(project(card(1, 'pending'))).toEqual([]);
        expect(project(card(2, 'pending'))).toMatchObject([{ kind: 'pending-queue', pendingMessages: [{ localId }] }]);
        await publish({ localId, content, status: 'discarded', discardedReason: 'permission_request_not_found', discardedAt: 3 }, encryption);
        expect(storage.getState().sessionPending[SESSION_ID]?.discarded[0]?.pendingNativeAnswer).toMatchObject(answer);
        expect(project(card(1, 'canceled'))).toEqual([]);
        expect(project(card(1, 'approved'))).toEqual([]);
        expect(project(card(2, 'pending'))).toMatchObject([{ kind: 'pending-queue', discardedMessages: [{ localId }] }]);
        expect(project()).toMatchObject([{ kind: 'pending-queue', discardedMessages: [{ localId }] }]);
        const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
        const { useSessionTranscriptSource } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
        const { useTranscriptRetainedAnswer } = await import('@/components/sessions/transcript/source/waitingAnswers');
        const completedCard = card(1, 'approved');
        function CardFacts() {
            const source = useSessionTranscriptSource();
            const permission = completedCard.tool.permission!;
            const retained = useTranscriptRetainedAnswer(source, {
                id: permission.id, turnId: permission.turnId, createdAt: permission.requestCreatedAt,
            });
            return <View testID="retained-answer" accessibilityLabel={JSON.stringify(retained)} />;
        }
        const screen = await renderScreen(<AppPaneProvider>
            <AppSessionTranscriptSourceProvider sessionId={SESSION_ID} serverId={home.homes.a!.id}><CardFacts /></AppSessionTranscriptSourceProvider>
        </AppPaneProvider>);
        expect(JSON.parse(screen.findByTestId('retained-answer')!.props.accessibilityLabel)).toMatchObject({ state: 'notSent', answer });
        await screen.unmount();
    });

});
