/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Pressable, Text } from 'react-native';
import { expect, it, vi } from 'vitest';

// Real RNW pressables and the real menu, row and focus owners; only native styling, keyboard and CJS
// platform adapters cross the test boundary.
vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/utils/web/radixCjs', async () => {
    const { createRadixCjsRealModule } = await import('@/dev/testkit/mocks/radixCjs');
    return createRadixCjsRealModule();
});
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});
vi.mock('react-native-keyboard-controller', () => ({
    KeyboardAvoidingView: (props: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('div', props),
}));

import { DropdownMenu } from './DropdownMenu';

function OverflowMenu() {
    const [open, setOpen] = React.useState(false);
    return (
        <DropdownMenu
            open={open}
            onOpenChange={setOpen}
            separateCategories
            selectedId={null}
            onSelect={() => setOpen(false)}
            placement="bottom"
            matchTriggerWidth={false}
            items={[
                { id: 'discussions', title: 'Discussions', testID: 'ring-discussions' },
                { id: 'reviews', title: 'Reviews', testID: 'ring-reviews' },
            ]}
            trigger={({ toggle }) => (
                <Pressable testID="ring-more" accessibilityRole="button" onPress={toggle}><Text>More</Text></Pressable>
            )}
        />
    );
}

it('a menu opened from the keyboard draws the focused row ring inside the row, where the menu cannot clip it', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}),
    });
    try {
        await act(async () => root.render(<OverflowMenu />));
        const trigger = document.querySelector<HTMLElement>('[data-testid="ring-more"]')!;
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
            trigger.focus();
            trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
            // A browser turns Enter on a button into its click; jsdom leaves that to the test.
            trigger.click();
            trigger.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }));
        });
        await vi.waitFor(() => expect(document.activeElement?.closest('[data-testid="ring-discussions:scroll-frame"]')).not.toBeNull());
        const row = document.activeElement as HTMLElement;
        // The row's own keyboard ring, inset (DESIGN-17 R6): never none, and never the outset fallback a menu clips.
        expect(row.style.outlineStyle).toBe('solid');
        expect(Number.parseFloat(row.style.outlineOffset)).toBeLessThan(0);
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        container.remove();
    }
});

it('a select tells a screen reader its label and the value it holds', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const items = [{ id: 'full', title: 'Full' }, { id: 'restricted', title: 'Restricted' }];
    const select = (selectedId: string) => <DropdownMenu open={false} onOpenChange={() => {}} selectedId={selectedId} items={items}
        onSelect={() => {}} itemTrigger={{ title: 'Account access', subtitle: 'What the computer gets', showSelectedSubtitle: false,
            itemProps: { testID: 'access' } }} />;
    try {
        const name = () => document.querySelector('[data-testid="access"]')?.getAttribute('aria-label');
        await act(async () => root.render(select('full')));
        expect(name()).toBe('Account access. What the computer gets. Full');
        await act(async () => root.render(select('restricted')));
        expect(name()).toBe('Account access. What the computer gets. Restricted');
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
