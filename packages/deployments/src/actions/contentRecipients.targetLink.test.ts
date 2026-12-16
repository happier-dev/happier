import { describe, expect, it, vi } from 'vitest';
import { DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentTargetLinkHeaderV1 } from '../testing/v1.js';
import { withDeploymentEnvironmentRecipientDeliveryV1, type DeploymentContentRecipientPortsV1 } from './contentRecipients.js';

describe('withDeploymentEnvironmentRecipientDeliveryV1 on deployments.targets.link', () => {
  const context = { surface: 'ui' as const };

  it('delivers recipient keys directly for a prepared target link input', async () => {
    const prepareArtifactRecipients = vi.fn(async () => {});
    const deploymentAction = vi.fn();
    const ports: DeploymentContentRecipientPortsV1 = {
      deploymentAction,
      readDefaults: vi.fn(),
      prepareArtifactRecipients,
    };
    const wrapped = withDeploymentEnvironmentRecipientDeliveryV1(
      async () => ({ ok: true as const, environmentId: 'env-1', targetLinkId: 'link-2', revision: 2, targetLinkRevision: 1 }),
      () => ports,
    );

    const result = await wrapped(
      DEPLOYMENT_TARGET_LINK_ACTION_ID_V1,
      {
        serverId: 'srv-1',
        environmentId: 'env-1',
        expectedRevision: 1,
        requestKey: 'req-1',
        targetId: 'own-server',
        role: 'runtime',
        machines: [{ machineId: 'm-1', installationId: 'inst-1' }],
        contentArtifactId: 'artifact-link-2',
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
      },
      context,
    );

    expect(result).toMatchObject({ ok: true, targetLinkId: 'link-2' });
    expect(deploymentAction).not.toHaveBeenCalled();
    expect(prepareArtifactRecipients).toHaveBeenCalledTimes(1);
    expect(prepareArtifactRecipients).toHaveBeenCalledWith(['artifact-link-2'], context);
  });

  it('resolves the successor link contentArtifactId via deployments.environments.get when created by the controller Machine', async () => {
    const prepareArtifactRecipients = vi.fn(async () => {});
    const env = createDeploymentEnvironmentHeaderV1({ id: 'env-1', serverId: 'srv-1' });
    const link = createDeploymentTargetLinkHeaderV1({
      id: 'link-3',
      environmentId: 'env-1',
      contentArtifactId: 'artifact-link-3',
    });
    const deploymentAction = vi.fn(async () => ({ ok: true as const, environment: env, targetLinks: [link] }));
    const ports: DeploymentContentRecipientPortsV1 = {
      deploymentAction,
      readDefaults: vi.fn(),
      prepareArtifactRecipients,
    };
    const wrapped = withDeploymentEnvironmentRecipientDeliveryV1(
      async () => ({ ok: true as const, environmentId: 'env-1', targetLinkId: 'link-3', revision: 3, targetLinkRevision: 1 }),
      () => ports,
    );

    const result = await wrapped(
      DEPLOYMENT_TARGET_LINK_ACTION_ID_V1,
      {
        serverId: 'srv-1',
        environmentId: 'env-1',
        expectedRevision: 2,
        requestKey: 'req-2',
        targetId: 'own-server',
        role: 'runtime',
        machines: [{ machineId: 'm-1', installationId: 'inst-1' }],
      },
      context,
    );

    expect(result).toMatchObject({ ok: true, targetLinkId: 'link-3' });
    expect(deploymentAction).toHaveBeenCalledWith(
      'deployments.environments.get',
      { serverId: 'srv-1', environmentId: 'env-1' },
      context,
    );
    expect(prepareArtifactRecipients).toHaveBeenCalledTimes(1);
    expect(prepareArtifactRecipients).toHaveBeenCalledWith(['artifact-link-3'], context);
  });
});
