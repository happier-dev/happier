import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
// The floating overlay is outside; which rows the menu marks is decided here.
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: Record<string, unknown>) => React.createElement('DropdownMenu', props),
}));

const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
const { ChangedFilesViewModeMenu } = await import('./ChangedFilesViewModeMenu');

describe('ChangedFilesViewModeMenu', () => {
    it('marks exactly the view on screen', async () => {
        const theme = { colors: { text: { secondary: 'grey' }, border: { subtle: 'grey' }, surface: { base: 'white' } } };
        const screen = await renderScreen(<ChangedFilesViewModeMenu theme={theme} changedFilesViewMode="session" showTurnViewToggle showSessionViewToggle />);
        const items = screen.findAll(node => (node.type as unknown) === 'DropdownMenu')[0]?.props.items as { id: string; checked?: boolean }[];
        expect(items.length).toBeGreaterThan(1);
        expect(items.filter(item => item.checked).map(item => item.id)).toEqual(['session']);
        expect(items.every(item => typeof item.checked === 'boolean')).toBe(true);
    });
});
