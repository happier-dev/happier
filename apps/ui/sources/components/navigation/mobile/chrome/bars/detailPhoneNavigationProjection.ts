import { resolveHappierBarFit } from '@happier-dev/plugin-ui/presentation';
import { resolveDetailPhoneNavigationItem } from '@/components/appShell/rightSidebar/detailNavigationItems';
import { resolveNavigationPlacements, resolveNavigationVisitor, type NavigationPlacementPolicy, type NavigationPlacementPreferences } from '@/sync/domains/settings/navigationPlacement';

export type PhonePlacementItem = NavigationPlacementPolicy & Readonly<{
    id: string;
    navigation: Readonly<{ kind: 'page' | 'companion' | 'both' }>;
    phonePlacement?: 'bar' | 'more' | 'none';
}>;

/** Shared placement for live bars, top strips, and captured Customize previews. */
export function resolveDetailPhonePlacement<T extends PhonePlacementItem>(
    items: readonly T[], preferences: NavigationPlacementPreferences | undefined, pageTabs: 'top' | 'bottom',
) {
    const placements = resolveNavigationPlacements(items.map(resolveDetailPhoneNavigationItem), preferences);
    // Chat is Session's fixed primary destination, ahead of the configurable tools.
    const pinned = [...placements.pinned.filter(item => item.id === 'chat'), ...placements.pinned.filter(item => item.id !== 'chat')];
    const pinnedPages = pinned.filter(item => item.navigation.kind !== 'companion');
    const topMode = pageTabs === 'top' && pinnedPages.some(item => item.id !== 'chat');
    return { preferences, pageTabs, placements, topPages: topMode ? pinnedPages : [],
        bottom: topMode ? pinned.filter(item => item.navigation.kind === 'companion') : pinned };
}

/** The bar's row with names on, in pixels: its room, what More takes, and each measured tab (a tab not drawn yet has none). */
export type PhoneBarNames = Readonly<{ room: number; trailing: number; tabMinWidth: number; widths: ReadonlyMap<string, number> }>;

/**
 * One fit rule for every phone bar (owner 11-06): Bar items that do not fit scroll, and nothing moves to
 * More on its own; only items placed in More wait there. Session's "Always swipe between sessions" alone
 * holds the excess in More (`'more'`), so the swipe keeps the horizontal axis.
 *
 * More is never replaced (owner 11-10): the open item, when it is not on the bar, rides it as the `visitor`
 * just before More, and keeps its row behind More. A bar that holds its excess in More makes room for it.
 */
export function resolveDetailPhoneBarFit<T extends PhonePlacementItem>(
    placement: ReturnType<typeof resolveDetailPhonePlacement<T>>, slotCount: number | null,
    overflowBehavior: 'more' | 'scroll' = 'scroll',
    options?: Readonly<{ activeId?: string | null; names?: PhoneBarNames | null }>,
) {
    // A bar that holds its excess in More counts pixels once its names are measured; until then, slots.
    const names = overflowBehavior === 'more' && options?.names ? options.names : null;
    const sizeOf = (item: T) => names ? names.widths.get(item.id) ?? names.tabMinWidth : 1;
    const fitAt = (availableSize: number | null) => {
        const fit = resolveHappierBarFit(placement.bottom, placement.placements.overflow,
            { availableSize, itemSize: names ? names.trailing : 1, itemSizes: placement.bottom.map(sizeOf), reserveOverflowSlot: true, overflowBehavior });
        const overflowIds = new Set(fit.overflow.map(entry => entry.id));
        return { shown: fit.shown, held: placement.bottom.slice(fit.shown.length),
            behindMore: placement.placements.ordered.filter(item => overflowIds.has(item.id)),
            mode: fit.mode };
    };
    const visitorOf = (shown: readonly T[]): T | null => {
        const id = options?.activeId;
        if (!id || placement.topPages.some(item => item.id === id)) return null;
        const item = resolveNavigationVisitor(shown, placement.placements.ordered, entry => entry.id === id);
        // With page tabs at the top, the bottom bar holds only companions: an open page stays checked in More.
        return item && placement.topPages.length > 0 && item.navigation.kind !== 'companion' ? null : item;
    };
    const availableSize = names ? names.room : slotCount;
    let fit = fitAt(availableSize);
    let visitor = visitorOf(fit.shown);
    if (visitor && availableSize !== null && fit.mode !== 'scroll') {
        fit = fitAt(Math.max(0, availableSize - sizeOf(visitor)));
        visitor = visitorOf(fit.shown);
    }
    return { ...fit, shown: visitor ? [...fit.shown, visitor] : fit.shown, visitor };
}
