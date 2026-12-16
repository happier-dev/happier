import * as React from 'react';

import { useLocalSetting } from '@/sync/domains/state/storage';
import type { NavigationPresentation } from '@/sync/domains/settings/registry/local/localSettingDefinitions.layout';
import { useApplyLocalSettings } from '@/sync/store/settingsWriters';

/**
 * The person's choice, a device-local layout preference like the pane arrangement and the rail's own placements
 * (`navigationSurfacePlacementsV1`): window geometry differs per device. Read and written by the Appearance row; the
 * shell (`SidebarNavigator`) alone resolves what it means for the window.
 */
export function useNavigationPresentation() {
  const presentation = useLocalSetting('navigationPresentation');
  const applyLocalSettings = useApplyLocalSettings();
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
