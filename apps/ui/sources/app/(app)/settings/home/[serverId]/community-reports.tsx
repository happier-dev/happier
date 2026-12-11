import * as React from 'react';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';

import { HomeAdministrationCommunityReportsScreen } from '@/components/settings/home/governance/HomeAdministrationCommunityReportsScreen';

export function HomeAdministrationCommunityReportsRoute() {
  const params = useLocalSearchParams<{
    serverId?: string | string[];
    reportId?: string | string[];
  }>();
  const serverId = Array.isArray(params.serverId)
    ? (params.serverId[0] ?? '')
    : (params.serverId ?? '');
  const reportId = Array.isArray(params.reportId)
    ? params.reportId[0]
    : params.reportId;
  return (
    <HomeAdministrationCommunityReportsScreen
      serverId={serverId}
      reportId={reportId || undefined}
    />
  );
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { HomeAdministrationCommunityReportsRoute as WorkspaceRouteBody };
export default function RouteEntry() {
  return <WorkspaceRouteEntry Body={HomeAdministrationCommunityReportsRoute} />;
}
