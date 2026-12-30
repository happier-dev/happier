import { useHappierThemeSurfaceOverridesEnabled } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { themeSurfaceDataSet } from '@happier-dev/plugin-ui';
import { themeSurfaceStyles } from '@/theme/css/themeSurfaceStyles';
import { sidebarWrapperPaint } from './sidebarPaint';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useHappierMaterialColorResolver, useHappierTabSelection } from '@happier-dev/plugin-ui/presentation';

import { isCompactAppDestinationInvokable, resolveAppRailBand, SESSIONS_LIBRARY_DESTINATION_ID, useActivateAppDestination, type AppRailBand } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { SessionsLibraryMenuCount } from '@/components/sessions/library/SessionsLibraryMenuCount';
import { useLaunchCurtainState } from '@/boot/launchCurtain';
import { useWorkspaceFocusedPathnameSelector } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { readCurrentRouteAddress } from '@/components/appShell/workspace/currentRouteLocation';
import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { MENU_ROW_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { ActionListSection } from '@/components/ui/lists/ActionListSection';
import { SelectableRow } from '@/components/ui/lists/SelectableRow';
import { useNavigationSurfacePlacement } from '@/components/ui/navigation/useNavigationSurfacePlacement';
import { useVerticalRailNavigation } from '@/components/ui/navigation/useVerticalRailNavigation';
import { Modal } from '@/modal';
import { resolveNavigationOverflow, resolveNavigationPlacements, type NavigationPlacementPreferences } from '@/sync/domains/settings/navigationPlacement';
import { describeUpdatesEntry, UpdatesPopoverButton } from '@/components/updates/UpdatesPopoverButton';
import { useSharedInboxSummary } from '@/hooks/inbox/useInboxSummary';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { t, type TranslationKeyNoParams } from '@/text';
import { useSharedUpdatesSummary } from '@/updates/updatesSummaryContext';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { SidebarFooterPopoverButton, type SidebarFooterDestination, type SidebarFooterPopoverContentProps, type SidebarFooterPopoverTrigger } from '../sidebarFooter/SidebarFooterPopoverButton';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { RAIL_POPOVER_WIDE_WIDTH_PX } from '../sidebarFooter/sidebarFooterLayout';
import { AppRailAccount } from './AppRailAccount';
import { AppShellThemeToggle } from './AppShellThemeToggle';
import { AppRailMachines } from './AppRailMachines';
import { AppRailBotMenuIcon, AppRailBotPin, AppRailBots, useAppRailBotHomes } from './AppRailBots';
import {
    APP_RAIL_ICON_GLYPH_SIZE_PX,
    APP_RAIL_ITEM_EDGES_PX,
    APP_RAIL_ITEM_SIZE_PX,
    APP_RAIL_ITEM_SLOT_PX,
    APP_RAIL_PADDING_TOP_PX,
    APP_RAIL_WIDTH_PX,
} from './appRailMetrics';
import { AppRailBadge, AppRailMenuCount, resolveAppRailBadgeTone, resolveAppRailInboxBadge } from './AppRailBadge';
import { AppRailIcon } from './AppRailIcon';
import { AppRailSlot } from './AppRailSlot';
import { useConnectedAccountsNeedingSignInCount } from './useConnectedAccountsNeedingSignInCount';
import { AppRailPeek } from './AppRailPeek';
import { AppRailHoverScope } from './AppShellPeek';
import {
    buildAppRailEntries,
    buildAppRailPlacementItems,
    isActiveAppRailItem,
    resolveAppRailEntryColumn,
    type AppRailBotEntry,
    type AppRailBotSlot,
    type AppRailEntry,
    type AppRailEntries,
    type AppRailPlacementItem,
} from './appRailModel';
import { useAppShellLocation } from './useAppShellLocation';
import { AppRailArrivals, useAppRailArrivals } from './AppRailArrivals';
import { resolveAppRailFooterPopoverPlacement, useAppRailPopoverSide } from './appRailPopoverSide';
import { ColumnRow } from '@/components/appShell/destinations/ColumnDestinationRows';
import { TabBadge } from '@/components/ui/navigation/tabBadge/TabBadge';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { usePluginAccountAvailabilityDemand } from '@/sync/domains/plugins/availability/projection';
import { useSessionListRailOrganizationAction } from '@/components/sessions/shell/useSessionListRailOrganizationAction';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { moveAppRailBot } from './useAppRailBotReorder';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { usePaneRegionFocusBoundary } from '@/components/appShell/panes/paneRegion';

/** The top of the rail: destinations and, right under the Bots entry, the rail-pinned Bots. */
export type AppRailTopItem =
    | AppRailPlacementItem
    | Readonly<{ kind: 'botPin'; id: string; group: 'app'; bot: AppRailBotSlot }>;

const APP_RAIL_BAND_TITLE_KEYS = {
    work: 'navigationPlacement.railBandWork',
    together: 'navigationPlacement.railBandTogether',
    library: 'navigationPlacement.railBandLibrary',
    plugins: 'navigationPlacement.railBandPlugins',
    account: 'navigationPlacement.railBandFooter',
} as const satisfies Record<AppRailBand, TranslationKeyNoParams>;

/** The band an item stands in (owner Q8): a hairline between bands on the rail, a name in its customizer. */
export function appRailItemBand(item: AppRailTopItem): AppRailBand {
    if (item.kind === 'botPin') return 'together';
    return item.kind === 'destination' ? resolveAppRailBand(item.entry) : 'account';
}

const renderUsageIcon = (open: boolean) => <AppRailIcon name="speedometer" active={open} />;
const LazySidebarUsagePopoverContent = retryableLazy(async () => ({
    default: (await import('../sidebarFooter/SidebarUsagePopoverContent')).SidebarUsagePopoverContent,
}));
const LazyInboxPopoverContent = retryableLazy(async () => ({
    default: (await import('@/components/inbox/InboxPopover')).InboxPopoverContent,
}));
const SELECT_NOT_WAITING_SESSION_PATH = (): boolean | null => false;
const SELECT_WORKSPACE_WAITING_SESSION_PATH = (focusedPathname: string | null): boolean | null => (
    focusedPathname === null ? null : focusedPathname.startsWith('/session/')
);

const renderUsage = (content: SidebarFooterPopoverContentProps) => (
    <React.Suspense fallback={null}>
        <LazySidebarUsagePopoverContent {...content} />
    </React.Suspense>
);

/**
 * The one navigation model every presentation draws (owner 2026-12-10): the rail's entries, the open entry, the
 * person's placements, arrivals and the one way to open an entry. The rail (`AppRail`) and the navigation column's
 * presentations (`AppSidebarNavigation`) each mount it once; none of them decides a list, a badge or an active
 * entry of its own.
 */
export function useAppRailModel() {
    const { catalog, location } = useAppShellLocation();
    const botHomes = useAppRailBotHomes();
    const botHomeIds = React.useMemo(() => botHomes.map(home => home.serverId), [botHomes]);
    useSessionListRailOrganizationAction(botHomeIds);
    const entries = React.useMemo(() => buildAppRailEntries(catalog, { botHomes }), [botHomes, catalog]);
    const { preferences } = useNavigationSurfacePlacement('appRail');
    const updatesVisible = describeUpdatesEntry(useSharedUpdatesSummary()) !== null;
    const activate = useActivateAppDestination();
    // A destination press shows its icon as the open one before the destination is built (`useHappierTabSelection`).
    // Overlays, popovers and the Bots roster open no destination, so they activate at once and never show selected.
    const pressed = React.useRef<AppRailEntry | null>(null);
    const navigateTo = React.useCallback((id: string) => {
        const entry = pressed.current;
        if (entry?.id === id) activate(entry);
    }, [activate]);
    const [shownId, selectDestination] = useHappierTabSelection(location.selectedRailEntryId ?? '', navigateTo);
    const activeId = shownId || null;
    const open = React.useCallback((entry: AppRailEntry) => {
        if (entry.activation !== 'navigate') {
            activate(entry);
            return;
        }
        pressed.current = entry;
        selectDestination(entry.id);
    }, [activate, selectDestination]);

    // Deployments, Monitoring and Machines join the rail the first time the person has something there (owner 11-28).
    const scope = useActiveServerAccountScope();
    const launching = useLaunchCurtainState() !== 'gone';
    const checkWaitingSessionPath = Platform.OS === 'web' && launching && scope === null;
    // Reserve the rail frame while the returning Account's device-local arrivals are still unaddressable.
    const workspaceWaiting = useWorkspaceFocusedPathnameSelector(
        checkWaitingSessionPath ? SELECT_WORKSPACE_WAITING_SESSION_PATH : SELECT_NOT_WAITING_SESSION_PATH,
    );
    const waitingForPlacement = workspaceWaiting ?? (
        checkWaitingSessionPath && (readCurrentRouteAddress()?.pathname.startsWith('/session/') ?? false)
    );
    const arrived = useAppRailArrivals(scope);
    const items = React.useMemo(() => buildAppRailPlacementItems(entries, updatesVisible, arrived), [arrived, entries, updatesVisible]);
    const arrivalTitles = React.useMemo(() => {
        const title = (id: string) => items.find(item => item.id === id)?.title ?? '';
        return { deployments: title('deployments'), monitoring: title('monitoring'), 'app-rail-machines': title('app-rail-machines') };
    }, [items]);
    const customize = React.useCallback(() => {
        // The customizer names the rail's bands (owner Q8); a move stays inside its band.
        const banded = items.map(item => ({ ...item, group: t(APP_RAIL_BAND_TITLE_KEYS[appRailItemBand(item)]) }));
        fireAndForget(import('@/components/ui/navigation/NavigationPlacementCustomizer').then(({ NavigationPlacementCustomizer }) => {
            Modal.show({ component: NavigationPlacementCustomizer,
                props: { surfaceId: 'appRail', items: banded, testID: 'app-rail-customizer' } });
        }), { tag: 'AppRail.customize' });
    }, [items]);
    return React.useMemo(() => ({
        entries, activeId, open, preferences, items, waitingForPlacement, customize, scope, arrived, arrivalTitles,
    }), [activeId, arrivalTitles, arrived, customize, entries, items, open, preferences, scope, waitingForPlacement]);
}

export type AppRailModel = ReturnType<typeof useAppRailModel>;

/**
 * The app's rail (lab `xrail-R1`): every destination as an icon, the open one filled. The app's own
 * destinations come first, then Plugins and the plugin destinations that asked for the navigation;
 * those that do not fit go into "More". At the bottom: Usage and Machines (with hover previews), Updates
 * while one exists, Settings and the person, whose Home/account popover opens from the avatar.
 */
export const AppRail = React.memo(function AppRail() {
    const focusBoundary = usePaneRegionFocusBoundary('rail', true);
    const model = useAppRailModel();
    return <>
        <AppRailSurface entries={model.entries} activeId={model.activeId} onOpen={model.open} preferences={model.preferences}
            placementItems={model.items} waitingForPlacement={model.waitingForPlacement} onCustomize={model.customize} focusBoundary={focusBoundary} />
        <AppRailArrivals scope={model.scope} arrived={model.arrived} preferences={model.preferences} titles={model.arrivalTitles} />
    </>;
});

/** The real rail composition, shared by the shell and its fixture preview. */
export const AppRailSurface = React.memo(function AppRailSurface(props: Readonly<{
    entries: AppRailEntries;
    activeId: string | null;
    onOpen: (entry: AppRailEntry) => void;
    preferences?: NavigationPlacementPreferences;
    /** The shell also uses placement items for arrival labels and customization. */
    placementItems?: readonly AppRailPlacementItem[];
    waitingForPlacement?: boolean;
    updatesVisible?: boolean;
    /** The rail arrivals the person already has something in (owner 11-28): they stand on the rail by default. */
    arrived?: ReadonlySet<string>;
    onCustomize?: () => void;
    /** Static previews replace only the effectful footer boundary, using the same rail composition. */
    renderFooter?: (item: AppRailPlacementItem, renderTrigger?: SidebarFooterPopoverTrigger) => React.ReactNode;
    focusBoundary?: ReturnType<typeof usePaneRegionFocusBoundary>;
}>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const materialColor = useHappierMaterialColorResolver();
    const surfaceOverridesEnabled = useHappierThemeSurfaceOverridesEnabled();
    const { entries, activeId, onOpen: open } = props;
    const railRef = useVerticalRailNavigation(props.focusBoundary?.ref);
    const botNeighbors = useAppRailBotNeighbors(entries.bots);

    const [availableHeight, setAvailableHeight] = React.useState<number | null>(null);
    const onRailLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = Math.max(0, event.nativeEvent.layout.height - APP_RAIL_PADDING_TOP_PX - RAIL_PADDING_BOTTOM_PX);
        setAvailableHeight(current => current === height ? current : height);
    }, []);
    const { placementItems, updatesVisible, arrived } = props;
    const items = React.useMemo(() => placementItems ?? buildAppRailPlacementItems(entries, updatesVisible === true, arrived),
        [placementItems, entries, arrived, updatesVisible]);
    const { fitted, shownTop, shownBottom, overflow, overflowBotSlots, overflowBots } = useAppRailPlacement(entries, items, props.preferences, {
        availableSize: availableHeight, itemSize: APP_RAIL_ITEM_SLOT_PX, separatorSize: RAIL_SEPARATOR_SIZE_PX,
    });
    const seenBotIds = useSeenAppRailBotIds(entries.bots);
    const defaultRenderFooter = React.useCallback((item: AppRailPlacementItem, trigger?: SidebarFooterPopoverTrigger) => (
        <AppRailFooterItem item={item} renderTrigger={trigger} activeId={activeId} onOpen={open} />
    ), [activeId, open]);
    const renderFooter = props.renderFooter ?? defaultRenderFooter;

    // The rail is a dock: its popovers and its column peeks answer one hover intent.
    return (<AppRailHoverScope>
        <View testID="app-rail" {...{ dataSet: themeSurfaceDataSet('navigation', 'root', 'default') }} style={[styles.rail, { backgroundColor: materialColor(theme.colors.background.canvas, 'transparent') }]} onLayout={onRailLayout}
            ref={railRef} onFocus={props.focusBoundary?.onFocus}
            focusable={props.focusBoundary ? true : undefined} accessibilityLabel={props.focusBoundary ? t('settingsKeyboard.paneRegions.rail') : undefined}
            {...(Platform.OS === 'web' && props.focusBoundary ? { role: 'navigation' as const, tabIndex: -1, onFocusCapture: props.focusBoundary.onFocusCapture } : null)}
            {...(Platform.OS === 'web' ? { onContextMenu: (event: { preventDefault: () => void }) => { event.preventDefault(); props.onCustomize?.(); } } : null)}
            >
            <View testID="app-rail-destinations" {...{ dataSet: themeSurfaceDataSet('navigation', 'destinations', 'default') }} style={styles.topArea}>
                {!props.waitingForPlacement && shownTop.map((item, index) => <React.Fragment key={item.id}>
                    {index > 0 && appRailItemBand(shownTop[index - 1]!) !== appRailItemBand(item)
                        ? <View testID="app-rail-band-separator" style={styles.separator} /> : null}
                    {item.kind === 'botPin'
                        ? item.bot.session === null
                            ? <AppRailSlot>{null}</AppRailSlot>
                            : <AppRailBotPin bot={item.bot}
                                previousBotSessionId={botNeighbors.get(item.id)?.previous}
                                nextBotSessionId={botNeighbors.get(item.id)?.next}
                                animateEntry={seenBotIds !== null && !seenBotIds.has(item.id)} />
                        : item.kind === 'destination' ? <AppRailItem entry={item.entry} active={activeId === item.id} onOpen={open}
                            onCustomize={props.onCustomize} /> : null}
                </React.Fragment>)}
                {!props.waitingForPlacement && (overflow.length > 0 || overflowBotSlots.length > 0 || (fitted.shown.length === 0 && items.length > 0 && props.onCustomize)) ? (
                    <AppRailMore
                        entries={overflow}
                        bots={overflowBots}
                        botNeighbors={botNeighbors}
                        active={overflow.some(item => isActiveAppRailItem(item, activeId))}
                        onOpen={open}
                        onCustomize={props.onCustomize}
                        renderFooter={renderFooter}
                    />
                ) : null}
            </View>
            <View testID="app-rail-bottom" {...{ dataSet: themeSurfaceDataSet('sidebar', 'footer', 'default') }}
                style={[styles.group, themeSurfaceStyles.surface(surfaceOverridesEnabled ? { surface: 'sidebar', part: 'footer' } : undefined)]}>
                {/* Theme stood in the title strip; the rail keeps it above its own foot (the column's foot has its own). */}
                {!props.waitingForPlacement ? <AppRailSlot>
                    <AppShellThemeToggle buttonSize={APP_RAIL_ITEM_SIZE_PX} glyphSize={APP_RAIL_ICON_GLYPH_SIZE_PX} interactiveTargetGapPx={0} placement="top" />
                </AppRailSlot> : null}
                {!props.waitingForPlacement && shownBottom.map(item => item.kind === 'destination'
                    ? <AppRailItem key={item.id} entry={item.entry} active={activeId === item.id} onOpen={open} onCustomize={props.onCustomize} />
                    : <React.Fragment key={item.id}>{renderFooter(item)}</React.Fragment>)}
            </View>
        </View>
    </AppRailHoverScope>);
});

