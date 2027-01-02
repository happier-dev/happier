import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readSessionWorkEventV1, type SessionWorkEventV1 } from '@happier-dev/protocol/sessions/messages/sessionWorkEventV1';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { sessionRespondToUserAction } from '@/sync/ops/sessions';
import { recordHelperWorkEvent } from '@/sync/ops/sessions/sessionWorkEvents';

import { TranscriptEventRow } from './TranscriptEventRow';
import { filterVisitorTranscriptMessageIds } from './visitorTranscriptRows';

const boundary = vi.hoisted(() => ({ persist: vi.fn(), read: vi.fn(), respond: vi.fn() }));
const viewer = vi.hoisted(() => ({ scope: { serverId: 'home', accountId: 'nora' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }));
const { scope } = viewer;
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// The write that leaves for the Home.
vi.mock('@/sync/api/session/sessionMessageInvocationApi', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/api/session/sessionMessageInvocationApi')>(), persistSessionEventMessage: boundary.persist }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc')>(),
    sessionRpcWithServerAccountScope: boundary.respond,
}));
// Reading a Session and the people the viewer knows are Home reads as well.
vi.mock('@/sync/sync', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/sync')>(),
    sync: { ensureSessionVisibleForMessageRoute: boundary.read, acquirePeripheralFeed: () => () => {} } }));
vi.mock('@/sync/domains/scope/activeServerAccountScope', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/domains/scope/activeServerAccountScope')>(),
    getActiveServerAccountScope: () => viewer.scope,
    captureActiveServerAccountScopeLifetime: () => viewer,
}));

const initial = storage.getState();
beforeEach(() => { boundary.respond.mockReset(); boundary.read.mockReset().mockResolvedValue({ kind: 'missing' }); boundary.persist.mockReset().mockResolvedValue(undefined); });
afterEach(() => { storage.setState(initial, true); standardCleanup(); });

const question = (isSecret = false) => ({ completedRequests: { ask: { tool: 'AskUserQuestion', kind: 'user_action', status: 'approved', createdAt: 1, completedAt: 2,
    questionV1: true, arguments: { questions: [{ id: 'kind', question: 'Which one?', selection: 'text', ...(isSecret ? { isSecret: true } : {}) }] },
    structuredAnswersV1: { kind: 'Physical   cards only' } } } }) as unknown as Session['agentState'];
function hold(checkout?: Partial<Session> | null) {
    storage.setState({ profileScope: scope, sessions: {
        lead: createSessionFixture({ id: 'lead', serverId: 'home', latestTurnId: 'turn-1' }),
        ...(checkout === null ? {} : { checkout: createSessionFixture({ id: 'checkout', serverId: 'home', manager: { sessionId: 'lead' } as Session['manager'],
            metadata: { path: '/work', host: 'runner', summary: { text: 'Checkout', updatedAt: 1 } }, ...checkout }) }),
    } });
}
async function show(event: Omit<SessionWorkEventV1, 'v' | 'kind'> & { kind: string }) {
    const screen = await renderScreen(<TranscriptEventRow event={{ type: 'message', message: 'Somebody did it', sessionWorkEventV1: { v: 1, ...event } }}
        messageId="line" sessionId="lead" serverId="home" createdAt={1_700_000_000_000} />);
    await flushHookEffects();
    return screen;
}
const checkout = [{ name: 'Checkout', sessionId: 'checkout' }];

it('credits the applied responder after a different person withdraws a kept answer and the lead reopens', async () => {
    hold();
    const retained = { ok: true, pendingAnswerLocalId: 'nora-kept' };
    boundary.respond.mockResolvedValueOnce(retained).mockResolvedValueOnce(undefined);
    // The Home stores a single message for each local id.
    const stored = new Map<string, SessionWorkEventV1>();
    boundary.persist.mockImplementation(async ({ localId, data }) => {
        if (!stored.has(localId)) stored.set(localId, readSessionWorkEventV1(data)!);
    });
    const answer = { id: 'ask', turnId: 'turn-1', requestCreatedAt: 1, approved: true } as const;
    expect(await sessionRespondToUserAction('checkout', { ...answer, answers: { kind: ['Digital only'] } },
        { scope, retainNativeAnswer: true, workEventLifetime: viewer })).toEqual(retained);
    await flushHookEffects();
    expect(storage.getState().sessionPending.checkout?.messages.map(row => row.localId)).toContain('nora-kept');

    // The next queue snapshot reflects withdrawal. Sam then answers the same occurrence.
    storage.getState().applyPendingMessages('checkout', []);
    const sam = { ...viewer, scope: { ...scope, accountId: 'sam' } };
    await sessionRespondToUserAction('checkout', { ...answer, answers: { kind: ['Physical cards only'] } },
        { scope: sam.scope, workEventLifetime: sam });
    await flushHookEffects();
    hold({ agentState: question() });
    const [event] = stored.values();
    expect(event).toBeDefined();
    const reopened = await show(event!);
    expect(reopened.getTextContent()).toMatch(/Another person answered Checkout ?: Physical cards only/);
    expect([...stored.values()].map(row => row.accountId)).toEqual(['sam']);
});

