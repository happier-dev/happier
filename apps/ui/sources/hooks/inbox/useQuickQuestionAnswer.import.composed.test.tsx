import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { createDeferred, createSessionFixture, createSessionViewerFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAnsweredMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { t } from '@/text';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const SESSION_ID = 'quick-answer';
const ACTIONS = '@/components/sessions/transcript/source/appSessionTranscriptActions';
const rpc = installSessionActionRpcBoundary(() => ({ ok: true }));
const answers = () => rpc.filter(request => request.method === `${SESSION_ID}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`);

describe('loading the quick-answer action', () => {
    let session: ReturnType<typeof createSessionFixture> | undefined;
    let home: Awaited<ReturnType<typeof serveSessionActionHome>>;

    beforeEach(async () => {
        rpc.length = 0;
        session = undefined;
        home = await serveSessionActionHome({
            homes: [{ key: 'a', serverUrl: 'https://quick-answer.test', accountId: 'alice', currentAccount: true }],
            route: ({ path }) => {
                if (session && path === `/v2/sessions/${SESSION_ID}`) return Response.json(createPlainSessionByIdResponseFixture(session));
                return path === '/v1/machines'
                ? Response.json([createPlainMachineRowFixture({ id: 'machine_1', accountId: 'alice',
                    machine: createAnsweredMachineFixture({ id: 'machine_1', active: true, activeAt: Date.now() }) })])
                : undefined;
            },
        });
    });

    afterEach(async () => {
        vi.doUnmock(ACTIONS);
        await standardCleanup();
        await home.dispose();
    });

    async function renderQuestion(unconfirmed?: Error) {
        const { summarizeQuestion } = await import('@/activity/presentation/questionSummary');
        const { QuestionQuickAnswer } = await import('@/components/inbox/questions/QuestionQuickAnswer');
        const { sessionQuestionAnswerKey } = await import('@/components/tools/renderers/workflow/sendQuestionAnswer');
        const { markPermissionAnswerUnconfirmed } = await import('@/components/tools/shell/permissions/permissionActionFailure');
        const { listPendingSessionRequests } = await import('@/sync/domains/session/pending/listPendingSessionRequests');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { useQuickQuestionAnswer } = await import('./useQuickQuestionAnswer');
        const serverId = home.serverId;
        const ready = createSessionFixture({ serverId, active: true, activeAt: Date.now(),
            id: SESSION_ID, encryptionMode: 'plain', viewer: createSessionViewerFixture(),
            agentState: { requests: { question: {
                tool: 'AskUserQuestion', kind: 'user_action', createdAt: 1, turnId: 'turn-1',
                arguments: { questions: [{ header: 'Build', question: 'Which build?', multiSelect: false,
                    options: [{ label: 'Internal', description: 'Share within the team' },
                        { label: 'Sideload', description: 'Install directly' }] }] },
            } } },
        });
        session = ready;
        storage.getState().applySessions([ready]);
        const [request] = listPendingSessionRequests(ready, []);
        if (!request) throw new Error('Expected the pending question');
        if (unconfirmed) markPermissionAnswerUnconfirmed(sessionQuestionAnswerKey({ serverId, sessionId: SESSION_ID }, 'alice', request), unconfirmed);
        const summary = summarizeQuestion(request);
        let delivery: Promise<void> | undefined;
        let error: unknown;
        function Card() {
            const quick = useQuickQuestionAnswer({ serverId, sessionId: SESSION_ID, session: ready, request });
            error = quick.error;
            return <QuestionQuickAnswer testID="quick" summary={summary} phase={quick.phase}
                onAnswer={option => { delivery = quick.answer(option); }}
                onRetry={() => { delivery = quick.retry(); }} onCheck={() => { delivery = quick.check(); }} />;
        }
        const screen = await renderScreen(<Card />);
        const press = (part: string) => {
            const button = screen.findHostByTestId(`quick.${part}`);
            expect(button).toBeDefined();
            button!.props.onPress();
            expect(delivery).toBeDefined();
            return delivery!;
        };
        return { screen, press, error: () => error };
    }

    it('shows a loading failure and retries the same answer once', async () => {
        const { screen, press, error } = await renderQuestion();
        const failure = new Error('App chunk unavailable');
        vi.doMock(ACTIONS, () => { throw failure; });
        await act(async () => { await press('choice:1').catch(() => undefined); });

        expect(screen.getTextContent()).toContain(t('inbox.work.question.failed'));
        expect((error() as Error).cause ?? error()).toBe(failure);
        expect(answers()).toHaveLength(0);

        vi.doUnmock(ACTIONS);
        await act(async () => { await press('retry'); });

        expect(answers()).toHaveLength(1);
        expect(answers()[0]?.params).toMatchObject({ answers: { 'Which build?': ['Sideload'] } });
        expect(screen.getTextContent()).toContain(t('inbox.work.question.sent'));
    });

    it('does not send an answer when the Account changes during loading', async () => {
        const { press } = await renderQuestion();
        const entered = createDeferred<void>();
        const release = createDeferred<void>();
        vi.doMock(ACTIONS, async importOriginal => {
            entered.resolve();
            await release.promise;
            return await importOriginal<typeof import('@/components/sessions/transcript/source/appSessionTranscriptActions')>();
        });
        let answer: Promise<void> | undefined;
        try {
            await act(async () => { answer = press('choice:1'); });
            await entered.promise;
            await act(async () => { await home.switchAccount('a', 'bob'); });
        } finally {
            release.resolve();
            await act(async () => { await answer; });
        }
        expect(answers()).toHaveLength(0);
    });

    it('keeps an unconfirmed answer and offers Check after loading fails', async () => {
        const { screen, press, error } = await renderQuestion(new Error('Answer acknowledgement lost'));
        const failure = new Error('App chunk unavailable');
        vi.doMock(ACTIONS, () => { throw failure; });
        await act(async () => { await press('check'); });

        expect(screen.getTextContent()).toContain(t('inbox.work.question.notConfirmed'));
        expect(screen.findHostByTestId('quick.check')).toBeDefined();
        expect((error() as Error).cause ?? error()).toBe(failure);
        expect(answers()).toHaveLength(0);
    });
});