/** Each rail-pinned Bot's neighbours within its Home, for its Move up / Move down. */
export function useAppRailBotNeighbors(bots: readonly AppRailBotSlot[]): ReadonlyMap<string, { previous?: string; next?: string }> {
    return React.useMemo(() => {
        const byHome = new Map<string, AppRailBotSlot[]>();
        for (const bot of bots) {
            const siblings = byHome.get(bot.serverId);
            if (siblings) siblings.push(bot);
            else byHome.set(bot.serverId, [bot]);
        }
        const neighbors = new Map<string, { previous?: string; next?: string }>();
        for (const siblings of byHome.values()) siblings.forEach((bot, index) => neighbors.set(bot.id, {
            previous: siblings[index - 1]?.sessionId, next: siblings[index + 1]?.sessionId,
        }));
        return neighbors;
    }, [bots]);
}

/** Pins already there when the navigation mounts stand still; only a newly accepted pin lands. */
export function useSeenAppRailBotIds(bots: readonly AppRailBotSlot[]): ReadonlySet<string> | null {
    const seenBotIdsRef = React.useRef<ReadonlySet<string> | null>(null);
    const seenBotIds = seenBotIdsRef.current;
    React.useEffect(() => {
        seenBotIdsRef.current = new Set([...(seenBotIdsRef.current ?? []), ...bots.map(bot => bot.id)]);
    }, [bots]);
    return seenBotIds;
}

