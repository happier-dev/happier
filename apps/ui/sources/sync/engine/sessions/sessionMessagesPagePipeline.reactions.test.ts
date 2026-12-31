import { afterEach, describe, expect, it } from 'vitest';
import type { ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { buildSessionReactionWakeMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';

import {
    clearSessionMessageReactions,
    mutateSessionMessageReaction,
    useSessionMessageReactions,
    readSessionMessageReactions,
    setSessionMessageReactions,
} from '@/sync/api/session/sessionMessageReactions';
import { fetchAndApplyTranscriptRepair } from '@/sync/engine/sessions/fetchAndApplyTranscriptRepair';
import { runSessionMessagesPagePipeline } from '@/sync/engine/sessions/sessionMessagesPagePipeline';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { prepareUserTextMessageBody } from '@/components/sessions/transcript/messageDisplayText';
import { projectTranscriptFindText } from '@/components/sessions/transcript/find/transcriptFindText';
import { resolveSelectableMessageText } from '@/components/sessions/transcript/messageSelection/resolveSelectableMessageText';
import { SESSION_MESSAGES_PAGE_SIZE, SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import type { Message } from '@happier-dev/session-core/messages';

afterEach(() => {
    clearSessionMessageReactions();
});

describe('Plan E Session reaction page clearing and wake event presentation', () => {
    it('clears the final stored reaction when a fetched Session messages page returns no reactions for that message', async () => {
        const scope = { serverId: 'message-page-home', accountId: 'alice' };
        const reactionLifetime = captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
        const reaction = { kind: 'unicode' as const, emoji: '👍' };
        const token = deriveMessageReactionEqualityTokenV1(
            { targetKind: 'session_message', targetId: 'msg-1', actorId: 'bob' },
            reaction,
            null,
        );
        setSessionMessageReactions(reactionLifetime, 'sess-1', 'msg-1', [{
            actorId: 'bob',
            equalityToken: token,
            reaction,
        }]);
        expect(readSessionMessageReactions(scope, 'sess-1', 'msg-1')).toHaveLength(1);

        await runSessionMessagesPagePipeline({
            sessionId: 'sess-1',
            purpose: 'initial',
            page: { direction: 'initial', scope: 'main', requestPath: '/v1/sessions/sess-1/messages' },
            reactionLifetime,
            prefetchedPage: {
                messages: [{
                    id: 'msg-1',
                    seq: 1,
                    createdAt: 1_700_000_000_000,
                    updatedAt: 1_700_000_000_000,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Ship it?' } } },
                }],
                hasMore: false,
            },
            lifecyclePolicy: 'emit',
            sessionEncryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async () => new Response('{}'),
            sessionReceivedMessages: new Map(),
            applyMessages: () => {},
            log: { log: () => {} },
        });

        expect(readSessionMessageReactions(scope, 'sess-1', 'msg-1')).toEqual([]);
    });

    it.each(['remove', 'add'] as const)('keeps a confirmed %s after an older HTTP page and after reopening the transcript', async (operation) => {
        const scope = { serverId: 'message-page-home', accountId: 'alice' };
        const sessionId = 'sess-1';
        const messageId = 'msg-1';
        const lifetime = captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
        const target = { targetKind: 'session_message', targetId: messageId, actorId: scope.accountId } as const;
        const reaction = { kind: 'unicode', emoji: '👍' } as const;
        const equalityToken = deriveMessageReactionEqualityTokenV1(target, reaction, null);
        const fact: ReactionFactV1 = { ...target, equalityToken, encryptedPayload: { t: 'plain', v: reaction } };
        const previous = operation === 'remove' ? [fact] : [];
        const confirmed = operation === 'remove' ? [] : [fact];
        const page = (reactions: ReactionFactV1[]) => Response.json({
            messages: [{
                id: messageId,
                seq: 1,
                createdAt: 1_700_000_000_000,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Ship it?' } } },
                ...(reactions.length ? { reactions } : {}),
            }],
            hasMore: false,
        });
        const sessionReceivedMessages = new Map<string, Map<string, number>>();
        const readPage = (request: () => Promise<Response>) => runSessionMessagesPagePipeline({
            sessionId,
            purpose: 'initial',
            page: { direction: 'initial', scope: 'main', requestPath: '/v1/sessions/sess-1/messages' },
            reactionLifetime: lifetime,
            lifecyclePolicy: 'emit',
            sessionEncryptionMode: 'plain',
            getSessionEncryption: () => null,
            request,
            sessionReceivedMessages,
            applyMessages: () => {},
            log: { log: () => {} },
        });
        await readPage(async () => page(previous));
        const mountTranscriptReaction = () => renderHook(
            () => useSessionMessageReactions(scope, sessionId, messageId).reactions.map((item) => item.equalityToken),
        );
        const open = await mountTranscriptReaction();
        const response = createDeferred<Response>();
        const started = createDeferred<void>();
        const stalePage = page(previous);
        const inFlight = readPage(() => {
            started.resolve();
            return response.promise;
        });
        try {
            expect(open.getCurrent()).toEqual(previous.map((item) => item.equalityToken));
            await Promise.race([started.promise, inFlight.then(() => { throw new Error('Page finished before HTTP request'); })]);
            await act(async () => {
                const outcome = await mutateSessionMessageReaction({
                    sessionId,
                    messageId,
                    actorId: scope.accountId,
                    accountLifetime: lifetime,
                    encryptionMode: 'plain',
                    encryption: null,
                    change: operation === 'remove' ? { operation, equalityToken } : { operation, reaction },
                    request: async () => Response.json({ facts: confirmed }),
                });
                expect(outcome.kind).toBe('succeeded');
            });
            const expected = confirmed.map((item) => item.equalityToken);
            expect(open.getCurrent()).toEqual(expected);
            await act(async () => {
                response.resolve(stalePage);
                await inFlight;
            });
            expect.soft(open.getCurrent(), 'after the older HTTP page arrived').toEqual(expected);
        } finally {
            response.resolve(stalePage);
            await inFlight;
            await open.unmount();
        }
        // Reopening a retained transcript mounts a fresh subscriber to the same Session and message.
        const reopened = await mountTranscriptReaction();
        try {
            expect(reopened.getCurrent(), 'after reopening the transcript').toEqual(confirmed.map((item) => item.equalityToken));
            await act(async () => { await readPage(async () => page(previous)); });
            expect(reopened.getCurrent(), 'after a newly admitted page').toEqual(previous.map((item) => item.equalityToken));
        } finally {
            await reopened.unmount();
        }
    });

    it.each(['first empty read', 'peer add', 'peer withdrawal'] as const)('keeps the settled reactions after %s and reopening', async scenario => {
        const scope = { serverId: 'message-page-home', accountId: 'alice' };
        const sessionId = 'sess-1';
        const messageId = 'msg-1';
        const lifetime = captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
        const reaction = { kind: 'unicode', emoji: '👍' } as const;
        const fact = (actorId: string): ReactionFactV1 => {
            const target = { targetKind: 'session_message', targetId: messageId, actorId } as const;
            return { ...target, equalityToken: deriveMessageReactionEqualityTokenV1(target, reaction, null),
                encryptedPayload: { t: 'plain', v: reaction } };
        };
        const a = fact(scope.accountId);
        const b = fact('bob');
        const page = (reactions: ReactionFactV1[]) => Response.json({
            messages: [{
                id: messageId, seq: 1, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Ship it?' } } },
                ...(reactions.length ? { reactions } : {}),
            }],
            hasMore: false,
        });
        const received = new Map<string, Map<string, number>>();
        const read = (request: () => Promise<Response>) => runSessionMessagesPagePipeline({
            sessionId, purpose: 'initial',
            page: { direction: 'initial', scope: 'main', requestPath: '/v1/sessions/sess-1/messages' },
            reactionLifetime: lifetime, lifecyclePolicy: 'emit', sessionEncryptionMode: 'plain',
            getSessionEncryption: () => null, request, sessionReceivedMessages: received,
            applyMessages: () => {}, log: { log: () => {} },
        });
        const firstEmpty = scenario === 'first empty read';
        const before = scenario === 'peer withdrawal' ? [b] : [];
        const current = firstEmpty ? [] : scenario === 'peer add' ? [a, b] : [a];
        if (!firstEmpty) await read(async () => page(before));

        const write = createDeferred<Response>();
        const writing = createDeferred<void>();
        const accepted = firstEmpty ? null : mutateSessionMessageReaction({
            sessionId, messageId, actorId: scope.accountId, accountLifetime: lifetime, encryptionMode: 'plain',
            encryption: null, change: { operation: 'add', reaction },
            request: async (_path, init) => {
                if (init.method === 'GET') return page(current);
                writing.resolve();
                return write.promise;
            },
        });
        if (accepted) await writing.promise;
        const held = createDeferred<Response>();
        const reading = createDeferred<void>();
        const inFlight = read(() => {
            reading.resolve();
            return held.promise;
        });
        const mount = () => renderHook(() => useSessionMessageReactions(scope, sessionId, messageId).reactions.map(row => row.actorId));
        const open = await mount();
        try {
            await reading.promise;
            expect(open.getCurrent()).toEqual(before.map(row => row.actorId));
            await act(async () => {
                if (accepted) {
                    write.resolve(Response.json({ facts: [a, ...before] }));
                    expect((await accepted).kind).toBe('succeeded');
                } else {
                    const repaired = await fetchAndApplyTranscriptRepair({
                        sessionId, targets: [{ messageId, seq: 1 }], pageSize: SESSION_MESSAGES_PAGE_SIZE,
                        reactionLifetime: lifetime, sessionEncryptionMode: 'plain', getSessionEncryption: () => null,
                        request: async () => page([]), sessionReceivedMessages: received,
                        applyMessages: () => {}, log: { log: () => {} },
                    });
                    expect([...repaired]).toEqual([messageId]);
                    expect(open.getCurrent()).toEqual([]);
                }
                held.resolve(page(firstEmpty ? [b] : current));
                await inFlight;
            });
            expect.soft(open.getCurrent()).toEqual(current.map(row => row.actorId));
        } finally {
            await open.unmount();
        }
        const reopened = await mount();
        try {
            expect.soft(reopened.getCurrent()).toEqual(current.map(row => row.actorId));
            await act(async () => { await read(async () => page(firstEmpty ? [b] : [])); });
            expect(reopened.getCurrent()).toEqual(firstEmpty ? [b.actorId] : []);
        } finally {
            await reopened.unmount();
        }
    });

    it('keeps a first empty read that was sent after an add when the answer to the add arrives later', async () => {
        const scope = { serverId: 'message-page-home', accountId: 'alice' };
        const sessionId = 'sess-1';
        const messageId = 'msg-1';
        const lifetime = captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope });
        const target = { targetKind: 'session_message', targetId: messageId, actorId: scope.accountId } as const;
        const reaction = { kind: 'unicode', emoji: '👍' } as const;
        const equalityToken = deriveMessageReactionEqualityTokenV1(target, reaction, null);
        const fact: ReactionFactV1 = { ...target, equalityToken, encryptedPayload: { t: 'plain', v: reaction } };
        const emptyPage = async () => Response.json({
            messages: [{
                id: messageId, seq: 1, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Ship it?' } } },
            }],
            hasMore: false,
        });
        const read = () => runSessionMessagesPagePipeline({
            sessionId, purpose: 'initial',
            page: { direction: 'initial', scope: 'main', requestPath: '/v1/sessions/sess-1/messages' },
            reactionLifetime: lifetime, lifecyclePolicy: 'emit', sessionEncryptionMode: 'plain',
            getSessionEncryption: () => null, request: emptyPage, sessionReceivedMessages: new Map(),
            applyMessages: () => {}, log: { log: () => {} },
        });
        await read();
        const mount = () => renderHook(() => useSessionMessageReactions(scope, sessionId, messageId).reactions.map(row => row.actorId));
        const open = await mount();
        const answer = createDeferred<Response>();
        const sent = createDeferred<void>();
        const adding = mutateSessionMessageReaction({
            sessionId, messageId, actorId: scope.accountId, accountLifetime: lifetime, encryptionMode: 'plain',
            encryption: null, change: { operation: 'add', reaction },
            request: async (_path, init) => {
                if (init.method === 'GET') return emptyPage();
                sent.resolve();
                return answer.promise;
            },
        });
        try {
            await sent.promise;
            // Another device of the same Account removed the reaction before this read.
            await act(async () => { await read(); });
            await act(async () => {
                answer.resolve(Response.json({ facts: [fact] }));
                expect((await adding).kind).toBe('succeeded');
            });
            expect.soft(open.getCurrent()).toEqual([]);
        } finally {
            await open.unmount();
        }
        const reopened = await mount();
        try {
            expect(reopened.getCurrent(), 'after reopening the transcript').toEqual([]);
        } finally {
            await reopened.unmount();
        }
    });

    it('keeps ordinary text and renders only the admitted reaction through the transcript, Find, and copy paths', async () => {
        const wake = buildSessionReactionWakeMessageV1({ emoji: '🎉', quote: 'Ship it?' });
        const raw = { role: 'user', content: { type: 'text', text: 'Keep my note' }, meta: {
            sessionReactionV1: wake.meta.sessionReactionV1,
        } };
        const receipt = { v: 1, issuer: 'authenticatedAccount', actorAccountId: 'bob', sessionRelationship: 'sharedEditor' };
        const rows = [
            { id: 'ordinary', inputAdmissionReceipt: receipt },
            { id: 'reaction', inputAdmissionReceipt: { ...receipt, eventKind: 'reaction' } },
        ];
        const prefetchedPage = SessionMessagesPageV1Schema.parse({
            messages: rows.map((row, i) => ({
                ...row, seq: i + 1, createdAt: 1_700_000_000_000 + i,
                content: { t: 'plain', v: raw },
            })),
            hasMore: false,
        });
        const messages = new Map<string, Message>();
        const state = createReducer();
        await runSessionMessagesPagePipeline({
            sessionId: 'sess-1',
            purpose: 'initial',
            page: { direction: 'initial', scope: 'main', requestPath: '/v1/sessions/sess-1/messages' },
            prefetchedPage,
            lifecyclePolicy: 'emit',
            sessionEncryptionMode: 'plain',
            getSessionEncryption: () => null,
            request: async () => new Response('{}'),
            sessionReceivedMessages: new Map(),
            applyMessages: (_sessionId, normalized) => {
                for (const message of reducer(state, normalized).messages) messages.set(message.realID ?? message.id, message);
            },
            log: { log: () => {} },
        });

        const ordinary = messages.get('ordinary');
        const reaction = messages.get('reaction');
        if (ordinary?.kind !== 'user-text' || reaction?.kind !== 'user-text') throw new Error('Missing transcript rows');
        expect(prepareUserTextMessageBody(ordinary, { ownerAccountId: undefined }).text).toBe('Keep my note');
        expect(prepareUserTextMessageBody(reaction, { ownerAccountId: undefined }).text).toContain('Ship it?');
        const copyText = (message: Message) => resolveSelectableMessageText({ ownerAccountId: undefined,
            message, isStructuredOnly: false, hasAttachmentBlockToStrip: false,
        })?.text;
        expect(copyText(ordinary)).toBe('Keep my note');
        expect(copyText(reaction)).toContain('🎉');
        expect(projectTranscriptFindText(ordinary).map(block => block.sourceText)).toEqual(['Keep my note']);
        expect(projectTranscriptFindText(reaction)[0]?.sourceText).toContain('Ship it?');
    });
});
