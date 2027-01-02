/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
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

import { DropdownMenu, type DropdownMenuItem } from './DropdownMenu';

const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="dropdown-option-${id}"]`);
const trigger = () => document.querySelector<HTMLButtonElement>('[data-testid="menu-trigger"]')!;

async function press(key: string) {
    await act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
}

async function withOpenMenu(
    props: {
        items: readonly DropdownMenuItem[];
        search?: boolean;
        selectedId?: string;
        itemRows?: boolean;
        renderItem?: React.ComponentProps<typeof DropdownMenu>['renderItem'];
    },
    run: (picked: string[]) => Promise<void>,
    keyboard = true,
) {
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const picked: string[] = [];
    const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440);
    const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(900);
    window.dispatchEvent(new Event('resize'));
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, width: 200, height: 40, top: 100, left: 100, right: 300, bottom: 140, toJSON: () => ({}),
    });
    function Menu() {
        const [open, setOpen] = React.useState(false);
        return <DropdownMenu items={props.items} search={props.search} selectedId={props.selectedId}
            rowKind={props.itemRows ? 'item' : undefined} renderItem={props.renderItem}
            popoverAccessibilityLabel="Browse items" maxHeightCap={180} open={open}
            leadingContent={<button data-testid="menu-leading">Leading action</button>}
            footer={<button data-testid="menu-footer">Footer action</button>}
            onOpenChange={setOpen} onSelect={(id) => picked.push(id)}
            trigger={({ toggle }) => <button data-testid="menu-trigger" onClick={toggle}>Browse items</button>} />;
    }
    try {
        await act(async () => root.render(<Menu />));
        await act(async () => {
            trigger().focus();
            if (keyboard) {
                trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
                // jsdom does not dispatch the implicit click from Enter on a button.
                trigger().click();
            } else {
                trigger().dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
                trigger().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
            }
        });
        await vi.waitFor(() => expect(document.querySelector('[data-testid="menu-leading"]')).not.toBeNull());
        await run(picked);
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        width.mockRestore();
        height.mockRestore();
        window.dispatchEvent(new Event('resize'));
        container.remove();
    }
}

function announcedRow() {
    const focused = document.activeElement;
    const activeId = focused?.getAttribute('aria-activedescendant');
    return activeId ? document.getElementById(activeId) : focused;
}

it('announces the keyboard target and activates that same row across a virtualized menu', async () => {
    const items = Array.from({ length: 200 }, (_, index) => ({
        id: `row-${index}`, title: index === 120 ? 'Zebra' : `Choice ${index}`, category: 'Choices',
    }));
    await withOpenMenu({ items }, async (picked) => {
        expect(row('row-199')).toBeNull();
        expect(document.querySelector('[data-testid="selectable-menu-unmounted-rows"]')).not.toBeNull();
        await vi.waitFor(() => expect(announcedRow()).toBe(row('row-0')));
        await press('ArrowDown');
        expect(announcedRow()).toBe(row('row-1'));
        await press('ArrowUp');
        expect(announcedRow()).toBe(row('row-0'));
        await press('End');
        expect(row('row-199')).not.toBeNull();
        expect(announcedRow()).toBe(row('row-199'));
        await press('Home');
        expect(announcedRow()).toBe(row('row-0'));
        await press('z');
        expect(row('row-120')).not.toBeNull();
        expect(announcedRow()).toBe(row('row-120'));
        expect(announcedRow()?.getAttribute('role')).toBe('menuitem');
        expect(announcedRow()?.getAttribute('data-state')).toBe('selected');
        expect(row('row-0')?.getAttribute('data-state')).not.toBe('selected');
        const menu = announcedRow()?.closest('[role="menu"]');
        expect(menu?.getAttribute('aria-label')).toBe('Browse items');
        expect(announcedRow()?.closest('[role="group"]')?.getAttribute('aria-label')).toBe('Choices');
        expect(menu?.querySelector('[data-testid="menu-leading"], [data-testid="menu-footer"]')).toBeNull();
        await press('Enter');
        await vi.waitFor(() => expect(picked).toEqual(['row-120']));
        expect(document.activeElement).toBe(trigger());
    });
});

it('brings the row the keys reach into view, not only the one the menu opens on', async () => {
    const shown: boolean[] = [];
    const reveal = vi.fn(function (this: HTMLElement) { shown.push(this.contains(announcedRow())); });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: reveal });
    try {
        await withOpenMenu({ items: Array.from({ length: 200 }, (_, index) => ({ id: `row-${index}`, title: `Choice ${index}` })) }, async () => {
            await vi.waitFor(() => expect(announcedRow()).toBe(row('row-0')));
            await press('End');
            await press('Home');
            expect(shown).toEqual([true, true]);
            expect(reveal).toHaveBeenCalledWith({ block: 'nearest' });
        });
    } finally {
        Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
});

it.each([false, true])('keeps the row the keys reached while the list slides under a resting pointer (search %s)', async (search) => {
    const items = Array.from({ length: 12 }, (_, index) => ({ id: `row-${index}`, title: `Choice ${index}` }));
    const pointer = (type: string, x: number, target: EventTarget) => act(async () => {
        target.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: 200 }), { pointerType: 'mouse' }));
    });
    const enter = (id: string) => pointer('pointerover', 120, document.querySelector(`[data-testid="dropdown-option-${id}:scroll-frame"]`)!);
    await withOpenMenu({ items, search }, async (picked) => {
        await vi.waitFor(() => expect(announcedRow()).toBe(row('row-0')));
        await pointer('pointermove', 120, document.body);
        await press('End');
        await enter('row-5');
        await pointer('pointermove', 120, document.body);
        expect(announcedRow()).toBe(row('row-11'));
        await pointer('pointermove', 124, document.body);
        expect(row('row-5')?.getAttribute('data-state')).toBe('selected');
        await press('End');
        await press('Enter');
        await vi.waitFor(() => expect(picked).toEqual(['row-11']));
    });
});

it('announces submenu state and returns to the parent item on Left', async () => {
    await withOpenMenu({ items: [
        { id: 'more', title: 'More', submenu: { items: [{ id: 'child', title: 'Child' }] } },
        { id: 'locked', title: 'Locked', disabled: true, disabledReason: 'Ask the owner', submenu: { items: [{ id: 'hidden', title: 'Hidden' }] } },
    ] }, async () => {
        await vi.waitFor(() => expect(announcedRow()).toBe(row('more')));
        expect(row('locked')?.getAttribute('aria-disabled')).toBe('true');
        expect(row('locked')?.getAttribute('role')).toBe('menuitem');
        expect(row('locked')?.getAttribute('aria-haspopup')).toBe('menu');
        expect(row('locked')?.getAttribute('aria-expanded')).toBe('false');
        expect(row('more')?.getAttribute('aria-haspopup')).toBe('menu');
        expect(row('more')?.getAttribute('aria-expanded')).toBe('false');
        await press('ArrowRight');
        await vi.waitFor(() => expect(announcedRow()).toBe(row('child')));
        expect(row('more')?.getAttribute('aria-expanded')).toBe('true');
        await press('ArrowLeft');
        await vi.waitFor(() => expect(announcedRow()).toBe(row('more')));
        expect(row('child')).toBeNull();
        expect(row('more')?.getAttribute('aria-expanded')).toBe('false');
    });
});

it.each([false, true])('keeps focus in the search combobox and announces its live option (Item rows %s)', async (itemRows) => {
    await withOpenMenu({ search: true, itemRows, items: [
        { id: 'alpha', title: 'Alpha', checked: true, multiSelect: true },
        { id: 'beta', title: 'Beta', checked: false, multiSelect: true },
    ] }, async (picked) => {
        await vi.waitFor(() => expect(document.activeElement?.tagName).toBe('INPUT'));
        const input = document.activeElement;
        expect(input?.getAttribute('role')).toBe('combobox');
        expect(input?.getAttribute('aria-expanded')).toBe('true');
        const popup = document.getElementById(input!.getAttribute('aria-controls')!);
        expect(popup?.getAttribute('role')).toBe('listbox');
        expect(popup?.getAttribute('aria-multiselectable')).toBe('true');
        expect(row('alpha')?.getAttribute('aria-selected')).toBe('true');
        expect(row('beta')?.getAttribute('aria-selected')).toBe('false');
        await press('ArrowDown');
        expect(document.activeElement).toBe(input);
        expect(announcedRow()).toBe(row('beta'));
        expect(announcedRow()?.getAttribute('role')).toBe('option');
        await press('Enter');
        await vi.waitFor(() => expect(picked).toEqual(['beta']));
    });
});

it('announces searchable choices with decorative row content', async () => {
    await withOpenMenu({
        search: true,
        items: [
            { id: 'alpha', title: 'Alpha', category: 'Recent' },
            { id: 'beta', title: 'Beta', category: 'Recent' },
        ],
        renderItem: (item, render) => render({ ...item, right: <span aria-hidden="true">Yesterday</span> }),
    }, async (picked) => {
        await vi.waitFor(() => expect(document.activeElement?.tagName).toBe('INPUT'));
        const input = document.activeElement;
        expect(input?.getAttribute('role')).toBe('combobox');
        await press('End');
        expect(document.activeElement).toBe(input);
        expect(announcedRow()).toBe(row('beta'));
        expect(announcedRow()?.getAttribute('role')).toBe('option');
        expect(announcedRow()?.closest('[role="group"]')?.getAttribute('aria-label')).toBe('Recent');
        await press('Enter');
        await vi.waitFor(() => expect(picked).toEqual(['beta']));
        expect(document.activeElement).toBe(trigger());
    });
});

it('keeps the checked choice selected when keyboard focus moves to an action', async () => {
    await withOpenMenu({ search: true, items: [
        { id: 'checked', title: 'Checked', checked: true },
        { id: 'action', title: 'Action' },
    ] }, async () => {
        await vi.waitFor(() => expect(document.activeElement?.tagName).toBe('INPUT'));
        await press('ArrowDown');
        expect(announcedRow()).toBe(row('action'));
        expect(row('checked')?.getAttribute('aria-selected')).toBe('true');
        expect(row('action')?.getAttribute('aria-selected')).toBe('false');
    });
});

it('preserves the unhighlighted pointer open and announces checkable rows', async () => {
    await withOpenMenu({ items: [
        { id: 'radio', title: 'Radio', checked: true, category: 'Exclusive' },
        { id: 'radio-off', title: 'Other radio', checked: false, category: 'Exclusive' },
        { id: 'checkbox', title: 'Checkbox', checked: false, multiSelect: true, category: 'Independent' },
    ] }, async () => {
        expect(row('radio')?.getAttribute('data-state')).not.toBe('selected');
        expect(row('radio')?.getAttribute('role')).toBe('menuitemradio');
        expect(row('radio')?.getAttribute('aria-checked')).toBe('true');
        expect(row('checkbox')?.getAttribute('role')).toBe('menuitemcheckbox');
        expect(row('checkbox')?.getAttribute('aria-checked')).toBe('false');
    }, false);
});

it('does not highlight a choice when a pointer reopens a keyboard-focused trigger', async () => {
    await withOpenMenu({ search: true, items: [
        { id: 'alpha', title: 'Alpha' },
        { id: 'beta', title: 'Beta' },
    ] }, async () => {
        await vi.waitFor(() => expect(announcedRow()).toBe(row('alpha')));
        await press('Escape');
        await vi.waitFor(() => expect(document.activeElement).toBe(trigger()));
        const button = trigger();
        const matches = button.matches.bind(button);
        // Chromium retains :focus-visible on the already-focused trigger during its pointer click.
        const browserFocus = vi.spyOn(button, 'matches').mockImplementation((selector) => (
            selector === ':focus-visible' ? true : matches(selector)
        ));
        try {
            await act(async () => {
                button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
                button.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
            });
            await vi.waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('combobox'));
            expect(document.activeElement?.getAttribute('aria-activedescendant')).toBeNull();
        } finally {
            browserFocus.mockRestore();
        }
    });
});

it('keeps an independent trailing control and the row action as buttons in a named group', async () => {
    await withOpenMenu({ items: [
        { id: 'plain', title: 'Plain' },
        { id: 'with-pin', title: 'With pin', rightElementOutsidePressable: true, rightElement: <button aria-label="Pin">Pin</button> },
    ] }, async () => {
        const pin = document.querySelector('[aria-label="Pin"]');
        const group = pin?.closest('[role="group"]');
        expect(group?.getAttribute('aria-label')).toBe('Browse items');
        expect(pin?.closest('[role="menu"], [role="listbox"], [role="menuitem"], [role="option"]')).toBeNull();
        expect(row('with-pin')?.getAttribute('role')).toBe('button');
    });
});