/**
 * The one placement of the rail's items, for every presentation: the person's pinned, More and hidden choices
 * (`resolveNavigationPlacements`), the rail-pinned Bots under the Bots entry, and what fits the measured length
 * (the anchored footer first). An unmeasured length (`null`) shows every pinned item.
 */
export function useAppRailPlacement(entries: AppRailEntries, items: readonly AppRailPlacementItem[],
    preferences: NavigationPlacementPreferences | undefined,
    fit: Readonly<{ availableSize: number | null; itemSize: number; separatorSize: number }>) {
    const { availableSize, itemSize, separatorSize } = fit;
    return React.useMemo(() => {
        const placements = resolveNavigationPlacements(items, preferences);
        // Bots pinned to the rail stand right under the one Bots entry, in the person's order (60s3). A pin
        // is its own explicit placement: when the Bots entry is in overflow or hidden, the pins close the top.
        const botPins = entries.bots.map((bot): AppRailTopItem => ({ kind: 'botPin', id: bot.id, group: 'app', bot }));
        const isBotsEntry = (item: AppRailPlacementItem) => item.kind === 'destination' && item.entry.activation === 'botsRoster';
        const topItems = placements.pinned.filter(item => item.group !== 'account');
        const top: AppRailTopItem[] = [
            ...topItems.flatMap((item): AppRailTopItem[] => isBotsEntry(item) ? [item, ...botPins] : [item]),
            ...(topItems.some(isBotsEntry) ? [] : botPins),
        ];
        const bottom = placements.pinned.filter(item => item.group === 'account');
        // The anchored footer has priority when space is short. Measuring it in the first top band avoids
        // counting a divider between the footer and the top: only top bands divide.
        const firstBand = top[0] ? appRailItemBand(top[0]) : 'work';
        const nextFitted = resolveNavigationOverflow([
            ...bottom.map(item => ({ id: item.id, group: firstBand })),
            ...top.map(item => ({ id: item.id, group: appRailItemBand(item) })),
        ], placements.overflow.map(item => ({ id: item.id, group: appRailItemBand(item) })), {
            // Appearance keeps its slot even when the toggle inside it is hidden.
            availableSize: availableSize === null ? null : availableSize - itemSize,
            itemSize, separatorSize,
        });
        const shownIds = new Set(nextFitted.shown.map(item => item.id));
        const overflowIds = new Set(nextFitted.overflow.map(item => item.id));
        const nextOverflowBotSlots = entries.bots.filter(bot => overflowIds.has(bot.id));
        return {
            fitted: nextFitted,
            shownTop: top.filter(item => shownIds.has(item.id)),
            shownBottom: bottom.filter(item => shownIds.has(item.id)),
            overflow: placements.ordered.filter(item => overflowIds.has(item.id)),
            // A measured overflow keeps every rail-pinned Bot reachable in More.
            overflowBotSlots: nextOverflowBotSlots,
            overflowBots: nextOverflowBotSlots.filter((bot): bot is AppRailBotEntry => bot.session !== null),
        };
    }, [availableSize, entries.bots, itemSize, items, preferences, separatorSize]);
}

