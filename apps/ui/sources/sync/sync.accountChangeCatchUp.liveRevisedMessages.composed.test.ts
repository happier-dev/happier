// Load the Account fixture before modules that depend on its platform boundaries.
import { openSession } from './revisedMessagesCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';

describe('sync AccountChange catch-up projection · messages changed while the Home was away', () => {
    it.each([
        ['after a short absence', 73_000, false],
        ['after a long absence', 3 * 60 * 60 * 1000, false],
        ['when the feed no longer reaches back', 30 * 24 * 60 * 60 * 1000, true],
    ] as const)('shows the finished answer whose first half came live and in no read, %s', async (_when, offlineMs, pruned) => {
        const session = await openSession();
        try {
            if (pruned) await session.catchUp(1, { metadataVersion: 2 });
            await session.arriveLive(4, 'Local turn active.');
            session.reconnectAfterOutage(offlineMs);
            session.revise(4, 'Local turn active. The whole answer.', 40);
            await session.runtime.refreshSessionMessages(session.id);
            if (pruned) await session.catchUpPruned(900);
            else await session.catchUp(9, { transcriptSeq: 4, transcriptRevisedAtCursor: 8 });
            await expect.poll(session.texts).toEqual(['row 1', 'row 2', 'row 3', 'Local turn active. The whole answer.']);
        } finally { session.hide(); }
    });

    it.each([
        ['before the Home stored it', false],
        ['and as a stored row', true],
    ])('shows the finished answer whose first half streamed in under the Agent\'s own id %s', async (_when, stored) => {
        const session = await openSession();
        try {
            await session.streamLive(4, 'Local turn active.');
            if (stored) await session.storeLive(4);
            session.reconnectAfterOutage();
            session.revise(4, 'Local turn active. The whole answer.', 40, { localId: 'agent:conversation:message', state: 'complete' });
            await session.runtime.refreshSessionMessages(session.id);
            await session.catchUp(9, { transcriptSeq: 4, transcriptRevisedAtCursor: 8 });
            await expect.poll(session.texts).toEqual(['row 1', 'row 2', 'row 3', 'Local turn active. The whole answer.']);
        } finally { session.hide(); }
    });

    it.each([
        ['the changed message', 'full', false],
        ['only that it changed', 'hint', false],
        ['the changed message while the page is away for a moment', 'full', true],
        ['only that it changed while the page is away for a moment', 'hint', true],
    ] as const)('keeps a pushed message the page has not drawn yet when the Home sends %s', async (_what, delivery, away) => {
        const session = await openSession();
        const frames: Array<() => void> = [];
        const draw = () => { while (frames.length) frames.shift()!(); };
        vi.stubGlobal('requestAnimationFrame', (frame: () => void) => { frames.push(frame); return frames.length; });
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            await session.push(4, 'row 4');
            await session.push(5, 'the prompt');
            await session.push(6, 'started', true);
            expect(session.texts()).not.toContain('the prompt');
            // What was pushed is there without another read.
            session.failReads('all');
            if (away) session.hide();
            await session.pushChange(5, delivery);
            if (away) session.show();
            draw();
            await session.push(7, 'the answer', true);
            draw();
            await expect.poll(session.texts).toEqual(['row 1', 'row 2', 'row 3', 'row 4', 'the prompt', 'started', 'the answer']);
        } finally { vi.unstubAllGlobals(); consoleError.mockRestore(); session.hide(); }
    });

    it('does not read a retained edit that arrived in a live message frame', async () => {
        const session = await openSession();
        try {
            session.revise(2, 'row 2 changed live', 40);
            await session.pushChange(2, 'full');
            await expect.poll(session.texts).toEqual(['row 1', 'row 2 changed live', 'row 3']);
            await session.catchUp(9, {
                metadataVersion: 2,
                transcriptRevisedAtCursor: 8,
                retainedTranscriptRevision: { messageId: 'm2', seq: 2, updatedAt: 40 },
            });
            expect(session.reads).toEqual([]);
        } finally { session.hide(); }
    });
});
