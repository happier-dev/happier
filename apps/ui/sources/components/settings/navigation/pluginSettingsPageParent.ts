import * as React from 'react';

import { useAppShellPluginSettingsDeclarationProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import {
  readPluginSettingsPagePathname,
  resolveAdmittedPluginSettingsPage,
} from '@/components/settings/catalog/runtime/pluginSettingsPageCatalog';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';

/**
 * Whether the plugin Settings page at `pathname` stands among the hub's own pages (Settings → Channels). Its route
 * sits under `/settings/plugins/<plugin>`, but the Settings tree places it in the hub, so its Back leads to Settings,
 * never to the plugin's details. The catalog's admission owns the placement; this only reads it for the current page.
 */
export function usePluginSettingsPageStandsInHub(pathname: string): boolean {
  const route = readPluginSettingsPagePathname(pathname);
  const projection = useAppShellPluginSettingsDeclarationProjection(
    route !== null,
  );
  const locale = usePreferredLanguage();
  const pluginId = route?.pluginId;
  const pageId = route?.pageId;
  return React.useMemo(() => {
    if (!projection || !pluginId || !pageId) return false;
    return (
      resolveAdmittedPluginSettingsPage({
        projection,
        pluginId,
        pageId,
        locale,
      })?.placement === 'host'
    );
  }, [locale, pageId, pluginId, projection]);
}
