import * as React from 'react';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { TeamComputeScreen } from '@/components/settings/teams/compute/TeamComputeScreen';
import { firstRouteParam } from '@/components/settings/teams/teamRouteParams';

export function WorkspaceRouteBody() {
    const params = useLocalSearchParams<{ serverId?: string | string[]; teamId?: string | string[] }>();
    return <TeamComputeScreen serverId={firstRouteParam(params.serverId)} teamId={firstRouteParam(params.teamId)} />;
}

export default function RouteEntry() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }
