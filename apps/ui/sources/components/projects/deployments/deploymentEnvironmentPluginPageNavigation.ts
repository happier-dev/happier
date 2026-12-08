import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';

import { createPluginPageOpenSurfaceHandler, type CreatePluginPageDestinationHandlerInput } from '@/components/plugins/pages/pluginPageNavigation';
import { resolvePluginPages, selectPluginPagePlacements } from '@/components/plugins/pages/pluginPages';
import { isBundledEnvironmentDatabasePlacement } from '@/components/plugins/surfaces/pluginSurfaceExecutionOrigin';
import type { PluginSurfaceOpenHandler } from '@/components/plugins/surfaces/openPluginSurface';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';

export function selectDeploymentEnvironmentPluginPagePlacements(
    projection: PluginUiProjectionModel | null,
    linkedPluginIds: ReadonlySet<string>,
) {
    return selectPluginPagePlacements(projection, { container: 'appPage', targetKind: 'deploymentEnvironment' })
        .filter(placement => isBundledEnvironmentDatabasePlacement(placement.pluginId, placement) || linkedPluginIds.has(placement.pluginId));
}

/** An addressed database opens the ordinary Environment page even from an unmounted Session Action. */
export function createDeploymentDatabaseWorkbenchDestinationHandler(input: Readonly<{
    projection: PluginUiProjectionModel | null;
    accountLifetime: ServerAccountScopeLifetime | null;
    host: Omit<CreatePluginPageDestinationHandlerInput, 'pages'>;
}>): PluginSurfaceOpenHandler {
    return async request => {
        const unknown = { ok: false, code: 'unavailable', reason: 'plugin_surface_open_destination_unknown' } as const;
        if (request.destination.pluginId !== DATABASE_PLUGIN_ID_V1 || !request.subPath) return unknown;
        const navigation = await import('@happier-dev/plugins-database-workbench/navigation');
        const environment = navigation.readEnvironmentWorkbenchAddress(request.destination.localId, request.subPath);
        if (!environment) return unknown;
        const { accountLifetime } = input;
        if (!accountLifetime?.isCurrent() || !areServerProfileIdentifiersEquivalent(accountLifetime.scope.serverId, environment.serverId)) {
            return { ok: false, code: 'unavailable', reason: 'plugin_surface_open_origin_unavailable' };
        }
        const target = { kind: 'deploymentEnvironment', ...environment } as const;
        const placements = selectDeploymentEnvironmentPluginPagePlacements(input.projection, new Set());
        const pages = resolvePluginPages({ target, placements });
        return createPluginPageOpenSurfaceHandler({ ...input.host, pages, placements, target, accountLifetime })(request);
    };
}
