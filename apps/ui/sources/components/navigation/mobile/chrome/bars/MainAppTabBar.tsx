import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { resolveHappierMinimumInteractiveTargetSize } from '@happier-dev/plugin-ui/environment';

import { resolveFloatingTabBarAccessorySlotWidth, resolveFloatingTabBarSlotCount } from '@/components/ui/navigation/FloatingTabBarSurface';
import { layout } from '@/components/ui/layout/layout';
import { resolveTabBarMetrics, type TabBarMetrics } from '@/components/ui/navigation/tabBarMetrics';
import { useSetting } from '@/sync/domains/state/storage';
import type { TabType } from '@/components/ui/navigation/tabTypes';
import { CockpitTabBar, type CockpitTabBarTabDefinition } from './CockpitTabBar';
import { resolveCockpitTabHeight } from './cockpitTabBarHeight';
import { useMainAppTabDefinitions } from './useMainAppTabDefinitions';
import { appDestinationKeyboardCommandId } from '@/keyboard/appDestinationCommands';
import { WorkspaceLocalChromeContext } from '@/components/appShell/workspace/WorkspaceRouteHostingContext';

export type { TabType };

/** The destinations the person keeps on the bar (Bar in Customize), in their order, after the tabs. */
export type MainAppTabBarDestinations = Readonly<{
    tabs: readonly CockpitTabBarTabDefinition<string>[];
    onPress: (id: string) => void;
    /** A held tab, main tabs included: the destinations owner holds the placement menu. */
    onTabLongPress?: (id: string, anchor: unknown, label: string) => void;
    /** The main tabs kept on the bar (the same placement as every Bar item); absent, all of them. */
    mainTabKeys?: readonly TabType[];
    /** An open main tab waiting in More: it rides last, just before More (the one visitor rule). */
    mainVisitorKey?: TabType | null;
}>;

type MainAppTabBarProps = Readonly<{
    activeTab: TabType;
    /** The page's own destination when the route names one: a tab, one kept on the bar, or none of them (in More). */
    selectedDestinationId?: string | null;
    onTabPress: (tab: TabType) => void;
    /**
     * A sibling capsule rendered beside the pill (see `FloatingTabBarSurface`). Deliberately not a
     * tab: the bar stays a pure navigation control, and the caller owns which surfaces offer the
     * action.
     */
    trailingAccessory?: React.ReactNode;
    destinations?: MainAppTabBarDestinations;
    /** The bar's last slot, in the tab row but not a tab: the caller owns what it opens. */
    more?: (metrics: TabBarMetrics) => React.ReactNode;
}>;

/** Holds the accessory's cell on a tab without one, so the tabs stand in the same place on every tab. */
const EMPTY_ACCESSORY = <View />;
const NO_DESTINATIONS: readonly CockpitTabBarTabDefinition<string>[] = [];

/**
 * The phone's main bar (owner 11-06): the tabs, then the destinations kept on the bar, then More, through the
 * one phone bar. A Bar item never moves to More on its own; when they do not fit, the bar scrolls with
 * Sessions fixed.
 */
