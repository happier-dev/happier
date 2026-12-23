import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { CrewDetailScreen } from '@/components/settings/crews/CrewDetailScreen';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';

export function NewCrewRoute() {
    const { crewDraftId, serverId } = useLocalSearchParams<{ crewDraftId?: string | string[]; serverId?: string | string[] }>();
    return <CrewDetailScreen crewId={null} crewDraftId={Array.isArray(crewDraftId) ? crewDraftId[0] : crewDraftId}
        serverId={Array.isArray(serverId) ? serverId[0] : serverId} />;
}
export { NewCrewRoute as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={NewCrewRoute} />; }
