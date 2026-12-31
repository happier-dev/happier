import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ACTION_SPEC_GET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SessionSendUserTextInputFieldsSchema } from '@happier-dev/protocol/actions/specs/session/messages';

import {
    act, createSessionFixture, createTestSessionTranscriptSource, findTestInstanceByTypeContainingText,
    makeToolCall, makeToolViewProps, renderWithSessionTranscriptSource, standardCleanup,
} from '@/dev/testkit';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { clearPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import type { PendingNativeAnswerContent } from '@/sync/domains/state/storageTypes';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ useWindowDimensions: () => ({ width: 390, height: 844, scale: 2, fontScale: 1 }) });
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries({ ...homes, request: createSessionReadBatchFetchBoundary(homes.request) });
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storageStore');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { Text } = await import('@/components/ui/text/Text');
const { t } = await import('@/text');
const { AskUserQuestionView, projectAskUserQuestionDisplayText } = await import('./AskUserQuestionView');
const { ToolTimelineRow } = await import('../../shell/views/ToolTimelineRow');
const { ToolView } = await import('../../shell/views/ToolView');
await import('@/sync/ops/actions/defaultActionExecutor');
const initialState = storage.getState();

const prompt = 'Who gets the discount?';
const choice = 'Only new customers';
const meaning = 'Existing customers keep their current price.';
const question = { question: prompt, header: 'Discount', options: [{ label: choice, description: meaning }] };
const id = 'discount-question';
const turnId = 'discount-turn';
const answeredBy = { kind: 'person', accountId: 'alice' } as const;
const answers = { [prompt]: choice };
const completed = {
    tool: 'AskUserQuestion', kind: 'user_action', status: 'approved', arguments: { questions: [question] },
    turnId, createdAt: 12, completedAt: 20, answeredBy, answers,
} as const;
const offer = 'ask-user-question.tell-lead';
const sendRoute = `/v1/actions/${SESSION_MESSAGE_SEND_ACTION_ID_V1}`;
let serverId: string;

beforeEach(async () => {
    await homes.reset();
    clearPersistenceStorage();
    storage.setState(initialState, true);
    serverId = await homes.addHome({
        name: 'Worker Home', serverUrl: 'https://settled-question.test', serverIdentityId: 'srv_settled_question', accountId: 'alice', currentAccount: true,
    });
    const lead = createSessionFixture({ id: 'lead', serverId, active: true, access: createSessionAccessFixture('owner') });
    const worker = createSessionFixture({ id: 'worker', serverId, manager: { sessionId: lead.id },
        latestTurnId: turnId, latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 10 });
    storage.setState({ sessions: { worker, lead } });
    const leadRecord = createPlainSessionCurrentProjectionRecordFixture({ id: lead.id, active: true, metadata: lead.metadata });
    homes.answer(serverId, '/v2/sessions/lead', { body: { session: leadRecord } });
    homes.answer(serverId, '/v2/sessions/lead?accessProjectionVersion=1', { body: { session: leadRecord } });
});
afterEach(() => standardCleanup());

function renderCard(options: Readonly<{
    questions?: readonly (typeof question & { isSecret?: boolean })[];
    waiting?: PendingNativeAnswerContent;
    completion?: (Omit<typeof completed, 'turnId' | 'createdAt' | 'answeredBy'>
        & { turnId: string; createdAt: number; answeredBy: typeof answeredBy | { kind: 'session'; sessionId: string } }) | null;
}> = {}) {
    const source = createTestSessionTranscriptSource({
        sessionId: 'worker', serverId, interaction: { canSendMessages: true, canApprovePermissions: true },
        agentState: { completedRequests: options.completion === null ? {} : { [id]: options.completion ?? completed } },
    });
    const tool = makeToolCall({
        id, name: 'AskUserQuestion', state: options.waiting ? 'running' : 'completed', createdAt: 12, startedAt: null, completedAt: 40,
        input: { questions: options.questions ?? [question] },
        permission: options.waiting ? { id, turnId, status: 'pending' }
            : { id, turnId, status: 'approved', questionAnswer: { answers }, answeredBy },
    });
    return {
        source, tool,
        screen: renderWithSessionTranscriptSource(
            <AppPaneProvider><AskUserQuestionView {...makeToolViewProps(tool, {
                sessionId: source.sessionId, serverId, messageId: 'discount-message',
            })} /></AppPaneProvider>,
            { ...source, useWaitingAnswer: request => request?.id === id ? options.waiting ?? null : null },
        ),
    };
}

async function serveDelivery(execute: (input: unknown) => unknown) {
    const machineId = 'machine-1';
    const { machine } = await answerExternalActionAccountForHome(homes, serverId, {
        machineId, actionId: ACTION_SPEC_GET_ACTION_ID_V1, tokenEpoch: 0,
        execute: () => ({ actionSpec: actionSpecToActionDefinitionV1(getActionSpec(SESSION_MESSAGE_SEND_ACTION_ID_V1), {
            surface: 'ui', includeOutputSchema: false,
        }) }),
    });
    homes.answer(serverId, 'GET /v1/machines', { body: [machine] });
    await answerExternalActionAccountForHome(homes, serverId, {
        machineId, actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, tokenEpoch: 0, execute,
    });
}

it('reopens with the full prompt, chosen answer and meaning that Find indexes', async () => {
    const mounted = renderCard();
    await (await mounted.screen).unmount();
    const reopened = renderCard();
    const screen = await reopened.screen;
    const blocks = projectAskUserQuestionDisplayText(reopened.tool);
    expect(blocks.map(({ id: blockId, text }) => [blockId, text])).toEqual([
        ['tool-question-0-answer-label', prompt], ['tool-question-0-answer', choice], ['tool-question-0-meaning', meaning],
    ]);
    for (const block of blocks) {
        expect(findTestInstanceByTypeContainingText(screen, Text, block.text)).toBeDefined();
    }
});

const questionRows = [['timeline', ToolTimelineRow], ['card', ToolView]] as const;

it.each(questionRows)('reopens the question, choice and meaning once in a Compact %s row', async (_chrome, Row) => {
    // Compact's general setting is title, including at the phone width.
    storage.setState(state => ({ settings: { ...state.settings, toolViewDetailLevelDefault: 'title' } }));
    // No shortened header: the catalog would otherwise use the full question as its subtitle.
    const tool = makeToolCall({ id, name: 'AskUserQuestion', state: 'completed', createdAt: 12, completedAt: 40,
        input: { questions: [{ ...question, header: undefined }] }, result: { answers } });
    const source = createTestSessionTranscriptSource({ sessionId: 'worker', serverId });
    const open = () => renderWithSessionTranscriptSource(
        <AppPaneProvider><Row tool={tool} sessionId="worker" serverId={serverId} messageId="phone-question" metadata={null} /></AppPaneProvider>,
        source,
    );
    await (await open()).unmount();
    const screen = await open();
    for (const word of [prompt, choice, meaning]) {
        expect(screen.getTextContent().split(word)).toHaveLength(2);
    }
});

it.each(questionRows)('shows both pending prompts once to a read-only viewer with a %s title override', async (_chrome, Row) => {
    storage.setState(state => ({ settings: { ...state.settings, toolViewDetailLevelByToolName: { AskUserQuestion: 'title' } } }));
    const second = 'When does the discount start?';
    const tool = makeToolCall({ id, name: 'AskUserQuestion', state: 'running', createdAt: 12, completedAt: null,
        input: { questions: [{ ...question, header: undefined, allowCustom: true, freeform: {} }, { ...question, header: undefined, question: second }] },
        permission: { id, turnId, status: 'pending', kind: 'user_action' } });
    const source = createTestSessionTranscriptSource({ sessionId: 'worker', serverId,
        interaction: { canSendMessages: false, canApprovePermissions: false } });
    const screen = await renderWithSessionTranscriptSource(
        <AppPaneProvider><Row tool={tool} sessionId="worker" serverId={serverId} messageId="pending-phone-question" metadata={null} /></AppPaneProvider>,
        source,
    );
    for (const promptText of [prompt, second]) {
        expect(screen.getTextContent().split(promptText)).toHaveLength(2);
    }
    expect(screen.findByTestId('ask-user-question.submit')).toBeNull();
    expect(screen.findByTestId('ask-user-question.freeform:0')).toBeNull();
});

