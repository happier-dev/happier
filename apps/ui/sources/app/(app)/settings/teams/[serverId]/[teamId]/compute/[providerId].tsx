import * as React from 'react';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { TeamComputeProviderScreen } from '@/components/settings/teams/compute/TeamComputeScreen';
import { firstRouteParam } from '@/components/settings/teams/teamRouteParams';

export function WorkspaceRouteBody() {
    const params = useLocalSearchParams<{ serverId?: string | string[]; teamId?: string | string[]; providerId?: string | string[] }>();
    return <TeamComputeProviderScreen serverId={firstRouteParam(params.serverId)} teamId={firstRouteParam(params.teamId)} providerId={firstRouteParam(params.providerId)} />;
}

export default function RouteEntry() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }
