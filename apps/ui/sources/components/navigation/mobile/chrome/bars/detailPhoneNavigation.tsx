import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { t } from '@/text';
import { layout } from '@/components/ui/layout/layout';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { resolveFloatingTabBarSlotCount } from '@/components/ui/navigation/FloatingTabBarSurface';
import { resolveTabBarMetrics } from '@/components/ui/navigation/tabBarMetrics';
import { NavigationPlacementPinButton } from '@/components/ui/navigation/NavigationPlacementPinButton';
import { NavigationPlacementTabMenu } from '@/components/ui/navigation/NavigationPlacementTabMenu';
import { useDetailPageTabsPosition, useNavigationSurfacePlacement } from '@/components/ui/navigation/useNavigationSurfacePlacement';
import type { DetailNavigationCustomizerProps } from '@/components/ui/navigation/NavigationPlacementCustomizer';
import { type NavigationPlacementAddress, type NavigationPlacementPreferences } from '@/sync/domains/settings/navigationPlacement';
import { useResolvedUiTextScale } from '@/components/ui/text/resolvedUiTextScale';
import { useSetting } from '@/sync/domains/state/storage';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy';
import { Modal } from '@/modal';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { CockpitTabBarAction, type CockpitTabBarTabDefinition } from './CockpitTabBar';
import { usePhoneMoreSheetMaxHeightPx } from './phoneMoreSheet';
import { sfSymbolForCockpitTabIcon } from './cockpitTabSymbols';
import type { NamedTabMeasure } from './namedTabTrack';
import { resolveDetailPhoneBarFit, resolveDetailPhonePlacement, type PhoneBarNames, type PhonePlacementItem } from './detailPhoneNavigationProjection';
import { resolveDetailPhoneNavigationItem } from '@/components/appShell/rightSidebar/detailNavigationItems';
import { CockpitBarFoldedContext } from '../pageBarChromeFold';
import { useDetailPageMenuActions } from '../pageMenuActions';
import type { PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';

type PhoneMenuItem = PhonePlacementItem & Readonly<{
    title: string;
    icon: IconName;
    phonePlacement: 'bar' | 'more' | 'none';
    disabledReason?: string | null;
    disabledReasonCode?: string;
    count?: string;
    moreTrailing?: React.ReactNode;
}>;

const styles = StyleSheet.create((theme) => ({
    markSlot: { width: 18, height: 18 },
    // A row's quiet fact and its pin share one line.
    rowEnd: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    nativeAnchor: { width: 0, height: 0 },
}));

export type DetailPhonePreviewMetrics = Readonly<{ metrics: ReturnType<typeof resolveTabBarMetrics>; slotCount: number | null; names: PhoneBarNames | null }>;

export function detailNavigationTab(item: Pick<PhoneMenuItem, 'id' | 'title' | 'icon' | 'disabledReason' | 'count'>): CockpitTabBarTabDefinition<string> & Readonly<{ sfSymbol: string }> {
    // A tab's status rides on it (owner 11-06): its leading count as the badge, its full words in its name.
    const count = item.count?.trim();
    const short = count === undefined ? undefined : TAB_STATUS_COUNT.exec(count)?.[0];
    return { id: item.id, label: item.title, icon: item.icon, sfSymbol: sfSymbolForCockpitTabIcon(item.icon),
        disabled: Boolean(item.disabledReason), unavailableReason: item.disabledReason ?? undefined,
        ...(count === undefined || count === '' ? {} : {
            accessibilityLabel: `${item.title}, ${count}`,
            ...(short === undefined ? {} : { badge: { kind: 'text' as const, value: short } }),
        }) };
}

/** The count a status leads with ("2 failing" → 2, "~402", "1.8K"). */
const TAB_STATUS_COUNT = /^[~≈]?\d[\d.,]*[KkMm]?/u;

/** Detail hosts lend their resolved catalog to the same addressed phone/top projection. */
export function useDetailPhonePlacement<T extends PhonePlacementItem>(items: readonly T[], address: NavigationPlacementAddress, pageKind: string, enabled = true) {
    const { preferences } = useNavigationSurfacePlacement(address, enabled);
    const pageTabs = useDetailPageTabsPosition(pageKind, enabled);
    return React.useMemo(() => ({ ...resolveDetailPhonePlacement(items, preferences, pageTabs), preferences }), [items, preferences, pageTabs]);
}

/**
 * What the bar's names measured, kept while its names, window and size stay the same. A tab held in More keeps the width
 * it had on the bar, and the open tab's heavier face counts for the tab, so opening one does not move another into More.
 */
function usePhoneBarNames(input: Readonly<{ enabled: boolean; signature: string; tabMinWidth: number }>) {
    const { enabled, tabMinWidth } = input;
    const signature = `${useResolvedUiTextScale()}:${input.signature}`;
    const [measured, setMeasured] = React.useState<Readonly<{ signature: string; names: PhoneBarNames }> | null>(null);
    const onNamesMeasure = React.useCallback((next: NamedTabMeasure) => {
        const { room } = next;
        if (room === null) return;
        setMeasured(current => {
            const known = current?.signature === signature ? current.names : null;
            const grown = next.tabs.filter(tab => tab.width > (known?.widths.get(tab.id) ?? 0));
            if (known && grown.length === 0 && known.room === room && known.trailing === next.trailing) return current;
            const widths = new Map(known?.widths);
            for (const tab of grown) widths.set(tab.id, tab.width);
            return { signature, names: { room, trailing: next.trailing, tabMinWidth, widths } };
        });
    }, [signature, tabMinWidth]);
    return { names: enabled && measured?.signature === signature ? measured.names : null, onNamesMeasure: enabled ? onNamesMeasure : undefined };
}

/** One overflow/menu owner for floating and native detail presenters. */
export function useDetailPhoneBarPresentation<T extends PhoneMenuItem>(input: Readonly<{
    items: readonly T[];
    placement: ReturnType<typeof useDetailPhonePlacement<T>>;
    address: NavigationPlacementAddress;
    pageKind: string;
    activeId: string;
    select: (id: string) => void;
    /** Session's "Always swipe between sessions" holds the excess in More instead of scrolling the bar. */
    overflowBehavior?: 'more' | 'scroll';
    heldSubtitle?: string;
    /** Slots another control beside More takes while it shows (a Session's waiting pill), so the tabs keep their own. */
    reservedSlots?: number;
    native: boolean;
}> & (Readonly<{ customizer: DetailNavigationCustomizerProps; onCustomize?: never }>
    | Readonly<{ customizer?: never; onCustomize: (preview: DetailPhonePreviewMetrics) => void }>)) {
    const { preferences, placements, topPages, pageTabs, bottom } = input.placement;
    const stablePlacement = React.useMemo(
        () => ({ preferences, placements, topPages, pageTabs, bottom }),
        [bottom, pageTabs, placements, preferences, topPages],
    );
    const [moreOpen, setMoreOpen] = React.useState(false);
    const width = useWindowWidth();
    const tabBarSize = useSetting('tabBarSize');
    const tabBarShowLabels = useSetting('tabBarShowLabels');
    const metrics = React.useMemo(
        () => resolveTabBarMetrics(tabBarSize, tabBarShowLabels),
        [tabBarShowLabels, tabBarSize],
    );
    const slotCount = input.native ? null : resolveFloatingTabBarSlotCount({ windowWidth: width, maxWidth: layout.maxWidth, tabMinWidth: metrics.tabMinWidth });
    const tabSlotCount = slotCount === null ? null : Math.max(0, slotCount - (input.reservedSlots ?? 0));
    // More also opens Customize, so it occupies one measured slot even before any item overflows.
    // Folded into a page's own bar, More is the bar: it lists every item, and nothing can be pinned to a bar not shown.
    const folded = React.useContext(CockpitBarFoldedContext);
    const { names, onNamesMeasure } = usePhoneBarNames({
        enabled: metrics.showLabels && input.overflowBehavior === 'more' && !input.native,
        signature: `${width}:${tabBarSize}:${input.items.map(item => item.title).join('\u0000')}`, tabMinWidth: metrics.tabMinWidth,
    });
    // More is never replaced (owner 11-10): an open item from More rides the bar just before it.
    const fit = React.useMemo(
        () => resolveDetailPhoneBarFit(stablePlacement, tabSlotCount, input.overflowBehavior, { activeId: folded ? null : input.activeId, names }),
        [folded, input.activeId, input.overflowBehavior, names, stablePlacement, tabSlotCount],
    );
    const behindMore = React.useMemo(
        () => (folded ? placements.ordered.filter(item => placements.effectivePlacements[item.id] !== 'hidden') : fit.behindMore),
        [fit.behindMore, folded, placements.effectivePlacements, placements.ordered],
    );
    // Only a folded bar has no tabs, so only there does More name the open item, unless the page's tabs on top show it.
    // In the page's head it always does: beside the page's own ⋯ it would read as a second one.
    const foldedActive = folded && (folded === 'head' || !input.placement.topPages.some(item => item.id === input.activeId)) ? behindMore.find(item => item.id === input.activeId)
        ?? input.items.find(item => item.id === input.activeId && item.phonePlacement === 'none') : undefined;
    // A retained item the phone does not offer (an unavailable Terminal still open) rides the bar the same way.
    const retained = folded || fit.visitor || input.placement.topPages.length > 0 ? undefined
        : input.items.find(item => item.id === input.activeId && item.phonePlacement === 'none'
            && !fit.shown.some(entry => entry.id === item.id));
    const shown = React.useMemo(
        () => (retained ? [...fit.shown, retained] : fit.shown),
        [fit.shown, retained],
    );
    // What is on the bar comes back last in More, under Pinned, where it can be taken off.
    const onBar = React.useMemo(
        () => (folded ? EMPTY_ON_BAR as readonly T[] : fit.shown.filter(item => item !== fit.visitor
            && (item.allowedPlacements === undefined || item.allowedPlacements.includes('overflow')))),
        [fit.shown, fit.visitor, folded],
    );
    const openMore = React.useCallback(() => setMoreOpen(true), []);
    const onSelect = useEventCallback(input.select);
    const customize = useEventCallback(() => {
        setMoreOpen(false);
        if (input.onCustomize) { input.onCustomize({ metrics, slotCount, names }); return; }
        const customizer = input.customizer;
        fireAndForget(import('@/components/ui/navigation/NavigationPlacementCustomizer').then(({ DetailNavigationCustomizer }) => {
            Modal.show({ component: DetailNavigationCustomizer, props: customizer });
        }), { tag: 'DetailPhoneNavigation.customize' });
    });
    // A held tab's menu: which tab, and whether it is open, kept apart so a late selection still has its tab.
    const [tabMenu, setTabMenu] = React.useState<Readonly<{ id: string; open: boolean }> | null>(null);
    const tabAnchor = React.useRef<unknown>(null);
    const holdTab = React.useCallback((id: string, anchor: unknown) => {
        tabAnchor.current = anchor;
        setTabMenu({ id, open: true });
    }, []);
    const closeTabMenu = React.useCallback((open: boolean) => {
        if (!open) setTabMenu(current => current && { ...current, open: false });
    }, []);
    const heldItem = tabMenu ? input.items.find(item => item.id === tabMenu.id) : undefined;
    // The shown page's ⋯ actions, the list its desktop header reads (ruling 11-14 b); one that is also a navigation
    // item here (Terminal) is listed once, as that item.
    const publishedActions = useDetailPageMenuActions(input.pageKind);
    const pageActions = React.useMemo(() => {
        if (publishedActions.length === 0) return NO_PAGE_ACTIONS;
        const itemIds = new Set(input.items.map(item => item.id));
        const filtered = publishedActions.filter(action => !itemIds.has(action.id));
        return filtered.length === 0 ? NO_PAGE_ACTIONS : filtered;
    }, [publishedActions, input.items]);
    // Closed More menus are always mounted on phone detail chrome; skip per-entry mapping,
    // reason-copy lookup and JSX icon allocation until the person opens the menu.
    const heldIds = React.useMemo(
        () => (moreOpen && input.heldSubtitle !== undefined ? new Set(fit.held.map(item => item.id)) : null),
        [fit.held, input.heldSubtitle, moreOpen],
    );
    const pinnedEntries = React.useMemo<readonly DetailPhoneMoreEntry[]>(
        () => (moreOpen ? onBar.map(entry => ({
            id: entry.id, title: entry.title, icon: entry.icon, kind: entry.navigation.kind,
            pinned: true, pinnable: true, disabled: Boolean(entry.disabledReason), subtitle: entry.count,
        })) : EMPTY_MORE_ENTRIES),
        [moreOpen, onBar],
    );
    const entries = React.useMemo<readonly DetailPhoneMoreEntry[]>(
        () => (moreOpen ? behindMore.map(entry => {
            const pinned = placements.effectivePlacements[entry.id] === 'pinned';
            return {
                id: entry.id, title: entry.title, icon: entry.icon, kind: entry.navigation.kind, pinned,
                pinnable: !folded && (entry.allowedPlacements === undefined || entry.allowedPlacements.includes(pinned ? 'overflow' : 'pinned')),
                disabled: Boolean(entry.disabledReason),
                subtitle: entry.disabledReason ? entry.disabledReasonCode ? entry.disabledReason
                    : resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: entry.disabledReason }).body
                    : input.heldSubtitle !== undefined && heldIds?.has(entry.id) ? input.heldSubtitle : entry.count,
                trailing: entry.moreTrailing,
            };
        }) : EMPTY_MORE_ENTRIES),
        [behindMore, folded, heldIds, input.heldSubtitle, moreOpen, placements.effectivePlacements],
    );
    const foldedActiveTitle = foldedActive?.title;
    const foldedActiveCount = foldedActive?.count;
    const foldedActiveIcon = foldedActive?.icon;
    const activeTrigger = React.useMemo(
        () => (foldedActiveTitle !== undefined && foldedActiveIcon !== undefined ? {
            title: foldedActiveCount ? `${foldedActiveTitle}, ${foldedActiveCount}` : foldedActiveTitle,
            name: foldedActiveTitle,
            icon: foldedActiveIcon,
        } : null),
        [foldedActiveCount, foldedActiveIcon, foldedActiveTitle],
    );
    const more = <DetailPhoneMoreMenu testIDPrefix={`${input.pageKind}-cockpit`} nativeAnchorTestID={`${input.pageKind}-native-more-anchor`}
        native={input.native} surfaceId={input.address} preferences={preferences} activeId={input.activeId}
        open={moreOpen} onOpenChange={setMoreOpen} onSelect={onSelect} onCustomize={customize} pageActions={pageActions}
        activeTrigger={activeTrigger}
        pinnedEntries={pinnedEntries}
        entries={entries} />;
    // Native bars keep UIKit's own capacity; the floating bar scrolls when its Bar items do not fit.
    const barLayout = !input.native && fit.mode === 'scroll' ? 'scroll' as const : 'fit' as const;
    const menu = <>
        {more}
        {tabMenu && heldItem ? <NavigationPlacementTabMenu testID={`${input.pageKind}-cockpit-tab-menu`} address={input.address}
            item={resolveDetailPhoneNavigationItem(heldItem)} preferences={preferences} open={tabMenu.open} anchorRef={tabAnchor}
            onOpenChange={closeTabMenu} onCustomize={customize} /> : null}
    </>;
    return { ...fit, shown, behindMore, layout: barLayout, menu, openMore, metrics, slotCount, onNamesMeasure, onTabLongPress: input.native ? undefined : holdTab };
}

