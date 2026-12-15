import * as React from 'react';

import { AppScopeRightSidebar, AppScopeRightSidebarActionRail, AppScopeRightSidebarProvider } from '@/components/appShell/rightSidebar/AppScopeRightSidebar';
import { APP_PANE_SCOPE_ID } from '@/components/appShell/rightSidebar/appScopeRightSidebarNavigation';
import { useAppRightSidebarTabs } from '@/components/appShell/rightSidebar/appRightSidebarTabs';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { usePluginAccountAvailabilityDemand } from '@/sync/domains/plugins/availability/projection';

import { AppPaneScopeHost, type AppPaneDestinationDetails } from './AppPaneScopeHost';
import type { PaneRightSidebarAdapter } from './types';
import { useDestinationPaneScopeId } from '../workspace/DestinationInstanceHost';

const APP_RIGHT_SIDEBAR_ADAPTER: PaneRightSidebarAdapter = Object.freeze({
    available: false,
    render: ({ scopeId }: Readonly<{ scopeId: string }>) => (
        <AppScopeRightSidebar scopeId={scopeId} closable testID="app-scope-right-sidebar" />
    ),
});
const APP_DETAIL_RAIL_ADAPTER: PaneRightSidebarAdapter = Object.freeze({
    ...APP_RIGHT_SIDEBAR_ADAPTER,
    renderActionRail: ({ scopeId }) => <AppScopeRightSidebarActionRail scopeId={scopeId} />,
});
const APP_RIGHT_SIDEBAR_RAIL_ADAPTER: PaneRightSidebarAdapter = Object.freeze({
    ...APP_DETAIL_RAIL_ADAPTER,
    available: true,
});

/**
 * The pane host of the App's own pages (Plugins, plugin pages): one `PaneColumnsHost` for the page, its
 * destination-owned details and the App's right sidebar (design §3.3). The route stays the only owner of
 * the details selection; the right sidebar's selection lives in the one App pane scope.
 */
export const AppScopePaneHost = React.memo(function AppScopePaneHost(props: Readonly<{
    main: React.ReactNode;
    paneScopeId?: string;
    selectedPaneTabKey?: string;
    mainColumn?: React.ComponentProps<typeof AppPaneScopeHost>['mainColumn'];
    /** The destination's open details, or `null` while none is open. */
    destinationDetails?: AppPaneDestinationDetails | null;
    mainMinWidthPx?: number;
    detailsPreferredWidthPx?: number;
    onMainColumnControlsChange?: React.ComponentProps<typeof AppPaneScopeHost>['onMainColumnControlsChange'];
}>) {
    const tabs = useAppRightSidebarTabs();
    const { accountScope, censusPending } = useAppShellPluginUiProjection(value => ({
        accountScope: value.accountLifetime?.scope ?? null,
        censusPending: value.accountCensusPending === true,
    }));
    // The rail's tabs come from the Account census. Nothing else on an ordinary page asks for it, and a Machine's
    // catalog stays establishing until a surface demands that Machine, so neither may hold the slot open on its own.
    usePluginAccountAvailabilityDemand(accountScope, useLayoutPresentationActive());
    // The slot stands while the census is pending or a detail can publish its own companion.
    const rightSidebarAdapter = tabs.length > 0 ? APP_RIGHT_SIDEBAR_RAIL_ADAPTER
        : (censusPending || props.destinationDetails) ? APP_DETAIL_RAIL_ADAPTER : APP_RIGHT_SIDEBAR_ADAPTER;
    const destinationScopeId = useDestinationPaneScopeId(APP_PANE_SCOPE_ID);
    const scopeId = props.paneScopeId ?? destinationScopeId;
    const wrapAppScopeContent = React.useCallback((content: React.ReactElement) => (
        <AppScopeRightSidebarProvider scopeId={scopeId}>{content}</AppScopeRightSidebarProvider>
    ), [scopeId]);
    return (
        <AppPaneScopeHost
            scopeId={scopeId}
            selectedPaneTabKey={props.selectedPaneTabKey}
            main={props.main}
            mainColumn={props.mainColumn}
            rightSidebarAdapter={rightSidebarAdapter}
            onMainColumnControlsChange={props.onMainColumnControlsChange}
            destinationDetails={props.destinationDetails ?? null}
            mainMinWidthPx={props.mainMinWidthPx}
            detailsPreferredWidthPx={props.detailsPreferredWidthPx}
            wrapScopeContent={wrapAppScopeContent}
        />
    );
});