it.each(questionRows)('says that a question is answered before its answer is known, without a stand-in for it, in a %s row', async (_chrome, Row) => {
    const tool = makeToolCall({ id, name: 'AskUserQuestion', state: 'completed', createdAt: 12, completedAt: 40, result: null,
        input: { questions: [{ ...question, header: undefined }] },
        permission: { id, turnId, status: 'approved', kind: 'user_action' } });
    const screen = await renderWithSessionTranscriptSource(
        <AppPaneProvider><Row tool={tool} sessionId="worker" serverId={serverId} messageId="answered-question" metadata={null} /></AppPaneProvider>,
        createTestSessionTranscriptSource({ sessionId: 'worker', serverId }),
    );
    expect(screen.getTextContent()).toContain(prompt);
    expect(screen.getTextContent()).toContain(t('tools.askUserQuestion.answered'));
    expect(screen.getTextContent()).not.toContain('-');
});

it.each(questionRows)('keeps what was asked and says once that it ended without an answer in a %s row', async (_chrome, Row) => {
    const tool = makeToolCall({ id, name: 'AskUserQuestion', state: 'error', createdAt: 12, completedAt: 40, result: null,
        input: { questions: [{ ...question, header: undefined }] },
        permission: { id, turnId, status: 'canceled', kind: 'user_action' } });
    const screen = await renderWithSessionTranscriptSource(
        <AppPaneProvider><Row tool={tool} sessionId="worker" serverId={serverId} messageId="ended-question" metadata={null} /></AppPaneProvider>,
        createTestSessionTranscriptSource({ sessionId: 'worker', serverId }),
    );
    expect(screen.getTextContent().split(prompt)).toHaveLength(2);
    expect(screen.getTextContent().split(t('tools.askUserQuestion.withdrawn'))).toHaveLength(2);
    expect(screen.getTextContent()).not.toContain(t('approvals.status.canceled'));
});

it.each(questionRows.flatMap(([chrome, Row]) => ([
    ['run_ended', 'Execution run ended', () => t('tools.askUserQuestion.withdrawnHelperEnded')],
    ['run_turn_stopped', 'Execution run turn stopped', () => t('tools.askUserQuestion.withdrawnHelperStopped')],
    [undefined, 'The plan changed', () => 'The plan changed'],
] as const).map(([canceledCause, reason, words]) => ({ chrome, Row, canceledCause, reason, words }))))('says why a question closed in a $chrome row (cause: $canceledCause)', async ({ Row, canceledCause, reason, words }) => {
    const tool = makeToolCall({ id, name: 'AskUserQuestion', state: 'error', createdAt: 12, completedAt: 40, result: { error: reason },
        input: { questions: [{ ...question, header: undefined }] },
        permission: { id, turnId, status: 'canceled', kind: 'user_action', reason, ...(canceledCause ? { canceledCause } : {}) } });
    const screen = await renderWithSessionTranscriptSource(
        <AppPaneProvider><Row tool={tool} sessionId="worker" serverId={serverId} messageId="closed-question" metadata={null} /></AppPaneProvider>,
        createTestSessionTranscriptSource({ sessionId: 'worker', serverId }),
    );
    expect(screen.getTextContent()).toContain(`${t('tools.askUserQuestion.withdrawn')} · ${words()}`);
    if (canceledCause) expect(screen.getTextContent()).not.toContain(reason);
});

it('opens one editable note and sends exactly one confirmation to the lead on this Home', async () => {
    const delivered = vi.fn((_input: unknown) => ({ status: 'accepted', localId: 'settled-note' }));
    await serveDelivery(delivered);
    const screen = await renderCard().screen;
    expect(screen.findByTestId(offer)).not.toBeNull();
    expect(screen.findByTestId(`${offer}.text`)).toBeNull();
    expect(delivered).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync(`${offer}.open`);
    expect(screen.findByTestId(offer)).toBeNull();
    expect(screen.findByTestId(`${offer}.text`)?.props.value).toContain(choice);
    await act(async () => screen.changeTextByTestId(`${offer}.text`, 'I decided to limit the discount.'));
    const confirm = screen.findByTestId(`${offer}.send`)!;
    await act(async () => { confirm.props.onPress(); confirm.props.onPress(); });
    await vi.waitFor(() => {
        expect(screen.findByTestId(`${offer}.sent`), JSON.stringify({
            failure: screen.findByTestId(`${offer}.failed`)?.props.children,
            delivered: delivered.mock.calls.length,
        })).not.toBeNull();
    }, { timeout: 5000 });
    expect(homes.requestsFor(sendRoute).map(request => request.serverId)).toEqual([serverId]);
    expect(delivered).toHaveBeenCalledTimes(1);
    expect(SessionSendUserTextInputFieldsSchema.parse(delivered.mock.calls[0]![0])).toMatchObject({
        sessionId: 'lead', message: expect.stringContaining('I decided to limit the discount.'),
        structuredInput: { mentions: [expect.objectContaining({ ref: 'session:worker' })] },
    });
});

