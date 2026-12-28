import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildCodeLinesFromUnifiedDiff } from '@/components/ui/code/model/buildCodeLinesFromUnifiedDiff';
import {
    createWalkthroughCaptionFocus,
    WalkthroughCaptionLane,
} from './WalkthroughCaptions';
import type { WalkthroughLetteredCaption } from './walkthroughReading';

const PATH = 'src/hoverPerf.ts';

// 18 lines in a single hunk so 3 multi-line captions (4 lines each) all land cleanly.
const UNIFIED_DIFF = [
    `diff --git a/${PATH} b/${PATH}`,
    `--- a/${PATH}`,
    `+++ b/${PATH}`,
    '@@ -1,18 +1,18 @@',
    ...Array.from({ length: 18 }, (_, i) => ` const line${i + 1} = ${i + 1};`),
    '',
].join('\n');

const CAPTIONS: readonly WalkthroughLetteredCaption[] = [
    { key: 'cap-a', letter: 'A', stopId: 's1', stopNumber: 1, stopTitle: 'Review the changes', path: PATH, hunkIndex: 0, changeRef: 'c1', side: 'after', startLine: 2, endLine: 5, text: 'Caption A' },
    { key: 'cap-b', letter: 'B', stopId: 's1', stopNumber: 1, stopTitle: 'Review the changes', path: PATH, hunkIndex: 0, changeRef: 'c1', side: 'after', startLine: 7, endLine: 10, text: 'Caption B' },
    { key: 'cap-c', letter: 'C', stopId: 's1', stopNumber: 1, stopTitle: 'Review the changes', path: PATH, hunkIndex: 0, changeRef: 'c1', side: 'after', startLine: 12, endLine: 15, text: 'Caption C' },
];

describe('WalkthroughCaptionLane hover performance (L14)', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('does not re-render unaffected continuation rows on hover enter or unaffected captions when hover moves between other captions', async () => {
        const focus = createWalkthroughCaptionFocus();
        const lines = buildCodeLinesFromUnifiedDiff({ unifiedDiff: UNIFIED_DIFF, hideFilePrelude: true });
        const updatedLineNumbers = new Set<number>();

        const handleProfilerRender: React.ProfilerOnRenderCallback = (id, phase) => {
            if (phase === 'update') updatedLineNumbers.add(Number(id.replace('line-', '')));
        };

        const screen = await renderScreen(
            <WalkthroughCaptionLane
                path={PATH}
                captions={CAPTIONS}
                focus={focus}
                unifiedDiff={UNIFIED_DIFF}
            >
                {(lane) => (
                    <>
                        {lines.map((codeLine) => (
                            <React.Profiler key={codeLine.id} id={`line-${codeLine.newLine ?? 0}`} onRender={handleProfilerRender}>
                                {lane.renderLeadingLane?.(codeLine)}
                            </React.Profiler>
                        ))}
                    </>
                )}
            </WalkthroughCaptionLane>,
        );

        updatedLineNumbers.clear();

        // 1. Hover Caption A (lines 2..5).
        // Caption B continuation rows (lines 8, 9, 10) and Caption C continuation rows (lines 13, 14, 15) must NOT re-render!
        await act(async () => {
            focus.publish(PATH, { active: { key: 'cap-a', mode: 'preview' } });
        });

        expect(updatedLineNumbers.has(8)).toBe(false);
        expect(updatedLineNumbers.has(9)).toBe(false);
        expect(updatedLineNumbers.has(10)).toBe(false);
        expect(updatedLineNumbers.has(13)).toBe(false);
        expect(updatedLineNumbers.has(14)).toBe(false);
        expect(updatedLineNumbers.has(15)).toBe(false);
        // Caption A rows DO update so their highlight paints.
        expect(updatedLineNumbers.has(2)).toBe(true);
        expect(updatedLineNumbers.has(3)).toBe(true);

        // 2. Move hover from Caption A to Caption C (lines 12..15).
        // ALL of Caption B (including its marker row line 7, which stays 'dim') must NOT re-render!
        updatedLineNumbers.clear();
        await act(async () => {
            focus.publish(PATH, { active: { key: 'cap-c', mode: 'preview' } });
        });

        expect(updatedLineNumbers.has(7)).toBe(false);
        expect(updatedLineNumbers.has(8)).toBe(false);
        expect(updatedLineNumbers.has(9)).toBe(false);
        expect(updatedLineNumbers.has(10)).toBe(false);
        expect(updatedLineNumbers.has(12)).toBe(true);
        expect(updatedLineNumbers.has(2)).toBe(true);

        await screen.unmount();
    });
});
