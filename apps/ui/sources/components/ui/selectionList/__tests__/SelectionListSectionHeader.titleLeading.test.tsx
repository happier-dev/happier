import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

/** Children of the heading row, in drawn order, as test ids or text. */
function rowParts(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string): readonly string[] {
    const row = screen.findByTestId(testID)!;
    return React.Children.toArray(row.props.children as React.ReactNode).flatMap((child) => {
        if (!React.isValidElement(child)) return [];
        const props = child.props as { testID?: string; children?: unknown };
        if (typeof props.children === 'string') return [props.children];
        const inner = React.Children.toArray(props.children as React.ReactNode)[0];
        return React.isValidElement(inner) && typeof (inner.props as { testID?: string }).testID === 'string'
            ? [(inner.props as { testID: string }).testID] : [];
    });
}

describe('a section heading’s leading slot', () => {
    it('draws the mark before the title, on the heading row', async () => {
        const { SelectionListSectionHeader } = await import('../SelectionListSectionHeader');
        const screen = await renderScreen(<SelectionListSectionHeader testID="hdr" title="Acme Publisher" count={4}
            titleLeading={React.createElement('Mark', { testID: 'mark' })} />);
        expect(rowParts(screen, 'hdr').slice(0, 2)).toEqual(['mark', 'Acme Publisher']);
    });

    it('leaves a heading without one exactly as it was', async () => {
        const { SelectionListSectionHeader } = await import('../SelectionListSectionHeader');
        const plain = await renderScreen(<SelectionListSectionHeader testID="hdr" title="Favorites" count={3} />);
        const before = rowParts(plain, 'hdr');
        expect(before).toContain('Favorites');
        const empty = await renderScreen(<SelectionListSectionHeader testID="hdr2" title="Favorites" count={3} titleLeading={null} />);
        expect(rowParts(empty, 'hdr2')).toEqual(before);
    });

    it('reaches a static section’s heading through the list', async () => {
        const { SelectionList } = await import('../SelectionList');
        const screen = await renderScreen(<SelectionList testID="list" rootStep={{ id: 'root', sections: [{ kind: 'static', id: 'acme', title: 'Acme Publisher',
            titleLeading: () => React.createElement('Mark', { testID: 'mark' }), options: [{ id: 'one', label: 'Publish notes' }] }] }}
            onSelect={() => {}} onRequestClose={() => {}} />);
        expect(screen.findByTestId('mark')).not.toBeNull();
    });
});
