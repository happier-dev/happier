import * as React from 'react';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { HomeAdministrationBillingScreen } from '@/components/settings/home/billing/HomeAdministrationBillingScreen';
import { firstRouteParam } from '@/components/settings/teams/teamRouteParams';

export function WorkspaceRouteBody() {
  const params = useLocalSearchParams<{ serverId?: string | string[] }>();
  return (
    <HomeAdministrationBillingScreen
      serverId={firstRouteParam(params.serverId)}
    />
  );
}

export default function RouteEntry() {
  return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />;
}
