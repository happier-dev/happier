import * as React from 'react';
import { Redirect, useLocalSearchParams, type Href } from '@/components/appShell/workspace/destinationRoute';

import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { SkillDetailScreen } from '@/components/settings/skills/detail/SkillDetailScreen';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';

/** A skill beside the Skills list (P6 §4.3). The list is the current Home's; a skill of another Home opens as a document. */
export function SkillDetailPage() {
  const { skillId, serverId } = useLocalSearchParams<{ skillId: string; serverId?: string }>();
  const active = useActiveServerAccountScope();
  if (!skillId) return null;
  if (serverId && active && !areServerProfileIdentifiersEquivalent(serverId, active.serverId)) {
    return <Redirect href={artifactViewRoute(skillId, { serverId }) as Href} />;
  }
  return <SkillDetailScreen key={skillId} skillId={skillId} />;
}
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
export { SkillDetailPage as WorkspaceRouteBody };
export default function RouteEntry() { return <WorkspaceRouteEntry Body={SkillDetailPage} />; }
