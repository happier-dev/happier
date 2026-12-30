import { SEO_ENVIRONMENT_SEARCH_VIEW_ID, SEO_PLUGIN_ID } from '@happier-dev/plugins-seo/identity';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';

import { createPluginPageOpenSurfaceHandler, type CreatePluginPageDestinationHandlerInput } from '@/components/plugins/pages/pluginPageNavigation';
import { resolvePluginPages, selectPluginPagePlacements } from '@/components/plugins/pages/pluginPages';
import { isBundledEnvironmentDatabasePlacement } from '@/components/plugins/surfaces/pluginSurfaceExecutionOrigin';
import type { PluginSurfaceOpenHandler } from '@/components/plugins/surfaces/openPluginSurface';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    captureServerCredentialAccountScopeLifetime,
    readCurrentServerCredentialAccountScopeLifetime,
    resolveServerCredentialAccountScope,
} from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readPluginUiAccountExecutableOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';
import type { PluginUiProjectionModel, PluginUiSurfacePlacementProjection } from '@/sync/domains/plugins/ui/projection';
import { ensureAddressedPluginAccountAvailability, readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import { isRuntimeFeatureEnabled } from '@/sync/domains/features/featureDecisionInputs';

export function selectDeploymentEnvironmentPluginPagePlacements(
    projection: PluginUiProjectionModel | null,
    linkedPluginIds: ReadonlySet<string>,
) {
    return selectPluginPagePlacements(projection, { container: 'appPage', targetKind: 'deploymentEnvironment' })
        .filter(placement => !isEnvironmentSearchPlacement(placement)
            && (isBundledEnvironmentDatabasePlacement(placement.pluginId, placement) || linkedPluginIds.has(placement.pluginId)));
}

function isEnvironmentSearchPlacement(placement: PluginUiSurfacePlacementProjection): boolean {
    const { destination } = placement.binding;
    return destination.pluginId === SEO_PLUGIN_ID && destination.localId === SEO_ENVIRONMENT_SEARCH_VIEW_ID;
}

export function selectDeploymentEnvironmentSearchPlacement(projection: PluginUiProjectionModel | null) {
    return selectPluginPagePlacements(projection, { container: 'appPage', targetKind: 'deploymentEnvironment' })
        .find(placement => isEnvironmentSearchPlacement(placement) && placement.renderer.kind === 'reactNative'
            && readPluginUiAccountExecutableOrigin(placement) !== null);
}

/** An addressed database opens the ordinary Environment page even from an unmounted Session Action. */
export function createDeploymentDatabaseWorkbenchDestinationHandler(input: Readonly<{
    host: Omit<CreatePluginPageDestinationHandlerInput, 'pages'>;
    readLifetime?: (serverId: string) => Promise<ServerAccountScopeLifetime | null>;
    readProjection?: (lifetime: ServerAccountScopeLifetime) => Promise<PluginUiProjectionModel | null>;
}>): PluginSurfaceOpenHandler {
    return async (request, sourceAccount) => {
        const unknown = { ok: false, code: 'unavailable', reason: 'plugin_surface_open_destination_unknown' } as const;
        if (request.destination.pluginId !== DATABASE_PLUGIN_ID_V1 || !request.subPath) return unknown;
        const navigation = await import('@happier-dev/plugins-database-workbench/navigation');
        const environment = navigation.readEnvironmentWorkbenchAddress(request.destination.localId, request.subPath);
        if (!environment) return unknown;
        const unavailable = { ok: false, code: 'unavailable', reason: 'plugin_surface_open_origin_unavailable' } as const;
        if (sourceAccount && !areServerProfileIdentifiersEquivalent(sourceAccount.serverId, environment.serverId)) return unavailable;
        const accountLifetime = await (input.readLifetime ?? readWorkbenchLifetime)(environment.serverId);
        if (!accountLifetime?.isCurrent() || (sourceAccount && !areServerAccountScopesEqual(sourceAccount, accountLifetime.scope))) return unavailable;
        const projection = await (input.readProjection ?? readWorkbenchProjection)(accountLifetime);
        if (!accountLifetime.isCurrent()) return unavailable;
        const target = { kind: 'deploymentEnvironment', ...environment } as const;
        const placements = selectDeploymentEnvironmentPluginPagePlacements(projection, new Set());
        const pages = resolvePluginPages({ target, placements });
        return createPluginPageOpenSurfaceHandler({ ...input.host, pages, placements, target, accountLifetime })(request);
    };
}

async function readWorkbenchLifetime(serverId: string) {
    const lifetime = readCurrentServerCredentialAccountScopeLifetime(serverId);
    if (lifetime) return lifetime;
    const resolved = await resolveServerCredentialAccountScope(serverId);
    return resolved.kind === 'bound' ? captureServerCredentialAccountScopeLifetime(resolved) : null;
}

async function readWorkbenchProjection(lifetime: ServerAccountScopeLifetime) {
    if (!await isRuntimeFeatureEnabled({ featureId: 'plugins.ui.reactNativeBundles',
        scope: { scopeKind: 'spawn', serverId: lifetime.scope.serverId } })) return null;
    try { await ensureAddressedPluginAccountAvailability(lifetime, DATABASE_PLUGIN_ID_V1); }
    catch { return null; }
    return readPluginAccountAvailability(lifetime.scope).readAccountUiProjection();
}
