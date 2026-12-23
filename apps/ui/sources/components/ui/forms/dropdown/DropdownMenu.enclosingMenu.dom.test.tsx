/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

// Real RNW pressables and the real menu, popover and selection owners; only native styling and CJS platform
// adapters cross the test boundary.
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

import { DropdownMenu, type DropdownMenuItem } from './DropdownMenu';

const row = (testID: string) => document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);

async function press(testID: string) {
    await vi.waitFor(() => expect(row(testID)).not.toBeNull());
    await act(async () => { row(testID)!.click(); });
}

/**
 * A page's `⋯` on a phone: its rows, plus the page's own single-choice control folded into the menu's head
 * (`PageHeaderMenu` `content`, as Workbench's "Show"), which opens its own menu of choices.
 */
function FoldedChoiceMenu(props: Readonly<{ items: readonly DropdownMenuItem[]; onPick: (id: string) => void }>) {
    const [menuOpen, setMenuOpen] = React.useState(true);
    const [choicesOpen, setChoicesOpen] = React.useState(true);
    return <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen} trigger={null} onSelect={() => {}}
        items={[
            { id: 'rename', title: 'Rename', testID: 'menu-rename' },
            { id: 'sort', title: 'Sort', testID: 'menu-sort', submenu: { items: [
                { id: 'sort:name', title: 'Name', testID: 'sort-name' },
                { id: 'sort:date', title: 'Date', testID: 'sort-date' },
                { id: 'sort:folders', title: 'Folders first', testID: 'sort-folders', checked: true, keepMenuOpen: true },
            ] } },
            { id: 'filter', title: 'Status', testID: 'menu-filter', submenu: { items: [
                { id: 'filter:is', title: 'is…', testID: 'filter-is', submenu: { inPlace: true, items: [
                    { id: 'filter:open', title: 'open', testID: 'filter-open', checked: false, keepMenuOpen: true },
                    { id: 'filter:apply', title: 'Add filter', testID: 'filter-apply' },
                ] } },
            ] } },
        ]}
        header={<DropdownMenu open={choicesOpen} onOpenChange={setChoicesOpen} trigger={null} items={props.items}
            onSelect={props.onPick} />} />;
}

async function withMenu(items: readonly DropdownMenuItem[], run: (picked: string[]) => Promise<void>) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const picked: string[] = [];
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}),
    });
    try {
        await act(async () => { root.render(<FoldedChoiceMenu items={items} onPick={(id) => { picked.push(id); }} />); });
        await vi.waitFor(() => expect(row('menu-rename')).not.toBeNull());
        await run(picked);
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        container.remove();
    }
}

const CHOICES: readonly DropdownMenuItem[] = [
    { id: 'yours', title: 'Yours', testID: 'show-yours' },
    { id: 'team', title: 'Design team', testID: 'show-team' },
    { id: 'shared', title: 'Shared with me', testID: 'show-shared', checked: false, keepMenuOpen: true },
];

it('closes the whole menu when a choice is picked in a menu opened from inside it', async () => {
    await withMenu(CHOICES, async (picked) => {
        await press('show-team');
        await vi.waitFor(() => expect(picked).toEqual(['team']));
        await vi.waitFor(() => expect(row('show-yours')).toBeNull());
        // The enclosing menu closes with it. A bounded wait names this step if it never does (the menu staying open).
        await vi.waitFor(() => expect(row('menu-rename')).toBeNull(), { timeout: 10_000 });
    });
});

it('keeps both menus open for a row that keeps its menu open (a checkbox), as it does on its own', async () => {
    await withMenu(CHOICES, async (picked) => {
        await press('show-shared');
        await vi.waitFor(() => expect(picked).toEqual(['shared']));
        expect(row('show-yours')).not.toBeNull();
        expect(row('menu-rename')).not.toBeNull();
    });
});

it('closes the whole menu for a choice in its own submenu, and keeps it open for a submenu row that stays', async () => {
    await withMenu(CHOICES, async () => {
        await press('menu-sort');
        await press('sort-folders');
        expect(row('menu-rename')).not.toBeNull();
        await press('sort-date');
        await vi.waitFor(() => expect(row('menu-rename')).toBeNull());
        expect(row('sort-name')).toBeNull();
    });
});

it('keeps the menu open for a checkbox two submenus deep, and closes it for the choice that ends the step', async () => {
    await withMenu(CHOICES, async () => {
        await press('menu-filter');
        await press('filter-is');
        await press('filter-open');
        expect(row('filter-open')).not.toBeNull();
        await press('filter-apply');
        await vi.waitFor(() => expect(row('filter-apply')).toBeNull());
        expect(row('menu-rename')).toBeNull();
    });
});