export const MainAppTabBar = React.memo((props: MainAppTabBarProps) => {
    const allDefinitions = useMainAppTabDefinitions();
    const mainTabKeys = props.destinations?.mainTabKeys;
    const definitions = React.useMemo(
        () => (mainTabKeys ? mainTabKeys.flatMap((key) => allDefinitions.filter((tab) => tab.key === key)) : allDefinitions),
        [allDefinitions, mainTabKeys],
    );
    const visitorKey = props.destinations?.mainVisitorKey ?? null;
    const visitor = React.useMemo(
        () => (visitorKey ? allDefinitions.find((tab) => tab.key === visitorKey) ?? null : null),
        [allDefinitions, visitorKey],
    );
    const windowWidth = useWindowWidth();
    const localChrome = React.useContext(WorkspaceLocalChromeContext);
    const size = useSetting('tabBarSize');
    const showLabels = useSetting('tabBarShowLabels');
    const resolvedSize = localChrome?.settings.tabBarSize ?? size;
    const resolvedShowLabels = localChrome?.settings.tabBarShowLabels ?? showLabels;
    const baseMetrics = React.useMemo(
        () => resolveTabBarMetrics(resolvedSize, resolvedShowLabels),
        [resolvedShowLabels, resolvedSize],
    );
    const destinations = props.destinations?.tabs ?? NO_DESTINATIONS;
    const { theme } = useUnistyles();
    const accessorySize = resolveCockpitTabHeight({ metrics: baseMetrics, theme });
    const hasMore = props.more !== undefined;
    const slots = definitions.length + destinations.length + (visitor ? 1 : 0) + (hasMore ? 1 : 0);
    // The "+" keeps its square and only its centring mirror gives way, so the items have the rest. Icons squeeze to
    // the touch target before the bar scrolls: six icons at 390 pt get 49 of their 50 pt rather than a track that
    // clips one (DESIGN-ACCEPT-OWNED-1202 D2). With names on, the bar measures the names instead (`useNamedTabFit`).
    const fitWidth = Math.min(baseMetrics.tabMinWidth, resolveHappierMinimumInteractiveTargetSize(Platform.OS));
    const scrolls = !baseMetrics.showLabels && slots > resolveFloatingTabBarSlotCount({
        windowWidth, maxWidth: layout.maxWidth, tabMinWidth: fitWidth, accessorySize,
    });
    // Fitting icons share what the "+" and its mirror leave; scrolling tabs keep their own width.
    const metrics = React.useMemo(() => (
        baseMetrics.showLabels || scrolls ? baseMetrics : {
            ...baseMetrics,
            tabMinWidth: resolveFloatingTabBarAccessorySlotWidth({
                windowWidth, maxWidth: layout.maxWidth, accessorySize, slots, tabMinWidth: baseMetrics.tabMinWidth,
            }),
        }
    ), [accessorySize, baseMetrics, scrolls, slots, windowWidth]);
    const cockpitTabs = React.useMemo<readonly CockpitTabBarTabDefinition<string>[]>(() => {
        const toMainTab = (tab: (typeof allDefinitions)[number]): CockpitTabBarTabDefinition<string> => {
            const base: CockpitTabBarTabDefinition<string> = {
                id: tab.key, label: tab.label, icon: tab.icon, accessibilityLabel: tab.accessibilityLabel, badge: tab.badge,
            };
            return { ...base, commandId: appDestinationKeyboardCommandId(base) };
        };
        const resolvedDestinations = destinations.map((tab) =>
            tab.commandId !== undefined ? tab : { ...tab, commandId: appDestinationKeyboardCommandId(tab) },
        );
        return [
            ...definitions.map(toMainTab),
            ...resolvedDestinations,
            ...(visitor ? [toMainTab(visitor)] : []),
        ];
    }, [definitions, destinations, visitor]);
    const onHold = props.destinations?.onTabLongPress;
    const onTabLongPress = React.useMemo(
        () => (onHold ? (id: string, anchor: unknown) => onHold(id, anchor, cockpitTabs.find((tab) => tab.id === id)?.label ?? id) : undefined),
        [cockpitTabs, onHold],
    );
    const onTabPress = props.onTabPress;
    const onDestinationPress = props.destinations?.onPress;
    const onPress = React.useCallback((id: string) => {
        const tab = allDefinitions.find((definition) => definition.key === id);
        if (tab) onTabPress(tab.key);
        else onDestinationPress?.(id);
    }, [allDefinitions, onDestinationPress, onTabPress]);
    return (
        <CockpitTabBar
            activeSurface={props.selectedDestinationId ?? props.activeTab}
            barTestId="main-app-tabbar"
            tabs={cockpitTabs}
            tabTestIdPrefix="tabbar-tab-"
            layout={scrolls ? 'scroll' : 'fit'}
            metrics={metrics}
            opaqueBand={false}
            trailingAccessory={props.trailingAccessory ?? EMPTY_ACCESSORY}
            onSurfacePress={onPress}
            onTabLongPress={onTabLongPress}
            trailing={props.more?.(metrics)}
        />
    );
});
