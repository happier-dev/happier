import type { AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { AppPaneContext, useOptionalAppPaneContext } from '@/components/appShell/panes/AppPaneContext';
import { readWorkspaceFileView } from '@/components/workspaces/files/details/workspaceFileDetails/workspaceFileView';
import { resolveFileDetailsRootPath } from '@/components/appShell/panes/details/fileDetailsTab';
import { buildDetailsWorkspaceStateView, readDetailsWorkspaceActiveTabKey } from '@/components/appShell/panes/details/workspace/detailsWorkspaceSelectors';
import { getOwnDetailsWorkspaceRecordEntry } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';
import * as React from 'react';
import { Platform } from 'react-native';
import { useDestinationInstanceKey, useDestinationParams } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useIsFocused, useNavigation } from '@/components/appShell/workspace/destinationRoute';
import { PROJECT_FILE_BACK_TO_ROUTE_PARAM, readProjectFileRouteTarget, readProjectRouteCompanion, readProjectRouteStringParam, readProjectSelectedRouteResource, readProjectPaneRouteTarget, serializeProjectInitialResource } from './projectRouteState';
import { createProjectCommitDetailsTab } from './projectDetailsTabBuilders';
import { createSessionPaneDetailsTab } from '@/components/sessions/panes/url/sessionPaneUrlState';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { useProjectRouteRouterRef } from './useProjectRouteRouterRef';
import { openEmbeddedTerminalInDockLocation } from '@/components/sessions/terminal/embeddedTerminalDocking';
import { resolveSessionTerminalDockLocation } from '@/components/sessions/terminal/useSessionTerminalAvailability';
import { useDeviceType } from '@/utils/platform/responsive';
import { storage, useStorage } from '@/sync/domains/state/storage';
import { readCurrentProjectAccountRows } from '@/sync/store/domains/projectAccountRows';
import { EMPTY_TERMINAL_WORKSPACE } from '@/components/sessions/terminal/sessionTerminalWorkspace';
import { initializeSessionTerminalWorkspaceForScope } from '@/components/sessions/terminal/sessionTerminalWorkspaceRuntime';

function resourceAdmissionKey(scopeId: string, resource: Parameters<typeof serializeProjectInitialResource>[0]): string | null {
    return resource ? `${scopeId}:${JSON.stringify(serializeProjectInitialResource(resource))}` : null;
}

