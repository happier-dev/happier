import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { CrewDetailScreen } from '@/components/settings/crews/CrewDetailScreen';
import { firstRouteParam, readTeamRouteAddress } from '@/components/settings/teams/teamRouteParams';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';

export function NewCrewRoute() {
    const params = useLocalSearchParams<{ crewDraftId?: string | string[]; fromSession?: string | string[]; fromRun?: string | string[]; serverId?: string | string[]; teamId?: string | string[] }>();
    return <CrewDetailScreen crewId={null} crewDraftId={firstRouteParam(params.crewDraftId) || undefined}
        fromSessionId={firstRouteParam(params.fromSession) || undefined} fromRunId={firstRouteParam(params.fromRun) || undefined}
        serverId={firstRouteParam(params.serverId) || undefined} fromTeam={readTeamRouteAddress(params)} />;
}
export { NewCrewRoute as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={NewCrewRoute} />; }