export const AppRailItem = React.memo(function AppRailItem(props: Readonly<{
    entry: AppRailEntry;
    active: boolean;
    onOpen: (entry: AppRailEntry) => void;
    onCustomize?: () => void;
}>) {
    const { entry } = props;
    const side = useAppRailPopoverSide();
    const invokable = isCompactAppDestinationInvokable(entry);
    const available = entry.availability === 'available';
    const column = resolveAppRailEntryColumn(entry);
    // A plugin destination's static badge ("Beta") has no room for text on the rail: it marks the icon.
    const pluginBadge = entry.kind === 'plugin' ? entry.badge ?? null : null;
    if (entry.activation === 'botsRoster' && available) {
        return <AppRailBots entry={entry} />;
    }
    if (entry.kind === 'builtin' && entry.signal === 'inboxCount' && available) {
        return <AppRailInbox entry={entry} active={props.active} onOpenPage={props.onOpen} onCustomize={props.onCustomize} />;
    }
    const button = (peeks: boolean) => (
        <IconButton
            testID={`app-rail:${entry.id}`}
            variant="plain"
            size={APP_RAIL_ITEM_SIZE_PX}
            interactiveTargetEdgesPx={APP_RAIL_ITEM_EDGES_PX}
            accessibilityLabel={entry.title}
            // Where resting on the icon peeks its column, the column says what it is.
            // Quieted while it peeks, never removed: removing it changes the button's tree, so the button remounted
            // (and dropped focus) each time the open destination moved.
            tooltip={entry.title}
            shortcutCommandId={entry.shortcut}
            tooltipHidden={peeks}
            tooltipPlacement={side}
            selected={props.active}
            disabled={!invokable}
            disabledReason={describeUnavailableBuiltin(entry)}
            icon={<AppRailIcon name={entry.icon} active={props.active} />}
            onPress={() => props.onOpen(entry)}
            onLongPress={props.onCustomize}
        />
    );
    const badge = entry.kind === 'builtin' && entry.signal === 'inboxCount'
        ? <AppRailInboxBadge testID={`app-rail:${entry.id}-badge`} />
        : pluginBadge ? (
            <AppRailBadge
                testID={`app-rail:${entry.id}-badge`}
                signal={{ kind: 'dot', tone: resolveAppRailBadgeTone({ source: 'plugin', tone: pluginBadge.tone }) }}
            />
        ) : null;
    return (
        <AppRailSlot badge={badge}
            href={invokable && entry.activation === 'navigate' ? entry.routePath : null}>
            {column
                ? <AppRailPeek testID={`app-rail-peek:${entry.id}`} destinationId={entry.id}>{button}</AppRailPeek>
                : button(false)}
        </AppRailSlot>
    );
});

