import * as React from 'react';
import { View } from 'react-native';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import { usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
    HappierFieldBoxTrigger,
    HappierPressable,
    resolveHappierFieldBoxLabel,
    useHappierCollectionLayout,
} from '@happier-dev/plugin-ui/presentation';

import { SettingsFloatingControlsHost } from '@/components/settings/shell/SettingsModalFloatingControls';
import { CollectionNavigationRow } from '@/components/ui/lists/collection/CollectionList';
import { appShellColumnPlaneColor, appShellColumnSurface } from '@/components/navigation/shell/appRail/appShellColumnSurface';
import { AppShellMaterialPlane } from '@/components/navigation/shell/appShellMaterialPlane';
import { HAPPIER_COLLECTION_LIST_METRICS } from '@happier-dev/plugin-ui/presentation';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { HomeMark } from '@/components/homes/HomeMark';
import { ItemList } from '@/components/ui/lists/ItemList';
import {
    ITEM_SUBTITLE_TEXT_METRICS,
    ITEM_TITLE_TEXT_METRICS,
    MENU_ROW_METRICS,
} from '@/components/ui/lists/itemDensityMetrics';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useHomeAdministration } from '@/hooks/home/useHomeAdministration';
import { useHomeAdministrationRead } from '@/hooks/home/useHomeAdministrationRead';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useHomeGovernanceViewerAccess } from '@/hooks/home/useHomeGovernanceSnapshot';
import { SkeletonTitle } from '@/components/ui/lists/SkeletonRows';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { homePlansRead } from '@/sync/engine/home/governance/homeBillingReads';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { useDeviceType } from '@/utils/platform/responsive';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { homeAdministrationHomesPath } from './homeAdministrationRoutes';
import {
    HOME_CONSOLE_DESTINATION_GROUPS,
    homeOffersCloudSwitches,
    resolveActiveHomeConsoleDestination,
    resolveHomeConsoleViewer,
    type HomeConsoleFeatures,
    type HomeConsoleViewerAccess,
} from './homeConsoleDestinations';

/** Which rail stands beside the console's pages: its own, or People's while a person is open. */
export type HomeConsoleRailKind = 'console' | 'people';

type HomeConsoleShellValue = Readonly<{ serverId: string; rail: HomeConsoleRailKind }>;

const HomeConsoleShellContext = React.createContext<HomeConsoleShellValue | null>(null);

/**
 * Marks the content as the Home console's pages, so each page knows how the console's navigation
 * reaches it. Provided by the console's collection layout; a page rendered anywhere else has none.
 */
export function HomeConsoleShell(props: Readonly<{
    serverId: string;
    rail: HomeConsoleRailKind;
    children: React.ReactNode;
}>) {
    const value = React.useMemo(() => ({ serverId: props.serverId, rail: props.rail }), [props.rail, props.serverId]);
    return <HomeConsoleShellContext.Provider value={value}>{props.children}</HomeConsoleShellContext.Provider>;
}

/** The narrowest window that holds the settings navigation, the console's sidebar and a page (R16). */
export const HOME_CONSOLE_SIDEBAR_MIN_WINDOW_PX = 1280;
/** The console sidebar: the Home's name and role, and page titles at normal text scale. */
export const HOME_CONSOLE_SIDEBAR_WIDTH_PX = 232;

/**
 * How the console's pages are reached right now (plan §3.10, R16):
 * - `sidebar`: a second sidebar beside the settings navigation, from a 1280px window;
 * - `menu`: narrower, the pages fold into a header menu above the page;
 * - `index`: a phone, where Overview lists the pages and each one is pushed;
 * - `none`: outside the console.
 */
export type HomeConsoleNavigationMode = 'sidebar' | 'menu' | 'index' | 'none';

export function useHomeConsoleNavigation(): HomeConsoleNavigationMode {
    const shell = React.useContext(HomeConsoleShellContext);
    const phone = useDeviceType() === 'phone';
    const width = useWindowWidth();
    if (!shell) return 'none';
    if (phone) return 'index';
    return width >= HOME_CONSOLE_SIDEBAR_MIN_WINDOW_PX ? 'sidebar' : 'menu';
}

/** Whether People's rail stands beside the page: a person is open where list and detail both fit. */
export function useHomePeopleRailBeside(): boolean {
    const shell = React.useContext(HomeConsoleShellContext);
    const layout = useHappierCollectionLayout();
    return shell?.rail === 'people' && layout?.mode === 'split';
}

/**
 * A console page whose way back is already on screen carries no back control of its own: Overview
 * while the console's navigation (with its way back to the Homes) is shown, a person while People's
 * rail is beside them. Elsewhere the page keeps the settings back control.
 */
