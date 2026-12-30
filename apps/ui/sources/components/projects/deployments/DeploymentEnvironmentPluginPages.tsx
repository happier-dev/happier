import * as React from 'react';
import { View } from 'react-native';
import { ContentInset } from '@happier-dev/plugin-ui';
import type { PluginSurfaceTarget } from '@happier-dev/plugin-sdk/ui';
import { SEO_PLUGIN_ID } from '@happier-dev/plugins-seo/identity';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { normalizePluginUiSubPathV1, PluginUiDestinationReferenceV1Schema } from '@happier-dev/protocol/plugins/ui';

import { useScopedPluginUiProjection } from '@/components/plugins/projection/useScopedPluginUiProjection';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { PluginPageContent } from '@/components/plugins/pages/PluginPageContent';
import { usePluginPageCatalogActivationHandler, usePluginPageDestinationHandler } from '@/components/plugins/pages/pluginPageNavigation';
import { buildPluginPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { resolvePluginPageForRoute, usePluginPages } from '@/components/plugins/pages/pluginPages';
import {
    PluginSurfaceDestinationNavigationBindingProvider,
    usePluginSurfaceDestinationNavigationBindingForScope,
    useRegisterPluginSurfaceDestinationNavigationOwner,
} from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { isBundledEnvironmentDatabasePlacement } from '@/components/plugins/surfaces/pluginSurfaceExecutionOrigin';
import { PluginSurfacePlacementHost } from '@/components/plugins/surfaces';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { selectDeploymentEnvironmentPluginPagePlacements, selectDeploymentEnvironmentSearchPlacement } from './deploymentEnvironmentPluginPageNavigation';

type EnvironmentTarget = Extract<PluginSurfaceTarget, { kind: 'deploymentEnvironment' }>;

type EnvironmentPageScope = Readonly<{
    target: EnvironmentTarget | null;
    lifetime: ServerAccountScopeLifetime | null;
    targetPluginIdsKey: string;
    includeOverviewSearch?: boolean;
}>;

export function useDeploymentEnvironmentPluginPages({ target, lifetime, targetPluginIdsKey, includeOverviewSearch = false }: EnvironmentPageScope) {
    const addressed = target !== null && lifetime?.isCurrent() === true
        && areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, target.serverId);
    const linkedPluginIds = React.useMemo(() => new Set(targetPluginIdsKey ? targetPluginIdsKey.split('\n') : []), [targetPluginIdsKey]);
    const accountPluginIds = React.useMemo(() => [...new Set([
        DATABASE_PLUGIN_ID_V1, ...linkedPluginIds, ...(includeOverviewSearch ? [SEO_PLUGIN_ID] : []),
    ])], [linkedPluginIds, includeOverviewSearch]);
    const projection = useScopedPluginUiProjection({
        serverId: addressed ? lifetime.scope.serverId : null,
        machineId: addressed && linkedPluginIds.size > 0 ? target.machineId ?? target.controllerMachineId : null,
        accountLifetime: lifetime,
        accountPluginIds,
        enabled: addressed,
    });
    const locale = usePreferredLanguage();
    const localize = usePluginLocalizedTextResolver({ locale, projection: projection.pluginUiProjection });
    const placements = React.useMemo(() => {
        if (!addressed) return [];
        return selectDeploymentEnvironmentPluginPagePlacements(projection.pluginUiProjection, linkedPluginIds);
    }, [addressed, linkedPluginIds, projection.pluginUiProjection]);
    const searchPlacement = React.useMemo(() => addressed && includeOverviewSearch
        ? selectDeploymentEnvironmentSearchPlacement(projection.pluginUiProjection) : undefined,
    [addressed, includeOverviewSearch, projection.pluginUiProjection]);
    const pages = usePluginPages({ target, placements, localize });
    const handler = usePluginPageDestinationHandler({ pages });
    const owner = React.useMemo(() => ({ container: 'appPage' as const, handler, openWindow: handler }), [handler]);
    const binding = usePluginSurfaceDestinationNavigationBindingForScope({
        targetKind: 'deploymentEnvironment', placements, accountLifetime: addressed ? lifetime : null,
        projection: projection.pluginUiProjection,
    });
    useRegisterPluginSurfaceDestinationNavigationOwner(owner, binding);
    const hasWorkbenchPage = pages.some(page => isBundledEnvironmentDatabasePlacement(page.pluginId, page.placement));
    return { projection, pages, binding, hasWorkbenchPage, searchPlacement };
}