it('keeps the edited note and answer when the lead refuses the send', async () => {
    await serveDelivery(() => ({ status: 'rejected', code: 'session_input_target_unavailable' }));
    const screen = await renderCard().screen;
    await screen.pressByTestIdAsync(`${offer}.open`);
    await act(async () => screen.changeTextByTestId(`${offer}.text`, 'Keep this draft'));
    await screen.pressByTestIdAsync(`${offer}.send`);
    await vi.waitFor(() => expect(screen.findByTestId(`${offer}.failed`)).not.toBeNull());
    expect(homes.requestsFor(sendRoute)).toHaveLength(1);
    expect(screen.findByTestId(`${offer}.text`)?.props.value).toBe('Keep this draft');
    expect(findTestInstanceByTypeContainingText(screen, Text, choice)).toBeDefined();
});

it('keeps the exact occurrence and edited draft when the completed entry arrives', async () => {
    const { source, screen: rendering } = renderCard({
        completion: { ...completed, createdAt: 11, answeredBy: { kind: 'session', sessionId: 'lead' } },
    });
    const screen = await rendering;
    await screen.pressByTestIdAsync(`${offer}.open`);
    await act(async () => screen.changeTextByTestId(`${offer}.text`, 'Written before the entry arrived'));
    await act(async () => source.update({ messages: [], reducerState: null, metadata: null, agentState: { completedRequests: { [id]: completed } } }));
    expect(screen.findByTestId(`${offer}.text`)?.props.value).toBe('Written before the entry arrived');
});

it('uses the completed request commit time instead of the tool result time', async () => {
    const { sessions } = storage.getState();
    storage.setState({ sessions: { ...sessions, worker: {
        ...sessions.worker!, latestTurnStatus: 'completed', latestTurnStatusObservedAt: 30,
    } } });
    const screen = await renderCard().screen;
    expect(findTestInstanceByTypeContainingText(screen, Text, choice)).toBeDefined();
    expect(screen.findByTestId(offer)).toBeNull();
});

it('suggests one note containing only answered questions in the set', async () => {
    const unanswered = { question: 'Where should we advertise?', header: 'Promotion', options: [] };
    const screen = await renderCard({ questions: [question, unanswered] }).screen;
    await screen.pressByTestIdAsync(`${offer}.open`);
    const value = screen.findByTestId(`${offer}.text`)?.props.value;
    expect(value).toContain(prompt);
    expect(value).toContain(choice);
    expect(value).not.toContain(unanswered.question);
});

it('withholds the note while the answer waits for the computer', async () => {
    const screen = await renderCard({ completion: null, waiting: { id, turnId, approved: true, answers: { [prompt]: [choice] } } }).screen;
    expect(screen.findByTestId('ask-user-question.answer-waiting')).not.toBeNull();
    expect(screen.findByTestId(offer)).toBeNull();
});

it('withholds one note for a set that includes a secret question', async () => {
    const screen = await renderCard({ questions: [question, { ...question, question: 'Recovery secret?', isSecret: true }] }).screen;
    expect(findTestInstanceByTypeContainingText(screen, Text, choice)).toBeDefined();
    expect(screen.findByTestId(offer)).toBeNull();
});

it('withholds the note when the worker has no lead', async () => {
    const { sessions } = storage.getState();
    storage.setState({ sessions: { ...sessions, worker: { ...sessions.worker!, manager: null } } });
    const screen = await renderCard().screen;
    expect(findTestInstanceByTypeContainingText(screen, Text, choice)).toBeDefined();
    expect(screen.findByTestId(offer)).toBeNull();
});
