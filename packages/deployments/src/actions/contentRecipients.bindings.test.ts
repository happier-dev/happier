import { describe, expect, it, vi } from 'vitest';
import {
  DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1,
  DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1,
  DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '../testing/v1.js';
import { readTelemetryCollectorKeyPinsV1 } from '../telemetry/collectorKeyPins.js';
import {
  withDeploymentEnvironmentRecipientDeliveryV1,
  type DeploymentContentRecipientPortsV1,
} from './contentRecipients.js';

describe('withDeploymentEnvironmentRecipientDeliveryV1 on rotated Environment content', () => {
  const context = { surface: 'cli' as const };

  it('delivers rotated Environment contentArtifactId directly after deployments.bindings.set with preparedArtifact', async () => {
    const prepareArtifactRecipients = vi.fn(async () => {});
    const deploymentAction = vi.fn();
    const ports: DeploymentContentRecipientPortsV1 = {
      deploymentAction,
      readDefaults: vi.fn(),
      prepareArtifactRecipients,
    };
    const wrapped = withDeploymentEnvironmentRecipientDeliveryV1(
      async () => ({
        ok: true as const,
        environmentId: 'env-a',
        revision: 4,
        preparedArtifact: {
          contentArtifactId: 'env-a-content-v2',
          contentHeaderVersion: 1,
          contentBodyVersion: 1,
        },
      }),
      () => ports,
    );

    const result = await wrapped(
      DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
      {
        serverId: 'srv-1',
        environmentId: 'env-a',
        expectedRevision: 3,
        set: [],
        remove: [],
      },
      context,
    );

    expect(result).toMatchObject({ ok: true, environmentId: 'env-a', revision: 4 });
    expect(deploymentAction).not.toHaveBeenCalled();
    expect(prepareArtifactRecipients).toHaveBeenCalledTimes(1);
    expect(prepareArtifactRecipients).toHaveBeenCalledWith(['env-a-content-v2'], context);
  });

  it('resolves rotated Environment contentArtifactId via deployments.environments.get when bindings.set ran on a Machine and restores E2EE Team View collector pin reads', async () => {
    const memberReadableArtifacts = new Set<string>(['env-a-content-v1']);
    let currentArtifactId = 'env-a-content-v1';
    const envHeader = () =>
      createDeploymentEnvironmentHeaderV1({
        id: 'env-a',
        serverId: 'srv-1',
        contentArtifactId: currentArtifactId,
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
      });
    const prepareArtifactRecipients = vi.fn(async (artifactIds: readonly string[]) => {
      for (const id of artifactIds) memberReadableArtifacts.add(id);
    });
    const deploymentAction = vi.fn(async () => ({
      ok: true as const,
      environment: envHeader(),
      targetLinks: [],
    }));
    const ports: DeploymentContentRecipientPortsV1 = {
      deploymentAction,
      readDefaults: vi.fn(),
      prepareArtifactRecipients,
    };
    const wrapped = withDeploymentEnvironmentRecipientDeliveryV1(
      async () => {
        currentArtifactId = 'env-a-content-v2';
        return { ok: true as const, environmentId: 'env-a', revision: 4 };
      },
      () => ports,
    );

    const result = await wrapped(
      DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
      {
        serverId: 'srv-1',
        environmentId: 'env-a',
        expectedRevision: 3,
        set: [],
        remove: [],
      },
      context,
    );

    expect(result).toEqual({ ok: true, environmentId: 'env-a', revision: 4 });
    expect(deploymentAction).toHaveBeenCalledWith(
      'deployments.environments.get',
      { serverId: 'srv-1', environmentId: 'env-a' },
      context,
    );
    expect(prepareArtifactRecipients).toHaveBeenCalledWith(['env-a-content-v2'], context);

    // E2EE Team member lists Environment A (filtered by readable Artifact header) and reads collector key pins.
    const sampleDetail = createDeploymentEnvironmentDetailV1();
    const pins = await readTelemetryCollectorKeyPinsV1(['env-a'], {
      listEnvironments: async () =>
        memberReadableArtifacts.has(currentArtifactId) ? [envHeader()] : [],
      readArtifacts: async (ids) =>
        ids.map((id) =>
          memberReadableArtifacts.has(id)
            ? {
                artifactId: id,
                revision: { headerVersion: 1, bodyVersion: 1 },
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Env A' },
                body: JSON.stringify(sampleDetail.content),
              }
            : null,
        ),
    });
    expect(pins).toEqual([{ environmentId: 'env-a' }]);
  });

  it('delivers both Environment and runtime TargetLink heads when bindings.set syncs providerVariables', async () => {
    const prepareArtifactRecipients = vi.fn(async () => {});
    const env = createDeploymentEnvironmentHeaderV1({
      id: 'env-a',
      serverId: 'srv-1',
      runtimeTargetLinkId: 'link-runtime',
      contentArtifactId: 'env-a-content-v2',
    });
    const runtimeLink = createDeploymentTargetLinkHeaderV1({
      id: 'link-runtime',
      environmentId: 'env-a',
      contentArtifactId: 'link-runtime-content-v2',
    });
    const deploymentAction = vi.fn(async () => ({
      ok: true as const,
      environment: env,
      targetLinks: [runtimeLink],
    }));
    const ports: DeploymentContentRecipientPortsV1 = {
      deploymentAction,
      readDefaults: vi.fn(),
      prepareArtifactRecipients,
    };
    const wrapped = withDeploymentEnvironmentRecipientDeliveryV1(
      async () => ({
        ok: true as const,
        environmentId: 'env-a',
        revision: 4,
        preparedArtifact: {
          contentArtifactId: 'env-a-content-v2',
          contentHeaderVersion: 1,
          contentBodyVersion: 1,
        },
        providerVariables: {
          v: 1 as const,
          variables: [],
          failures: [],
          persisted: true,
        },
      }),
      () => ports,
    );

    await wrapped(
      DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
      {
        serverId: 'srv-1',
        environmentId: 'env-a',
        expectedRevision: 3,
        set: [],
        remove: [],
      },
      context,
    );

    expect(prepareArtifactRecipients).toHaveBeenCalledWith(
      ['env-a-content-v2', 'link-runtime-content-v2'],
      context,
    );
  });

  it('skips delivery for unchanged revision, copyRestoreSeal, or host without keys on bindings.set', async () => {
    const prepareArtifactRecipients = vi.fn(async () => {});
    const ports: DeploymentContentRecipientPortsV1 = {
      deploymentAction: vi.fn(),
      readDefaults: vi.fn(),
      prepareArtifactRecipients,
    };

    const unchanged = withDeploymentEnvironmentRecipientDeliveryV1(
      async () => ({ ok: true as const, environmentId: 'env-a', revision: 3 }),
      () => ports,
    );
    await unchanged(
      DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
      { serverId: 'srv-1', environmentId: 'env-a', expectedRevision: 3, set: [], remove: [] },
      context,
    );

    const copySeal = withDeploymentEnvironmentRecipientDeliveryV1(
      async () => ({ ok: true as const, environmentId: 'env-a', revision: 4 }),
      () => ports,
    );
    await copySeal(
      DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
      {
        serverId: 'srv-1',
        environmentId: 'env-a',
        expectedRevision: 3,
        copyRestoreSeal: { machineId: 'm-1', installationId: 'inst-1' },
      },
      context,
    );

    const noKeys = withDeploymentEnvironmentRecipientDeliveryV1(
      async () => ({ ok: true as const, environmentId: 'env-a', revision: 4 }),
      () => null,
    );
    await noKeys(
      DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
      { serverId: 'srv-1', environmentId: 'env-a', expectedRevision: 3, set: [], remove: [] },
      context,
    );

    expect(prepareArtifactRecipients).not.toHaveBeenCalled();
  });

  it('delivers rotated Environment content on telemetry.set, backups.configure, and content-rotating environments.update', async () => {
    const prepareArtifactRecipients = vi.fn(async () => {});
    const env = createDeploymentEnvironmentHeaderV1({
      id: 'env-a',
      serverId: 'srv-1',
      runtimeTargetLinkId: 'link-runtime',
      contentArtifactId: 'env-a-content-v3',
    });
    const runtimeLink = createDeploymentTargetLinkHeaderV1({
      id: 'link-runtime',
      environmentId: 'env-a',
      contentArtifactId: 'link-runtime-content-v3',
    });
    const deploymentAction = vi.fn(async () => ({
      ok: true as const,
      environment: env,
      targetLinks: [runtimeLink],
    }));
    const ports: DeploymentContentRecipientPortsV1 = {
      deploymentAction,
      readDefaults: vi.fn(),
      prepareArtifactRecipients,
    };

    const telemetry = withDeploymentEnvironmentRecipientDeliveryV1(
      async () => ({ ok: true as const, environmentId: 'env-a', revision: 5, state: 'saved' as const }),
      () => ports,
    );
    await telemetry(
      DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1,
      { serverId: 'srv-1', environmentId: 'env-a', expectedRevision: 4, collector: null },
      context,
    );
    expect(prepareArtifactRecipients).toHaveBeenLastCalledWith(
      ['env-a-content-v3', 'link-runtime-content-v3'],
      context,
    );

    const backup = withDeploymentEnvironmentRecipientDeliveryV1(
      async () => ({
        kind: 'notNeeded' as const,
        environmentId: 'env-a',
        revision: 6,
      }),
      () => ports,
    );
    await backup(
      DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1,
      { serverId: 'srv-1', environmentId: 'env-a', expectedRevision: 5, intent: 'markNotNeeded' },
      context,
    );
    expect(prepareArtifactRecipients).toHaveBeenLastCalledWith(['env-a-content-v3'], context);

    const contentUpdate = withDeploymentEnvironmentRecipientDeliveryV1(
      async () => ({
        ok: true as const,
        environmentId: 'env-a',
        revision: 7,
        preparedArtifact: {
          contentArtifactId: 'env-a-content-v4',
          contentHeaderVersion: 1,
          contentBodyVersion: 1,
        },
      }),
      () => ports,
    );
    await contentUpdate(
      DEPLOYMENT_ENVIRONMENT_UPDATE_ACTION_ID_V1,
      {
        serverId: 'srv-1',
        environmentId: 'env-a',
        expectedRevision: 6,
        contentArtifactId: 'env-a-content-v3',
        contentHeaderVersion: 1,
        contentBodyVersion: 1,
        patch: { ingress: null },
      },
      context,
    );
    expect(prepareArtifactRecipients).toHaveBeenLastCalledWith(['env-a-content-v4'], context);
  });
});
