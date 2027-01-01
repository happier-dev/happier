import { act } from 'react-test-renderer';
import { expect } from 'vitest';

import type { renderScreen } from '@/dev/testkit/render/renderScreen';

type MenuItem = Readonly<{ id: string; title?: string; submenu?: Readonly<{ items: readonly MenuItem[] }> }>;
type MenuNode = Readonly<{ props: Readonly<{
    items: readonly MenuItem[];
    onOpenChange: (open: boolean) => void;
    onSelect: (id: string) => void;
}> }>;

type Screen = Awaited<ReturnType<typeof renderScreen>>;

const menuOwning = (screen: Screen, triggerTestID: string) => screen.tree.root.findAll((node) => typeof node.props?.onOpenChange === 'function' && Array.isArray(node.props?.items)
    && typeof node.props?.onSelect === 'function' && node.findAll((child) => child.props?.testID === triggerTestID).length > 0)[0] as unknown as MenuNode | undefined;

/** The open popover's placement listens to the browser window, which a web-mode unit test lacks. */
async function withBrowserWindow(run: () => Promise<void>) {
    const hadWindow = 'window' in globalThis;
    if (!hadWindow) Object.assign(globalThis, { window: { addEventListener: () => {}, removeEventListener: () => {} } });
    try { await run(); } finally {
        if (!hadWindow) delete (globalThis as { window?: unknown }).window;
    }
}

/** Opens the menu without choosing a row, so a test can observe demand while it is open and read what it offers. */
export async function openDropdownMenu(screen: Screen, triggerTestID: string): Promise<MenuNode['props']> {
    expect(menuOwning(screen, triggerTestID), triggerTestID).toBeTruthy();
    await withBrowserWindow(() => act(async () => { menuOwning(screen, triggerTestID)!.props.onOpenChange(true); }));
    return menuOwning(screen, triggerTestID)!.props;
}

/** Closes the menu owning `triggerTestID` without a choice, for one that opened by itself. */
export async function dismissDropdownMenu(screen: Screen, triggerTestID: string) {
    expect(menuOwning(screen, triggerTestID), triggerTestID).toBeTruthy();
    await withBrowserWindow(() => act(async () => { menuOwning(screen, triggerTestID)!.props.onOpenChange(false); }));
}

/**
 * Opens the menu owning `triggerTestID` and chooses `itemId` through the menu's own open/select contract.
 * A `DropdownMenu` opens in a positioned popover whose placement is a platform boundary in unit tests;
 * this keeps the item list and the selection handler real.
 */
export async function chooseDropdownMenuItem(screen: Screen, triggerTestID: string, itemId: string) {
    const menu = () => menuOwning(screen, triggerTestID);
    expect(menu(), triggerTestID).toBeTruthy();
    await withBrowserWindow(async () => {
        await act(async () => { menu()!.props.onOpenChange(true); });
        const contains = (items: readonly MenuItem[]): boolean => items.some(item =>
            item.id === itemId || (item.submenu !== undefined && contains(item.submenu.items)));
        expect(contains(menu()!.props.items), itemId).toBe(true);
        await act(async () => { menu()!.props.onSelect(itemId); });
        await act(async () => { menu()?.props.onOpenChange(false); });
    });
}
