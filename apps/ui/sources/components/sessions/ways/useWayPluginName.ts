import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { readBundledPluginName } from '@/sync/domains/plugins/ui/installedPluginText';
import { t } from '@/text';

/** What an installed plugin calls itself; in general words while this device doesn't know it. */
export function useWayPluginName(pluginId: string | null): string {
    return useAppShellPluginUiProjection(value => pluginId === null ? ''
        : value.pluginUiProjection?.installedPackagesById[pluginId]?.displayName ?? readBundledPluginName(pluginId) ?? t('waysToHelp.place'));
}
