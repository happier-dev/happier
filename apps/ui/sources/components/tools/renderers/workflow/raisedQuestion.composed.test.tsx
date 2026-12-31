import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { normalizeInteractionTransientQuestionsV1, toStructuredQuestionPermissionInput } from '@happier-dev/protocol/plugins/interactions/transientV1';
import { SessionNeedsYouRaiseInputV1Schema } from '@happier-dev/protocol/sessions/permissions/v1';
import { listPendingRequestListsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';
import type { AgentState } from '@happier-dev/session-core/state';
import type { SessionTranscriptActions } from '@/components/sessions/transcript/source/types';
import { createSessionFixture, createTestSessionTranscriptSource, makeToolCall, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { clearPersistenceStorage } from '@/sync/domains/state/persistenceStorage';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries({ ...homes, request: createSessionReadBatchFetchBoundary(homes.request) });
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storageStore');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { projectToolFindText } = await import('../core/toolDisplayText');
const { ToolTimelineRow } = await import('../../shell/views/ToolTimelineRow');
await import('../../shell/views/ToolInlineBody');
await import('@/sync/ops/actions/defaultActionExecutor');
const initialState = storage.getState();

const id = 'broken-question';
const prompt = 'What do we do when something arrives broken?';
const meaning = 'They keep the broken one';
const input = { questions: [{ id: 'broken', required: true, selection: 'single', allowCustom: true, question: prompt,
    options: [{ id: 'new', label: 'Send a new one', description: meaning }] }] };
const metadata = { path: '/shop', host: 'shop', bot: { kind: 'bot' as const } };
const asked = { tool: 'AskUserQuestion', kind: 'user_action', source: SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1, turnId: 'turn-1', createdAt: 12, arguments: input,
    currentHandler: { kind: 'person' }, questionV1: { mode: 'continue', assumption: 'I ask each time', type: 'decision', lasting: true } } as const;
let serverId: string;

beforeEach(async () => {
    await homes.reset();
    clearPersistenceStorage();
    storage.setState(initialState, true);
    serverId = await homes.addHome({ name: 'Shop', serverUrl: 'https://raised-question.test', serverIdentityId: 'srv_raised_question', accountId: 'nora', currentAccount: true });
});
afterEach(() => standardCleanup());

function renderRow(options: Readonly<{ access?: 'owner' | 'edit'; answered?: boolean; deferred?: boolean; input?: unknown }> = {}) {
    const rowInput = options.input ?? input;
    const request = { ...asked, arguments: rowInput };
    const answerUserAction = vi.fn<SessionTranscriptActions['answerUserAction']>(async () => {});
    const agentState: AgentState = options.answered
        ? { completedRequests: { [id]: { ...request, status: 'approved', completedAt: 20, answers: { broken: 'new' } } } }
        : { requests: { [id]: { ...request, ...(options.deferred ? { deferred: true } : {}) } } };
    const session = createSessionFixture({ id: 'shop', serverId, metadata, agentState, access: createSessionAccessFixture(options.access ?? 'owner') });
    storage.setState({ sessions: { shop: session } });
    const source = { ...createTestSessionTranscriptSource({
        sessionId: 'shop', serverId, metadata, interaction: { canSendMessages: true, canApprovePermissions: true },
        agentState,
        actions: { respondToPermission: async () => {}, answerUserAction, abort: async () => {}, submitMessage: async () => {} },
    }),
        // As in the App: what was put off is only listed for the one who asks for it.
        usePendingUserActionRequest: (requestId: string | null, includeDeferredQuestions?: boolean) =>
            listPendingRequestListsFromSession(session, undefined, () => null, { includeDeferredQuestions })
                .userActionRequests.find(request => request.id === requestId) ?? null,
    };
    const tool = makeToolCall({
        id, name: 'AskUserQuestion', state: options.answered ? 'completed' : 'running', createdAt: 12, startedAt: null, completedAt: options.answered ? 20 : null, input: rowInput,
        permission: { id, turnId: 'turn-1', requestCreatedAt: 12, source: SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1, kind: 'user_action',
            ...(options.answered ? { status: 'approved', questionAnswer: { answers: { broken: 'new' } }, answeredBy: { kind: 'person', accountId: 'nora' } } : { status: 'pending' }) },
    });
    return { tool, answerUserAction, screen: renderWithSessionTranscriptSource(
        <AppPaneProvider><ToolTimelineRow tool={tool} sessionId="shop" serverId={serverId} messageId="message-1" metadata={metadata} /></AppPaneProvider>, source) };
}

it('leaves one line with the answer, and Find looks through what that line shows', async () => {
    const { tool, screen: rendering } = renderRow({ answered: true });
    const screen = await rendering;
    expect(screen.findByTestId('tool-timeline-row')).toBeNull();
    expect(screen.findByTestId('ask-user-question.answer-line')).not.toBeNull();
    const shown = screen.getTextContent();
    expect(shown).toContain(`${prompt} Send a new one`);
    expect(shown).not.toContain(meaning);
    const found = projectToolFindText(tool, { metadata, toolViewTimelineChromeMode: 'activity_feed' });
    expect(found.map(block => block.text)).toEqual([prompt, 'Send a new one']);
    // Nothing of it is kept yet, so it can be kept and there is nothing to change.
    expect(screen.findByTestId('ask-user-question.remember')).not.toBeNull();
    expect(screen.findByTestId('ask-user-question.change')).toBeNull();
});

it('shows the raised question’s optional short header on its answered line and in Find', async () => {
    const header = 'Broken delivery';
    const raised = SessionNeedsYouRaiseInputV1Schema.parse({
        mode: 'continue', type: 'decision', assumption: 'I ask each time',
        questions: [{ id: 'broken', type: 'singleChoice', prompt, header, allowCustom: true,
            choices: [{ id: 'new', label: 'Send a new one', description: meaning }] }],
    });
    if (!('questions' in raised)) throw new Error('Expected a raised question');
    const questionInput = toStructuredQuestionPermissionInput(normalizeInteractionTransientQuestionsV1({
        kind: 'questions', questions: raised.questions,
    }));

    const { tool, screen: rendering } = renderRow({ answered: true, input: questionInput });
    const screen = await rendering;
    const answered = screen.findByTestId('ask-user-question.answer-line');
    expect(answered).not.toBeNull();
    const shown = screen.getTextContent(answered!);
    expect(shown).toContain(header);
    expect(shown).toContain('Send a new one');
    expect(shown).not.toContain(prompt);
    expect(projectToolFindText(tool, { metadata, toolViewTimelineChromeMode: 'activity_feed' }).map(block => block.text))
        .toEqual([header, 'Send a new one']);
});

it('puts a Bot’s question off for its owner, who takes it up again from its line', async () => {
    const open = renderRow();
    const card = await open.screen;
    expect(card.findByTestId('tool-timeline-row')).toBeNull();
    expect(card.findByTestId('ask-user-question.dismiss')).toBeNull();
    await card.pressByTestIdAsync('ask-user-question.later');
    expect(open.answerUserAction.mock.calls).toEqual([[{ id, disposition: 'later', turnId: 'turn-1', requestCreatedAt: 12 }]]);
    await card.unmount();

    const later = await renderRow({ deferred: true }).screen;
    expect(later.findByTestId('ask-user-question.for-later')).not.toBeNull();
    expect(later.findByTestId('ask-user-question.withdrawn')).toBeNull();
    await later.pressByTestIdAsync('ask-user-question.take-up');
    expect(later.findByTestId('ask-user-question.submit')).not.toBeNull();
    expect(later.findByTestId('ask-user-question.for-later')).toBeNull();
});

it('offers somebody who isn’t the owner to dismiss the question, not to put it off', async () => {
    const screen = await renderRow({ access: 'edit' }).screen;
    expect(screen.findByTestId('ask-user-question.later')).toBeNull();
    expect(screen.findByTestId('ask-user-question.dismiss')).not.toBeNull();
});

it('sends the answer once and says so when it could not be remembered', async () => {
    const { answerUserAction, screen: rendering } = renderRow();
    const screen = await rendering;
    await screen.pressByTestIdAsync('ask-user-question.option:0:0');
    await screen.pressByTestIdAsync('ask-user-question.submit');
    await vi.waitFor(() => expect(screen.findByTestId('ask-user-question.not-remembered')).not.toBeNull());
    expect(answerUserAction.mock.calls.map(([sent]) => sent.answers)).toEqual([{ broken: ['new'] }]);
    expect(screen.getTextContent()).toContain(`${prompt} Send a new one`);
    expect(screen.findByTestId('ask-user-question.remember')).not.toBeNull();
});
