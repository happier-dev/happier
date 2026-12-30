import * as React from 'react';
import { useLayoutPresentationActive, usePresentedValue } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useLocalSearchParams, useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';

import { ExternalSessionsBrowseSurface } from '@/components/sessions/external/browse/ExternalSessionsBrowseModal';
import { ExternalSessionsBrowseRouteGate } from '@/components/sessions/external/browse/ExternalSessionsBrowseRouteGate';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import {
    canBrowseExternalSessions,
    resolveExternalSessionBrowseLockedSource,
} from '@/components/sessions/external/browse/resolveExternalSessionBrowseLockedSourceOption';
import { EXTERNAL_SESSION_BROWSE_PROJECTION_SECTIONS, useExternalSessionBrowseSettings } from '@/components/sessions/external/browse/useExternalSessionBrowseSettings';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { useMachine, useProfile } from '@/sync/store/hooks';
import { readDisplayedMachineName } from '@/utils/sessions/machineDisplayNames';
import { resolveBrowseProjectionFailureCopy } from '@/components/sessions/external/browse/browseProjectionFailureCopy';
import { resolveExternalSessionsAgentBrowseRouteScope } from '@/components/sessions/external/browse/externalSessionBrowseNavigation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';

type ExternalSessionsBrowseRouteParams = Readonly<{
    machineId?: string | string[];
    serverId?: string | string[];
    agentId?: string | string[];
    agentPluginId?: string | string[];
    agentLocalId?: string | string[];
}>;

type ExternalSessionsBrowseRouteScope = ReturnType<typeof resolveExternalSessionsAgentBrowseRouteScope>;

