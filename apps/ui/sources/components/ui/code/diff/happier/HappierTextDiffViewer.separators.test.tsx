import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { CodeLinesView } from '@/components/ui/code/view/CodeLinesView';
import type { CodeLine } from '@/components/ui/code/model/codeLineTypes';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key, params) => (key === 'hunkReview.unchangedLines' ? `${(params as { count: number }).count} unchanged lines` : key),
}));

const codeLinesViewType = Reflect.get(CodeLinesView, 'type') ?? CodeLinesView;

async function drawnLines(oldText: string, newText: string): Promise<readonly CodeLine[]> {
    const { HappierTextDiffViewer } = await import('./HappierTextDiffViewer');
    const screen = await renderScreen(<HappierTextDiffViewer mode="text" oldText={oldText} newText={newText} contextLines={3} />);
    return screen.findAllByType(codeLinesViewType)[0]!.props.lines;
}

describe('HappierTextDiffViewer hunk separators', () => {
    afterEach(() => standardCleanup());

    it('draws an edit snippet as its lines alone: no raw @@ header above them', async () => {
        const lines = await drawnLines('await db.payments.insert(event)', 'await db.payments.upsert(event)');
        expect(lines.map(line => line.kind)).toEqual(['remove', 'add']);
        expect(lines.some(line => line.renderCodeText.startsWith('@@'))).toBe(false);
    });

    it('separates distant changes with the quiet "N unchanged lines" band, as Pierre does', async () => {
        const oldText = Array.from({ length: 20 }, (_, index) => `line ${index + 1}\n`).join('');
        const newText = oldText.replace('line 3\n', 'changed 3\n').replace('line 15\n', 'changed 15\n');
        const separators = (await drawnLines(oldText, newText)).filter(line => line.renderIsHeaderLine);
        expect(separators.map(line => [line.renderCodeText, line.renderIsSeparatorLine])).toEqual([
            ['5 unchanged lines', true], ['2 unchanged lines', true],
        ]);
    });

    it('reuses precomputedLines only when hunk anchors are not requested', async () => {
        const textDiffModule = await import('./textDiffDisplayLines');
        const { INTRA_LINE_WORD_DIFF_LIMITS } = await import('@/components/ui/code/diff/useIntraLineWordDiffConfig');
        const { HappierTextDiffViewer } = await import('./HappierTextDiffViewer');
        const oldText = 'await db.payments.insert(event)';
        const newText = 'await db.payments.upsert(event)';
        const precomputedLines = textDiffModule.buildTextDiffDisplayLines({
            oldText,
            newText,
            contextLines: 3,
            intraLineDiff: { enabled: true, ...INTRA_LINE_WORD_DIFF_LIMITS },
        }, false);

        const buildSpy = vi.spyOn(textDiffModule, 'buildTextDiffDisplayLines');
        try {
            const reusedScreen = await renderScreen(
                <HappierTextDiffViewer
                    mode="text"
                    oldText={oldText}
                    newText={newText}
                    contextLines={3}
                    precomputedLines={precomputedLines}
                />,
            );
            expect(reusedScreen.findAllByType(codeLinesViewType)[0]!.props.lines).toBe(precomputedLines);
            expect(buildSpy).not.toHaveBeenCalled();

            // When hunks are requested, keepAnchors=true must recompute anchored lines rather than reusing unanchored precomputedLines.
            const anchoredScreen = await renderScreen(
                <HappierTextDiffViewer
                    mode="text"
                    oldText={oldText}
                    newText={newText}
                    contextLines={3}
                    precomputedLines={precomputedLines}
                    hunks={{}}
                />,
            );
            expect(anchoredScreen.findAllByType(codeLinesViewType)[0]!.props.lines).not.toBe(precomputedLines);
            expect(buildSpy).toHaveBeenCalledTimes(1);
        } finally {
            buildSpy.mockRestore();
        }
    });
});
