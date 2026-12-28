import { describe, expect, it } from 'vitest';

import {
    createTranscriptLeadingRowStore,
    isTranscriptRowAboveViewport,
    publishTranscriptLeadingRow,
} from './transcriptLeadingRowStore';

describe('transcript leading row', () => {
    it('counts a row as above the viewport only when it precedes the leading visible row', () => {
        const leading = { position: 5, newestFirst: false };
        expect(isTranscriptRowAboveViewport(3, leading)).toBe(true);
        expect(isTranscriptRowAboveViewport(5, leading)).toBe(false);
        expect(isTranscriptRowAboveViewport(9, leading)).toBe(false);
        expect(isTranscriptRowAboveViewport(null, leading)).toBe(false);
        expect(isTranscriptRowAboveViewport(3, null)).toBe(false);
    });

    it('publishes the renderer window only while read, and keeps the last answer through an unmeasured frame', () => {
        const store = createTranscriptLeadingRowStore();
        publishTranscriptLeadingRow({ store, readVisibleSourceRange: () => ({ startIndex: 4, endIndex: 9 }) });
        expect(store.get()).toBeNull();
        let notifications = 0;
        const unsubscribe = store.subscribe(() => { notifications += 1; });
        publishTranscriptLeadingRow({ store, readVisibleSourceRange: () => ({ startIndex: 4, endIndex: 9 }) });
        publishTranscriptLeadingRow({ store, readVisibleSourceRange: () => ({ startIndex: 4, endIndex: 12 }) });
        publishTranscriptLeadingRow({ store, readVisibleSourceRange: () => null });
        expect(store.get()).toEqual({ position: 4, newestFirst: false });
        expect(notifications).toBe(1);
        unsubscribe();
    });
});