export function describeUnavailableBuiltin(entry: AppRailEntry): string | undefined {
    return entry.kind === 'builtin' && entry.availability !== 'available'
        ? t('settingsActions.reasons.notAvailableInThisApp') : undefined;
}

/** The width the Inbox popover's rows need for a title, its line and an inline answer (lab `inbox-I2`). */
const INBOX_POPOVER_WIDTH_PX = 400;

const AppRailInbox = React.memo(function AppRailInbox(props: Readonly<{
    entry: AppRailEntry;
    active: boolean;
    onOpenPage: (entry: AppRailEntry) => void;
    onCustomize?: () => void;
}>) {
    const { entry, active, onOpenPage } = props;
    const openPage = React.useCallback(() => onOpenPage(entry), [entry, onOpenPage]);
    const activate = useActivateAppDestination();
    const openInbox = React.useCallback((routePath?: `/inbox?view=${string}`) => {
        if (routePath) activate({ ...entry, routePath });
        else openPage();
    }, [activate, entry, openPage]);
    const renderContent = React.useCallback((content: SidebarFooterPopoverContentProps) => (
        <React.Suspense fallback={null}>
            <LazyInboxPopoverContent close={content.close} onOpenInbox={openInbox} scrollProps={content.scrollProps} />
        </React.Suspense>
    ), [openInbox]);
    const renderIcon = React.useCallback((open: boolean) => <AppRailIcon name={entry.icon} active={open || active} />, [active, entry.icon]);
    const side = useAppRailPopoverSide();
    return (
        <AppRailSlot href={entry.routePath} badge={<AppRailInboxBadge testID={`app-rail:${entry.id}-badge`} />}>
            <SidebarFooterPopoverButton
                testID={`app-rail:${entry.id}`}
                iconName={entry.icon}
                label={entry.title}
                destination={{ href: entry.routePath, onOpen: openPage }}
                shortcutCommandId={entry.shortcut}
                selected={active}
                hoverPreview={!active}
                onLongPress={active ? props.onCustomize : undefined}
                placement={resolveAppRailFooterPopoverPlacement(side)}
                anchorAlignVertical="start"
                buttonSizePx={APP_RAIL_ITEM_SIZE_PX}
                interactiveTargetEdgesPx={APP_RAIL_ITEM_EDGES_PX}
                iconSizePx={APP_RAIL_ICON_GLYPH_SIZE_PX}
                popoverWidthPx={INBOX_POPOVER_WIDTH_PX}
                contentOwnsScroll
                renderContent={renderContent}
                renderIcon={renderIcon}
            />
        </AppRailSlot>
    );
});

/** The Inbox count: read only by this leaf, so a new item re-renders the badge and nothing else. */
const AppRailInboxBadge = React.memo(function AppRailInboxBadge(props: Readonly<{ testID: string }>) {
    const summary = useSharedInboxSummary();
    const signal = resolveAppRailInboxBadge(summary);
    return signal ? <AppRailBadge testID={props.testID} signal={signal} /> : null;
});

