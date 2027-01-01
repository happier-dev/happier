import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readWorkspacePluginAppPageAddress } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { DetailsPaneSlotHost } from '@/components/appShell/panes/details/DetailsPaneSlot';
import { useDestinationInstance, type DestinationInstanceContextValue } from '@/components/appShell/workspace/destinationInstanceContext';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { PluginPageContent } from '@/components/plugins/pages/PluginPageContent';
import { resolvePluginPageForRoute, usePluginPages, selectPluginPagePlacements } from '@/components/plugins/pages/pluginPages';
import { buildPluginAppPageEntryDismissHref, buildPluginAppPageRoutePath, pluginAppPagePathsShowSameEntry, readPluginAppPageLocation } from '@/components/plugins/pages/pluginPageRoute';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { useAppShellPluginUiPageProjection, useProjectedPluginLocalizedTextResolver } from './AppShellPluginUiProjection';
import { t } from '@/text';
import {
    isAppliedActiveServerRuntimeAvailable,
    isColdActiveServerRestorePending,
    subscribeAppliedActiveServerRuntimeAvailability,
    subscribeColdActiveServerRestore,
} from '@/sync/runtime/orchestration/connectionManager';
import { useIsDataReady } from '@/sync/store/hooks';

const selectWindowPage = (instance: DestinationInstanceContextValue | null) => instance?.navigation?.readBackTarget
    ? { target: instance.ref, readBackTarget: instance.navigation.readBackTarget } : null;

export function PluginAppPageScreen(props: Readonly<{
    pluginId: string; localId: string; subPath: string | null;
    /** The declared view the route names (`?view=`), or `null` for the page itself. */
    view?: string | null;
    joinedArtifact?: React.ComponentProps<typeof PluginPageContent>['joinedArtifact'];
}>): React.ReactElement {
    const projection = useAppShellPluginUiPageProjection();
    const coldAccountRestorePending = React.useSyncExternalStore(
        subscribeColdActiveServerRestore,
        isColdActiveServerRestorePending,
        isColdActiveServerRestorePending,
    );
    const appliedRuntimeAvailable = React.useSyncExternalStore(
        subscribeAppliedActiveServerRuntimeAvailability,
        isAppliedActiveServerRuntimeAvailable,
        isAppliedActiveServerRuntimeAvailable,
    );
    const isDataReady = useIsDataReady();
    const localize = useProjectedPluginLocalizedTextResolver();
    const placements = React.useMemo(() => selectPluginPagePlacements(projection.pluginUiProjection,
        { container: 'appPage', targetKind: 'app' }), [projection.pluginUiProjection]);
    const pages = usePluginPages({ target: { kind: 'app' }, placements, localize });
    const page = resolvePluginPageForRoute({ pages, pluginId: props.pluginId, localId: props.localId });
    const title = page?.label ?? t('pluginSurfaces.appPage.title');
    const location = readPluginAppPageLocation(props.subPath);
    const { serverId, machineId, installationId } = location?.machine ?? {};
    const machine = React.useMemo(() => serverId && machineId && installationId
        ? { serverId, machineId, installationId } : null, [serverId, machineId, installationId]);
    const serverIdentityId = machine ? resolvePortableServerIdentityForRoutingId(machine.serverId) ?? machine.serverId : null;
    const executionTarget = React.useMemo(() => machine && serverIdentityId
        ? { serverIdentityId, machineId: machine.machineId, installationId: machine.installationId }
        : undefined, [machine, serverIdentityId]);
    const { commentId } = useLocalSearchParams<{ commentId?: string }>();
    // Read when called: the page's location owner must not be rebuilt for it.
    const arrivedAt = React.useRef({ commentId, subPath: location?.subPath ?? '' });
    arrivedAt.current = { commentId, subPath: location?.subPath ?? '' };
    const routePathFor = React.useCallback((subPath: string, view: string | null) => buildPluginAppPageRoutePath({
        pluginId: props.pluginId, localId: props.localId, subPath, view, machine,
        // The page writes its own address while it opens; a link to one comment keeps it as long as its entry is shown.
        commentId: pluginAppPagePathsShowSameEntry(arrivedAt.current.subPath, subPath) ? arrivedAt.current.commentId : null,
    }), [props.pluginId, props.localId, machine]);
    const windowPage = useDestinationInstance(selectWindowPage);
    const readBackLocation = React.useCallback((): string | undefined => {
        if (!windowPage) return undefined;
        const target = windowPage.readBackTarget(windowPage.target);
        const previous = target && readWorkspacePluginAppPageAddress(target);
        if (!previous || previous.pluginId !== props.pluginId || previous.localId !== props.localId) return undefined;
        const previousLocation = readPluginAppPageLocation(previous.subPath ?? '');
        return previousLocation && sameStrictJsonValue(previousLocation.machine, machine) ? previousLocation.subPath : undefined;
    }, [windowPage, props.pluginId, props.localId, machine]);
    const renderContent = React.useCallback((content: React.ReactElement) => <DetailsPaneSlotHost testID="plugin-app-page-details" mainColumn={{
        hideLabel: t('panes.mainColumn.hidePage', { title }),
        showLabel: t('panes.mainColumn.showPage', { title }),
        identity: { name: title },
    }}>
        {content}
    </DetailsPaneSlotHost>, [title]);
    return <PluginPageContent key={machine ? JSON.stringify(machine) : undefined}
        pluginId={props.pluginId} localId={props.localId} subPath={location?.subPath ?? null}
        page={page} views={pages} projection={projection} routePathFor={routePathFor}
        readBackLocation={windowPage ? readBackLocation : undefined}
        joinedArtifact={props.joinedArtifact}
        contextualExecutionTarget={executionTarget}
        initialView={props.view ?? null}
        entryDismissHref={buildPluginAppPageEntryDismissHref(props)}
        accountScopeRestoring={coldAccountRestorePending || (appliedRuntimeAvailable && !isDataReady)}
        renderContent={renderContent} appChrome />;
}
