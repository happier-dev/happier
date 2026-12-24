import * as React from 'react';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { HomeAdministrationComputeProviderScreen } from '@/components/settings/home/compute/HomeAdministrationComputeProviderScreen';
import { firstRouteParam } from '@/components/settings/teams/teamRouteParams';

export function WorkspaceRouteBody() {
    const params = useLocalSearchParams<{ serverId?: string | string[]; providerId?: string | string[] }>();
    return <HomeAdministrationComputeProviderScreen serverId={firstRouteParam(params.serverId)} providerId={firstRouteParam(params.providerId)} />;
}

export default function RouteEntry() { return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />; }
