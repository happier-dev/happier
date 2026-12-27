import { afterEach, describe, expect, it } from 'vitest';
import { buildSessionReactionWakeMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';

import {
    clearSessionMessageReactions,
    readSessionMessageReactions,
    setSessionMessageReactions,
} from '@/sync/api/session/sessionMessageReactions';
import { runSessionMessagesPagePipeline } from '@/sync/engine/sessions/sessionMessagesPagePipeline';
import { captureServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { prepareUserTextMessageBody } from '@/components/sessions/transcript/messageDisplayText';
import { projectTranscriptFindText } from '@/components/sessions/transcript/find/transcriptFindText';
import { resolveSelectableMessageText } from '@/components/sessions/transcript/messageSelection/resolveSelectableMessageText';
import { SessionMessagesPageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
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
        expect(prepareUserTextMessageBody(ordinary).text).toBe('Keep my note');
        expect(prepareUserTextMessageBody(reaction).text).toContain('Ship it?');
        const copyText = (message: Message) => resolveSelectableMessageText({
            message, isStructuredOnly: false, hasAttachmentBlockToStrip: false,
        })?.text;
        expect(copyText(ordinary)).toBe('Keep my note');
        expect(copyText(reaction)).toContain('🎉');
        expect(projectTranscriptFindText(ordinary).map(block => block.sourceText)).toEqual(['Keep my note']);
        expect(projectTranscriptFindText(reaction)[0]?.sourceText).toContain('Ship it?');
    });
});