it('does not write a lead history line for a refused answer', async () => {
    hold();
    boundary.respond.mockResolvedValueOnce({ ok: false, errorCode: 'permission_request_not_found' });
    await expect(sessionRespondToUserAction('checkout', { id: 'ask', requestCreatedAt: 1, approved: true, answers: { kind: ['Digital only'] } },
        { scope, workEventLifetime: viewer })).rejects.toMatchObject({ rpcErrorCode: 'permission_request_not_found' });
    await flushHookEffects();
    expect(boundary.persist).not.toHaveBeenCalled();
});

it('writes what happened with a helper into the chat with its lead, and the same answer only under one id', async () => {
    hold();
    recordHelperWorkEvent({ kind: 'answered', sessionId: 'checkout', serverId: 'home', requestId: 'ask' });
    recordHelperWorkEvent({ kind: 'answered', sessionId: 'checkout', serverId: 'home', requestId: 'ask' });
    await flushHookEffects();
    const [first, second] = boundary.persist.mock.calls.map(([call]) => call);
    expect(first).toMatchObject({ sessionId: 'lead', scope });
    expect(second.localId).toBe(first.localId);
    expect(readSessionWorkEventV1(first.data)).toEqual({ v: 1, kind: 'answered', accountId: 'nora', helpers: checkout, requestId: 'ask' });
    // The answer itself stays in the helper's chat, which others with this one may not be able to open.
    expect(JSON.stringify(first.data)).not.toContain('Physical');
});

it('writes a line of its own for a question asked again, and for another helper, under the same number', async () => {
    hold();
    const held = storage.getState().sessions;
    storage.setState({ sessions: { ...held, search: { ...held.checkout!, id: 'search' } } });
    recordHelperWorkEvent({ kind: 'answered', sessionId: 'checkout', serverId: 'home', requestId: 'ask', requestCreatedAt: 1 });
    recordHelperWorkEvent({ kind: 'answered', sessionId: 'checkout', serverId: 'home', requestId: 'ask', requestCreatedAt: 5 });
    recordHelperWorkEvent({ kind: 'answered', sessionId: 'search', serverId: 'home', requestId: 'ask', requestCreatedAt: 1 });
    await flushHookEffects();
    expect(new Set(boundary.persist.mock.calls.map(([call]) => call.localId)).size).toBe(3);
});

it('does not say the answer to a question asked again later under the same number', async () => {
    const again = question() as unknown as { completedRequests: { ask: Record<string, unknown> } };
    Object.assign(again.completedRequests.ask, { createdAt: 1_700_000_060_000, completedAt: 1_700_000_070_000 });
    hold({ agentState: again as unknown as Session['agentState'] });
    const screen = await show({ kind: 'answered', accountId: 'sam', helpers: checkout, requestId: 'ask', requestCreatedAt: 1 });
    expect(screen.getTextContent()).toContain('answered Checkout');
    expect(screen.getTextContent()).not.toContain('Physical');
});

it('keeps the words of a question asked before its line was written out of it, and says those of its own', async () => {
    hold({ agentState: question() });
    recordHelperWorkEvent({ kind: 'answered', sessionId: 'checkout', serverId: 'home', requestId: 'ask', requestCreatedAt: 0 });
    recordHelperWorkEvent({ kind: 'answered', sessionId: 'checkout', serverId: 'home', requestId: 'ask', requestCreatedAt: 1 });
    await flushHookEffects();
    // Both lines are written after the second question began, and the helper keeps only that one's answer.
    const [first, second] = boundary.persist.mock.calls.map(([call]) => readSessionWorkEventV1(call.data)!);
    const earlier = await show(first!);
    expect(earlier.getTextContent()).toContain('You answered Checkout');
    expect(earlier.getTextContent()).not.toContain('Physical');
    await earlier.unmount();
    expect((await show(second!)).getTextContent()).toContain('Physical cards only');
});

