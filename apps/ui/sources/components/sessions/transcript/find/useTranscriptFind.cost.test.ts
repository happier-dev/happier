import { describe, expect, it, vi } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';
import type { TranscriptJumpResult } from '../viewport/jump/transcriptJumpTargetTypes';
import { createTranscriptFindModel } from './useTranscriptFind';

function textMessage(id: string, text: string, seq: number): Message {
    return { kind: 'user-text', id, localId: null, createdAt: seq, seq, text };
}

const noJump = async (): Promise<TranscriptJumpResult> => ({ status: 'not-found', reason: 'unsupported' });

describe('useTranscriptFind cost & O(1) stepping contracts', () => {
    it('publishes rows once on setQuery and setOptions instead of double-publishing before reveal', async () => {
        const messages = Array.from({ length: 200 }, (_, i) => textMessage(`m-${i}`, `alpha needle beta ${i}`, i + 1));
        const model = createTranscriptFindModel({
            readCorpus: () => ({ messages, history: { isLoaded: true, hasOlder: false, isLoadingOlder: false } }),
            loadPage: null,
            jumpToTarget: noJump,
            reveal: async () => {},
        });

        const publishSpy = vi.spyOn(model.rowStore, 'publish');
        let firstRowNotifications = 0;
        const unsubFirst = model.rowStore.subscribe('m-0', () => {
            firstRowNotifications += 1;
        });

        try {
            model.setQuery('needle');
            await model.settled();
            expect(publishSpy).toHaveBeenCalledTimes(1);
            expect(firstRowNotifications).toBe(1);
            expect(model.rowStore.getSnapshot('m-0')?.reveal?.blockId).toBe('text');
            expect(model.rowStore.getSnapshot('m-0')?.blocks[0]?.sourceRanges[0]?.current).toBe(true);

            publishSpy.mockClear();
            firstRowNotifications = 0;
            model.setOptions({ matchCase: true, regex: false });
            await model.settled();
            expect(publishSpy).toHaveBeenCalledTimes(1);
            expect(firstRowNotifications).toBe(1);
        } finally {
            unsubFirst();
            publishSpy.mockRestore();
            model.dispose();
        }
    });

    it('updates only previous and new current row snapshots on step(1) and step(-1) while preserving unchanged row references', async () => {
        const messages = Array.from(
            { length: 400 },
            (_, i) => textMessage(`m-${i}`, `first needle middle needle end ${i}`, i + 1),
        );
        const model = createTranscriptFindModel({
            readCorpus: () => ({ messages, history: { isLoaded: true, hasOlder: false, isLoadingOlder: false } }),
            loadPage: null,
            jumpToTarget: noJump,
            reveal: async () => {},
        });

        const publishSpy = vi.spyOn(model.rowStore, 'publish');
        try {
            model.setQuery('needle');
            await model.settled();
            const initialPublished = publishSpy.mock.calls[0]?.[0];
            expect(initialPublished?.size).toBe(400);
            const unchangedBefore = initialPublished?.get('m-200');
            expect(unchangedBefore).toBeDefined();

            // Step within the same message (m-0 match 0 -> m-0 match 1)
            publishSpy.mockClear();
            const overviewBefore = model.getOverview();
            model.step(1);
            await model.settled();
            expect(model.status).toMatchObject({ current: 2, total: 800 });
            expect(model.getOverview()).toBe(overviewBefore);
            const afterSameMsgStep = publishSpy.mock.calls[0]?.[0];
            expect(afterSameMsgStep?.get('m-200')).toBe(unchangedBefore);
            expect(model.rowStore.getSnapshot('m-0')?.blocks[0]?.sourceRanges.map((r) => r.current)).toEqual([false, true]);

            // Step into next message (m-0 -> m-1)
            publishSpy.mockClear();
            model.step(1);
            await model.settled();
            expect(model.status).toMatchObject({ current: 3, total: 800 });
            expect(model.getOverview().currentMessageId).toBe('m-1');
            const afterCrossMsgStep = publishSpy.mock.calls[0]?.[0];
            // Unchanged row object reference MUST be reused directly (not reconstructed!)
            expect(afterCrossMsgStep?.get('m-200')).toBe(unchangedBefore);
            expect(model.rowStore.getSnapshot('m-0')?.blocks[0]?.sourceRanges.map((r) => r.current)).toEqual([false, false]);
            expect(model.rowStore.getSnapshot('m-0')?.reveal).toBeUndefined();
            expect(model.rowStore.getSnapshot('m-1')?.blocks[0]?.sourceRanges.map((r) => r.current)).toEqual([true, false]);
            expect(model.rowStore.getSnapshot('m-1')?.reveal?.blockId).toBe('text');

            // Step backwards back to m-0 match 1
            publishSpy.mockClear();
            model.step(-1);
            await model.settled();
            expect(model.status).toMatchObject({ current: 2, total: 800 });
            const afterBackStep = publishSpy.mock.calls[0]?.[0];
            expect(afterBackStep?.get('m-200')).toBe(unchangedBefore);
            expect(model.rowStore.getSnapshot('m-0')?.blocks[0]?.sourceRanges.map((r) => r.current)).toEqual([false, true]);
            expect(model.rowStore.getSnapshot('m-1')?.blocks[0]?.sourceRanges.map((r) => r.current)).toEqual([false, false]);
        } finally {
            publishSpy.mockRestore();
            model.dispose();
        }
    });
});
