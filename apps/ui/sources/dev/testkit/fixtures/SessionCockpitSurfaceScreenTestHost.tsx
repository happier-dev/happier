import * as React from 'react';

import { useSessionPluginRuntime } from '@/components/sessions/plugins/useSessionPluginRuntime';
import {
    SessionCockpitSurfaceScreen,
    type SessionCockpitSurfaceScreenProps,
} from '@/components/workspaceCockpit/session/SessionCockpitSurfaceScreen';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';

/** Hosts a single scene when the test does not mount the Session navigator. */
export function SessionCockpitSurfaceScreenTestHost(props: Omit<SessionCockpitSurfaceScreenProps, 'pluginRuntime'>) {
    const serverId = props.routeServerId?.trim() || props.routeHydrationState?.serverId?.trim() || null;
    const pluginRuntime = useSessionPluginRuntime({ address: normalizeSessionAddress(serverId, props.sessionId) });
    return <SessionCockpitSurfaceScreen {...props} pluginRuntime={pluginRuntime} />;
}
