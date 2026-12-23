import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { PromptDocEditorScreen } from '@/components/settings/prompts/docs/PromptDocEditorScreen';
import { readTeamRouteAddress } from '@/components/settings/teams/teamRouteParams';

export function NewPromptDocPage() {
  const params = useLocalSearchParams<{ serverId?: string | string[]; teamId?: string | string[] }>();
  const fromTeam = readTeamRouteAddress(params);
  return <PromptDocEditorScreen key={JSON.stringify(fromTeam)} artifactId={null} serverId={fromTeam?.serverId} fromTeam={fromTeam} />;
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { NewPromptDocPage as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={NewPromptDocPage} />; }