/** The Inbox's signal in a row's trailing slot (a navigation row, a More row): the same dot, inline. */
export const AppRailInboxRowSignal = React.memo(function AppRailInboxRowSignal(props: Readonly<{ testID: string }>) {
    const signal = resolveAppRailInboxBadge(useSharedInboxSummary());
    if (!signal) return null;
    return signal.kind === 'count'
        ? <AppRailMenuCount tone={signal.tone} value={signal.value} />
        : <TabBadge testID={props.testID} variant="dot" inline tone={signal.tone === 'attention' ? 'attention' : undefined} />;
});

export const AppRailMore = React.memo(function AppRailMore(props: Readonly<{
    entries: readonly AppRailPlacementItem[];
    bots?: readonly AppRailBotEntry[];
    botNeighbors: ReadonlyMap<string, { previous?: string; next?: string }>;
    active: boolean;
    onOpen: (entry: AppRailEntry) => void;
    onCustomize?: () => void;
    renderFooter: (item: AppRailPlacementItem, renderTrigger?: SidebarFooterPopoverTrigger) => React.ReactNode;
    /** `row`: the navigation column's More row (`sidebarTop`); the rail's icon otherwise. */
    trigger?: 'icon' | 'row';
}>) {
    const { theme } = useUnistyles();
    const side = useAppRailPopoverSide();
    const [open, setOpen] = React.useState(false);
    const accountScope = useActiveServerAccountScope(undefined, open);
    usePluginAccountAvailabilityDemand(accountScope, open);
    const dismiss = React.useCallback(() => setOpen(false), []);
    // Keyboard selection and a row press invoke the same current mounted More presentation.
    // Footer triggers and Bot commands stay here only; this map never resolves an Action or an order.
    const footerActions = React.useRef(new Map<string, () => void>());
    const registerFooterAction = React.useCallback((id: string, action: (() => void) | null) => {
        if (action) footerActions.current.set(id, action);
        else footerActions.current.delete(id);
    }, []);
    const wrapItem = React.useCallback((item: Readonly<{ id: string }>, children: React.ReactNode) => {
        const entry = props.entries.find(candidate => candidate.id === item.id);
        if (entry?.kind === 'footer') return props.renderFooter(entry, state => <AppRailFooterMenuRow
            item={entry} trigger={state} dismiss={dismiss} registerAction={registerFooterAction} />);
        return <WorkspaceDestinationRow href={entry?.kind === 'destination' && isCompactAppDestinationInvokable(entry.entry) && entry.entry.activation === 'navigate'
            ? entry.entry.routePath : null}>{children}</WorkspaceDestinationRow>;
    }, [dismiss, props.entries, props.renderFooter, registerFooterAction]);
    const navigateToSession = useNavigateToSession();
    const botHomeIds = React.useMemo(() => [...new Set((props.bots ?? []).map(bot => bot.serverId))], [props.bots]);
    const botScopes = useServerCredentialAccountScopeBindings(botHomeIds);
    const botItems = (props.bots ?? []).map((bot): DropdownMenuItem => ({
        id: bot.id,
        testID: `app-rail-more:${bot.id}`,
        title: getSessionName(bot.session, bot.serverId),
        icon: <AppRailBotMenuIcon bot={bot} size={MENU_ROW_METRICS.iconGlyphSizePx + 2} />,
        submenu: { items: [
            { id: bot.id, title: t('common.open') },
            ...(props.botNeighbors.get(bot.id)?.previous ? [{ id: `move-up:${bot.id}`, title: t('common.moveUp'), disabled: !botScopes.get(bot.serverId)?.isCurrent() }] : []),
            ...(props.botNeighbors.get(bot.id)?.next ? [{ id: `move-down:${bot.id}`, title: t('common.moveDown'), disabled: !botScopes.get(bot.serverId)?.isCurrent() }] : []),
        ] },
    }));
    const items = [...botItems, ...props.entries.map((entry): DropdownMenuItem => ({
        id: entry.id,
        testID: `app-rail-more:${entry.id}`,
        title: entry.title,
        subtitle: entry.kind === 'destination' ? describeUnavailableBuiltin(entry.entry) : undefined,
        ...(open && entry.id === SESSIONS_LIBRARY_DESTINATION_ID ? { rightElement: <SessionsLibraryMenuCount /> } : {}),
        icon: <Icon name={entry.icon} size={MENU_ROW_METRICS.iconGlyphSizePx} color={theme.colors.text.secondary} />,
        disabled: entry.kind === 'destination' && !isCompactAppDestinationInvokable(entry.entry),
    }))];
    const content = (
        <>
            {botHomeIds.map(serverId => <AppRailBotOverflowActions key={serverId} serverId={serverId}
                bots={props.bots ?? []} neighbors={props.botNeighbors} registerAction={registerFooterAction} />)}
            <DropdownMenu
                testID="app-rail-more"
                open={open}
                onOpenChange={setOpen}
                items={items}
                emptyLabel={null}
                wrapItem={wrapItem}
                closeOnSelect={false}
                footer={<>
                    {props.onCustomize ? <ActionListSection separatorAbove actions={[{ id: 'customize', testID: 'app-rail-more.customize',
                        label: t('navigationPlacement.customize'), onPress: () => { setOpen(false); props.onCustomize?.(); } }]} /> : null}
                </>}
                onSelect={(id) => {
                    const direction = id.startsWith('move-up:') ? 'up' : id.startsWith('move-down:') ? 'down' : null;
                    if (direction) {
                        footerActions.current.get(id)?.();
                        return;
                    }
                    const bot = props.bots?.find(candidate => candidate.id === id);
                    if (bot) {
                        setOpen(false);
                        void navigateToSession(bot.sessionId, { serverId: bot.serverId });
                        return;
                    }
                    const entry = props.entries.find((candidate) => candidate.id === id);
                    if (entry?.kind === 'destination') { setOpen(false); props.onOpen(entry.entry); }
                    else footerActions.current.get(id)?.();
                }}
                placement={side}
                // The rail's dock menu, like its other popovers, centres on its trigger and may use the window's whole
                // height; the start alignment is for a submenu beside its row, which scrolls instead (SHELL-ACCEPT-1116).
                popoverAnchorAlignVertical={side === 'right' ? 'center' : undefined}
                variant="slim"
                matchTriggerWidth={false}
                popoverPortalWebTarget="body"
                trigger={({ toggle }) => props.trigger === 'row' ? (
                    <ColumnRow testID="app-rail-more.trigger" href={null} title={t('common.more')} icon="dots-three"
                        selected={props.active || open} onPress={toggle} onLongPress={props.onCustomize} />
                ) : (
                    <IconButton
                        testID="app-rail-more.trigger"
                        variant="plain"
                        size={APP_RAIL_ITEM_SIZE_PX}
                        interactiveTargetEdgesPx={APP_RAIL_ITEM_EDGES_PX}
                        accessibilityLabel={t('common.moreActions')}
                        tooltip={t('common.moreActions')}
                        tooltipPlacement={side === 'bottom' ? 'right' : side}
                        tooltipHidden={open}
                        selected={props.active || open}
                        icon={<AppRailIcon name="dots-three" />}
                        onPress={toggle}
                        onLongPress={props.onCustomize}
                    />
                )}
            />
        </>
    );
    // The column's More row stands in the rows' flow; the rail's More stands in a rail slot.
    return props.trigger === 'row' ? content : <AppRailSlot>{content}</AppRailSlot>;
});

