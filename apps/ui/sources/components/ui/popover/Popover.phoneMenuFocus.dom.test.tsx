/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installPopoverCommonModuleMocks } from './popoverTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installPopoverCommonModuleMocks({
    reactNative: async () => {
        const nativeWeb = await vi.importActual<typeof import('react-native-web')>('react-native-web');
        const dimensions = () => ({ width: 390, height: 844, scale: 1, fontScale: 1 });
        return {
            ...nativeWeb,
            Dimensions: {
                get: dimensions,
                addEventListener: nativeWeb.Dimensions.addEventListener.bind(nativeWeb.Dimensions),
            },
            useWindowDimensions: dimensions,
        };
    },
});

const { DropdownMenu } = await import('../forms/dropdown/DropdownMenu');

async function press(key: string) {
    await act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
}

const choices = [
    { id: 'rename', title: 'Rename', testID: 'rename-choice' },
    { id: 'copy', title: 'Copy', testID: 'copy-choice', submenu: { items: [
        { id: 'copy-id', title: 'Session ID', testID: 'copy-id-choice' },
    ] } },
];

async function withMenu(search: boolean, presentation: 'panel' | 'sheet', run: (opener: HTMLButtonElement) => Promise<void>) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 16, y: 120, width: 180, height: 40, top: 120, left: 16, right: 196, bottom: 160, toJSON: () => ({}),
    });
    function Menu() {
        const [open, setOpen] = React.useState(false);
        return <DropdownMenu
            open={open}
            onOpenChange={setOpen}
            onSelect={() => {}}
            items={choices}
            selectedId={search ? 'rename' : undefined}
            search={search}
            searchPlaceholder="Find an action"
            popoverAccessibilityLabel="Actions"
            popoverPhonePresentation={presentation}
            trigger={({ toggle }) => <button onClick={toggle} onKeyDown={(event) => {
                if (event.key === 'Enter') {
                    event.preventDefault();
                    toggle();
                }
            }}>Actions</button>}
        />;
    }
    try {
        await act(async () => root.render(<Menu />));
        const opener = container.querySelector('button')!;
        opener.focus();
        await run(opener);
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        container.remove();
    }
}

it('focuses a phone sheet search or opening row on Enter while keeping pointer opens at rest', async () => {
    await withMenu(true, 'sheet', async (opener) => {
        await act(async () => {
            opener.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
            opener.click();
        });
        await vi.waitFor(() => expect(opener.getAttribute('aria-expanded')).toBe('true'));
        const searchField = document.querySelector('[role="combobox"]');
        expect(searchField).not.toBeNull();
        expect(document.activeElement).not.toBe(searchField);
        expect(searchField?.getAttribute('aria-activedescendant')).toBeNull();
        await press('Escape');
        expect(document.activeElement).toBe(opener);

        await press('Enter');
        await vi.waitFor(() => expect(document.querySelector('[role="combobox"]')).not.toBeNull());
        expect(document.activeElement).toBe(document.querySelector('[role="combobox"]'));
        await press('ArrowDown');
        expect(document.getElementById(document.activeElement!.getAttribute('aria-activedescendant')!)?.textContent).toContain('Copy');
        await press('Escape');
        expect(document.activeElement).toBe(opener);
    });
    await withMenu(false, 'sheet', async (opener) => {
        await press('Enter');
        await vi.waitFor(() => expect(document.querySelector('[data-testid="rename-choice"]')).not.toBeNull());
        expect(document.activeElement).toBe(document.querySelector('[data-testid="rename-choice"]'));
        await press('Escape');
        expect(document.activeElement).toBe(opener);
    });
});

it('focuses the opener of a popped phone submenu once the parent is visible, then returns to the trigger', async () => {
    await withMenu(false, 'panel', async (opener) => {
        await press('Enter');
        await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-testid="rename-choice"]')));
        await press('End');
        expect(document.activeElement).toBe(document.querySelector('[data-testid="copy-choice"]'));
        await press('ArrowRight');
        await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-testid="copy-id-choice"]')));
        await press('ArrowLeft');
        expect(document.activeElement).toBe(document.querySelector('[data-testid="copy-choice"]'));
        await press('Escape');
        expect(document.activeElement).toBe(opener);
    });
});
