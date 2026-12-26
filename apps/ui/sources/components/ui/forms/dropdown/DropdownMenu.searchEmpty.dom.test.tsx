/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Dimensions } from 'react-native';
import { expect, it, vi } from 'vitest';

// Use real RNW pressables and real modal/menu/selection owners; only native
// styling, keyboard, and CJS platform adapters cross the test boundary.
vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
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
import { CompactSearchField } from '../CompactSearchField';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { t } from '@/text';

it('says a search found nothing in the search\'s own words, and keeps its empty text for a list with nothing at all', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}),
    });
    const menu = (items: readonly Readonly<{ id: string; title: string }>[]) => (
        <DropdownMenu open onOpenChange={() => {}} onSelect={() => {}} search emptyLabel="No scope yet"
            trigger={<button data-testid="menu-trigger">Scope</button>} items={items} />
    );
    try {
        await act(async () => { root.render(menu([{ id: 'mine', title: 'Mine' }, { id: 'team', title: 'Team' }])); });
        const input = await vi.waitFor(() => {
            const found = document.querySelector<HTMLInputElement>('input');
            expect(found).not.toBeNull();
            return found!;
        });
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'zzz');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await vi.waitFor(() => expect(document.body.textContent).toContain(t('common.noMatches')));
        expect(document.body.textContent).not.toContain('No scope yet');
        // With nothing to offer at all, the list's own words still say so.
        await act(async () => { root.render(menu([])); });
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '');
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await vi.waitFor(() => expect(document.body.textContent).toContain('No scope yet'));
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        container.remove();
    }
});

it('clears input help when focus moves to the Filter menu and keeps menu rows pointer-reachable', { timeout: 300_000 }, async () => {
    const container = document.createElement('div');
    container.style.cssText = 'position:fixed;top:100px;left:100px;width:272px';
    document.body.append(container);
    const root = createRoot(container);
    const viewport = { width: 900, height: 600 };
    // jsdom has no layout viewport. Give the app the same window that Chromium will measure.
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ ...viewport, scale: 1, fontScale: 1 });
    installWebLayoutBridge();
    function SearchWithMenu() {
        const [open, setOpen] = React.useState(false);
        return <CompactSearchField value="" onChangeText={() => {}} placeholder="Search agents"
            trailing={<DropdownMenu open={open} onOpenChange={setOpen} onSelect={() => {}} search
                searchPlaceholder="Add filter…"
                popoverAnchor={{ kind: 'rect', rect: { top: 100, left: 100, width: 272, height: 32 } }}
                trigger={<button data-testid="filter-trigger" onKeyDown={(event) => {
                    if (event.key === 'F') setOpen(true);
                }}>Filter</button>}
                items={[{ id: 'machine', title: 'Machine', testID: 'machine-filter' }]} />} />;
    }
    const layout = () => measureWebLayout(document.body, {
        viewport,
        settle: async replay => { await act(replay); },
    });
    try {
        await act(async () => root.render(<SearchWithMenu />));
        const trigger = container.querySelector<HTMLButtonElement>('[data-testid="filter-trigger"]')!;
        const input = container.querySelector<HTMLInputElement>('input');
        if (!input) throw new Error('Search input is missing');
        await act(async () => {
            input.focus();
            input.dispatchEvent(new MouseEvent('pointerover', { bubbles: true }));
        });
        await vi.waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('Search agents'));
        await layout();
        await act(async () => {
            trigger.focus();
            trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', bubbles: true }));
        });
        expect(document.querySelector('[role="tooltip"]')).toBeNull();
        const menu = await layout();
        const row = menu.rect('machine-filter');
        expect(row.receivesPointer, JSON.stringify(row)).toBe(true);
    } finally {
        await act(async () => root.unmount());
        dimensions.mockRestore();
        container.remove();
    }
});
