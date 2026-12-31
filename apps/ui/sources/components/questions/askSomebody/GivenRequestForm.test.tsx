import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest, settleInitialHomeReadsForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';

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
