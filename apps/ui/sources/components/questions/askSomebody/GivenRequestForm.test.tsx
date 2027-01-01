import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest, settleInitialHomeReadsForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDiscussionClient } from '@/sync/api/discussions/discussionActions';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { writeGiverAnswer } from '@/sync/domains/discussions/discussionAskedRequests';
import { getDiscussionRepository } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await import('@/sync/syncEngine');
const { GivenRequestForm } = await import('./GivenRequestForm');

afterEach(standardCleanup);

it('keeps the quoted question visible without a words field while its Session form is unknown', async () => {
    const screen = await renderScreen(<GivenRequestForm
        target={{ serverId: 'home', accountId: 'sam', discussionId: 'discussion', messageId: 'giving' }}
        request={{ questions: [{ question: 'Where should we go?', options: [{ label: 'Paris' }] }], line: '', picked: [], sources: [] }}
        route={{ serverId: 'home', sessionId: 'session', requestId: 'question', requestCreatedAt: 1, handoverLocalId: 'giving' }}
        name="Alex" lifetime={null} repository={null}
    />);
    try {
        expect(screen.findByTestId('asked-request.giving.0')).not.toBeNull();
        expect(screen.findByTestId('asked-request.giving.0.words')).toBeNull();
    } finally { await screen.unmount(); }
});

const trip = { questions: [{ question: 'Where should we go?', options: [{ label: 'Paris' }] }] };
const projectKey = { projectSecret: { name: 'TRIP_KEY', choiceId: 'give' }, questions: [{ id: 'key', question: 'Can I have the key?', required: true, selection: 'single',
    options: [{ id: 'give', label: 'The key' }, { id: 'without', label: 'Go on without' }] }] };

it.each([
    { name: 'can be answered', question: trip, shown: 'asked-request.giving.0.words' },
    { name: 'leaves a key to the Session’s owner', question: projectKey, shown: 'ask-user-question.project-key.note' },
])('$name when only the list\'s short copy of its Session had arrived before', async ({ question, shown }) => {
    const sessionId = 'trip';
    const answers = new Map<string, unknown>();
    // The Agent's own state stays with the owner: this person reads the question in the chat's messages.
    const { session } = createPlainSessionByIdResponseFixture(createSessionFixture({
        id: sessionId, active: true, encryptionMode: 'plain', agentState: null, access: createSessionAccessFixture('edit', { approveRuntimePermissions: true }),
    }));
    answers.set(`/v2/sessions/${sessionId}`, { session: { ...session, latestTurnId: 'turn', latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 1,
        pendingUserActionRequestCount: 1, pendingPermissionRequestCount: 0, pendingRequestObservedAt: 1 } });
    const meta = { source: 'runtime', runtimeEventKind: 'tool-call', runtimeTurnId: 'turn' };
    const stored = [
        { type: 'tool-call', callId: 'question', id: 'ask', name: 'AskUserQuestion', input: question },
        { type: 'tool-call', callId: 'question', id: 'permission-request:question:1:pending', name: 'AskUserQuestion', input: {}, permission: {
            id: 'question', toolCallId: 'question', turnId: 'turn', status: 'pending', kind: 'user_action',
            questionFormV1: [{ allowCustom: true, required: true, multiple: false }] } },
    ].map((data, index) => ({ id: `row-${index}`, seq: index + 1, localId: null, createdAt: index + 1, updatedAt: index + 1,
        content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'claude', data }, ...(index === 0 ? { meta } : {}) } } }));
    answers.set(`/v1/sessions/${sessionId}/messages`, { messages: stored, hasMore: false });
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://given.test', serverIdentityId: 'srv_given', accountId: 'sam',
        request: async (url) => { const body = answers.get(new URL(String(url)).pathname); return body ? Response.json(body) : null; } });
    await settleInitialHomeReadsForTest();
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const serverId = lifetime.scope.serverId;
    storage.setState({ sessionListRowsByServerId: { [serverId]: { [sessionId]: createSessionListRenderableSessionFixture({
        id: sessionId, serverId, active: true, access: createSessionAccessFixture('edit'),
    }) } } });
    const screen = await renderScreen(<GivenRequestForm
        target={{ serverId, accountId: 'sam', discussionId: 'discussion', messageId: 'giving' }}
        request={{ questions: [{ question: 'Where should we go?', options: [{ label: 'Paris' }] }], line: '', picked: [], sources: [] }}
        route={{ serverId, sessionId, requestId: 'question', turnId: 'turn', requestCreatedAt: 1, handoverLocalId: 'giving' }}
        name="Alex" lifetime={lifetime} repository={null}
    />);
    try {
        await vi.waitFor(() => expect(screen.findByTestId(shown)).not.toBeNull(), { timeout: 5_000 });
        if (question === projectKey) {
            expect(screen.findByTestId('ask-user-question.option:0:0')).toBeNull();
            expect(screen.findByTestId('ask-user-question.option:0:1')).not.toBeNull();
            expect(screen.findByTestId('ask-user-question.project-key.value')).toBeNull();
        }
    } finally { await screen.unmount(); await connection.dispose(); }
});