/** Keep each overflow Home's original result continuation mounted even while More is closed. */
function AppRailBotOverflowActions(props: Readonly<{
    serverId: string;
    bots: readonly AppRailBotEntry[];
    neighbors: ReadonlyMap<string, { previous?: string; next?: string }>;
    registerAction: (id: string, action: (() => void) | null) => void;
}>) {
    const { binding, execute } = useMountedActionExecution(props.serverId);
    React.useEffect(() => {
        const ids: string[] = [];
        for (const bot of props.bots) {
            if (bot.serverId !== props.serverId) continue;
            for (const direction of ['up', 'down'] as const) {
                const target = props.neighbors.get(bot.id)?.[direction === 'up' ? 'previous' : 'next'];
                if (!target) continue;
                const id = `move-${direction}:${bot.id}`;
                ids.push(id);
                props.registerAction(id, () => fireAndForget(
                    moveAppRailBot(binding, bot, target, direction === 'up' ? 'top' : 'bottom', execute),
                    { tag: 'AppRail.More.Bot.move' },
                ));
            }
        }
        return () => { for (const id of ids) props.registerAction(id, null); };
    }, [binding, execute, props.bots, props.neighbors, props.registerAction, props.serverId]);
    return null;
}

function AppRailFooterMenuRow(props: Readonly<{
    item: AppRailPlacementItem;
    trigger: Parameters<SidebarFooterPopoverTrigger>[0];
    dismiss: () => void;
    registerAction: (id: string, action: (() => void) | null) => void;
}>) {
    const { theme } = useUnistyles();
    const { id } = props.item;
    const { dismiss, registerAction } = props;
    const { destinationHref, onPress } = props.trigger;
    const activate = React.useCallback((event?: unknown) => {
        if (destinationHref) dismiss();
        onPress(event);
    }, [destinationHref, dismiss, onPress]);
    React.useEffect(() => {
        registerAction(id, activate);
        return () => registerAction(id, null);
    }, [activate, id, registerAction]);
    return <WorkspaceDestinationRow href={destinationHref ?? null} style={{ alignSelf: 'stretch' }}>
        <SelectableRow testID={`app-rail-more:${id}`} title={props.item.title} variant="slim" presentation="menu"
            accessibilityLabel={props.item.title} onPress={activate} selected={props.trigger.open} right={props.trigger.right}
            left={<Icon name={props.item.icon} size={MENU_ROW_METRICS.iconGlyphSizePx} color={theme.colors.text.secondary} />} />
    </WorkspaceDestinationRow>;
}

export const AppRailFooterItem = React.memo(function AppRailFooterItem(props: Readonly<{
    item: AppRailPlacementItem;
    onOpen: (entry: AppRailEntry) => void;
    renderTrigger?: SidebarFooterPopoverTrigger;
    /** The open rail entry: a footer control whose destination is open shows selected (Machines' rail door). */
    activeId?: string | null;
    /** The column's foot names the person beside the avatar; the rail shows the avatar alone. */
    showAccountName?: boolean;
}>) {
    const entry = props.item.kind === 'footer' ? props.item.destination : undefined;
    const { onOpen } = props;
    const openPage = React.useCallback(() => { if (entry) onOpen(entry); }, [entry, onOpen]);
    const destination = entry ? { href: entry.routePath, onOpen: openPage } : undefined;
    if (props.item.id === 'app-rail-usage' && destination) return <AppRailUsage renderTrigger={props.renderTrigger} destination={destination} />;
    if (props.item.id === 'app-rail-machines' && destination) return <AppRailMachines renderTrigger={props.renderTrigger} destination={destination}
        shortcutCommandId={entry?.shortcut}
        selected={isActiveAppRailItem(props.item, props.activeId)} />;
    if (props.item.id === 'app-rail-updates') return <AppRailUpdates renderTrigger={props.renderTrigger} />;
    if (props.item.id === 'app-rail-account') {
        const account = <AppRailAccount showName={props.showAccountName} renderTrigger={props.renderTrigger
            ? state => props.renderTrigger?.({ onPress: state.activate, open: state.open }) : undefined} />;
        return props.renderTrigger || props.showAccountName ? account : <AppRailSlot>{account}</AppRailSlot>;
    }
    return null;
});

