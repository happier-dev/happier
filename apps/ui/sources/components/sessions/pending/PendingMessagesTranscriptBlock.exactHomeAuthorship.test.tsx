import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionFixture, createSessionListRenderableSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { CONTINUATION_LOCAL_ID_PREFIX, deriveManagerNoticeLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1, SESSION_MESSAGE_PROVENANCE_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionMessageAccountActorV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageAccountActorV1';
import { buildSessionPermissionRespondRpcParamsV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { t } from '@/text';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const SHARED_SESSION_ID = 'shared-session';
let home: Awaited<ReturnType<typeof serveSessionActionHome>>;
let homeA: string;
let homeB: string;

/**
 * Two Homes whose Sessions share one raw Session ID, with different viewer
 * Accounts and a different named-collaborator audience. Only the exact Home the
 * transcript was opened for may decide the pending/discarded bylines.
 */
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

vi.mock('./PendingMessagesDragReorderList', () => ({
    PendingMessagesDragReorderList: (props: any) => {
        const children = Array.isArray(props.messages)
            ? props.messages.map((m: any, index: number) =>
                props.renderItem({
                    message: m,
                    index,
                    isDragging: false,
                    renderDragHandle: ({ testID, accessibilityLabel }: { testID?: string; accessibilityLabel?: string }) => React.createElement('View', { testID, accessibilityLabel }),
                }),
            )
            : null;
        return React.createElement('PendingMessagesDragReorderList', props, children, props.footer);
    },
}));

vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: 'MarkdownView' }));
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => React.createElement(
        'DropdownMenu',
        null,
        typeof props.trigger === 'function'
            ? props.trigger({ open: false, openMenu: () => {}, closeMenu: () => {}, toggle: () => {}, selectedItem: null })
            : props.trigger ?? null,
    ),
}));
vi.mock('@/components/ui/scroll/ScrollEdgeFades', () => ({ ScrollEdgeFades: () => null }));
vi.mock('@/components/ui/scroll/ScrollEdgeIndicators', () => ({ ScrollEdgeIndicators: () => null }));
vi.mock('@/components/ui/scroll/useScrollEdgeFades', () => ({
    useScrollEdgeFades: () => ({
        canScrollX: false,
        canScrollY: false,
        visibility: { top: false, bottom: false, left: false, right: false },
        onViewportLayout: () => {},
        onContentSizeChange: () => {},
        onScroll: () => {},
    }),
}));
vi.mock('@/components/ui/layout/layout', () => ({
    layout: { maxWidth: 800, headerMaxWidth: 800 },
    useLayoutMaxWidth: () => 800,
    useLayoutMaxWidthStyle: () => ({ maxWidth: 800 }),
}));

function actor(serverId: string, accountId: string, firstName: string) {
    return {
        serverId,
        ...SessionMessageAccountActorV1Schema.parse({
            v: 1,
            accountId,
            profile: { firstName, lastName: null, username: accountId, avatarUrl: null },
        }),
    };
}

function pending(id: string, authorServerId: string, authorAccountId: string, name: string) {
    return {
        id,
        localId: id,
        text: `text-${id}`,
        displayText: undefined,
        createdAt: 0,
        updatedAt: 0,
        rawRecord: {},
        accountActor: actor(authorServerId, authorAccountId, name),
    };
}

