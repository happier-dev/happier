import { expect, it } from 'vitest';

import * as deploymentProtocol from './index.js';

it('opens an Environment record and keeps its plain body distinct from sealed content', () => {
    const environment = {
        v: 1, id: 'environment', serverId: 'home', projectSourceId: 'source', revision: 1,
        owner: { kind: 'account', accountId: 'owner' }, protection: 'nonProduction', purpose: 'standard',
        deployerMode: 'managers', dataEditorMode: 'off', dataAgentAccess: 'read', controllerMachineId: 'machine',
        createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1,
        capabilities: { role: 'manager', read: true, deploy: true, editData: false, manage: true,
            manageBindings: true, manageTargets: true, delete: true },
        content: { t: 'plain', v: {
            name: 'Staging', retainPreviousDeployments: 3, definition: { kind: 'repository', ref: 'main' }, bindings: [],
        } },
    };

    expect(deploymentProtocol.DeploymentEnvironmentV1Schema).toBeDefined();
    expect(deploymentProtocol.DeploymentEnvironmentV1Schema.parse(environment)).toEqual(environment);
    expect(deploymentProtocol.DeploymentEnvironmentV1Schema.safeParse({
        ...environment, content: { t: 'encrypted', v: environment.content.v },
    }).success).toBe(false);
});

it('preserves a stored receipt envelope and rejects a predecessor that points to itself', () => {
    const receipt = {
        v: 1, id: 'receipt', environmentId: 'environment', targetLinkId: 'target', revision: 1,
        operation: 'deploy', state: 'succeeded', requestKey: 'deployment-request', requestedByAccountId: 'owner',
        actionOperationId: 'deploy-operation', predecessorDeploymentId: 'earlier-receipt',
        requestedAtMs: 1, startedAtMs: 2, settledAtMs: 3, content: { t: 'encrypted', c: 'opaque-content' },
    };

    expect(deploymentProtocol.DeploymentV1Schema).toBeDefined();
    expect(deploymentProtocol.DeploymentV1Schema.parse(receipt)).toEqual(receipt);
    expect(deploymentProtocol.DeploymentV1Schema.safeParse({ ...receipt, predecessorDeploymentId: receipt.id }).success).toBe(false);
});
