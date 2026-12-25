import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { readPluginSurfaceDestinationIconToken } from '@/components/plugins/surfaces/pluginSurfaceDestinations';
import { resolvePluginUiIconName } from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';
import type { InstalledPluginBrandPresentation } from '@/components/plugins/shared/installedPluginBrandPresentation';
import type { IconName } from '@/components/ui/icons/Icon';

/**
 * What stands in for a plugin without artwork: the icon of its own page, or else of its first tab or widget. Null
 * while its artwork is drawn or still arriving, and for a plugin that names no icon: that one keeps its letter.
 */
export function usePluginPageIcon(pluginId: string | null | undefined, brand: InstalledPluginBrandPresentation | null, resolving = false): IconName | null {
    const standsIn = !!pluginId && !resolving && !(brand && (brand.bytes || brand.light || brand.resolving));
    const token = useAppShellPluginUiProjection(value => {
        const own = value.destinationSurfacePlacements?.filter(row => row.pluginId === pluginId && readPluginSurfaceDestinationIconToken(row));
        const named = own?.find(row => row.binding.container === 'appPage') ?? own?.[0];
        return named ? readPluginSurfaceDestinationIconToken(named) : null;
    }, standsIn);
    return standsIn && token ? resolvePluginUiIconName(token) : null;
}
