import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { createSessionFixture, makeToolCall, makeToolViewProps, renderScreen, standardCleanup } from '@/dev/testkit';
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

const SESSION_ID = 'waiting-answer';
const PERMISSION = { tool: 'Read', kind: 'permission' as const, arguments: { file_path: 'a.ts' }, createdAt: 1, turnId: 'turn-1',
    nativeChoices: { requirementId: 'permission', source: 'agent', choices: [
        { id: 'once', label: 'Allow once', decision: 'approved' as const, scope: 'once' as const, response: { approved: true } },
        { id: 'no', label: 'Reject', decision: 'denied' as const, scope: 'once' as const, response: { approved: false } },
    ] } };
const QUESTION_INPUT = { questions: [{ header: 'Build', question: 'Which build?', multiSelect: false,
    options: [{ label: 'Internal track', description: '' }, { label: 'Sideload', description: '' }] }] };
const QUESTION = { tool: 'AskUserQuestion', kind: 'user_action' as const, arguments: QUESTION_INPUT, createdAt: 1, turnId: 'turn-1' };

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

    async function publish(row: Record<string, unknown> | null, encryption: Parameters<typeof import('@/sync/engine/pending/pendingQueueV2')['fetchAndApplyPendingMessagesV2']>[0]['encryption'] = null) {
        const { fetchAndApplyPendingMessagesV2 } = await import('@/sync/engine/pending/pendingQueueV2');
        await fetchAndApplyPendingMessagesV2({
            sessionId: SESSION_ID, encryption, outboxScope: { serverId: home.homes.a!.id, accountId: 'alice' },
            request: async () => Response.json({ pendingVersion: 2, pending: row ? [{
                localId: 'a'.repeat(32), position: 0, createdAt: 2, updatedAt: 2, messageRole: 'user', authorAccountId: 'alice',
                requestedAction: { v: 3, kind: 'respond_to_agent' }, status: 'queued', ...row,
            }] : [] }),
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
