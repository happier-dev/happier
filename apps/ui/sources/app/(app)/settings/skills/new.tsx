import * as React from 'react';

import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { SkillDetailScreen } from '@/components/settings/skills/detail/SkillDetailScreen';
import { readTeamRouteAddress } from '@/components/settings/teams/teamRouteParams';

/** A new skill's draft beside the Skills list (P6 §4.3: the detail before the skill exists). */
export function NewSkillPage() {
  const params = useLocalSearchParams<{ serverId?: string | string[]; teamId?: string | string[] }>();
  const fromTeam = readTeamRouteAddress(params);
  return <SkillDetailScreen key={JSON.stringify(fromTeam)} skillId={null} fromTeam={fromTeam} />;
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { NewSkillPage as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={NewSkillPage} />; }