const AppRailUsage = React.memo(function AppRailUsage(props: Readonly<{ destination: SidebarFooterDestination; renderTrigger?: SidebarFooterPopoverTrigger }>) {
    const side = useAppRailPopoverSide();
    // The Usage icon opens the page. Where this Home reports limits, it also previews them on hover.
    const quotaMetersAvailable = useFeatureEnabled('connectedServices.quotas');
    // A red count only for accounts that need a new sign-in; low limits never badge (lab G2).
    const signInCount = useConnectedAccountsNeedingSignInCount();
    const menuTrigger: SidebarFooterPopoverTrigger | undefined = props.renderTrigger ? state => props.renderTrigger?.({ ...state,
        right: signInCount > 0 ? <AppRailMenuCount tone={resolveAppRailBadgeTone({ source: 'signIn' })} value={signInCount} /> : undefined,
    }) : undefined;
    const control = (
        <SidebarFooterPopoverButton
            testID="app-rail-usage"
            iconName="speedometer"
            renderIcon={renderUsageIcon}
            label={t('settings.usage')}
            destination={props.destination}
            placement={resolveAppRailFooterPopoverPlacement(side)}
            buttonSizePx={APP_RAIL_ITEM_SIZE_PX}
            interactiveTargetEdgesPx={APP_RAIL_ITEM_EDGES_PX}
            iconSizePx={APP_RAIL_ICON_GLYPH_SIZE_PX}
            popoverWidthPx={RAIL_POPOVER_WIDE_WIDTH_PX}
            hoverPreview={quotaMetersAvailable}
            renderContent={renderUsage}
            renderTrigger={menuTrigger}
        />
    );
    if (props.renderTrigger) return control;
    return (
        <AppRailSlot href={props.destination.href} badge={signInCount > 0 ? (
            <AppRailBadge
                testID="app-rail-usage-badge"
                signal={{ kind: 'count', value: signInCount, tone: resolveAppRailBadgeTone({ source: 'signIn' }) }}
            />
        ) : null}>
            {control}
        </AppRailSlot>
    );
});


const AppRailUpdates = React.memo(function AppRailUpdates(props: Readonly<{ renderTrigger?: SidebarFooterPopoverTrigger }>) {
    const updatesSummary = useSharedUpdatesSummary();
    const updatesCopy = describeUpdatesEntry(updatesSummary);
    const menuTrigger: SidebarFooterPopoverTrigger | undefined = props.renderTrigger ? state => props.renderTrigger?.({ ...state,
        right: updatesCopy?.count
            ? <AppRailMenuCount tone={resolveAppRailBadgeTone({ source: 'updates', failed: updatesCopy.warning })} value={updatesCopy.count} />
            : undefined,
    }) : undefined;
    const button = (
        <UpdatesPopoverButton
            summary={updatesSummary}
            variant="footer"
            buttonSize={APP_RAIL_ITEM_SIZE_PX}
            markSize={APP_RAIL_ICON_GLYPH_SIZE_PX}
            hostDrawsCount
            testID="app-rail-updates"
            renderTrigger={menuTrigger}
        />
    );
    if (props.renderTrigger) return button;
    return (
        <AppRailSlot badge={updatesCopy?.count ? (
            <AppRailBadge
                testID="app-rail-updates-badge"
                signal={{
                    kind: 'count',
                    value: updatesCopy.count,
                    tone: resolveAppRailBadgeTone({ source: 'updates', failed: updatesCopy.warning }),
                }}
            />
        ) : null}>
            {button}
        </AppRailSlot>
    );
});

const RAIL_PADDING_BOTTOM_PX = 12;
const RAIL_SEPARATOR_MARGIN_PX = 8;
const RAIL_SEPARATOR_SIZE_PX = RAIL_SEPARATOR_MARGIN_PX * 2 + StyleSheet.hairlineWidth;

const stylesheet = StyleSheet.create((theme) => ({
    rail: {
        flex: 1,
        width: APP_RAIL_WIDTH_PX,
        flexShrink: 0,
        minHeight: 0,
        alignItems: 'center',
        paddingTop: APP_RAIL_PADDING_TOP_PX,
        paddingBottom: RAIL_PADDING_BOTTOM_PX,
        backgroundColor: theme.colors.background.canvas,
    },
    group: {
        backgroundColor: sidebarWrapperPaint().color,
        alignItems: 'center',
        flexShrink: 0,
    },
    topArea: {
        flex: 1,
        minHeight: 0,
        alignItems: 'center',
        flexShrink: 0,
    },
    separator: {
        width: 24,
        height: StyleSheet.hairlineWidth,
        marginVertical: RAIL_SEPARATOR_MARGIN_PX,
        backgroundColor: theme.colors.border.default,
    },
}));
