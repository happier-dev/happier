import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

/**
 * The shared section header's content slots. Its typography is the
 * `Typography` meta role's to own, so it is not re-asserted as raw style here.
 */
describe('SelectionListSectionHeader', () => {
    it('can show a title after mounting an untitled section', async () => {
        const { SelectionListSectionHeader } = await import('../SelectionListSectionHeader');
        const warnings = vi.spyOn(console, 'error');
        const screen = await renderScreen(<SelectionListSectionHeader testID="hdr" title="" />);
        try {
            expect(screen.findHostByTestId('hdr')).toBeNull();
            await screen.update(<SelectionListSectionHeader testID="hdr" title="Favorites" />);
            expect(screen.findHostByTestId('hdr')).not.toBeNull();
            expect(screen.getTextContent()).toContain('Favorites');
            expect(warnings.mock.calls.map(args => String(args[0])).filter(message =>
                /order of Hooks|rendered (?:more|fewer) hooks/i.test(message),
            )).toEqual([]);
        } finally {
            warnings.mockRestore();
            await screen.unmount();
        }
    });

    it('offers the clear action for a fully selected checkbox section', async () => {
        const { SelectionListSectionHeader } = await import('../SelectionListSectionHeader');
        const { SelectionListSelectedMarkContext } = await import('../SelectionListOptionPresentationContext');
        const onPress = vi.fn();
        const renderHeader = (selectionState: 'some' | 'all') => {
            const action = { label: 'Select all', clearSelectionLabel: 'Remove all 214', selectionState, onPress, testID: 'bulk' };
            return <SelectionListSelectedMarkContext.Provider value="checkbox">
                <SelectionListSectionHeader title="Sessions" action={action} />
            </SelectionListSelectedMarkContext.Provider>;
        };
        const screen = await renderScreen(renderHeader('some'));
        try {
            expect(screen.getTextContent()).toContain('Select all');
            await screen.update(renderHeader('all'));
            expect(screen.getTextContent()).toContain('Remove all 214');
            expect(screen.getTextContent()).not.toContain('Select all');
            expect(screen.findByTestId('bulk')?.props.accessibilityLabel).toBe('Remove all 214, Sessions');
            await screen.pressByTestIdAsync('bulk');
            expect(onPress).toHaveBeenCalledOnce();
        } finally { await screen.unmount(); }
    });

    it('uses the translated deselection label when the caller provides no clear override', async () => {
        const { SelectionListSectionHeader } = await import('../SelectionListSectionHeader');
        const { SelectionListSelectedMarkContext } = await import('../SelectionListOptionPresentationContext');
        const { t } = await import('@/text');
        const screen = await renderScreen(
            <SelectionListSelectedMarkContext.Provider value="checkbox">
                <SelectionListSectionHeader title="Sessions" action={{
                    label: t('transcript.selection.selectAll'), selectionState: 'all', onPress: () => {}, testID: 'bulk',
                }} />
            </SelectionListSelectedMarkContext.Provider>,
        );
        try {
            expect(screen.findByTestId('bulk')?.props.accessibilityLabel)
                .toBe(`${t('transcript.selection.deselectAll')}, Sessions`);
        } finally { await screen.unmount(); }
    });

    it('preserves the R6 testID + count contract', async () => {
        const { SelectionListSectionHeader } = await import('../SelectionListSectionHeader');
        const screen = await renderScreen(
            <SelectionListSectionHeader testID="hdr" title="Favorites" count={3} />,
        );
        expect(screen.findByTestId('hdr')).not.toBeNull();
        const text = screen.getTextContent();
        expect(text).toContain('Favorites');
        expect(text).toContain('3');
    });

    it('keeps a section-owned action at the right edge of the shared header', async () => {
        const { SelectionListSectionHeader } = await import('../SelectionListSectionHeader');
        const screen = await renderScreen(
            <SelectionListSectionHeader
                testID="hdr"
                title="Ready for review"
                rightAccessory={React.createElement('SectionAction', { testID: 'section-action' })}
            />,
        );

        expect(screen.findByTestId('section-action')).not.toBeNull();
    });
});
