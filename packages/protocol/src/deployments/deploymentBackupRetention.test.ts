import { expect, it } from 'vitest';
import { DeploymentBackupRetentionV1Schema } from './deploymentBackupActionsV1.js';
import { DeploymentEnvironmentUpdateInputV1Schema } from './deploymentActionsV1.js';
import { projectDeploymentNativeAdmissionV1, isDeploymentEnvironmentUpdateNativeAdmissionV1,
  computeDeploymentEnvironmentUpdateInputDigestV1 } from './deploymentCandidatePublicationV1.js';

it('keeps retention closed at its Backup owner and out of the Environment update', () => {
  for (const retention of [{ kind: 'keep', last: 7, monthly: 12 }, { kind: 'keepEverything' }]) {
    expect(DeploymentBackupRetentionV1Schema.parse(retention)).toEqual(retention);
  }
  for (const retention of [{ kind: 'keep' }, { kind: 'keep', last: 0 }, { kind: 'keepEverything', last: 7 }]) {
    expect(DeploymentBackupRetentionV1Schema.safeParse(retention).success).toBe(false);
  }
  expect(DeploymentEnvironmentUpdateInputV1Schema.safeParse({ serverId: 'home', environmentId: 'environment', expectedRevision: 4,
    contentArtifactId: 'content', contentHeaderVersion: 2, contentBodyVersion: 3,
    patch: { backupRetention: { configRevision: 1, retention: { kind: 'keepEverything' } } } }).success).toBe(false);
});

it.each([
  { ownServer: { rollout: 'startFirst' as const } },
  { ownServer: { autoRestorePreviousRelease: false } },
  { retainPreviousDeployments: 0 },
])('binds an authored release policy patch to the existing Environment admission', patch => {
  const input = { serverId: 'home', environmentId: 'environment', expectedRevision: 4,
    contentArtifactId: 'content', contentHeaderVersion: 2, contentBodyVersion: 3, patch };
  expect(DeploymentEnvironmentUpdateInputV1Schema.parse(input)).toEqual(input);
  const native = projectDeploymentNativeAdmissionV1('deployments.environments.update', input);
  expect(isDeploymentEnvironmentUpdateNativeAdmissionV1(native)).toBe(true);
  expect(native).toMatchObject({ environmentId: input.environmentId,
    inputDigest: computeDeploymentEnvironmentUpdateInputDigestV1(input) });
  expect(projectDeploymentNativeAdmissionV1('deployments.environments.update', { ...input,
    patch: { ...patch, retainPreviousDeployments: 9 } })).not.toEqual(native);
});
