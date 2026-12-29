import * as React from 'react';

import { ProjectCommandOutputHost } from '@/components/inbox/actionOperations/projectCommandOutputHost';

import { LocalServicesSurfaceHost } from '@/components/sessions/localServices';
import type { ServiceRowOpenHandler } from '@/components/sessions/localServices/ServiceRowView';
import { useSessionMachinePresenceId } from '@/components/sessions/model/useSessionMachineTarget';
import type { FrontDoorRuntimeActionExecutor } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type {
    LocalServiceLauncherSnapshotClient,
    LocalServiceLauncherState,
} from '@/sync/domains/local/services/launch';
import type { LocalServiceInventoryState } from '@/sync/domains/local/services/inventory/store';
import type { LocalServicePublicPreviewState } from '@/sync/domains/local/services/publicPreview/store';
import type { LocalServicePublicPreviewStatusClient } from '@/sync/domains/local/services/publicPreview/useLocalServicePublicPreviewState';
import type { LocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/url';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';

export type SessionRightPanelServicesViewProps = Readonly<{
    sessionId?: string;
    serverId?: string | null;
    outputScopeId?: string | null;
    machineId?: string | null;
    /** AppPane-admitted plugin facts; omission retains standalone Session lookup. */
    pluginUiProjection?: PluginUiProjectionModel | null;
    projectionInteractionEnabled?: boolean;
    platform?: LocalServicePreviewPlatform;
    inventoryState?: LocalServiceInventoryState;
    launcherState?: LocalServiceLauncherState | null;
    launcherSnapshotClient?: LocalServiceLauncherSnapshotClient;
    publicPreviewState?: LocalServicePublicPreviewState | null;
    publicPreviewStatusClient?: LocalServicePublicPreviewStatusClient;
    runtimeActionExecute?: FrontDoorRuntimeActionExecutor;
    onOpenServiceInBrowser?: ServiceRowOpenHandler;
}>;

export function SessionRightPanelServicesView(props: SessionRightPanelServicesViewProps = {}): React.ReactElement {
    const sessionId = props.sessionId ?? '';
    const preferredServerId = usePreferredServerIdForSession({ serverId: props.serverId, sessionId });
    const sessionMachineId = useSessionMachinePresenceId(sessionId, preferredServerId);
    // Keep the fallback hooks alive for standalone direct routes. A supplied
    // pane target, including explicit null, is already AppPane-authoritative.
    const machineId = props.machineId !== undefined
        ? props.machineId
        : sessionMachineId;
    const serverId = props.serverId !== undefined
        ? props.serverId
        : preferredServerId;
    const hasAdmittedPluginProjection = props.pluginUiProjection !== undefined;

    return (
        <ProjectCommandOutputHost scopeId={props.outputScopeId}>
            <LocalServicesSurfaceHost
                machineId={machineId}
                serverId={serverId}
                sessionId={props.sessionId}
                inventoryState={props.inventoryState}
                launcherState={props.launcherState}
                launcherSnapshotClient={props.launcherSnapshotClient}
                publicPreviewState={props.publicPreviewState}
                publicPreviewStatusClient={props.publicPreviewStatusClient}
                runtimeActionExecute={props.runtimeActionExecute}
                onOpenServiceInBrowser={props.onOpenServiceInBrowser}
                {...(hasAdmittedPluginProjection ? {
                    pluginUiProjection: props.pluginUiProjection ?? null,
                    projectionInteractionEnabled: props.projectionInteractionEnabled === true,
                    platform: props.platform,
                } : {})}
                testID="session-rightpanel-services"
            />
        </ProjectCommandOutputHost>
    );
}