const PAGE_ACTION_PREFIX = 'page-action:';
const NO_PAGE_ACTIONS: readonly PageHeaderMenuAction[] = Object.freeze([]);
const EMPTY_MORE_ENTRIES: readonly DetailPhoneMoreEntry[] = Object.freeze([]);
const EMPTY_MORE_ITEMS: readonly DropdownMenuItem[] = Object.freeze([]);
const EMPTY_ON_BAR: readonly never[] = Object.freeze([]);

export type DetailPhoneMoreEntry = Readonly<{
    id: string;
    title: string;
    icon: IconName;
    kind: 'page' | 'companion' | 'both';
    pinned: boolean;
    /** The item's placement policy lets this row move between the bar and More. */
    pinnable: boolean;
    disabled?: boolean;
    subtitle?: string;
    /** A quiet fact beside the pin (a mention dot), never a second control. */
    trailing?: React.ReactNode;
}>;

/**
 * The one phone More for every detail kind (orchestrator ruling 2026-11-04): an anchored menu from the
 * bar's More listing what is behind it, pages before companions, each pinnable where its policy allows;
 * then what is on the bar, under Pinned, to open or take off (owner 11-10); then Customize.
 */
export const DetailPhoneMoreMenu = React.memo(function DetailPhoneMoreMenu(props: Readonly<{
    testIDPrefix: string;
    nativeAnchorTestID: string;
    native: boolean;
    surfaceId: NavigationPlacementAddress;
    preferences: NavigationPlacementPreferences;
    entries: readonly DetailPhoneMoreEntry[];
    /** The bar's own items that may leave it, listed last under Pinned. */
    pinnedEntries?: readonly DetailPhoneMoreEntry[];
    activeId: string;
    /** A folded bar's selected item, named by its More (the only control it shows). */
    activeTrigger: Readonly<{ title: string; name: string; icon: IconName }> | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onSelect: (id: string) => void;
    onCustomize: () => void;
    /** The shown page's ⋯ actions, after its navigation and before Customize. */
    pageActions?: readonly PageHeaderMenuAction[];
}>) {
    const { entries, open, testIDPrefix: prefix } = props;
    const pageActions = props.pageActions ?? NO_PAGE_ACTIONS;
    const sheetMaxHeight = usePhoneMoreSheetMaxHeightPx();
    const pinnedTitle = t('phoneNav.bar.pinnedSection');
    const categoryTitles = React.useMemo(() => ({ pinned: pinnedTitle }), [pinnedTitle]);
    const { items, selectedId } = React.useMemo<{ items: readonly DropdownMenuItem[]; selectedId: string | null }>(() => {
        if (!open) {
            return { items: EMPTY_MORE_ITEMS, selectedId: null };
        }
        const ordered = [...entries.filter(entry => entry.kind !== 'companion'), ...entries.filter(entry => entry.kind === 'companion')];
        const rows = [...ordered.map(entry => ({ entry, category: entry.kind === 'companion' ? 'companions' : 'pages' })),
            ...(props.pinnedEntries ?? []).map(entry => ({ entry, category: 'pinned' }))];
        const nextItems: readonly DropdownMenuItem[] = [...rows.map(({ entry, category }) => ({
            id: entry.id, title: entry.title, icon: <Icon name={entry.icon} size={18} />,
            category, checked: entry.id === props.activeId,
            disabled: entry.disabled === true, ...(entry.subtitle ? { subtitle: entry.subtitle } : {}),
            testID: `${prefix}-more-item:${entry.id}`,
            // Pins mount only while the menu is open: a closed More holds no per-row settings writers.
            rightElement: (entry.pinnable || entry.trailing) ? <View style={styles.rowEnd}>
                {entry.trailing}
                {entry.pinnable ? <NavigationPlacementPinButton surfaceId={props.surfaceId} entryId={entry.id} pinned={entry.pinned}
                    label={t(entry.pinned ? 'phoneNav.bar.removeFromBar' : 'phoneNav.bar.keepOnBar')} preferences={props.preferences}
                    testID={`${prefix}-pin:${entry.id}`} /> : null}
            </View> : undefined,
        })), ...pageActions.map((action): DropdownMenuItem => ({
            id: `${PAGE_ACTION_PREFIX}${action.id}`, title: action.title, category: 'actions',
            // Operations carry no mark; the empty mark slot keeps their titles on the tabs' title edge.
            icon: <View style={styles.markSlot} />,
            testID: action.testID ?? `${prefix}-more-action:${action.id}`,
            ...(action.disabled || action.loading ? { disabled: true } : {}),
            ...(action.destructive ? { destructive: true } : {}),
        })), { id: 'customize', title: t('navigationPlacement.customizeTabs'), icon: <Icon name="sliders-horizontal" size={18} />,
            testID: `${prefix}-more-customize` }];
        return {
            items: nextItems,
            selectedId: rows.some(({ entry }) => entry.id === props.activeId) ? props.activeId : null,
        };
    }, [entries, open, pageActions, prefix, props.activeId, props.pinnedEntries, props.preferences, props.surfaceId]);
    const handleMenuSelect = useEventCallback((id: string) => {
        props.onOpenChange(false);
        if (id === 'customize') { props.onCustomize(); return; }
        if (id.startsWith(PAGE_ACTION_PREFIX)) {
            void pageActions.find(action => `${PAGE_ACTION_PREFIX}${action.id}` === id)?.onSelect();
            return;
        }
        props.onSelect(id);
    });
    const inHead = React.useContext(CockpitBarFoldedContext) === 'head';
    const renderTrigger = React.useCallback(({ open: expanded, toggle }: Readonly<{ open: boolean; toggle: () => void }>) => (props.native
        ? <View collapsable={false} testID={props.nativeAnchorTestID} style={styles.nativeAnchor} />
        : inHead ? <IconButton testID={`${prefix}-tab-more`} variant="plain" iconName={props.activeTrigger?.icon ?? 'dots-three'}
            accessibilityLabel={props.activeTrigger?.title ?? t('common.more')} expanded={expanded} hasPopup="menu" onPress={toggle} />
        : <CockpitTabBarAction testID={`${prefix}-tab-more`} label={props.activeTrigger?.title ?? t('common.more')}
            // Folded into a page's own bar, More stands for the open tab: with labels on it names it, as a tab does.
            {...(props.activeTrigger === null ? {} : { visibleLabel: props.activeTrigger.name })}
            icon={props.activeTrigger?.icon ?? 'dots-three'} selected={props.activeTrigger !== null} expanded={expanded} onPress={toggle} />),
        [inHead, prefix, props.activeTrigger, props.native, props.nativeAnchorTestID]);
    // The page's operations read as their own group: a hairline sets them apart from the tabs (DESIGN-9 N46 menus).
    return <DropdownMenu open={open} onOpenChange={props.onOpenChange} items={items} categoryTitles={categoryTitles}
        separateCategories={pageActions.length > 0}
        selectedId={selectedId}
        onSelect={handleMenuSelect}
        matchTriggerWidth={false} placement={inHead ? 'bottom' : 'top'} maxHeightCap={sheetMaxHeight} trigger={renderTrigger} />;
});