export function HomeConsoleBackScope(props: Readonly<{
    /** Where this page's back would lead. */
    parentPathname: string;
    /** What already shows that parent: the console's navigation, or People's rail. */
    shownBy: 'consoleNavigation' | 'peopleRail';
    children: React.ReactNode;
}>) {
    const navigation = useHomeConsoleNavigation();
    const peopleRailBeside = useHomePeopleRailBeside();
    const shown = props.shownBy === 'peopleRail' ? peopleRailBeside : navigation === 'sidebar' || navigation === 'menu';
    return (
        <SettingsFloatingControlsHost enabled={shown} collectionRootPathname={props.parentPathname}>
            {props.children}
        </SettingsFloatingControlsHost>
    );
}

type HomeConsoleIdentity = Readonly<{
    homeName: string;
    /** The Home's address, which its mark is drawn from. */
    serverUrl: string | null;
    /** The role line: words, held while nothing is known yet (`pending`), or none. */
    role: string | 'pending' | null;
    destinations: ReturnType<typeof resolveHomeConsoleViewer>['destinations'];
}>;

/** This Home's features that decide which console pages exist, from the canonical feature decision. */
export function useHomeConsoleFeatures(
    serverId: string,
    scope: ServerAccountScope | null = null,
    access: HomeConsoleViewerAccess | null = null,
): HomeConsoleFeatures {
    const communityIndex = useFeatureEnabled('communityIndex', { scopeKind: 'spawn', serverId });
    const paidPlans = useFeatureEnabled('plans.paid', { scopeKind: 'spawn', serverId });
    const cloudSwitches = React.useMemo(() => homeOffersCloudSwitches(serverId), [serverId]);
    const plansScope = access?.capabilities.manageHomeSettings ? scope : null;
    const plans = useFeatureDecision(plansScope && !paidPlans ? 'plans' : null, { scopeKind: 'spawn', serverId });
    const { snapshot } = useHomeAdministrationRead(homePlansRead, plans?.state === 'enabled' ? plansScope : null);
    const hasPlanCatalogue = paidPlans || (plans?.state === 'enabled'
        ? snapshot?.data ? snapshot.data.plans.length > 0 : snapshot?.failure ? true : null
        : plansScope && plans?.state === 'unknown' ? null : false);
    return React.useMemo(() => ({ communityIndex, paidPlans, hasPlanCatalogue, cloudSwitches }),
        [cloudSwitches, communityIndex, hasPlanCatalogue, paidPlans]);
}

/** Which Home this is and as whom, as the rail header and the header menu name it. */
function useHomeConsoleIdentity(serverId: string): HomeConsoleIdentity {
    const binding = useHomeAdministration(serverId);
    const serverUrl = React.useMemo(() => {
        const profile = getServerProfileById(serverId);
        return profile ? profile.canonicalServerUrl ?? profile.serverUrl : null;
    }, [serverId]);
    const homeName = 'homeName' in binding ? binding.homeName : '';
    const state = binding.kind === 'bound' ? binding.state : null;
    const projection = state?.kind === 'ready' ? state.projection : null;
    const setupRequired = state?.kind === 'setup_required' || projection?.setupState === 'setup_required';
    const viewerAccess = useHomeGovernanceViewerAccess(binding.kind === 'bound' ? binding.scope : null);
    const features = useHomeConsoleFeatures(serverId, binding.kind === 'bound' ? binding.scope : null, viewerAccess?.access ?? null);
    const viewer = resolveHomeConsoleViewer({
        features,
        answered: binding.kind !== 'bound' || (state !== null && state.kind !== 'unobserved' && state.kind !== 'loading'),
        setupRequired,
        access: viewerAccess?.access ?? null,
    });
    const role = viewer.role === 'noOwner'
        ? t('homeGovernance.console.noOwnerYet')
        : viewer.role === 'owner'
            ? t('homeGovernance.console.viewerOwner')
            : viewer.role === 'admin'
                ? t('homeGovernance.console.viewerAdmin')
                : viewer.role;
    return { homeName, serverUrl, role, destinations: viewer.destinations };
}

function openConsolePath(router: ReturnType<typeof useRouter>, href: string, tag: string) {
    // Beside the console's navigation a page replaces the one shown; it never stacks history.
    const result = runGuardedNavigation(() => router.replace(href as never));
    if (result !== true) fireAndForget(result, { tag });
}

function openHomes(router: ReturnType<typeof useRouter>, tag: string) {
    const result = runGuardedNavigation(() => router.dismissTo(homeAdministrationHomesPath() as never));
    if (result !== true) fireAndForget(result, { tag });
}

