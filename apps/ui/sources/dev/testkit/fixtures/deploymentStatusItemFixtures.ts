import { projectDeploymentHealthAggregateV1, type DeploymentEnvironmentReadCollectionV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

export type DeploymentStatusItemFixture = DeploymentEnvironmentReadCollectionV1['items'][number];

/**
 * An Environment as the Services read carries it, its health projected by the health owner from one runtime
 * observation, for the Status widget's tests and `/dev` specimen.
 */
export function createDeploymentStatusItemFixture(input: Readonly<{
  id: string;
  project: string;
  title: string;
  status: 'up' | 'degraded' | 'down';
  observedAtMs?: number;
}>): DeploymentStatusItemFixture {
  const detail = createDeploymentEnvironmentDetailV1();
  const environment = { ...detail.environment, id: input.id, serverId: 'specimen-server', projectSourceId: `source-${input.project}` };
  const targetLink = { ...detail.targetLinks[0]!.targetLink, environmentId: input.id };
  const member = targetLink.members[0]!;
  const healthAggregate = projectDeploymentHealthAggregateV1({ environment, targetLink, observations: [{
    environmentId: input.id, targetLinkId: targetLink.id, targetLinkRevision: targetLink.revision, machineId: member.machineId,
    installationId: member.installationId, role: 'runtime', status: input.status, observedAtMs: input.observedAtMs ?? 1000,
    source: { kind: 'privateProbe', fallbackDisabled: true },
  }] });
  return { environment, title: input.title, projectSourceName: input.project, runtimeTargetLink: targetLink,
    currentDeployment: createDeploymentReceiptHeaderV1({ environmentId: input.id, state: 'succeeded' }), healthAggregate } as DeploymentStatusItemFixture;
}
