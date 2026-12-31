import { afterEach, describe, expect, it } from 'vitest';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { Message } from '@happier-dev/session-core/messages';
import type { Metadata } from '@happier-dev/session-core/state';
import { readSessionPresentationCompletedRequests } from '@/sync/domains/session/presentation/readSessionPresentationCompletedRequests';
import { storage } from '@/sync/domains/state/storageStore';
import { buildTranscriptRenderableAggregate } from '@/sync/domains/session/listing/transcriptRenderableAggregate';
import {
    deriveLatestPendingRequestObservedAtFromSession,
    derivePendingRequestFlagsFromSession,
    groupPendingSessionRequestsByRun,
    listPendingRequestListsFromSession,
    listPendingSessionRequests,
} from './listPendingSessionRequests';
import { sessionRuntimeObservations } from '../sessionRuntimeObservation';
import { buildSessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { buildRunScopedExecutionPermissionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { buildSessionListRenderableFromSession } from '../listing/sessionListRenderable';

afterEach(() => sessionRuntimeObservations.clear());

describe('pending request facts adapter', () => {
    it('offers the Session and attached Run approvals by request id before any tool row is loaded', () => {
        const runId = 'running-subtask';
        const runRequestId = buildRunScopedExecutionPermissionRequestId({
            runId, controllerOccurrenceId: 'controller', providerRequestId: 'provider-request',
        });
        const approval = { tool: 'Write', toolCallId: 'native-write', arguments: { file_path: 'file.txt' }, createdAt: 100 };
        const session = createSessionFixture({ active: true, agentState: { requests: {
            'session-request': { ...approval, turnId: 'current-turn' },
            [runRequestId]: { ...approval, sidechainId: 'run-transcript' },
        } } });

        const composer = listPendingRequestListsFromSession(session, []);
        expect(composer.permissionRequests.map(request => request.id)).toEqual(expect.arrayContaining(['session-request', runRequestId]));
        expect(groupPendingSessionRequestsByRun(session).get(runId)?.map(request => request.id)).toEqual([runRequestId]);
    });

    it('keeps hostless questions closed after unarchive using their historical Turn and restores lasting questions', () => {
        const session = createSessionFixture({ id: 'hostless-question', active: false,
            agentState: { requests: {
                scoped: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 100, turnId: 'older-turn' },
                lasting: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 150 },
            } }, latestTurnId: 'latest-turn', latestTurnStatus: 'completed',
            sessionTurns: buildSessionTurnsProjectionV1({ sessionId: 'hostless-question', updatedAt: 200,
                turns: [{ turnId: 'older-turn', status: 'cancelled', startedAt: 1, updatedAt: 200 }] }) });
        const archived = { ...session, archivedAt: 300 };
        expect(listPendingSessionRequests(archived, [])).toEqual([]);
        expect(derivePendingRequestFlagsFromSession(archived, []).hasPendingUserActionRequests).toBe(false);
        expect(buildSessionListRenderableFromSession(archived).hasPendingUserActionRequests).toBe(false);
        const unarchived = { ...archived, archivedAt: null };
        expect(listPendingSessionRequests(unarchived, []).map(request => request.id)).toEqual(['lasting']);
        expect(deriveLatestPendingRequestObservedAtFromSession(unarchived, [])).toBe(150);
        const row = buildSessionListRenderableFromSession(unarchived);
        expect(row.hasPendingUserActionRequests).toBe(true);
        expect(row.pendingRequestObservedAt).toBe(150);
    });

    it.each([undefined, 1_200])('orders projected pending fallback against the full-publication witness (observedAt %s)', observedAt => {
        const session = createSessionFixture({ id: 'pending-witness', serverId: 'pending-witness-home',
            active: true, updatedAt: 1_000, metadata: null, agentState: null,
            pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0,
            ...(observedAt !== undefined ? { pendingRequestObservedAt: observedAt } : {}) });
        const messages: Message[] = [{ id: 'terminal-permission', kind: 'tool-call', localId: null, createdAt: 1_500,
            tool: { id: 'terminal-tool', name: 'Bash', state: 'completed', input: {}, createdAt: 1_500,
                startedAt: 1_500, completedAt: 1_600, description: null,
                permission: { id: 'terminal-permission', status: 'approved' } }, children: [] }];
        const address = { serverId: 'pending-witness-home', sessionId: session.id };
        sessionRuntimeObservations.observe(address, { active: true, activeAt: 1_000 });
        sessionRuntimeObservations.recordFullPublication(address, 2_000);

        expect(derivePendingRequestFlagsFromSession(session, messages).hasPendingPermissionRequests).toBe(observedAt === undefined);
        expect(derivePendingRequestFlagsFromSession({ ...session, serverId: 'different-home' }, messages).hasPendingPermissionRequests).toBe(false);
        expect(derivePendingRequestFlagsFromSession({ ...session, serverId: undefined }, messages).hasPendingPermissionRequests).toBe(false);
        expect(session.updatedAt).toBe(1_000);
    });

    it('uses stored public completions for recipients, ignoring additive fields but rejecting invalid known fields', () => {
        const requestId = 'permission-publicly-completed';
        const createdAt = 1_000;
        const messages: Message[] = [{
            id: 'message-publicly-completed',
            kind: 'tool-call',
            localId: null,
            createdAt,
            tool: {
                id: 'tool-publicly-completed',
                name: 'Bash',
                state: 'running',
                input: { command: 'git status' },
                createdAt,
                startedAt: createdAt,
                completedAt: null,
                description: null,
                permission: {
                    id: requestId,
                    status: 'pending',
                },
            },
            children: [],
        }];
        const completedRequests = {
            [requestId]: {
                tool: 'Bash',
                kind: 'permission',
                createdAt,
                completedAt: createdAt + 100,
                status: 'approved',
            },
        };
        const sharedMetadata = {
            v: 1,
            publicAgentState: {
                completedRequests,
            },
        } as unknown as Metadata;

        const recipient = createSessionFixture({
            active: true,
            accessLevel: 'view',
            metadataLayoutVersion: 1,
            metadata: sharedMetadata,
            agentState: null,
        });
        const owner = createSessionFixture({
            active: true,
            metadataLayoutVersion: 1,
            metadata: sharedMetadata,
            agentState: {
                requests: {},
                completedRequests: {},
            },
        });
        const additiveRecipient = createSessionFixture({
            active: true,
            accessLevel: 'view',
            metadataLayoutVersion: 1,
            metadata: {
                ...sharedMetadata,
                path: '/private/path-must-not-pass',
            },
            agentState: null,
        });
        const malformedRecipient = createSessionFixture({
            ...additiveRecipient,
            metadata: {
                ...sharedMetadata,
                path: '/private/path-must-not-pass',
                publicAgentState: {
                    completedRequests: {
                        [requestId]: {
                            ...completedRequests[requestId],
                            status: 'invalid-status',
                        },
                    },
                },
            },
        });

        expect(readSessionPresentationCompletedRequests(recipient)).toEqual(
            completedRequests,
        );
        expect(listPendingSessionRequests(recipient, messages)).toEqual([]);
        expect(listPendingSessionRequests(owner, messages)).toEqual([
            expect.objectContaining({ id: requestId, tool: 'Bash' }),
        ]);
        expect(readSessionPresentationCompletedRequests(additiveRecipient)).toEqual(completedRequests);
        expect(listPendingSessionRequests(additiveRecipient, messages)).toEqual([]);
        expect(readSessionPresentationCompletedRequests(malformedRecipient)).toBeNull();
        expect(listPendingSessionRequests(malformedRecipient, messages)).toEqual([
            expect.objectContaining({ id: requestId, tool: 'Bash' }),
        ]);
    });

    describe('stored transcript request states', () => {
        const initialStorageState = storage.getState();
        afterEach(() => { storage.setState(initialStorageState, true); });

        function createPendingPermissionMessage(): Message {
            return { id: 'stored-permission', kind: 'tool-call', localId: null, createdAt: 1_000, children: [],
                tool: { id: 'stored-tool', name: 'Bash', state: 'running', input: {}, createdAt: 1_000,
                    startedAt: 1_000, completedAt: null, description: null,
                    permission: { id: 'stored-permission', status: 'pending' } } };
        }

        function storeTranscript(sessionId: string, message: Message, aggregateCompletedRequests: Record<string, unknown> | null, onRead: () => void) {
            const messagesById: Record<string, Message> = {};
            Object.defineProperty(messagesById, message.id, { enumerable: true, get: () => { onRead(); return message; } });
            storage.setState({
                ...initialStorageState,
                sessionMessages: {
                    [sessionId]: {
                        ...initialStorageState.sessionMessages[sessionId],
                        messageIdsOldestFirst: [message.id],
                        messagesById,
                        messagesMap: messagesById,
                        messagesVersion: 2,
                        isLoaded: true,
                        renderableAggregate: buildTranscriptRenderableAggregate({ messages: [message], completedRequests: aggregateCompletedRequests }),
                    } as never,
                },
            }, true);
        }

        it('serves callers without messages from the store aggregate instead of walking the transcript', () => {
            const session = createSessionFixture({ id: 'stored-aggregate', active: true, metadata: null, agentState: null });
            let messageReads = 0;
            storeTranscript(session.id, createPendingPermissionMessage(), null, () => { messageReads += 1; });

            expect(derivePendingRequestFlagsFromSession(session).hasPendingPermissionRequests).toBe(true);
            expect(deriveLatestPendingRequestObservedAtFromSession(session)).toBe(1_000);
            expect(listPendingSessionRequests(session).map((request) => request.id)).toEqual(['stored-permission']);
            expect(messageReads).toBe(0);
        });

    it('shows a fresh guest permission when its transcript row is newer than the projected observation', () => {
        const session = createSessionFixture({ id: 'fresh-guest-permission', active: true, metadata: null, agentState: null,
            pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 0, pendingRequestObservedAt: 500 });
        const message: Message = { id: 'fresh-permission-row', kind: 'tool-call', localId: null, createdAt: 1_000, children: [],
            tool: { id: 'fresh-permission', name: 'Bash', state: 'running', input: {}, createdAt: 1_000,
                startedAt: 1_000, completedAt: null, description: null,
                permission: { id: 'fresh-permission', status: 'pending' } } };
        expect(listPendingSessionRequests(session, [message]).map(request => request.id)).toEqual(['fresh-permission']);
        expect(listPendingSessionRequests(session, [message])[0]).toMatchObject({ createdAt: 1_000, createdAtIsTranscriptOnly: true });
    });

        it('walks the stored transcript once when the aggregate was folded against other completions', () => {
            const completedRequests = { 'stored-permission': { tool: 'Bash', kind: 'permission', createdAt: 1_000, completedAt: 1_100, status: 'approved' } };
            const session = createSessionFixture({ id: 'stored-stale-aggregate', active: true, metadata: null,
                agentState: { controlledByUser: null, requests: null, completedRequests } as never });
            let messageReads = 0;
            storeTranscript(session.id, createPendingPermissionMessage(), null, () => { messageReads += 1; });

            expect(derivePendingRequestFlagsFromSession(session).hasPendingPermissionRequests).toBe(false);
            expect(messageReads).toBe(1);
        });
    });
});