export function useSelectedDeploymentEnvironmentPluginPage() {
    const params = useLocalSearchParams<Record<string, string | string[] | undefined>>();
    const selected = PluginUiDestinationReferenceV1Schema.safeParse({
        pluginId: params.deploymentPlugin, localId: params.deploymentPluginPage,
    });
    const subPath = typeof params.deploymentPluginPath === 'string'
        ? normalizePluginUiSubPathV1(params.deploymentPluginPath) : '';
    const view = typeof params.deploymentPluginView === 'string' ? params.deploymentPluginView : null;
    return { destination: selected.success ? selected.data : null, subPath, view };
}

export function DeploymentEnvironmentSelectedPluginPage(props: Readonly<{
    target: EnvironmentTarget;
    lifetime: ServerAccountScopeLifetime;
    catalog: ReturnType<typeof useDeploymentEnvironmentPluginPages>;
    selection: ReturnType<typeof useSelectedDeploymentEnvironmentPluginPage>;
    page: NonNullable<ReturnType<typeof resolvePluginPageForRoute>>;
}>): React.ReactElement {
    const { target, lifetime, catalog: { projection, pages, binding }, selection: { subPath, view }, page } = props;
    const routePathFor = React.useCallback((path: string, selectedView: string | null) => buildPluginPageRoutePath({
        ...target, pluginId: page.pluginId, localId: page.localId, subPath: path, view: selectedView,
    }), [target, page.pluginId, page.localId]);
    return <PluginSurfaceDestinationNavigationBindingProvider binding={binding}>
        <PluginPageContent {...{ page, projection, subPath }}
            deploymentEnvironment={target} isHostCurrent={lifetime.isCurrent}
            views={pages} initialView={view} pluginId={page.pluginId} localId={page.localId}
            routePathFor={routePathFor} />
    </PluginSurfaceDestinationNavigationBindingProvider>;
}

export function DeploymentEnvironmentPluginPages({ target, lifetime, catalog }: Readonly<{
    target: EnvironmentTarget;
    lifetime: ServerAccountScopeLifetime;
    catalog: ReturnType<typeof useDeploymentEnvironmentPluginPages>;
}>): React.ReactElement {
    const { projection, pages, searchPlacement } = catalog;
    const openPage = usePluginPageCatalogActivationHandler();
    return <PluginSurfaceFocusEligibilityProvider active>
        {searchPlacement && projection.phase === 'current' && projection.interactionEnabled ? (
            <PageContentColumn>
                <PluginSurfacePlacementHost
                    placement={searchPlacement}
                    deploymentEnvironment={target}
                    serverId={target.serverId}
                    platform={projection.platform}
                    pluginUiProjection={projection.pluginUiProjection}
                    isHostCurrent={lifetime.isCurrent}
                    projectionInteractionEnabled={projection.interactionEnabled}
                    optionalContent
                />
            </PageContentColumn>
        ) : null}
        {pages.filter(page => !isBundledEnvironmentDatabasePlacement(page.pluginId, page.placement)).map(page => <ItemGroup key={page.id} title={page.label} description={page.description}
            action={<SectionActionButton testID={`environment-plugin-page-expand:${page.id}`}
                title={t('common.expand')} destination onPress={() => openPage(page)} />}>
            {/* The rows' own edge, given once: a page that insets its content for Expand adds nothing here. */}
            <View style={{ paddingVertical: PAGE_LIST_METRICS.rowPaddingVerticalPx }}><ContentInset>
              <PluginSurfacePlacementHost
                placement={page.placement}
                deploymentEnvironment={target}
                serverId={target.serverId}
                platform={projection.platform}
                pluginUiProjection={projection.pluginUiProjection}
                isHostCurrent={lifetime.isCurrent}
                projectionInteractionEnabled={projection.phase === 'current' && projection.interactionEnabled}
              />
            </ContentInset></View>
        </ItemGroup>)}
    </PluginSurfaceFocusEligibilityProvider>;
}
