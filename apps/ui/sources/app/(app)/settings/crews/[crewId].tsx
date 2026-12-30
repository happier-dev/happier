import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { CrewDetailScreen } from '@/components/settings/crews/CrewDetailScreen';

export function CrewDetailRoute() {
    const params = useLocalSearchParams<{ crewId?: string | string[]; serverId?: string | string[]; crewUpdateId?: string | string[] }>();
    const crewId = Array.isArray(params.crewId) ? params.crewId[0] : params.crewId;
    const serverId = Array.isArray(params.serverId) ? params.serverId[0] : params.serverId;
    return crewId ? <CrewDetailScreen crewId={crewId} serverId={serverId}
        crewUpdateId={Array.isArray(params.crewUpdateId) ? params.crewUpdateId[0] : params.crewUpdateId} /> : null;
}
export { CrewDetailRoute as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={CrewDetailRoute} />; }