const ExternalSessionsBrowseRouteContent = React.memo(function ExternalSessionsBrowseRouteContent(props: Readonly<{
    routeScope: ExternalSessionsBrowseRouteScope;
}>) {
    const router = useRouter();
    const presented = useLayoutPresentationActive();
    const navigation = useNavigation();
    const connectedServicesV2 = useProfile((profile) => profile.connectedServicesV2, ['connectedServicesV2']);
    const routeScope = props.routeScope;
    const scoped = routeScope.kind !== 'unscoped';
    const resolvedScope = routeScope.kind === 'scoped' ? routeScope.scope : null;
    // Retry re-keys the projection read, the same way Browse's own retry does.
    const [projectionRefreshKey, setProjectionRefreshKey] = React.useState(0);
    const daemonMergedProjection = useDaemonMergedProjectionInputs({
        machineId: resolvedScope?.machineId ?? null,
        serverId: resolvedScope?.serverId ?? null,
        enabled: presented && resolvedScope !== null,
        refreshKey: projectionRefreshKey,
        sections: EXTERNAL_SESSION_BROWSE_PROJECTION_SECTIONS,
    });
    // The projection owner retains Account-scoped metadata while refreshing.
    // Keep Browse mounted so invalidation cannot discard its query and hits;
    // the screen still requires current daemon authority before opening a row.
    const projection = daemonMergedProjection.inputs?.pluginProjectionV2 ?? null;
    const { settings, settingsPending } = useExternalSessionBrowseSettings({
        agentId: resolvedScope?.agentId,
        machineId: resolvedScope?.machineId,
        serverId: resolvedScope?.serverId,
        projectionInputs: daemonMergedProjection.inputs,
    });
    const resolvedLockScope = React.useMemo(() => {
        if (!resolvedScope || !projection || settingsPending) {
            return null;
        }
        const { agentId, agent, machineId, serverId } = resolvedScope;
        const projectedExternalSessions = projection.agentsById[agentId]?.externalSessions;
        if (
            !projectedExternalSessions
            || projectedExternalSessions.generation !== projection.generation
            || projectedExternalSessions.agent.pluginId !== agent.pluginId
            || projectedExternalSessions.agent.localId !== agent.localId
            || !canBrowseExternalSessions({ agentId, projection, machineId })
        ) {
            return null;
        }
        const accountScope = getActiveServerAccountScope();
        const source = resolveExternalSessionBrowseLockedSource({
            accountScope,
            serverId: serverId ?? null,
            providerId: agentId,
            machineId,
            profile: { connectedServicesV2 },
            agentSettings: settings,
            labelsByKey: getConnectedMetadataCatalog(accountScope).labelsByKey,
            projection,
        });
        if (!source) return null;
        return {
            machineId,
            serverId,
            providerId: agentId,
            source,
        };
    }, [
        connectedServicesV2,
        projection,
        resolvedScope,
        settings,
        settingsPending,
    ]);

    const lockScope = usePresentedValue(resolvedLockScope);
    const machine = useMachine(resolvedScope?.machineId ?? '', resolvedScope !== null);
    const retryProjection = React.useCallback(() => {
        setProjectionRefreshKey((current) => current + 1);
    }, []);

    // Closing leaves the route even when it was the first entry (a deep link): back, else home.
    const close = React.useCallback(() => safeRouterBack({ router, navigation, fallbackHref: '/' }), [router, navigation]);

    if (scoped && !lockScope) {
        const loading = routeScope.kind === 'scoped'
            && (daemonMergedProjection.phase === 'loading' || settingsPending);
        // A projection that could not be read is a failure with a way forward, never "no integrations".
        const failedPhase = routeScope.kind === 'scoped'
            && (daemonMergedProjection.phase === 'error' || daemonMergedProjection.phase === 'unsupported')
            ? daemonMergedProjection.phase
            : null;
        if (failedPhase) {
            const copy = resolveBrowseProjectionFailureCopy({
                phase: failedPhase,
                failureReason: daemonMergedProjection.failureReason,
                diagnostic: daemonMergedProjection,
                machineName: readDisplayedMachineName(machine),
                machineShared: machine?.isShared === true,
            });
            return (
                <SurfaceStateCard
                    testID="external-sessions-browse-route-projection-failed"
                    kind={failedPhase === 'unsupported' ? 'unavailable' : 'error'}
                    iconName="link-break"
                    accessibilitySemantics="alert"
                    title={copy.title}
                    reason={copy.reason}
                    diagnosticCode={copy.diagnosticCode}
                    diagnosticDetail={copy.diagnosticDetail}
                    action={{ label: t('common.retry'), onPress: retryProjection }}
                    secondaryAction={{
                        label: t('common.close'),
                        onPress: close,
                    }}
                />
            );
        }
        return (
            <SurfaceStateCard
                testID={loading
                    ? 'external-sessions-browse-route-loading'
                    : 'external-sessions-browse-route-unavailable'}
                kind={loading ? 'loading' : 'unavailable'}
                accessibilitySemantics={loading ? 'status' : 'alert'}
                title={loading
                    ? t('common.loading')
                    : t('externalSessions.settingsIntegrationsUnavailableTitle')}
                reason={loading
                    ? t('externalSessions.settingsIntegrationInventoryLoadingSubtitle')
                    : t('externalSessions.settingsIntegrationsUnavailableSubtitle')}
                {...(loading
                    ? {
                        secondaryAction: {
                            label: t('common.close'),
                            onPress: close,
                        },
                    }
                    : {
                        action: {
                            label: t('common.close'),
                            onPress: close,
                        },
                    })}
            />
        );
    }
    return (
        <ExternalSessionsBrowseSurface
            lockScope={lockScope}
            onRequestClose={close}
        />
    );
});

export const WorkspaceRouteBody = React.memo(function ExternalSessionsBrowseRoute() {
    const params = useLocalSearchParams<ExternalSessionsBrowseRouteParams>();
    const routeScope = React.useMemo(
        () => resolveExternalSessionsAgentBrowseRouteScope(params),
        [
            params.agentId,
            params.agentLocalId,
            params.agentPluginId,
            params.machineId,
            params.serverId,
        ],
    );
    const featureScope = React.useMemo(
        () => routeScope.kind === 'scoped'
            ? { scopeKind: 'spawn' as const, serverId: routeScope.scope.serverId }
            : undefined,
        [routeScope],
    );

    return (
        <ExternalSessionsBrowseRouteGate scope={featureScope}>
            <ExternalSessionsBrowseRouteContent routeScope={routeScope} />
        </ExternalSessionsBrowseRouteGate>
    );
});

export default function RouteEntry() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }
