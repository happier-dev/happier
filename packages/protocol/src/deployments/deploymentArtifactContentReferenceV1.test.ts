import { DeploymentContentV1Schema, readDeploymentReceiptArtifactV1 } from './deploymentReceiptContentV1.js';
import { DeploymentTargetLinkContentV1Schema, readDeploymentTargetLinkArtifactV1 } from './deploymentTargetLinkContentV1.js';
import { DeploymentEnvironmentContentStoredReadV1Schema, DeploymentEnvironmentContentV1Schema, readDeploymentEnvironmentArtifactV1 } from './deploymentEnvironmentContentV1.js';
import { computeActionInputApprovalDigestV1 } from '../actions/actionInputApprovalDigestV1.js';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from './deploymentActionIdsV1.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { describe, expect, it } from 'vitest';
import { readDeploymentArtifactHeaderV1, readDeploymentArtifactJsonBodyV1 } from './deploymentArtifactContentReferenceV1.js';

describe('opened deployment Artifact identity and content', () => {
  const reference = { contentArtifactId: 'environment-content', contentHeaderVersion: 2, contentBodyVersion: 3 };
  const artifact = { artifactId: reference.contentArtifactId, revision: { headerVersion: 2, bodyVersion: 3 },
    header: { kind: 'deployment-environment.v1', title: 'Staging', excerpt: 'generic Artifact metadata' },
    body: JSON.stringify({ previewProvenance: { private: 'domain parser still required' } }) };
  it('keeps new top-level Environment fields while rejecting them in authored content and rejecting new nested fields', () => {
    const known = { name: 'Staging', retainPreviousDeployments: 1,
      definition: { kind: 'repository', ref: 'main' }, bindings: [] };
    const future = { futureSettings: { options: ['first', null, { enabled: false }] } };
    const open = (body: unknown) => readDeploymentEnvironmentArtifactV1(reference, { ...artifact, body: JSON.stringify(body) });
    expect(open(known)).toMatchObject({ ok: true, content: known });
    expect(open({ ...known, ...future })).toMatchObject({ ok: true, content: { ...known, ...future } });
    expect(DeploymentEnvironmentContentV1Schema.safeParse({ ...known, ...future }).success).toBe(false);
    expect(open({ ...known, ...future, ownServer: { futureSetting: true } }))
      .toMatchObject({ ok: false, error: 'deployment_content_unavailable', failureCause: { phase: 'deployment.artifact.content' } });
  });

  it('projects the retained Environment contract for SDK consumers', () => {
    const schema = projectZodProtocolSchema(DeploymentEnvironmentContentStoredReadV1Schema);
    const stored = { name: 'Staging', retainPreviousDeployments: 1,
      definition: { kind: 'repository', ref: 'main' }, bindings: [], futureSettings: ['retain', null] };
    expect(schema.parse(stored)).toEqual(stored);
    expect(schema.jsonSchema).toMatchObject({
      type: 'object', properties: { name: expect.any(Object), ownServer: expect.any(Object) },
    });
    expect(schema.jsonSchema.additionalProperties).not.toBe(false);
  });

  it('only accepts new top-level fields on stored receipt and target link bodies', () => {
    const receipt = { sourceIntent: { kind: 'stored', document: 'services: {}', contentRevision: 1,
      composeDigest: `sha256:${'a'.repeat(64)}`, profiles: [], services: ['app'] },
      machines: ['builder'], buildMachineId: 'builder', onFailure: 'rollbackAll', images: [], machineResults: [], steps: [] };
    const nativeOrigin = { projectName: 'app', dockerEndpoint: 'docker', workingDirectory: '/app' };
    const extension = { futureSettings: { options: ['first', null] } };
    const document = (kind: string, value: object) => ({ ...artifact, header: { ...artifact.header, kind }, body: JSON.stringify(value) });
    const readReceipt = (value: object) => readDeploymentReceiptArtifactV1(reference, document('deployment-receipt.v1', value));
    const readLink = (value: object) => readDeploymentTargetLinkArtifactV1(reference, document('deployment-target-link.v1', value));
    expect(DeploymentContentV1Schema.safeParse(receipt).success).toBe(true);
    expect(DeploymentContentV1Schema.safeParse({ ...receipt, ...extension }).success).toBe(false);
    expect(DeploymentTargetLinkContentV1Schema.safeParse({ nativeOrigin, ...extension }).success).toBe(false);
    const openedReceipt = readReceipt({ ...receipt, ...extension });
    const openedLink = readLink({ nativeOrigin, ...extension });
    expect(openedReceipt).toMatchObject({ ok: true, content: { ...receipt, ...extension } });
    expect(openedLink).toMatchObject({ ok: true, content: { nativeOrigin, ...extension } });
    const digest = (record: { ok: true; content: unknown } | { ok: false }) => {
      if (!record.ok) throw new Error('Stored content refused');
      return computeActionInputApprovalDigestV1(DEPLOYMENT_DEPLOY_ACTION_ID_V1, record.content);
    };
    const changed = { futureSettings: { options: ['second', null] } };
    expect(digest(openedReceipt)).not.toBe(digest(readReceipt({ ...receipt, ...changed })));
    expect(digest(openedLink)).not.toBe(digest(readLink({ nativeOrigin, ...changed })));
    expect(readReceipt({ ...receipt, reason: 'known platform field', ...extension }).ok).toBe(false);
    expect(readReceipt({ ...receipt, machines: ['builder', 'builder'], ...extension }).ok).toBe(false);
    expect(readReceipt({ ...receipt, sourceIntent: { ...receipt.sourceIntent, ...extension } }).ok).toBe(false);
    expect(readLink({ nativeOrigin: { ...nativeOrigin, ...extension } }).ok).toBe(false);
    expect(readLink({ nativeOrigin, providerEnvironment: { kind: 'native', selection: {} }, ...extension }).ok).toBe(false);
  });

  it('shares exact identity/kind/CAS admission without granting domain meaning to an opened body', () => {
    expect(readDeploymentArtifactHeaderV1(reference, artifact, 'deployment-environment.v1'))
      .toEqual({ ok: true, title: 'Staging' });
    expect(readDeploymentArtifactJsonBodyV1(reference, artifact, 'deployment-environment.v1'))
      .toEqual({ ok: true, title: 'Staging', body: JSON.parse(artifact.body) });
    for (const stale of [{ ...artifact, artifactId: 'other' },
      { ...artifact, revision: { headerVersion: 3, bodyVersion: 3 } },
      { ...artifact, revision: { headerVersion: 2, bodyVersion: 4 } }]) {
      expect(readDeploymentArtifactJsonBodyV1(reference, stale, 'deployment-environment.v1'))
        .toMatchObject({ ok: false, error: 'deployment_conflict', failureCause: { phase: 'deployment.artifact.revision' } });
    }
    for (const [invalid, step] of [[null, 'missing'],
      [{ ...artifact, header: { ...artifact.header, kind: 'deployment-receipt.v1' } }, 'kind'],
      [{ ...artifact, header: { ...artifact.header, title: null } }, 'header'],
      [{ ...artifact, body: '{malformed' }, 'json'], [{ ...artifact, body: null }, 'body']] as const) {
      expect(readDeploymentArtifactJsonBodyV1(reference, invalid, 'deployment-environment.v1'))
        .toMatchObject({ ok: false, error: 'deployment_content_unavailable',
          failureCause: { phase: `deployment.artifact.${step}` } });
    }
  });
});
