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
import { prepareUserTextMessageBody, readableMessageText } from '@/components/sessions/transcript/userMessageDisplayText';
import { resolvePendingMessageContentPresentation } from '@/components/sessions/pending/pendingMessageVisualState';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';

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

    it('presents reaction wake metadata as a compact event row rather than a user bubble', () => {
        const wake = buildSessionReactionWakeMessageV1({ emoji: '🎉', quote: 'Ship it?' });
        const committed = prepareUserTextMessageBody({
            kind: 'user-text',
            id: 'msg-wake-1',
            localId: 'reaction:1',
            createdAt: 1_700_000_000_000,
            text: wake.content.text,
            displayText: wake.meta.displayText,
            meta: wake.meta,
        });
        expect(committed.text).toContain('🎉');
        expect(committed.text).toContain('Ship it?');
        expect(committed.text).not.toContain('<happier_reaction');

        const pending: PendingMessage = {
            id: 'pending-wake-1',
            localId: 'reaction:1',
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_000_000,
            text: wake.content.text,
            displayText: wake.meta.displayText,
            rawRecord: { role: 'user', content: wake.content, meta: wake.meta },
        };
        expect(resolvePendingMessageContentPresentation(pending).isHostInput).toBe(true);
        const pendingText = readableMessageText(pending.displayText ?? pending.text, pending.rawRecord?.meta);
        expect(pendingText).toContain('🎉');
        expect(pendingText).toContain('Ship it?');
    });
});
