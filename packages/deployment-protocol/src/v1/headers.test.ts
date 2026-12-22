import { expect, it } from 'vitest';

import * as deploymentProtocol from './index.js';

const contentReference = { contentArtifactId: 'artifact', contentHeaderVersion: 1, contentBodyVersion: 1 };

it('opens an Environment header and refuses incomplete preview provenance', () => {
    const header = {
        ...contentReference, v: 1, id: 'environment', serverId: 'home', projectSourceId: 'source', revision: 1,
        owner: { kind: 'account', accountId: 'owner' }, protection: 'nonProduction', purpose: 'standard',
        deployerMode: 'managers', dataEditorMode: 'off', dataAgentAccess: 'read', controllerMachineId: 'machine',
        createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1,
        capabilities: { role: 'manager', read: true, deploy: true, editData: false, manage: true,
            manageBindings: true, manageTargets: true, delete: true },
    };

    expect(deploymentProtocol.DeploymentEnvironmentHeaderV1Schema).toBeDefined();
    expect(deploymentProtocol.DeploymentEnvironmentHeaderV1Schema.parse(header)).toEqual(header);
    expect(deploymentProtocol.DeploymentEnvironmentHeaderV1Schema.safeParse({ ...header, purpose: 'preview' }).success).toBe(false);
});

it('opens a Receipt header and refuses lineage that points to itself', () => {
    const header = {
        ...contentReference, v: 1, id: 'receipt', environmentId: 'environment', targetLinkId: 'target', revision: 1,
        operation: 'deploy', state: 'succeeded', requestKey: 'deployment-request', requestedByAccountId: 'owner',
        actionOperationId: 'deploy-operation', predecessorDeploymentId: 'earlier-receipt', requestedAtMs: 1,
        startedAtMs: 2, settledAtMs: 3,
    };

    expect(deploymentProtocol.DeploymentReceiptHeaderV1Schema).toBeDefined();
    expect(deploymentProtocol.DeploymentReceiptHeaderV1Schema.parse(header)).toEqual(header);
    expect(deploymentProtocol.DeploymentReceiptHeaderV1Schema.safeParse({ ...header, predecessorDeploymentId: header.id }).success).toBe(false);
});

it('opens the exact Domain body and refuses both stale revision and private content in the header', () => {
    const header = {
        ...contentReference, v: 1, id: 'domain', environmentId: 'environment', targetLinkId: 'target', revision: 1,
        state: 'active', createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 2,
    };
    const content = { hostname: 'app.example.test', target: { service: 'web', containerPort: 8080 } };
    const artifact = { artifactId: 'artifact', revision: { headerVersion: 1, bodyVersion: 1 },
        header: { kind: deploymentProtocol.DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, title: 'App' }, body: JSON.stringify(content) };

    expect(deploymentProtocol.DeploymentDomainHeaderV1Schema).toBeDefined();
    const admitted = deploymentProtocol.DeploymentDomainHeaderV1Schema.parse(header);
    expect(deploymentProtocol.DeploymentDomainHeaderV1Schema.safeParse({ ...header, hostname: content.hostname }).success).toBe(false);
    expect(deploymentProtocol.readDeploymentDomainArtifactV1).toBeDefined();
    expect(deploymentProtocol.readDeploymentDomainArtifactV1(admitted, artifact)).toEqual({ ok: true, title: 'App', content });
    expect(deploymentProtocol.readDeploymentDomainArtifactV1(admitted, { ...artifact, revision: { ...artifact.revision, bodyVersion: 2 } }))
        .toMatchObject({ ok: false, error: 'deployment_conflict' });
});

it('keeps an opened legacy Environment binding readable and refuses extra body fields', () => {
    const content = {
        name: 'Staging', retainPreviousDeployments: 3,
        definition: { kind: 'repository', ref: 'main' },
        bindings: [{ purpose: 'variable', name: 'APP_VARIANT', phase: 'runtime', source: { kind: 'value', value: 'blue' } }],
    };
    const artifact = { artifactId: 'artifact', revision: { headerVersion: 1, bodyVersion: 1 },
        header: { kind: deploymentProtocol.DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' }, body: JSON.stringify(content) };

    expect(deploymentProtocol.readDeploymentEnvironmentArtifactV1).toBeDefined();
    expect(deploymentProtocol.readDeploymentEnvironmentArtifactV1(contentReference, artifact)).toEqual({ ok: true, title: 'Staging', content });
    expect(deploymentProtocol.readDeploymentEnvironmentArtifactV1(contentReference, { ...artifact, body: JSON.stringify({ ...content, unrelated: true }) }))
        .toMatchObject({ ok: false, error: 'deployment_content_unavailable' });
});