describe('pending queue authorship is decided by the exact Home', () => {
    beforeEach(async () => {
        // The last served Home is active. Both Homes serve real Profile and
        // Settings responses and bind their Accounts through TokenStorage.
        home = await serveSessionActionHome({
            homes: [
                { key: 'b', serverUrl: 'https://home-b.example.test', accountId: 'bob', profile: { name: 'Bob' } },
                { key: 'a', serverUrl: 'https://home-a.example.test', accountId: 'alice', profile: { name: 'Alice' } },
            ],
            route: () => undefined,
        });
        homeA = home.homes.a!.id;
        homeB = home.homes.b!.id;
        const { storage } = await import('@/sync/domains/state/storageStore');
        // The private record belongs to active Home A; Home B's row with the
        // same raw Session ID is published by the real qualified listing owner.
        storage.getState().applySessions([createSessionFixture({
            id: SHARED_SESSION_ID,
            serverId: homeA,
            ownerAccountId: 'alice',
            hasOtherNamedCollaborator: false,
        })]);
        storage.getState().applyServerScopedSessionListRows(homeB, [createSessionListRenderableSessionFixture({
            id: SHARED_SESSION_ID, hasOtherNamedCollaborator: true,
        })], { source: 'rowOnly', mode: 'replace' });
    });

    afterEach(async () => {
        await standardCleanup();
        await home.dispose();
    });

    it('names the selected Home\'s viewer on pending and discarded bylines, not the active Home\'s', async () => {
        const { PendingMessagesTranscriptBlock } = await import('./PendingMessagesTranscriptBlock');
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: SHARED_SESSION_ID,
            serverId: homeB,
            pendingMessages: [pending('p1', homeB, 'bob', 'Bob')] as never,
            discardedMessages: [pending('d1', homeB, 'bob', 'Bob')] as never,
        }));

        // Bob is the viewer in Home B, so both rows read as "You"; the byline is
        // painted at all only because Home B's audience has another named human.
        await vi.waitFor(() => expect(screen.findByTestId('transcript-account-attribution:p1')?.props.children)
            .toBe(t('message.accountActorYou')));
        expect(screen.findByTestId('transcript-account-attribution:d1')?.props.children)
            .toBe(t('message.accountActorYou'));
        const queue = screen.findByType('PendingMessagesDragReorderList');
        expect(queue.props.scope).toBeNull();
        expect(queue.props.sessionId).toBe(SHARED_SESSION_ID);
        expect(queue.props.recipient).toBeNull();
    });

    it('keeps the other Home\'s collaborator a named person rather than the viewer', async () => {
        const { PendingMessagesTranscriptBlock } = await import('./PendingMessagesTranscriptBlock');
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: SHARED_SESSION_ID,
            serverId: homeB,
            pendingMessages: [pending('p2', homeB, 'alice', 'Alice')] as never,
            discardedMessages: [],
        }));

        await vi.waitFor(() => expect(screen.findByTestId('transcript-account-attribution:p2')?.props.children).toBe('Alice'));
    });

    it('shows who wrote a waiting message with a notice id', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { PendingMessagesTranscriptBlock } = await import('./PendingMessagesTranscriptBlock');
        const lead = createSessionFixture({ id: 'lead', serverId: homeA });
        storage.getState().applySessions([{ ...lead, metadata: { ...lead.metadata!, name: 'Lead A' } }]);
        const localId = (version: number) => deriveManagerNoticeLocalId({ sessionId: SHARED_SESSION_ID, version, managerSessionId: null });
        const person = { ...pending('person', homeA, 'bob', 'Bob'), localId: localId(1), text: 'Words from the person' };
        const agent = {
            ...pending('agent', homeA, 'bob', 'Bob'), localId: localId(2), text: 'Words from the Agent',
            rawRecord: { meta: { [SESSION_MESSAGE_PROVENANCE_META_KEY]: { v: 1, kind: 'happierSession', sourceSessionId: 'lead', via: 'mcp' } } },
        };
        const text = 'Words for the managed Agent';
        const notice = {
            ...pending('notice', homeA, 'alice', 'Alice'), localId: localId(3), text,
            rawRecord: buildProtectedSessionInputTextRecordV1({ text, admission: buildTrustedHostSessionInputAdmissionV1('agent') }),
        };
        const screen = await renderScreen(<PendingMessagesTranscriptBlock
            sessionId={SHARED_SESSION_ID} serverId={homeA} pendingMessages={[person, agent, notice]} discardedMessages={[]}
        />);
        await vi.waitFor(() => expect(screen.findByTestId('transcript-account-attribution:person')?.props.children).toBe('Bob'));
        expect(screen.findByTestId('transcript-provenance-attribution:agent')?.props.accessibilityLabel)
            .toBe(t('message.provenanceFrom', { source: 'Lead A' }));
        const renderedWords = screen.findAllByType('MarkdownView').map((view) => view.props.markdown);
        expect(renderedWords).toEqual(expect.arrayContaining([person.text, agent.text]));
        expect(renderedWords).not.toContain(notice.text);
        expect(screen.getTextContent()).toContain(t('message.managerRemoved'));
        expect(screen.findHostByTestId('transcript-account-attribution:notice')).toBeNull();
    });

    it.each(['continuation', 'manager notice', 'worker update', 'notice'] as const)(
        'keeps the recorded editor’s words and byline on waiting %s input', async kind => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { fetchAndApplyPendingMessagesV2 } = await import('@/sync/engine/pending/pendingQueueV2');
        const { PendingMessagesTranscriptBlock } = await import('./PendingMessagesTranscriptBlock');
        const sessionId = 'shared-continuation';
        storage.getState().applySessions([createSessionFixture({
            id: sessionId, serverId: homeA, ownerAccountId: 'alice', hasOtherNamedCollaborator: true,
        })]);
        const editorId = kind === 'continuation' ? `${CONTINUATION_LOCAL_ID_PREFIX}editor`
            : kind === 'manager notice' ? deriveManagerNoticeLocalId({ sessionId, version: 1, managerSessionId: null })
                : 'editor-message';
        const ownerId = `${CONTINUATION_LOCAL_ID_PREFIX}owner`;
        const words = 'Please check the latest changes';
        const { serverId: _bobHome, ...editor } = actor(homeA, 'bob', 'Bob');
        const { serverId: _aliceHome, ...owner } = actor(homeA, 'alice', 'Alice');
        await fetchAndApplyPendingMessagesV2({
            sessionId, encryption: null, outboxScope: { serverId: homeA, accountId: 'alice' },
            request: async () => Response.json({
                pendingVersion: 1,
                pending: [
                    { localId: editorId, accountActor: editor, text: words },
                    { localId: ownerId, accountActor: owner, text: 'Continue where you left off' },
                ].map(({ localId, accountActor, text }, position) => ({
                    localId, position, accountActor, status: 'queued', createdAt: 1, updatedAt: 1, messageRole: 'user',
                    content: { t: 'plain', v: buildProtectedSessionInputTextRecordV1({
                        text, admission: buildTrustedHostSessionInputAdmissionV1('agent'),
                        ...(localId === editorId && kind === 'worker update' ? { meta: { happier: {
                            kind: 'worker_update.v1', payload: {
                                v: 1, workerKind: 'session', workerId: 'worker', ownerState: 'settled', wake: 'finished',
                                canInspect: false, headline: 'Review complete',
                            },
                        } } } : {}),
                    }) },
                })),
            }),
        });

        const queue = storage.getState().sessionPending[sessionId];
        const { renderWithSessionTranscriptSource, createTestSessionTranscriptSource } = await import('@/dev/testkit/sessionTranscriptSource');
        const screen = await renderWithSessionTranscriptSource(<PendingMessagesTranscriptBlock
            sessionId={sessionId} serverId={homeA} pendingMessages={queue?.messages ?? []} discardedMessages={[]}
        />,
            createTestSessionTranscriptSource({ sessionId, serverId: homeA }));
        expect(screen.findByTestId(`transcript-account-attribution:${editorId}`)?.props.children).toBe('Bob');
        expect(screen.findAllByType('MarkdownView').map((view) => view.props.markdown)).toContain(words);
        expect(screen.getTextContent()).toContain('Continue where you left off');
        expect(screen.findHostByTestId(`transcript-account-attribution:${ownerId}`)).toBeNull();
        const { UserMessageBubble } = await import('../transcript/UserMessageBubble');
        expect(screen.findAllByType(UserMessageBubble).map((bubble) => bubble.props.testID))
            .toContain(`pendingMessages.bubble:${editorId}`);
        expect(screen.findAllByType(UserMessageBubble).map((bubble) => bubble.props.testID))
            .not.toContain(`pendingMessages.bubble:${ownerId}`);
    });

    it('shows the shared approver without waiting-message controls after Home accepts the answer', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { fetchAndApplyPendingMessagesV2 } = await import('@/sync/engine/pending/pendingQueueV2');
        const { PendingMessagesTranscriptBlock } = await import('./PendingMessagesTranscriptBlock');
        const sessionId = 'shared-deferred-answer';
        const questionId = 'permission-request';
        const messageLocalId = 'ordinary-message';
        const answerLocalId = 'accepted-answer';
        const { serverId: _aliceHome, ...messageActor } = actor(homeA, 'alice', 'Alice');
        const { serverId: _bobHome, ...answerActor } = actor(homeA, 'bob', 'Bob');
        storage.getState().applySessions([createSessionFixture({
            id: sessionId, serverId: homeA, hasOtherNamedCollaborator: true,
        })]);

        await fetchAndApplyPendingMessagesV2({
            sessionId,
            encryption: null,
            outboxScope: { serverId: homeA, accountId: 'alice' },
            request: async () => Response.json({
                pendingVersion: 2,
                pending: [
                    {
                        localId: messageLocalId, position: 0, status: 'queued', createdAt: 1, updatedAt: 1,
                        messageRole: 'user', authorAccountId: 'alice', accountActor: messageActor,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Follow up after the turn' } } },
                    },
                    {
                        localId: answerLocalId, position: 1, status: 'queued', createdAt: 2, updatedAt: 2,
                        messageRole: 'user', authorAccountId: 'bob', accountActor: answerActor,
                        requestedAction: { v: 3, kind: 'respond_to_agent' },
                        content: { t: 'plain', v: buildSessionPermissionRespondRpcParamsV1({ id: questionId, turnId: 'turn-with-request', decision: 'allow' }) },
                    },
                ],
            }),
        });

        const queue = storage.getState().sessionPending[sessionId];
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId,
            serverId: homeA,
            pendingMessages: queue?.messages ?? [],
            discardedMessages: queue?.discarded ?? [],
            onEditPendingMessage: () => {},
        }));

        await vi.waitFor(() => expect(screen.findByTestId(`transcript-account-attribution:${messageLocalId}`)?.props.children)
            .toBe(t('message.accountActorYou')));
        expect(screen.findByTestId(`pendingMessages.edit:${messageLocalId}`)).not.toBeNull();
        expect(screen.findByTestId(`pendingMessages.sendNow:${messageLocalId}`)).not.toBeNull();

        expect(screen.findByTestId(`transcript-account-attribution:${answerLocalId}`)?.props.children).toBe('Bob');
        expect(screen.findByTestId(`pendingMessages.message:${answerLocalId}`)).toBeNull();
        expect(screen.findByTestId(`pendingMessages.edit:${answerLocalId}`)).toBeNull();
        expect(screen.findByTestId(`pendingMessages.sendNow:${answerLocalId}`)).toBeNull();
    });

    it('shows a stopped person message without showing a stopped automatic continuation', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { fetchAndApplyPendingMessagesV2 } = await import('@/sync/engine/pending/pendingQueueV2');
        const { PendingMessagesTranscriptBlock } = await import('./PendingMessagesTranscriptBlock');
        const sessionId = 'stopped-continuation-history';
        const continuationId = `${CONTINUATION_LOCAL_ID_PREFIX}pool-recovery`;
        const personMessageId = 'stopped-follow-up';
        const { serverId: _aliceHome, ...accountActor } = actor(homeA, 'alice', 'Alice');
        storage.getState().applySessions([createSessionFixture({
            id: sessionId, serverId: homeA, ownerAccountId: 'alice', hasOtherNamedCollaborator: true,
        })]);

        await fetchAndApplyPendingMessagesV2({
            sessionId,
            encryption: null,
            outboxScope: { serverId: homeA, accountId: 'alice' },
            request: async (path) => {
                if (!path.startsWith(`/v2/sessions/${sessionId}/pending?includeDiscarded=1`)) {
                    return new Response(null, { status: 404 });
                }
                return Response.json({
                    pendingVersion: 3,
                    pending: [
                        { localId: continuationId, text: 'Continue where you left off' },
                        { localId: personMessageId, text: 'Follow up after the turn' },
                    ].map(({ localId, text }, position) => ({
                        localId, position, status: 'discarded', createdAt: 1, updatedAt: 2, discardedAt: 2,
                        discardedReason: 'session_input_cancelled', messageRole: 'user', authorAccountId: 'alice', accountActor,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } },
                    })),
                });
            },
        });

        const queue = storage.getState().sessionPending[sessionId];
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId,
            serverId: homeA,
            pendingMessages: queue?.messages ?? [],
            discardedMessages: queue?.discarded ?? [],
        }));

        expect(screen.findByTestId(`pendingMessages.discarded.row:${personMessageId}`)).not.toBeNull();
        expect(screen.findByTestId(`pendingMessages.discarded.row:${continuationId}`)).toBeNull();
    });

    it.each([
        ['permission_request_not_found', () => t('workflows.triggers.row.skippedStale')],
        ['permission_exceeds_ceiling', () => t('organizationPolicy.permissionModeChangeRefused')],
        ['question_answer_mismatch', () => t('errors.questionAnswerMismatch')],
        ['permission_response_invalid', () => `${t('errors.operationFailed')} ${t('errors.tryAgain')}`],
    ] as const)('says why a waiting answer ended after reopening the shared Session (%s)', async (code, sentence) => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { fetchAndApplyPendingMessagesV2 } = await import('@/sync/engine/pending/pendingQueueV2');
        const { PendingMessagesTranscriptBlock } = await import('./PendingMessagesTranscriptBlock');
        const sessionId = 'shared-ended-native-request';
        const localId = 'answer-to-ended-turn';
        const { serverId: _bobHome, ...accountActor } = actor(homeA, 'bob', 'Bob');
        storage.getState().applySessions([createSessionFixture({
            id: sessionId, serverId: homeA, hasOtherNamedCollaborator: true,
        })]);

        await fetchAndApplyPendingMessagesV2({
            sessionId,
            encryption: null,
            outboxScope: { serverId: homeA, accountId: 'alice' },
            request: async () => Response.json({
                pendingVersion: 3,
                pending: [{
                    localId, position: 0, status: 'discarded', createdAt: 1, updatedAt: 2, discardedAt: 2,
                    discardedReason: code, messageRole: 'user', authorAccountId: 'bob', accountActor,
                    requestedAction: { v: 3, kind: 'respond_to_agent' },
                    content: { t: 'plain', v: buildSessionPermissionRespondRpcParamsV1({ id: 'expired-request', turnId: 'ended-turn', decision: 'allow' }) },
                }],
            }),
        });

        const queue = storage.getState().sessionPending[sessionId];
        expect(queue?.messages).toEqual([]);
        expect(queue?.discarded).toEqual([expect.objectContaining({ localId, discardedReason: code })]);
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId,
            serverId: homeA,
            pendingMessages: queue!.messages,
            discardedMessages: queue!.discarded,
        }));

        expect(screen.getTextContent()).toContain(sentence());
        expect(screen.getTextContent()).toContain(t('session.pendingMessages.discarded.failedTitle'));
        expect(screen.getTextContent()).not.toContain(t('session.pendingMessages.discarded.subtitle'));
        expect(screen.findByTestId(`transcript-account-attribution:${localId}`)?.props.children).toBe('Bob');
    });

    it.each([
        { ended: 'approved', reason: () => t('tools.askUserQuestion.anotherAnswerFirst') },
        { ended: 'canceled', reason: () => t('workflows.triggers.row.skippedStale') },
    ] as const)('names the question and the answer that was not sent, and why ($ended)', async ({ ended, reason }) => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { fetchAndApplyPendingMessagesV2 } = await import('@/sync/engine/pending/pendingQueueV2');
        const { PendingMessagesTranscriptBlock } = await import('./PendingMessagesTranscriptBlock');
        const sessionId = `refused-question-answer-${ended}`;
        const input = { questions: [{ question: 'Which route?', options: [{ label: 'Direct' }, { label: 'Scenic' }] }] };
        storage.getState().applySessions([createSessionFixture({
            id: sessionId, serverId: homeA,
            agentState: { requests: {}, completedRequests: { 'route-request': {
                tool: 'AskUserQuestion', kind: 'user_action', turnId: 'route-turn', arguments: input, createdAt: 1, completedAt: 2, status: ended,
            } } },
        })]);
        await fetchAndApplyPendingMessagesV2({
            sessionId,
            encryption: null,
            outboxScope: { serverId: homeA, accountId: 'alice' },
            request: async () => Response.json({
                pendingVersion: 3,
                pending: [{
                    localId: 'late-answer', position: 0, status: 'discarded', createdAt: 1, updatedAt: 2, discardedAt: 2,
                    discardedReason: 'permission_request_not_found', messageRole: 'user', authorAccountId: 'alice',
                    requestedAction: { v: 3, kind: 'respond_to_agent' },
                    content: { t: 'plain', v: { id: 'route-request', turnId: 'route-turn', approved: true, answers: { 'Which route?': ['Direct'] } } },
                }],
            }),
        });

        const queue = storage.getState().sessionPending[sessionId]!;
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId, serverId: homeA, pendingMessages: queue.messages, discardedMessages: queue.discarded,
        }));

        const text = screen.getTextContent();
        expect(text).toContain('Which route?');
        expect(text).toContain('Direct');
        expect(text).not.toContain('Scenic');
        expect(text).toContain(reason());
    });

    it.each([
        { level: 'view', author: 'carol', edit: false, remove: false },
        { level: 'view', author: 'alice', edit: false, remove: false },
        { level: 'edit', author: 'carol', edit: false, remove: true },
        { level: 'edit', author: 'alice', edit: true, remove: true },
        { level: 'owner', author: 'carol', edit: false, remove: true },
    ] as const)('offers allowed queue actions for $level on a row by $author', async ({ level, author, edit, remove }) => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.getState().applySessions([createSessionFixture({
            id: SHARED_SESSION_ID,
            serverId: homeA,
            accessLevel: level === 'owner' ? undefined : level,
            hasOtherNamedCollaborator: true,
        })]);
        const { PendingMessagesTranscriptBlock } = await import('./PendingMessagesTranscriptBlock');
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: SHARED_SESSION_ID,
            serverId: homeA,
            pendingMessages: [{ ...pending('p-access', homeA, author, author), authorAccountId: author,
                ...(level === 'owner' ? { accountActor: undefined } : {}) }],
            discardedMessages: [],
            onEditPendingMessage: () => {},
        }));
        await vi.waitFor(() => expect(screen.findByType('PendingMessagesDragReorderList').props.scope)
            .toEqual(level === 'view' ? null : { serverId: homeA, accountId: 'alice' }));
        expect(Boolean(screen.findByTestId('pendingMessages.remove:p-access'))).toBe(remove);
        expect(Boolean(screen.findByTestId('pendingMessages.edit:p-access'))).toBe(edit);
        expect(screen.findByTestId('pendingMessages.copy:p-access')).not.toBeNull();
    });

    it('suppresses a self byline in a solo Session of the selected Home', async () => {
        const { PendingMessagesTranscriptBlock } = await import('./PendingMessagesTranscriptBlock');
        const screen = await renderScreen(React.createElement(PendingMessagesTranscriptBlock, {
            sessionId: SHARED_SESSION_ID,
            serverId: homeA,
            pendingMessages: [pending('p3', homeA, 'alice', 'Alice')] as never,
            discardedMessages: [],
        }));

        await vi.waitFor(() => expect(screen.findByType('PendingMessagesDragReorderList').props.scope)
            .toEqual({ serverId: homeA, accountId: 'alice' }));
        expect(screen.findByTestId('transcript-account-attribution:p3')).toBeNull();
    });
});
