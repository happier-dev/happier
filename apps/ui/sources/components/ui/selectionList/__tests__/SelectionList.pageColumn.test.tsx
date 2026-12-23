import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { View } from 'react-native';

import { renderScreen } from '@/dev/testkit';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';

import { SelectionList } from '../SelectionList';
import type { SelectionListStep } from '../_types';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const step = (count: number, virtualization?: 'force'): SelectionListStep => ({
    id: 'root',
    inputPlaceholder: 'Search Actions',
    sections: [{ kind: 'static', id: 'actions', ...(virtualization ? { virtualization } : {}),
        options: Array.from({ length: count }, (_, index) => ({ id: `a${index}`, label: `Action ${index}` })) }],
});

function flatten(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) return Object.assign({}, ...style.map(flatten));
    return style !== null && typeof style === 'object' ? style as Record<string, unknown> : {};
}

/** The width the list's head draws in: the head mounts inside the list, so it reads the same column. */
let headColumn = Number.NaN;
function Head() {
    headColumn = useLayoutMaxWidth();
    return <View testID="page-head" />;
}

async function contentStyleOf(count: number, inputPlacement: 'body' | undefined, virtualization?: 'force') {
    const screen = await renderScreen(
        <SelectionList
            rootStep={step(count, virtualization)}
            {...(inputPlacement ? { inputPlacement } : {})}
            bodyHeader={<Head />}
            onSelect={vi.fn()}
            onRequestClose={vi.fn()}
            disableTransitions
            fillAvailableSpace
            testID="sl"
        />,
    );
    const scrollerId = virtualization ? 'sl:bodyVirtualizedList' : 'sl:bodyScroll';
    const scroller = screen.findAll(node => node.props?.testID === scrollerId && node.props?.contentContainerStyle !== undefined)[0];
    expect(scroller, scrollerId).toBeTruthy();
    return { scroller: flatten(scroller?.props?.style), content: flatten(scroller?.props?.contentContainerStyle) };
}

// Settings → Actions is one list whose page head scrolls with its rows (`inputPlacement: 'body'`). The head stands in the
// page's column, so the search, filters and rows below it stand in the same column; the scroller itself keeps the
// whole pane, so the wheel and the scroll bar work anywhere on the page.
describe('SelectionList page column', () => {
    it.each([
        ['a short list', 3, undefined],
        ['a virtualized list', 40, 'force'],
    ] as const)('holds the content of %s whose search scrolls with the page in its head\'s column', async (_label, count, virtualization) => {
        const { content, scroller } = await contentStyleOf(count, 'body', virtualization);
        expect(Number.isFinite(headColumn)).toBe(true);
        expect(content.maxWidth).toBe(headColumn);
        expect(content.alignSelf).toBe('center');
        expect(scroller.maxWidth).toBeUndefined();
    });

    it('leaves a picker that keeps its own search band at its own width', async () => {
        const { content } = await contentStyleOf(3, undefined);
        expect(content.maxWidth).toBeUndefined();
    });
});
