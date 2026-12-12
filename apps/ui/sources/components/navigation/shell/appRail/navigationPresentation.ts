import * as React from 'react';

import { useLocalSetting } from '@/sync/domains/state/storage';
import { useApplyLocalSettings } from '@/sync/store/settingsWriters';

/**
 * Where the desktop shell presents the app's destinations (owner 2026-12-10): `rail`, the icon rail at the window's
 * leading edge; `sidebarTop`, rows at the top of the navigation column (the default); `sidebarBottom`, one row of
 * icons pinned at the column's foot. Every presentation draws the one rail model (`useAppRailModel`): the same
 * destinations, order, placements, badges, active entry and shortcuts. Phones keep their own tab bar.
 */
export type NavigationPresentation = 'rail' | 'sidebarTop' | 'sidebarBottom';
export const NAVIGATION_PRESENTATIONS: readonly NavigationPresentation[] = [
  'rail',
  'sidebarTop',
  'sidebarBottom',
];
export const DEFAULT_NAVIGATION_PRESENTATION: NavigationPresentation = 'sidebarTop';

export function isNavigationPresentation(
  value: unknown,
): value is NavigationPresentation {
  return (
    value === 'rail' || value === 'sidebarTop' || value === 'sidebarBottom'
  );
}

/**
 * The person's choice, a device-local layout preference like the pane arrangement and the rail's own placements
 * (`navigationSurfacePlacementsV1`): window geometry differs per device. Read and written by the Appearance row; the
 * shell (`SidebarNavigator`) alone resolves what it means for the window.
 */
export function useNavigationPresentation() {
  const value = useLocalSetting('navigationPresentation');
  const applyLocalSettings = useApplyLocalSettings();
  const presentation: NavigationPresentation = isNavigationPresentation(value)
    ? value
    : DEFAULT_NAVIGATION_PRESENTATION;
  const setPresentation = React.useCallback(
    (next: NavigationPresentation) => {
      applyLocalSettings({ navigationPresentation: next });
    },
    [applyLocalSettings],
  );
  return React.useMemo(
    () => ({ presentation, setPresentation }),
    [presentation, setPresentation],
  );
}
