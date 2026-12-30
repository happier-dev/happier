import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { standardCleanup } from '@/dev/testkit';
import { renderScreenWithHappierUi } from '@/dev/testkit/render/renderInCollectionLayout';

import { ReviewLimitReached, type ReviewWayOn } from './ReviewLimitReached';
import type { ReviewRoundThread } from './reviewRoundThreads';

afterEach(standardCleanup);

it('updates a busy continuation without walking 200 unchanged finding threads', async () => {
    let titleReads = 0;
    const threads = Array.from({ length: 200 }, (_, index): ReviewRoundThread => ({
        rowId: String(index),
        get title() {
            titleReads++;
            return `Finding ${index}`;
        },
        from: 1,
        state: { kind: 'open' },
    }));
    const props = { threads, rounds: [1, 2, 3], onOpen() {} };
    const again = { id: 'again', testID: 'another-round', icon: 'arrows-clockwise',
        title: 'Another round', line: 'Continue the review', onPress() {} } satisfies ReviewWayOn;
    const screen = await renderScreenWithHappierUi(<ReviewLimitReached {...props} waysOn={[again]} />);
    try {
        expect(screen.findHostByTestId('review-detail:thread:199')).toBeTruthy();
        expect(titleReads).toBeGreaterThanOrEqual(200);
        titleReads = 0;
        await screen.update(<ReviewLimitReached {...props} waysOn={[{ ...again, busy: true }]} />);
        expect.soft(screen.findHostByTestId('another-round')?.props.accessibilityState.busy).toBe(true);
        expect(titleReads).toBe(0);
    } finally { await screen.unmount(); }
});
