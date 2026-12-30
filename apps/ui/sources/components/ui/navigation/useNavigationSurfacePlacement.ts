import * as React from 'react';

import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';
import { useSettingActionFeedback } from '@/components/settings/shell/useSettingActionFeedback';
import { useLocalSetting } from '@/sync/store/settingsReadHooks';
import {
    EMPTY_NAVIGATION_PLACEMENT_PREFERENCES,
    readNavigationPlacementPreferences,
    navigationPlacementPatch,
    resolveNavigationPlacementAddress,
    NavigationSurfacePlacementsV1Schema,
    type NavigationPlacementPreferences,
    type NavigationPlacementAddress,
    type NavigationSurfacePlacementsV1,
} from '@/sync/domains/settings/navigationPlacement';

/** Every surface subscribes to device preferences; mounting only reads the current owner. */
export function useNavigationSurfacePlacement(address: NavigationPlacementAddress, enabled = true): Readonly<{
    preferences: NavigationPlacementPreferences;
}> {
    const resolved = resolveNavigationPlacementAddress(address);
    const selectionBar = typeof resolved !== 'string' && 'selectionBar' in resolved ? resolved.selectionBar : null;
    const kind = typeof resolved === 'string' ? resolved : 'pageKind' in resolved ? resolved.pageKind : '';
    const device = typeof resolved === 'string' || 'selectionBar' in resolved ? null : resolved.device;
    const section = typeof resolved === 'string' || 'selectionBar' in resolved ? null : resolved.section;
    const selector = React.useCallback((stored: NavigationSurfacePlacementsV1) => !enabled ? undefined : readNavigationPlacementPreferences(stored,
        selectionBar !== null ? { selectionBar } : device === 'phone' ? { pageKind: kind, device, section: 'items' }
            : device === 'desktop' ? { pageKind: kind, device, section: section === 'companions' ? section : 'pages' }
                : kind as Extract<NavigationPlacementAddress, string>), [kind, device, section, selectionBar, enabled]);
    const stored = useLocalSetting('navigationSurfacePlacementsV1', selector);
    const preferences = stored ?? EMPTY_NAVIGATION_PLACEMENT_PREFERENCES;
    return { preferences };
}

export function useDetailPageTabsPosition(pageKind: string, enabled = true): 'top' | 'bottom' {
    const defaultPosition = pageKind === 'workflowEditor' ? 'top' : 'bottom';
    return useLocalSetting('navigationSurfacePlacementsV1', React.useCallback(
        (value: NavigationSurfacePlacementsV1) => enabled ? value.pageTabs?.[pageKind] ?? defaultPosition : 'bottom',
        [pageKind, enabled, defaultPosition],
    ));
}

export function useDetailPageTabsPositionActionWriter(pageKind: string) {
    const writeSetting = useSettingActionWriter();
    return React.useCallback(async (position: 'top' | 'bottom'): Promise<boolean> => {
        const outcome = await writeSetting({ anchor: 'appearance.navigationPlacements' }, { pageTabs: { [pageKind]: position } }, { confirmed: true });
        return outcome.ok;
    }, [pageKind, writeSetting]);
}

/** Only placement editors mount Action admission; read-only chrome retains its local subscription. */
export function useNavigationSurfacePlacementActionWriter(surfaceId: NavigationPlacementAddress) {
    const { setSetting } = useSettingActionFeedback();
    return React.useCallback(async (preferences: NavigationPlacementPreferences): Promise<boolean> => {
        const value = NavigationSurfacePlacementsV1Schema.parse(navigationPlacementPatch(surfaceId, preferences));
        return setSetting({ anchor: 'appearance.navigationPlacements' }, value, { confirmed: true });
    }, [surfaceId, setSetting]);
}