it('says no words for a line that does not tell which question it was about', async () => {
    hold({ agentState: question() });
    const screen = await show({ kind: 'answered', accountId: 'sam', helpers: checkout, requestId: 'ask' });
    expect(screen.getTextContent()).toContain('answered Checkout');
    expect(screen.getTextContent()).not.toContain('Physical');
});

it('writes nothing for a Session without a lead', async () => {
    hold();
    recordHelperWorkEvent({ kind: 'wrote', sessionId: 'lead', serverId: 'home' });
    await flushHookEffects();
    expect(boundary.persist).not.toHaveBeenCalled();
});

it('says "You" to whoever pressed, and reads the answer from the helper’s own chat', async () => {
    hold({ agentState: question() });
    const screen = await show({ kind: 'answered', accountId: 'nora', helpers: checkout, requestId: 'ask', requestCreatedAt: 1 });
    expect(screen.getTextContent()).toMatch(/You answered Checkout ?: Physical cards only/);
});

it('loads the helper it knows only from a list, and then says the answer', async () => {
    hold({ agentState: null });
    const row = storage.getState().sessions.checkout!;
    // What the list told of it is newer than what is held here, which has no answer yet.
    storage.setState({ sessionListRowsByServerId: { home: { checkout: buildSessionListRenderableFromSession({ ...row, metadataVersion: row.metadataVersion + 1, agentStateVersion: row.agentStateVersion + 1 }) } } } as never);
    boundary.read.mockImplementation(async () => {
        hold({ agentState: question(), metadataVersion: row.metadataVersion + 1, agentStateVersion: row.agentStateVersion + 1 });
        return { kind: 'available', sessionId: 'checkout', serverId: 'home' };
    });
    const screen = await show({ kind: 'answered', accountId: 'nora', helpers: checkout, requestId: 'ask', requestCreatedAt: 1 });
    expect(boundary.read).toHaveBeenCalledWith('checkout', expect.objectContaining({ hydrateMessages: false }));
    expect(screen.getTextContent()).toContain('Physical cards only');
});

it('keeps a secret answer, and one from a chat this person cannot open, out of the line', async () => {
    hold({ agentState: question(true) });
    const secret = await show({ kind: 'answered', accountId: 'nora', helpers: checkout, requestId: 'ask', requestCreatedAt: 1 });
    expect(secret.getTextContent()).toContain('You answered Checkout');
    expect(secret.getTextContent()).not.toContain('Physical');
    await secret.unmount();
    hold(null);
    const closed = await show({ kind: 'answered', accountId: 'nora', helpers: checkout, requestId: 'ask', requestCreatedAt: 1 });
    expect(closed.getTextContent()).not.toContain(':');
});

it('does not call another person "You"', async () => {
    hold();
    const screen = await show({ kind: 'stopped', accountId: 'sam', helpers: checkout });
    expect(screen.getTextContent()).toContain('Another person stopped Checkout');
    expect(screen.getTextContent()).not.toContain('You');
});

it('shows the plain sentence of a record it does not know', async () => {
    const screen = await show({ kind: 'promoted', accountId: 'nora', helpers: checkout });
    expect(screen.getTextContent()).toContain('Somebody did it');
});

it.each([
    ['nora', 'You saved it as tasks. What was under way went on'],
    ['sam', 'Another person saved it as tasks. What was under way went on'],
])('shows the saved Work line for a press by %s', async (accountId, sentence) => {
    hold();
    const screen = await show({ kind: 'saved_as_tasks', accountId, helpers: [] });
    expect(screen.getTextContent()).toContain(sentence);
});

it('leaves the saved Work line out of a public transcript and keeps the conversation', () => {
    expect(filterVisitorTranscriptMessageIds(['question', 'saved'], {
        question: { kind: 'user-text', id: 'question', localId: null, createdAt: 1, text: 'Keep working' },
        saved: {
            kind: 'agent-event', id: 'saved', localId: 'session-work-event:saved_as_tasks:test', createdAt: 2,
            event: { type: 'message', message: 'Somebody saved it as tasks. What was under way went on',
                sessionWorkEventV1: { v: 1, kind: 'saved_as_tasks', accountId: 'nora', helpers: [] } },
        },
    })).toEqual(['question']);
});
