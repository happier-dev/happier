import { usePluginAccountAvailabilityReader, usePluginAccountInstallationCensus } from '@/sync/domains/plugins/availability/projection';
import { useAppShellPluginUiProjection } from './AppShellPluginUiProjection';
import { isAppShellPluginCatalogPending } from './projectionAvailability';

/**
 * What the catalog can still say about a page address it does not list. A page asks only the Machines its own
 * plugin is installed on, so another Machine nobody has read never keeps it waiting.
 *
 * - `pending`: the Account's installed plugins, or a Machine that has this plugin, has not answered yet.
 * - `absent`: nothing knows the plugin: no Machine installation, no Account intent, no plugin the app ships.
 * - `settled`: the plugin is installed or discovery failed; the page cannot be shown.
 */
export function usePluginPageCatalogState(pluginId: string | null, enabled: boolean): 'pending' | 'absent' | 'settled' {
    const { accountScope, catalogPending, censusPending, awaitsPlugin, refused, projected } = useAppShellPluginUiProjection(value => ({
        accountScope: value.accountLifetime?.scope ?? null,
        catalogPending: isAppShellPluginCatalogPending(value),
        censusPending: value.accountCensusPending === true,
        awaitsPlugin: pluginId !== null && value.establishingExecutionTargetsByPluginId?.[pluginId] !== undefined,
        refused: value.unavailableReasonCode !== undefined,
        projected: pluginId !== null && value.pluginUiProjection?.installedPackagesById[pluginId] !== undefined,
    }), enabled);
    const census = usePluginAccountInstallationCensus(accountScope, enabled && pluginId !== null);
    const account = usePluginAccountAvailabilityReader(accountScope, pluginId ?? undefined,
        { enabled: enabled && pluginId !== null, observeOnly: true });
    if (catalogPending && (censusPending || !census?.complete || awaitsPlugin)) return 'pending';
    if (pluginId === null || refused || projected || census?.complete !== true || census.pluginIds.has(pluginId)) return 'settled';
    // A plugin the app ships needs no Machine: the Account's intent or its own UI projection knows it, on or off.
    // An intent the reader cannot answer yet (undefined) is not proof of absence either.
    const knownToAccount = !account || account.readCurrentAccountIntent(pluginId) !== null
        || account.readAccountUiProjection()?.installedPackagesById[pluginId] !== undefined;
    return knownToAccount ? 'settled' : 'absent';
}
