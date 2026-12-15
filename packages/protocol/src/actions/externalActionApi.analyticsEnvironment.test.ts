import { describe, expect, it } from 'vitest';
import { projectExternalActionDeploymentMetadataEnvelopeEnvironmentIdV1,
  projectExternalActionDeploymentMetadataEnvironmentIdV1 } from './externalActionApi.js';
import { getActionSpec, listActionSpecs } from './actionSpecs.js';
import { DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';

const analytics = DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1;
const address = { serverId: 'srv_home', environmentId: 'env_queried' };
const query = { operation: 'trend', input: { ...address, since: 1, until: 2, bucketMs: 1 } };

describe('hosted Analytics Environment admission', () => {
  it('projects the queried Environment from the operation input in plain and sealed requests', () => {
    expect(projectExternalActionDeploymentMetadataEnvironmentIdV1(analytics, query)).toBe('env_queried');
    // A top-level operand is not the query's Environment address.
    expect(() => projectExternalActionDeploymentMetadataEnvironmentIdV1(analytics, { environmentId: 'env_other' })).toThrow();
    expect(() => projectExternalActionDeploymentMetadataEnvironmentIdV1(analytics, { operation: 'trend', input: {} })).toThrow();
    const sealed = (deploymentMetadataEnvironmentId?: string) => ({ v: 2, requestId: 'request', target: { kind: 'machine', machineId: 'machine' },
      ...(deploymentMetadataEnvironmentId === undefined ? {} : { deploymentMetadataEnvironmentId }) }) as unknown as
      Parameters<typeof projectExternalActionDeploymentMetadataEnvelopeEnvironmentIdV1>[0]['envelope'];
    expect(projectExternalActionDeploymentMetadataEnvelopeEnvironmentIdV1({ actionId: analytics, envelope: sealed('env_queried') }))
      .toBe('env_queried');
    expect(() => projectExternalActionDeploymentMetadataEnvelopeEnvironmentIdV1({ actionId: analytics, envelope: sealed() })).toThrow();
  });

  it('keeps existing Environment projections and the bare receipt lookup unchanged', () => {
    expect(projectExternalActionDeploymentMetadataEnvironmentIdV1('deployments.receipts.list', address)).toBe('env_queried');
    expect(projectExternalActionDeploymentMetadataEnvironmentIdV1('deployments.receipts.get',
      { serverId: 'srv_home', deploymentId: 'receipt' })).toBeUndefined();
    expect(projectExternalActionDeploymentMetadataEnvironmentIdV1('deployments.environments.analytics.export', {
      operation: 'export', input: address })).toBeUndefined();
  });

  it('declares only distinct read Actions as Environment-scoped dependent reads', () => {
    expect(getActionSpec(analytics).environmentScopedReads).toEqual([
      'deployments.environments.get', 'deployments.receipts.list', 'deployments.receipts.get', 'artifact.get',
    ]);
    for (const spec of listActionSpecs()) {
      for (const read of spec.environmentScopedReads ?? []) {
        expect(read, spec.id).not.toBe(spec.id);
        expect(getActionSpec(read).sideEffectClass, `${spec.id} → ${read}`).toBe('read');
      }
    }
  });
});
