// Load the Account fixture before modules that depend on its platform boundaries.
import { openSession } from './revisedMessagesCatchUpTestFixture';
import { ACCOUNT_ID } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';

describe('sync AccountChange catch-up projection · messages changed while the Home was away', () => {
    it('shows the finished answer when a later Session change replaced the changed message in the feed', async () => {
        const session = await openSession();
        try {
            session.reconnectAfterOutage();
            // The answer changed twice and an earlier row once; then the Session ended.
            session.revise(2, 'row 2 done', 20);
            session.revise(3, 'the whole answer', 31);
            // The page's own read of newer messages may come first; it brings no changed one.
            await session.runtime.refreshSessionMessages(session.id);
            expect(session.texts()).toEqual(['row 1', 'row 2', 'row 3']);
            await expect(session.catchUp(9, { metadataVersion: 2, transcriptRevisedAtCursor: 8 })).resolves.toMatchObject({ status: 'ok' });
            expect(session.texts()).toEqual(['row 1', 'row 2 done', 'the whole answer']);
            expect(session.runtime.changesCursor).toBe('9');
            // The page is current again: later live changes of the same kind read nothing.
            session.reads.length = 0;
            await session.catchUp(11, { metadataVersion: 3, transcriptRevisedAtCursor: 10 });
            expect(session.reads).toEqual([]);
        } finally { session.hide(); }
    });

    it('also shows an earlier changed message when the feed names only the last one', async () => {
        const session = await openSession();
        try {
            session.reconnectAfterOutage();
            session.revise(1, 'row 1 done', 20);
            session.revise(3, 'the whole answer', 31);
            await session.catchUp(9, { updatedMessageSeq: 3, updatedMessageId: 'm3', updatedMessageUpdatedAt: 31, transcriptRevisedAtCursor: 9 });
            expect(session.texts()).toEqual(['row 1 done', 'row 2', 'the whole answer']);
        } finally { session.hide(); }
    });

    it('shows changed and new messages after a long absence, reading each range once', async () => {
        const session = await openSession();
        try {
            session.reconnectAfterOutage(3 * 60 * 60 * 1000);
            session.revise(3, 'the whole answer', 31);
            session.revise(4, 'row 4', 40);
            await session.catchUp(9, { lastMessageSeq: 4, transcriptRevisedAtCursor: 7 });
            expect(session.texts()).toEqual(['row 1', 'row 2', 'the whole answer', 'row 4']);
            expect(session.reads).toHaveLength(2);
            const reads = session.reads.length;
            expect(new Set(session.reads).size).toBe(reads);
            await session.catchUp(9, { lastMessageSeq: 4, transcriptRevisedAtCursor: 7 });
            expect(session.reads).toHaveLength(reads);
        } finally { session.hide(); }
    });

    it('shows the changed message when the feed no longer reaches back to the start of the absence', async () => {
        const session = await openSession();
        try {
            await session.catchUp(1, { metadataVersion: 2 });
            session.reconnectAfterOutage(30 * 24 * 60 * 60 * 1000);
            session.revise(3, 'the whole answer', 31);
            await expect(session.catchUpPruned(900)).resolves.toMatchObject({ status: 'ok' });
            await expect.poll(session.texts).toEqual(['row 1', 'row 2', 'the whole answer']);
        } finally { session.hide(); }
    });

    it('keeps the change unread after a failed read and shows the answer with the next catch-up', async () => {
        const session = await openSession();
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            session.reconnectAfterOutage();
            session.revise(3, 'the whole answer', 31);
            const before = session.runtime.changesCursor;
            session.failReads(true);
            await session.catchUp(9, { metadataVersion: 2, transcriptRevisedAtCursor: 8 }).catch(() => undefined);
            expect(session.texts()).toEqual(['row 1', 'row 2', 'row 3']);
            expect(session.runtime.changesCursor).toBe(before);
            session.failReads(false);
            await session.catchUp(9, { metadataVersion: 2, transcriptRevisedAtCursor: 8 });
            expect(session.texts()).toEqual(['row 1', 'row 2', 'the whole answer']);
            expect(session.runtime.changesCursor).toBe('9');
        } finally { consoleError.mockRestore(); session.hide(); }
    });

    it('replays a coalesced transcript revision when the queue converges but the repair read fails', async () => {
        const session = await openSession();
        const { loadChangesCursor } = await import('./domains/state/persistence');
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            await session.catchUp(1, { metadataVersion: 2 });
            const cursorScope = session.runtime.getChangesCursorScope();
            expect(loadChangesCursor(cursorScope)).toBe('1');
            session.reconnectAfterOutage();
            session.revise(3, 'the whole answer', 31);
            session.setPendingVersion(4);
            session.failReads(true);
            const hint = { pendingVersion: 4, pendingCount: 0, transcriptRevisedAtCursor: 8 };

            await session.catchUp(9, hint);
            expect(session.readPendingVersion()).toBe(4);
            expect(session.texts()).toEqual(['row 1', 'row 2', 'row 3']);
            expect(loadChangesCursor(cursorScope)).toBe('1');

            session.failReads(false);
            await session.catchUp(9, hint);
            expect(session.texts()).toEqual(['row 1', 'row 2', 'the whole answer']);
            expect(loadChangesCursor(cursorScope)).toBe('9');
        } finally { consoleError.mockRestore(); session.hide(); }
    });

    it('reads a Session nobody looks at only when it is opened again', async () => {
        const session = await openSession();
        try {
            session.hide();
            session.reconnectAfterOutage();
            session.revise(3, 'the whole answer', 31);
            await session.catchUp(9, { metadataVersion: 2, transcriptRevisedAtCursor: 8 });
            expect(session.reads).toEqual([]);
            session.show();
            await expect.poll(session.texts).toEqual(['row 1', 'row 2', 'the whole answer']);
        } finally { session.hide(); }
    });

    it('shows a retained reaction from one repair read and does not replay it after its cursor', async () => {
        const session = await openSession();
        try {
            const { readSessionMessageReactions } = await import('./api/session/sessionMessageReactions');
            const scope = { accountId: ACCOUNT_ID, serverId: session.serverId };
            const reaction = { kind: 'unicode', emoji: '😂' } as const;
            const target = { targetKind: 'session_message', targetId: 'm2', actorId: ACCOUNT_ID } as const;
            const equalityToken = deriveMessageReactionEqualityTokenV1(target, reaction, null);
            session.setReaction(2, { ...target, equalityToken, encryptedPayload: { t: 'plain', v: reaction } });
            const hint = { metadataVersion: 2, transcriptRevisedAtCursor: 8, retainedTranscriptRevision: { messageId: 'm2', seq: 2 } };
            await session.catchUp(9, hint);
            await expect.poll(() => readSessionMessageReactions(scope, session.id, 'm2')).toEqual([
                { actorId: ACCOUNT_ID, equalityToken, reaction },
            ]);
            expect(session.reads.map(query => new URLSearchParams(query).get('afterSeq'))).toEqual(['1']);
            session.reads.length = 0;
            await session.catchUp(10, { ...hint, metadataVersion: 3 });
            expect(session.reads).toEqual([]);
        } finally { session.hide(); }
    });

    it('reads nothing more on a device that was connected all along', async () => {
        const session = await openSession();
        try {
            await session.catchUp(9, { metadataVersion: 2, transcriptRevisedAtCursor: 8 });
            expect(session.reads).toEqual([]);
        } finally { session.hide(); }
    });
});
