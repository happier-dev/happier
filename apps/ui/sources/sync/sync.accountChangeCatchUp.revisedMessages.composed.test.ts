// Load the Account fixture before modules that depend on its platform boundaries.
import { openSession } from './revisedMessagesCatchUpTestFixture';
import { ACCOUNT_ID, configureNextTestSocket, sockets } from './accountChangeCatchUpTestFixture';
import { mergeSessionCoalescedHint } from '../../../server/sources/app/changes/sessionProjectionChangeHint';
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

    it('repairs both old edits when foreground verification replaces the still-connected socket', async () => {
        const session = await openSession({ rowCount: 301 });
        const { apiSocket } = await import('./api/session/apiSocket');
        const { storage } = await import('./domains/state/storage');
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const incumbent = sockets.find(socket => socket.connected
            && typeof socket.auth === 'object' && socket.auth.clientType === 'user-scoped');
        if (!incumbent) throw new Error('Expected the incumbent Account socket');
        const reconnect = createDeferred<void>();
        const stopReconnect = apiSocket.onReconnected(() => { reconnect.resolve(); });
        const statuses: string[] = [];
        const stopStatus = apiSocket.onStatusChange(status => { statuses.push(status); });
        try {
            const baselineCursor = '10';
            await session.catchUp(Number(baselineCursor), { metadataVersion: 10 });
            expect(session.runtime.changesCursor).toBe(baselineCursor);
            const baselineSyncAt = storage.getState().lastSyncAt ?? 0;
            session.reads.length = 0;
            statuses.length = 0;
            const dialCount = sockets.length;
            const answerIncumbent = incumbent.emitWithAck.bind(incumbent);
            const heldPing = createDeferred<object>();
            const ping = vi.fn(async () => ({}));
            const candidatePing = vi.fn(async () => ({}));
            incumbent.emitWithAck = async (event, ...args) =>
                event === 'ping' ? ping() : answerIncumbent(event, ...args);
            apiSocket.connect({ verifyExisting: true });
            await vi.waitFor(() => expect(ping).toHaveBeenCalledTimes(1));
            expect(sockets).toHaveLength(dialCount);

            incumbent.emitWithAck = async (event, ...args) =>
                event === 'ping' ? heldPing.promise : answerIncumbent(event, ...args);
            configureNextTestSocket(socket => {
                const answer = socket.emitWithAck.bind(socket);
                socket.emitWithAck = async (event, ...args) => event === 'ping' ? candidatePing() : answer(event, ...args);
            });
            session.revise(2, 'earlier edit', 310);
            session.revise(300, 'later edit', 320);
            const earlier = mergeSessionCoalescedHint(null, { updatedMessageSeq: 2, updatedMessageId: 'm2', updatedMessageUpdatedAt: 310 }, 11);
            const merged = mergeSessionCoalescedHint({ cursor: 11, hint: earlier },
                { updatedMessageSeq: 300, updatedMessageId: 'm300', updatedMessageUpdatedAt: 320 }, 12);
            session.publishChanges(12, merged);

            apiSocket.connect({ verifyExisting: true });
            await vi.waitFor(() => expect(candidatePing).toHaveBeenCalledTimes(1));
            await reconnect.promise;
            expect(statuses.every(status => status === 'connected')).toBe(true);
            expect(incumbent.connected).toBe(false);
            expect(sockets).toHaveLength(dialCount + 1);
            await vi.waitFor(() => expect(session.runtime.changesCursor).toBe('12'));
            await vi.waitFor(() => expect(storage.getState().lastSyncAt).toBeGreaterThan(baselineSyncAt));
            expect(session.texts()[299]).toBe('later edit');

            expect(session.texts()[1]).toBe('earlier edit');
            expect(session.reads.map(query => new URLSearchParams(query).get('afterSeq')))
                .toEqual(expect.arrayContaining(['0', '150', '300']));
            expect(session.reads).toHaveLength(3);
            await session.push(302, 'later append');
            expect(session.texts().at(-1)).toBe('later append');
            expect(session.texts()[1]).toBe('earlier edit');
        } finally {
            configureNextTestSocket(undefined);
            stopReconnect();
            stopStatus();
            session.hide();
        }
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

    it('brings a message a background Run paused on while this device was away', async () => {
        const session = await openSession();
        const { storage } = await import('./domains/state/storage');
        const { readRunningExecutionRunRosterSnapshot, subscribeRunningExecutionRunRoster } = await import('./runtime/executionRuns/executionRunActivityBus');
        const address = { serverId: session.serverId, sessionId: session.id };
        const stopRuns = subscribeRunningExecutionRunRoster(address, () => {}, async () => [{
            runId: 'run-1', callId: 'run-1', sidechainId: 'run-1', intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
            permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
        }], () => true);
        try {
            await vi.waitFor(() => expect(readRunningExecutionRunRosterSnapshot(address).runs).toHaveLength(1));
            session.reconnectAfterOutage();
            session.setPendingVersion(4);
            session.setRunPending('run-1', [{
                localId: 'held-for-run', status: 'queued', position: 0, createdAt: 5, updatedAt: 5,
                recipient: { kind: 'execution_run', runId: 'run-1' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Shall I go on?' } } },
                deliveryStatus: { status: 'blocked', reason: 'autonomous_check_in' },
                autonomousExchangeRoot: { sessionId: session.id, localId: 'exchange-root' },
            }]);
            // The feed says that something waits, never for whom.
            await session.catchUp(9, { pendingVersion: 4, pendingCount: 0 });
            expect(storage.getState().sessionPending[session.id]?.messages).toMatchObject([{
                localId: 'held-for-run', pendingAutonomousExchangeRoot: { sessionId: session.id, localId: 'exchange-root' },
            }]);
            expect(session.runtime.changesCursor).toBe('9');
        } finally { stopRuns(); session.hide(); }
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

    it('repairs both retained reactions across three held pages after the feed coalesces their changes', async () => {
        const reaction = { kind: 'unicode', emoji: '😂' } as const;
        const factFor = (seq: number) => {
            const target = { targetKind: 'session_message', targetId: `m${seq}`, actorId: ACCOUNT_ID } as const;
            return {
                ...target,
                equalityToken: deriveMessageReactionEqualityTokenV1(target, reaction, null),
                encryptedPayload: { t: 'plain', v: reaction } as const,
            };
        };
        const first = factFor(2);
        const last = factFor(302);
        const session = await openSession({ rowCount: 450, initialReaction: first });
        const { readSessionMessageReactions } = await import('./api/session/sessionMessageReactions');
        const scope = { accountId: ACCOUNT_ID, serverId: session.serverId };
        const read = (messageId: string) => readSessionMessageReactions(scope, session.id, messageId);
        const matches = (fact: typeof first) => [{ actorId: fact.actorId, equalityToken: fact.equalityToken, reaction }];
        const coalesce = (cursor: number) => {
            const earlier = mergeSessionCoalescedHint(null, { updatedMessageSeq: 2, updatedMessageId: 'm2' }, cursor - 2);
            const later = mergeSessionCoalescedHint(
                { cursor: cursor - 2, hint: earlier }, { updatedMessageSeq: 302, updatedMessageId: 'm302' }, cursor - 1,
            );
            return mergeSessionCoalescedHint({ cursor: cursor - 1, hint: later }, { metadataVersion: cursor }, cursor);
        };
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            await expect.poll(() => read('m2')).toEqual(matches(first));
            await session.catchUp(10, { metadataVersion: 10 });
            session.reads.length = 0;
            session.reconnectAfterOutage();
            session.setReaction(2, null);
            session.setReaction(302, last);
            const hint = coalesce(13);
            await expect(session.catchUp(13, hint)).resolves.toMatchObject({ status: 'ok' });
            await expect.poll(() => read('m302')).toEqual(matches(last));
            expect(read('m2')).toEqual([]);
            expect(session.runtime.changesCursor).toBe('13');
            expect(session.texts()).toHaveLength(450);
            expect(session.reads.map(query => new URLSearchParams(query).get('afterSeq')).filter(seq => seq !== '450'))
                .toEqual(['0', '150', '300']);

            session.reads.length = 0;
            await session.catchUp(14, { ...hint, metadataVersion: 14 });
            expect(session.reads).toEqual([]);

            session.reconnectAfterOutage();
            session.setReaction(2, first);
            session.setReaction(302, null);
            session.failReads(true);
            const nextHint = coalesce(17);
            await session.catchUp(17, nextHint).catch(() => undefined);
            expect(session.runtime.changesCursor).toBe('14');
            expect(read('m2')).toEqual([]);
            session.failReads(false);
            await expect(session.catchUp(17, nextHint)).resolves.toMatchObject({ status: 'ok' });
            expect(session.runtime.changesCursor).toBe('17');
            session.hide();
            session.show();
            await expect.poll(() => read('m2')).toEqual(matches(first));
            expect(read('m302')).toEqual([]);
            expect(session.texts()).toHaveLength(450);
        } finally { consoleError.mockRestore(); session.hide(); }
    });

    it('reads nothing more on a device that was connected all along', async () => {
        const session = await openSession();
        try {
            await session.catchUp(9, { metadataVersion: 2, transcriptRevisedAtCursor: 8 });
            expect(session.reads).toEqual([]);
        } finally { session.hide(); }
    });
});
