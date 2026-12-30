import '@happier-dev/protocol/actions/actionApprovalPolicy';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';

import { createConsultationActions } from '@/components/questions/askSomebody/consultationActions';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { questionSet, useQuestionSet, type QuestionSetMember } from '@/components/tools/renderers/workflow/questionSet';
import { retainQuestionForm } from '@/components/tools/renderers/workflow/useQuestionForm';
import { act, createRootLayoutFeaturesResponse, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { answerDiscussionThreadForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { storage } from '@/sync/domains/state/storage';

import { questionSetOccurrence } from '../askAboutQuestions';
import { InboxLookedAt } from '../InboxLookedAt';
import { readSetScope, SetAdvice, useSetConsultationIds } from './SetAdvice';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();

afterEach(async () => {
    await act(async () => { questionSet.close(); });
    standardCleanup();
});

function Prepared() {
    const { entries } = useQuestionSet();
    const scope = React.useMemo(() => readSetScope(entries), [entries]);
    const ids = useSetConsultationIds(scope, entries);
    return <>{scope ? ids.map(id => <SetAdvice key={id} scope={scope} id={id} entries={entries} />) : null}</>;
}

it('fills the questions that are not on the screen from one answer, leaves out what was not said, and sends nothing', async () => {
    await homes.reset();
    const serverId = await homes.addHome({ name: 'In one go', serverUrl: 'https://one-go.test', accountId: 'alice', currentAccount: true });
    const scope = { serverId, accountId: 'alice' };
    const features = createRootLayoutFeaturesResponse();
    expect(tryWriteServerEnabledBitInPlace(features, 'sessions.conversations', true)).toBe(true);
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    const sessionId = 'one-go-source';
    const asked = [
        { id: 'cover', question: 'Which one goes on the cover?', options: [{ label: 'The mug' }, { label: 'The vase' }] },
        { id: 'note', question: 'What should the note say?', options: [] },
        { id: 'day', question: 'Which day?', options: [{ label: 'Tuesday' }, { label: 'Friday' }] },
        { id: 'own', question: 'Which train?', options: [] },
    ];
    const members = asked.map(({ id, question, options }, index): QuestionSetMember => ({ key: id, address: { serverId, sessionId }, sessionTitle: 'Spring',
        request: { kind: 'user_action', tool: 'AskUserQuestion', id, createdAt: index + 1, arguments: { questions: [{ question, options }] } } }));
    storage.getState().activateSessionLocalStateScope(scope);
    storage.getState().applySessions([createSessionFixture({ id: sessionId, serverId, active: true, encryptionMode: 'plain', updatedAt: 1, agentStateVersion: 1,
        agentState: { requests: Object.fromEntries(members.map(({ request }) => [request.id, { tool: request.tool, kind: 'user_action' as const,
            arguments: request.arguments, createdAt: request.createdAt! }])), completedRequests: {} } })]);
    const bound = await resolveServerCredentialAccountScope(serverId);
    if (bound.kind !== 'bound') throw new Error('The Home must be signed in');
    captureServerCredentialAccountScopeLifetime(bound);
    questionSet.start(members);
    const own = retainQuestionForm(scope, sessionId, members[3]!.request);
    own.update(state => ({ ...state, freeformAnswers: new Map([[0, 'My train']]) }));
    own.dispose();
    const inbox = members.map(member => ({ itemKey: member.key, member }));
    const screen = await renderScreen(<><InboxLookedAt questions={inbox} results="inbox" /><Prepared /></>);
    expect(screen.findByTestId('inbox.looked-at')).toBeNull();

    const thread = answerDiscussionThreadForTests(homes, serverId, { loseCreate: false, loseFirstRejoin: false });
    await act(async () => {
        const result = await createConsultationActions(scope).ask({
            adviser: { kind: 'person', accountId: 'bob', name: 'Bob' }, share: false, title: 'In one go', line: 'The vase, and write that all is well', picked: [],
            items: members.map(member => ({ occurrence: questionSetOccurrence(scope, member),
                questions: normalizeAskUserQuestionInput(member.request.arguments)!.questions })),
        });
        if (!result.ok) throw new Error(result.failure.errorCode);
        const root = thread.messages[0]!;
        thread.messages.push({ ...root, id: 'one-go-advice', seq: 2, localId: 'one-go-advice-local', createdAt: 11,
            authorAccountId: 'bob', accountActor: { v: 1, accountId: 'bob', profile: null }, replyTarget: { kind: 'message', messageId: root.id },
            content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: '1. The vase\n2. All is well.\n4. Intercity' }] } } });
    });

    await vi.waitFor(() => expect(questionSet.readState().entries.map(entry => entry.words)).toEqual([['The vase'], ['All is well.'], [''], ['My train']]));
    const { entries } = questionSet.readState();
    expect(entries.map(entry => entry.ready)).toEqual([true, true, false, true]);
    expect(entries.every(entry => entry.outcome === null)).toBe(true);

    // The Inbox offers exactly the questions something was said about, to check and send together.
    await screen.pressByTestIdAsync('inbox.looked-at.check');
    expect(questionSet.readState().entries.map(entry => entry.key)).toEqual(['cover', 'note', 'own']);
});
