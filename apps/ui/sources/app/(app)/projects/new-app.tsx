import { useDeploymentNewWorkEnabled } from '@/hooks/server/useFeatureDecision';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { NewAppScreen } from '@/components/projects/starters/NewAppScreen';
import { useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';

export function WorkspaceRouteBody() {
  const params = useLocalSearchParams<{ starterId?: string; serverId?: string; machineId?: string }>();
  const serverId = params.serverId ?? null;
  const machine = serverId && params.machineId ? { serverId, machineId: params.machineId } : null;
  const starterId = params.starterId ?? null;
  const canDeploy = useDeploymentNewWorkEnabled(serverId);
  if (!canDeploy) return <SurfaceStateCard kind="unavailable" title={t('projects.deployments.unavailableTitle')} />;
  return <NewAppScreen key={JSON.stringify([starterId, serverId, machine?.machineId])}
    starter={starterId ? { itemId: starterId } : null} serverId={serverId} machine={machine} />;
}
export default function RouteEntry() {
  return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />;
}