/** Destination-owned admission of the initial resource carried by its route. */
export function useProjectInitialResource(pane: Pick<AppPaneScopeApi, 'scopeId' | 'openDetailsTab' | 'closeDetails' | 'selectRightDestination' | 'openBottom' | 'setBottomTab' | 'openRight' | 'setRightTab'>,
    workspaceRef: WorkspaceRefV1 | null) {
    const paneContext = React.useContext(AppPaneContext);
    const routerRef = useProjectRouteRouterRef();
    const navigation = useNavigation();
    const isFocused = useIsFocused();
    const deviceType = useDeviceType();
    const nativePhone = deviceType === 'phone' && Platform.OS !== 'web';
    const destinationKey = useDestinationInstanceKey();
    const hostedWebPhone = destinationKey !== null && deviceType === 'phone' && Platform.OS === 'web';
    const params = useDestinationParams<Record<string, string | string[] | undefined>>();
    const routeFile = readProjectFileRouteTarget(params);
    const fileRootPath = resolveFileDetailsRootPath(routeFile?.rootPath);
    const fileTarget = routeFile && { ...routeFile,
        rootPath: fileRootPath === resolveFileDetailsRootPath(workspaceRef?.rootPath) ? undefined : fileRootPath };
    const commit = readProjectRouteStringParam(params.initialCommit);
    const paneTarget = readProjectPaneRouteTarget(params);
    const isTerminalRoute = paneTarget?.kind === 'terminal';
    const resource = isTerminalRoute ? paneTarget : fileTarget ?? (commit ? { kind: 'commit' as const, sha: commit } : paneTarget);
    const isNativeFileRoute = nativePhone && resource?.kind === 'file';
    const readNativeFilePredecessor = React.useCallback(() => {
        if (!isNativeFileRoute || !navigation || !('getState' in navigation)) return undefined;
        const state = navigation.getState();
        const current = state?.routes[state.index];
        const previous = state?.routes[state.index - 1];
        const currentParams = current?.params as Readonly<Record<string, unknown>> | undefined;
        // Only the opening push can say which screen Back should uncover.
        return previous?.key === currentParams?.[PROJECT_FILE_BACK_TO_ROUTE_PARAM] ? previous : undefined;
    }, [isNativeFileRoute, navigation]);
    const backToStash = React.useCallback(() => {
        const previous = readNativeFilePredecessor();
        if (!previous || readProjectPaneRouteTarget((previous.params ?? {}) as Readonly<Record<string, unknown>>)?.kind !== 'scmStash') return false;
        // Keep the shared Details pane mounted while this file uncovers the stash.
        navigation?.goBack();
        return true;
    }, [navigation, readNativeFilePredecessor]);
    const tab = commit && resource?.kind === 'commit' ? createProjectCommitDetailsTab(commit)
        : resource ? createSessionPaneDetailsTab(resource) : null;
    const resourcePresence = useOptionalAppPaneContext(value => {
        if (nativePhone && !isFocused) return null;
        const details = value.state.scopes[pane.scopeId]?.details;
        const activeTabKey = !tab && (nativePhone || hostedWebPhone) && details?.isOpen
            ? readDetailsWorkspaceActiveTabKey(details) : null;
        const activeTab = activeTabKey && details ? getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, activeTabKey) : undefined;
        return { isOpen: details?.isOpen === true,
            stashTabKey: activeTab?.kind === 'scmStash' ? activeTab.key : null,
            hasResource: Boolean(tab && details && getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, tab.key)),
            viewer: tab?.kind === 'file' ? readWorkspaceFileView(details?.tabState[tab.key]).viewer : undefined };
    });
    const canAdmit = workspaceRef !== null;
    const terminalRowsReady = useStorage(React.useCallback((state: ReturnType<typeof storage.getState>) =>
        isTerminalRoute && readCurrentProjectAccountRows(state)?.status === 'ready', [isTerminalRoute]));
    const companion = React.useMemo(() => readProjectRouteCompanion({ right: params.right, rightDestination: params.rightDestination }),
        [params.right, params.rightDestination]);
    const companionKey = companion ? JSON.stringify(companion) : null;
    const lastCompanion = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (!canAdmit || (nativePhone && (!isFocused || navigation?.isFocused() === false))) return;
        if (!companionKey || !companion) { lastCompanion.current = null; return; }
        const key = `${pane.scopeId}:${companionKey}`;
        if (lastCompanion.current === key) return;
        lastCompanion.current = key;
        // The terminal stands where its rail button opens it: the bottom pane of a wide window, else the side pane.
        if (companion === 'terminal') {
            openEmbeddedTerminalInDockLocation({ pane, dockLocation: resolveSessionTerminalDockLocation(deviceType) });
            return;
        }
        // Availability and unavailable selection are still owned by the sidebar registry/host.
        pane.selectRightDestination(typeof companion === 'string' ? { kind: 'builtin', id: companion } : companion);
    }, [canAdmit, companion, companionKey, deviceType, nativePhone, isFocused, navigation, pane.scopeId, pane.selectRightDestination, pane.openBottom, pane.setBottomTab, pane.openRight, pane.setRightTab]);
    const admissionKey = canAdmit && tab ? resourceAdmissionKey(pane.scopeId, resource) : null;
    const lastAdmitted = React.useRef<{ key: string; backTabKey: string | null } | null>(null);
    const admittedWhileFocused = React.useRef<boolean | null>(null);
    React.useEffect(() => {
        // These native stack screens share Details, but each retains its own route.
        // A covered screen cannot interpret another screen's selection or dismissal as its own.
        if (nativePhone && (!isFocused || navigation?.isFocused() === false)) {
            if (admittedWhileFocused.current) admittedWhileFocused.current = false;
            lastAdmitted.current = null;
            return;
        }
        // Route resources have no checkout authority until the shared resolver accepts an exact ref.
        if (!canAdmit) return;
        const enteringFocus = nativePhone && !admittedWhileFocused.current;
        const firstEntry = admittedWhileFocused.current === null;
        admittedWhileFocused.current = true;
        if (!tab) {
            const details = paneContext?.getSnapshot().state.scopes[pane.scopeId]?.details;
            // Back to this page without a resource closes Details from the route that was covering it.
            if (details?.isOpen && (nativePhone || hostedWebPhone)) {
                const workspace = buildDetailsWorkspaceStateView(details);
                const returningToNativePage = nativePhone && (lastAdmitted.current !== null
                    || (enteringFocus && (firstEntry || readProjectSelectedRouteResource(workspace))));
                // Workspace Back restores the route in the same Project tab and keeps its pane store.
                const leavingHostedResource = hostedWebPhone && lastAdmitted.current?.backTabKey != null
                    && lastAdmitted.current.backTabKey === workspace.activeTabKey;
                if (returningToNativePage || leavingHostedResource) {
                    pane.closeDetails();
                } else if (resourcePresence?.stashTabKey && !enteringFocus) {
                    const stash = { kind: 'scmStash' } as const;
                    const key = resourceAdmissionKey(pane.scopeId, stash);
                    // The pinned tab already owns the selected stash and its reading state.
                    if (key !== null) lastAdmitted.current = { key, backTabKey: resourcePresence.stashTabKey };
                    routerRef.current.setParams(serializeProjectInitialResource(stash), hostedWebPhone ? 'push' : undefined);
                    return;
                }
            }
            lastAdmitted.current = null;
            return;
        }
        if (lastAdmitted.current?.key === admissionKey) {
            const details = paneContext?.getSnapshot().state.scopes[pane.scopeId]?.details;
            const workspace = details ? buildDetailsWorkspaceStateView(details) : null;
            const selected = readProjectSelectedRouteResource(workspace) ?? null;
            // Project closed resources and deliberate viewer choices back into the address.
            // Otherwise a repeated explicit URL cannot be distinguished from its old launch hint.
            const viewerChanged = fileTarget && selected?.kind === 'file' && selected.viewer !== fileTarget.viewer;
            if (details && (!resourcePresence?.isOpen || !resourcePresence.hasResource || viewerChanged)) {
                // This tab is already selected. Projecting it must not replay opening side effects
                // such as promoting its preview or resetting the reading anchor.
                const key = resourceAdmissionKey(pane.scopeId, selected);
                lastAdmitted.current = key === null ? null : {
                    key, backTabKey: selected?.kind === 'file' ? workspace?.activeTabKey ?? null : null,
                };
                const closingNativeFile = !details.isOpen && fileTarget && nativePhone;
                if (closingNativeFile && readNativeFilePredecessor()) {
                    navigation?.goBack();
                    return;
                }
                routerRef.current.setParams({
                    ...serializeProjectInitialResource(selected, resource),
                    ...(closingNativeFile ? { [PROJECT_FILE_BACK_TO_ROUTE_PARAM]: undefined } : {}),
                });
            }
            return;
        }
        // Qualify this destination's Details tab for the current Account. Its addressed
        // source pane still owns the terminal membership and the original shell.
        if (isTerminalRoute && (!terminalRowsReady || !initializeSessionTerminalWorkspaceForScope(pane.scopeId, EMPTY_TERMINAL_WORKSPACE))) return;
        lastAdmitted.current = admissionKey === null ? null : { key: admissionKey, backTabKey: tab.kind === 'file' || tab.kind === 'scmStash' ? tab.key : null };
        pane.openDetailsTab(tab, { intent: fileTarget?.openAs ?? 'pinned' });
        // Retain the qualified resource in the destination URL across phone/Workspace projection.
        // Admission is idempotent while that resource remains in this mounted destination.
    }, [admissionKey, canAdmit, isTerminalRoute, terminalRowsReady, pane.openDetailsTab, pane.closeDetails, pane.scopeId, paneContext, resourcePresence?.isOpen, resourcePresence?.hasResource, resourcePresence?.viewer, resourcePresence?.stashTabKey, routerRef, hostedWebPhone, nativePhone, isFocused, navigation, readNativeFilePredecessor]);
    return {
        resourcePending: (!nativePhone || isFocused) && admissionKey !== null && lastAdmitted.current?.key !== admissionKey,
        backToStash,
    };
}