const first = () => t('tools.askUserQuestion.anotherAnswerFirst');
const settledWords = () => t('askSomebody.you.settled');

/** The private thread of the two: Alex's question to Sam, and what Alex answered themself. */
function thread(own: boolean) {
    // The Home shows a message's local id to its author alone, so Sam gets none.
    const row = (seq: number, parts: readonly string[], replyTarget?: object) => ({ id: seq === 1 ? 'giving' : `m${seq}`, discussionId: 'discussion', localId: null, seq,
        authorAccountId: 'alex', accountActor: null, producerV1: null, mentionedAccountIds: [], createdAt: seq,
        content: { t: 'plain', v: { v: 1, parts: parts.map(text => ({ t: 'text', text })) } }, ...(replyTarget ? { replyTarget } : {}) });
    const replyTarget = { kind: 'message', messageId: 'giving' };
    // An ordinary reply of theirs is not the answer.
    const messages = [row(1, ['Where should we go?']), ...(own ? [row(2, writeGiverAnswer('Answered', 'Lisbon').parts.map(part => part.t === 'text' ? part.text : ''), replyTarget)] : []), row(3, ['Thanks anyway'], replyTarget)];
    const { content: _content, mentionedAccountIds: _mentions, replyTarget: _target, discussionId: _id, ...latestMessage } = messages.at(-1)!;
    return { messages: { messages, hasMoreOlder: false, messageSeq: 3 }, discussion: { discussion: { id: 'discussion', ownerAccountId: 'alex', encryptionMode: 'plain',
        anchor: null, access: 'edit', keyReadiness: true, dataEncryptionKey: null, creationLocalId: null, titleContent: { t: 'plain', v: { v: 1, title: 'Your pick' } },
        latestMessage, messageSeq: 3, lastReadSeq: 0, unreadCount: 3, unreadMentionCount: 0, openCommentCount: null, recentAuthorAccountIds: ['alex'], archivedAt: null,
        capabilities: { postMessages: true, rename: false, archive: false, restore: false, askAgent: true, sendToSession: true, manageAccess: false, leave: true } } } };
}

it.each([
    { name: 'who answered and what, from the thread of the two', settled: { status: 'approved', decision: 'approved' }, result: null, own: true, shows: () => ['Lisbon', t('workflows.run.answeredBy', { name: 'Alex' })], hides: () => ['Rome', 'Thanks anyway', first(), settledWords()] },
    { name: 'the accepted answer', settled: { status: 'approved', decision: 'approved' }, result: { answers: { 'Where should we go?': ['Paris'] } }, shows: () => ['Paris', first()], hides: () => ['Rome', settledWords()] },
    { name: 'that another answer came first when the chat holds no words of it', settled: { status: 'approved', decision: 'approved' }, result: null, shows: () => [first()], hides: () => ['Rome', settledWords()] },
    { name: 'no answer when it was taken back', settled: { status: 'canceled' }, result: null, shows: () => [settledWords()], hides: () => [first()] },
])('opened again after somebody else settled the question shows $name', async ({ settled, result, shows, hides, ...more }) => {
    const sessionId = 'settled-trip';
    const { session } = createPlainSessionByIdResponseFixture(createSessionFixture({
        id: sessionId, active: true, encryptionMode: 'plain', agentState: null, access: createSessionAccessFixture('edit', { approveRuntimePermissions: true }),
    }));
    const meta = { source: 'runtime', runtimeEventKind: 'tool-call', runtimeTurnId: 'turn' };
    const permission = { id: 'question', toolCallId: 'question', turnId: 'turn' };
    const stored = [
        { type: 'tool-call', callId: 'question', id: 'ask', name: 'AskUserQuestion', input: trip },
        { type: 'tool-call', callId: 'question', id: 'permission-request:question:1:pending', name: 'AskUserQuestion', input: {}, permission: {
            ...permission, status: 'pending', kind: 'user_action', questionFormV1: [{ allowCustom: true, required: true, multiple: false }] } },
        { type: 'tool-call', callId: 'question', id: 'permission-request:question:1:settled', name: 'AskUserQuestion', input: {}, permission: { ...permission, ...settled } },
        ...(result ? [{ type: 'tool-result', callId: 'question', id: 'result', output: result, isError: false }] : []),
    ].map((data, index) => ({ id: `settled-${index}`, seq: index + 1, localId: null, createdAt: index + 1, updatedAt: index + 1,
        content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'claude', data }, ...(index === 0 ? { meta } : {}) } } }));
    const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, conversations: { enabled: true } } } });
    const answers = new Map<string, unknown>([
        [`/v2/sessions/${sessionId}`, { session: { ...session, latestTurnId: 'turn', latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: 1,
            pendingUserActionRequestCount: 0, pendingPermissionRequestCount: 0, pendingRequestObservedAt: 1 } }],
        [`/v1/sessions/${sessionId}/messages`, { messages: stored, hasMore: false }],
        ['/v1/features', features],
        ['/v1/features/authenticated', features],
        ['/v1/discussions/discussion', thread('own' in more).discussion],
        ['/v1/discussions/discussion/messages', thread('own' in more).messages],
    ]);
    const connection = await restoreServerAccountForTest({ serverUrl: 'https://given.test', serverIdentityId: 'srv_given', accountId: 'sam',
        request: async (url) => { const body = answers.get(new URL(String(url)).pathname); return body ? Response.json(body) : null; } });
    await settleInitialHomeReadsForTest();
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const serverId = lifetime.scope.serverId;
    const repository = getDiscussionRepository({ scope: lifetime.scope, address: { serverId }, accountLifetime: lifetime,
        client: createDiscussionClient({ scope: lifetime.scope, availability: 'available' }) });
    const screen = await renderScreen(<GivenRequestForm
        target={{ serverId, accountId: 'sam', discussionId: 'discussion', messageId: 'giving' }}
        request={{ questions: [{ question: 'Where should we go?', options: [{ label: 'Paris' }, { label: 'Rome' }] }], line: '', picked: [], sources: [] }}
        route={{ serverId, sessionId, requestId: 'question', turnId: 'turn', requestCreatedAt: 1, handoverLocalId: 'giving' }}
        name="Alex" lifetime={lifetime} repository={repository}
    />);
    try {
        await vi.waitFor(() => { for (const words of shows()) expect(screen.getTextContent()).toContain(words); }, { timeout: 5_000 });
        for (const words of hides()) expect(screen.getTextContent()).not.toContain(words);
        expect(screen.findByTestId('asked-request.giving.0.send')).toBeNull();
    } finally { await screen.unmount(); await connection.dispose(); }
});