/**
 * The console's navigation as a second sidebar beside the settings navigation (user decision
 * 2026-09-27, superseding the R1h drill-in): the Home's mark, name and the viewer's role, then its
 * pages as the settings navigation's own flat rows (`CollectionNavigationRow`) on the same plane, groups set
 * apart by air rather than sheets. The open page, from the route, is selected.
 */
export const HomeConsoleSidebar = React.memo(function HomeConsoleSidebar(props: Readonly<{ serverId: string }>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const router = useRouter();
    const activeId = resolveActiveHomeConsoleDestination(usePathname(), props.serverId);
    const identity = useHomeConsoleIdentity(props.serverId);
    const groups = identity.destinations;
    return (
        <AppShellMaterialPlane testID="home-console-sidebar" group="sidebar" color={appShellColumnPlaneColor(theme.colors)} translucentColor={theme.colors.surface.selected} style={[styles.sidebar, appShellColumnSurface.plane]}>
            <View style={styles.header}>
                <HomeMark serverUrl={identity.serverUrl} />
                <View style={styles.identity}>
                    {/* A long Home name wraps once rather than losing the words that tell Homes apart. */}
                    <Text style={styles.homeName} numberOfLines={2}>{identity.homeName}</Text>
                    {identity.role === 'pending' ? (
                        // Nothing is known yet: the role's line is held, so the Home's name does not move when it arrives.
                        <View style={styles.rolePending}>
                            <SkeletonTitle testID="home-console-rail-role-pending" line="meta" lineHeight={ITEM_SUBTITLE_TEXT_METRICS.compact.lineHeight} />
                        </View>
                    ) : identity.role ? (
                        <Text testID="home-console-rail-role" style={styles.role} numberOfLines={1}>{identity.role}</Text>
                    ) : null}
                </View>
            </View>
            <ItemList presentation="grouped" style={[styles.scroller, { backgroundColor: appShellColumnPlaneColor(theme.colors) }]} accessibilityLabel={t('homeGovernance.console.navigation')}>
                {groups.map((group, index) => (
                    <React.Fragment key={group[0]!.id}>
                        {index > 0 ? <View style={styles.groupGap} /> : null}
                        {group.map((destination) => (
                            <CollectionNavigationRow
                                rowRole="item"
                                key={destination.id}
                                testID={`home-console-rail:${destination.id}`}
                                title={t(destination.titleKey)}
                                icon={<Icon name={destination.icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
                                selected={activeId === destination.id}
                                onPress={() => openConsolePath(router, destination.path(props.serverId), 'HomeConsoleSidebar.open')}
                            />
                        ))}
                    </React.Fragment>
                ))}
            </ItemList>
        </AppShellMaterialPlane>
    );
});

const ALL_HOMES_ITEM_ID = 'all-homes';

/**
 * The console rail folded into one control above the page (lab `hcOverview-N`/`-M`): the Home and the
 * open page in a field, and the same pages — plus a way back to all Homes — in its menu. Rendered only
 * where the rail is not beside the page.
 */
export const HomeConsoleMenu = React.memo(function HomeConsoleMenu(props: Readonly<{ serverId: string }>) {
    const navigation = useHomeConsoleNavigation();
    if (navigation !== 'menu') return null;
    return <HomeConsoleMenuControl serverId={props.serverId} />;
});

const HomeConsoleMenuControl = React.memo(function HomeConsoleMenuControl(props: Readonly<{ serverId: string }>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const router = useRouter();
    const activeId = resolveActiveHomeConsoleDestination(usePathname(), props.serverId);
    const maxWidth = useLayoutMaxWidth();
    const [open, setOpen] = React.useState(false);
    const identity = useHomeConsoleIdentity(props.serverId);
    const groups = identity.destinations;
    const active = HOME_CONSOLE_DESTINATION_GROUPS.flat().find((destination) => destination.id === activeId)
        ?? HOME_CONSOLE_DESTINATION_GROUPS[0]![0]!;
    const activeTitle = t(active.titleKey);
    const fieldColors = resolveFieldBoxColors(theme);
    const fieldLabel = resolveHappierFieldBoxLabel({ value: activeTitle, placeholder: activeTitle, colors: fieldColors });
    const glyph = (name: React.ComponentProps<typeof Icon>['name']) => (
        <Icon name={name} size={MENU_ROW_METRICS.iconGlyphSizePx} color={theme.colors.text.secondary} />
    );
    const items: DropdownMenuItem[] = [
        ...groups.flatMap((group, index) => group.map((destination) => ({
            id: destination.id,
            testID: `home-console-menu:${destination.id}`,
            title: t(destination.titleKey),
            icon: glyph(destination.icon),
            category: `group-${index}`,
        }))),
        {
            id: ALL_HOMES_ITEM_ID,
            testID: `home-console-menu:${ALL_HOMES_ITEM_ID}`,
            title: t('homeGovernance.console.allHomes'),
            icon: glyph('caret-left'),
            category: 'homes',
        },
    ];
    return (
        <View style={[styles.menuColumn, { maxWidth }]}>
            <DropdownMenu
                testID="home-console-menu"
                open={open}
                onOpenChange={setOpen}
                items={items}
                selectedId={activeId}
                onSelect={(id) => {
                    setOpen(false);
                    if (id === ALL_HOMES_ITEM_ID) {
                        openHomes(router, 'HomeConsoleMenu.homes');
                        return;
                    }
                    const destination = HOME_CONSOLE_DESTINATION_GROUPS.flat().find((candidate) => candidate.id === id);
                    if (destination) openConsolePath(router, destination.path(props.serverId), 'HomeConsoleMenu.open');
                }}
                placement="bottom"
                popoverAnchorAlign="start"
                variant="slim"
                matchTriggerWidth={false}
                showCategoryTitles={false}
                popoverPortalWebTarget="body"
                trigger={({ toggle }) => (
                    <HappierPressable
                        testID="home-console-menu.trigger"
                        onPress={toggle}
                        accessibilityRole="button"
                        accessibilityLabel={`${identity.homeName}: ${activeTitle}`}
                        expanded={open}
                        hasPopup="menu"
                        style={styles.menuTrigger}
                    >
                        {/* The field box of a toolbar select; the page name keeps its width and the Home's
                            name gives way first. */}
                        <HappierFieldBoxTrigger
                            colors={fieldColors}
                            trailing={<Icon name={open ? 'caret-up' : 'caret-down'} size={MENU_ROW_METRICS.iconGlyphSizePx} color={theme.colors.text.secondary} />}
                        >
                            <Text style={[fieldLabel.style, styles.menuHome]} numberOfLines={1}>{identity.homeName}</Text>
                            <Text style={[fieldLabel.style, styles.menuSlash]}>/</Text>
                            {glyph(active.icon)}
                            <Text style={[fieldLabel.style, styles.menuPage]} numberOfLines={1}>{activeTitle}</Text>
                        </HappierFieldBoxTrigger>
                    </HappierPressable>
                )}
            />
        </View>
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    // Beside the settings navigation on the same plane: a hairline tells the two columns apart.
    sidebar: {
        width: HOME_CONSOLE_SIDEBAR_WIDTH_PX,
        flexShrink: 0,
        minHeight: 0,
        borderLeftWidth: StyleSheet.hairlineWidth,
        borderLeftColor: theme.colors.border.default,
        paddingTop: theme.space.s12,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s10,
        paddingTop: theme.space.s4,
        paddingBottom: theme.space.s12,
        paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset - 4,
    },
    groupGap: {
        height: theme.space.s12,
    },
    identity: {
        flex: 1,
        minWidth: 0,
    },
    homeName: {
        ...Typography.default('semiBold'),
        ...ITEM_TITLE_TEXT_METRICS.compact,
        color: theme.colors.text.primary,
    },
    role: {
        ...Typography.default(),
        ...ITEM_SUBTITLE_TEXT_METRICS.compact,
        color: theme.colors.text.secondary,
    },
    rolePending: {
        height: ITEM_SUBTITLE_TEXT_METRICS.compact.lineHeight,
    },
    scroller: {
        flex: 1,
    },
    menuColumn: {
        width: '100%',
        alignSelf: 'center',
        alignItems: 'flex-start',
        // Navigation chrome above the page header, which keeps its own top padding below it.
        paddingTop: PAGE_LIST_METRICS.pageHeaderUnderChromePaddingTopPx,
        paddingHorizontal: PAGE_LIST_METRICS.sheetInsetPx,
    },
    menuTrigger: {
        justifyContent: 'center',
        maxWidth: '100%',
    },
    // The field label grows to fill the box; here each part keeps its own width instead.
    menuHome: {
        ...Typography.default('semiBold'),
        flexGrow: 0,
        flexShrink: 1,
        flexBasis: 'auto',
        minWidth: 0,
    },
    menuSlash: {
        color: theme.colors.text.tertiary,
        flexGrow: 0,
        flexShrink: 0,
        flexBasis: 'auto',
    },
    menuPage: {
        flexGrow: 0,
        flexShrink: 0,
        flexBasis: 'auto',
    },
}));
