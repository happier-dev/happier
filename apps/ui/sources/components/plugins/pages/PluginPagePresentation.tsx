import * as React from 'react';

import { PageNavigationContextActionsProvider } from '@/components/ui/layout/NavigationHeaderActions';
import { PluginMachineExecutionOriginPickerProvider, type PluginOriginPagePicker } from '@/components/settings/machines/PluginMachineExecutionOriginSelector';
import { PluginSurfaceProjectionDemand } from '@/components/plugins/surfaces/PluginSurfaceProjectionDemand';
import { mountedPluginUiSections } from '@/sync/domains/plugins/ui/projectionSections';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { PluginExecutionOriginContextualTarget } from '@/sync/domains/machines/administration/pluginExecutionOrigin';

/** The addressed page outlives its current loading, unavailable or rendered body. */
export function PluginPagePresentation(props: React.PropsWithChildren<Readonly<{
    pluginId: string;
    localId: string;
    picker: PluginOriginPagePicker;
    accountScope: ServerAccountScope | null;
    visible?: boolean;
    demandProjection?: boolean;
    contextualTarget?: PluginExecutionOriginContextualTarget;
    actions: React.ReactNode;
}>>) {
    const content = <>
        <PluginSurfaceProjectionDemand pluginId={props.pluginId} accountScope={props.accountScope}
            enabled={props.visible !== false && props.demandProjection === true} contextualTarget={props.contextualTarget}
            sections={mountedPluginUiSections(props.pluginId)} />
        <PageNavigationContextActionsProvider actions={props.actions}>{props.children}</PageNavigationContextActionsProvider>
    </>;
    if (props.contextualTarget?.installationId !== undefined) return content;
    return <PluginMachineExecutionOriginPickerProvider picker={props.picker} visible={props.visible}
        key={JSON.stringify([props.accountScope?.serverId, props.accountScope?.accountId, props.pluginId, props.localId])}>
        {content}
    </PluginMachineExecutionOriginPickerProvider>;
}
