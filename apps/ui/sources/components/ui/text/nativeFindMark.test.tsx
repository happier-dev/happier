import * as React from 'react';
import type { View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { NativeFindMarkContext, readNativeFindMarkPlace } = await import('./nativeFindMark');
const { CodeBlockViewFrame } = await import('@/components/ui/code/blocks/CodeBlockViewFrame');
const { FindHighlightedText } = await import('./FindHighlightedText');
const { Text } = await import('./Text');

type Box = { x: number; y: number; width: number; height: number };
type Node = { parentElement: Node | null; previousSibling: Node | null; textContent: string;
    measureLayout(host: unknown, done: (x: number, y: number, width: number, height: number) => void, fail: () => void): void };

/** React Native's tree: a block of text has a box, a text inside another text has none and its measuring fails. */
function node(textContent: string, parentElement: Node | null, box?: Box, previousSibling: Node | null = null): Node {
    return { parentElement, previousSibling, textContent,
        measureLayout: (_host, done, fail) => { if (box) done(box.x, box.y, box.width, box.height); else fail(); } };
}
const asView = (value: unknown) => value as View;

describe('the current Find mark on a phone', () => {
    it('is found from the block of text around it and the text before it, through nested texts', () => {
        const row = node('', null, { x: 0, y: 0, width: 390, height: 1600 });
        const paragraph = node('0123456789'.repeat(10), row, { x: 16, y: 1200, width: 358, height: 200 });
        const plain = node('0123456789'.repeat(7), paragraph);
        const bold = node('0123456789'.repeat(3), paragraph, undefined, plain);
        const mark = node('56', bold, undefined, node('01234', bold));
        expect(readNativeFindMarkPlace(asView(mark), asView(row))).toEqual({ x: 16 + 358 * 0.75, y: 1200 + 200 * 0.75 });
    });

    it('has no place when nothing around it can be measured', () => {
        const row = node('', null);
        expect(readNativeFindMarkPlace(asView(node('67', node('0167', row))), asView(row))).toBeNull();
    });

    it('scrolls a wide code line sideways to the match and tells the transcript once, for the current match only', async () => {
        const line = `${'a'.repeat(300)}needle needle`;
        const block = node(line, null, { x: 0, y: 0, width: 2504, height: 20 });
        const before = node('a'.repeat(300), block);
        const scrolls: unknown[] = [];
        const marks: unknown[] = [];
        const onMark = (mark: unknown) => { marks.push(mark); return () => {}; };
        await renderScreen(<NativeFindMarkContext.Provider value={onMark}>
            <CodeBlockViewFrame code={line} scrollTestID="well" currentFindStart={300}>
                <Text><FindHighlightedText text={line} ranges={[{ start: 300, end: 306, current: true }, { start: 307, end: 313, current: false }]} /></Text>
            </CodeBlockViewFrame>
        </NativeFindMarkContext.Provider>, { createNodeMock: (element: React.ReactElement) => {
            const { testID } = element.props as { testID?: string };
            if (testID === 'well') return { scrollTo: (to: unknown) => { scrolls.push(to); } };
            if (testID === 'find-match-current') return node('needle', block, undefined, before);
            return {};
        } });
        expect(marks).toHaveLength(1);
        expect(scrolls).toEqual([{ x: 2504 * (300 / 313) - 120, animated: false }]);
    });
});
