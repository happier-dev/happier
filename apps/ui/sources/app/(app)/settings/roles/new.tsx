import * as React from 'react';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { readTeamRouteAddress } from '@/components/settings/teams/teamRouteParams';

import { RoleDetailScreen } from '@/components/settings/roles/RoleDetailScreen';

export function NewRoleRoute() {
    const fromTeam = readTeamRouteAddress(useLocalSearchParams<{ serverId?: string; teamId?: string }>());
    return <RoleDetailScreen target={{ kind: 'draft', fromTeam }} />;
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { NewRoleRoute as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={NewRoleRoute} />; }
