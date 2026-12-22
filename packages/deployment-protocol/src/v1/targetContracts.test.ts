import { expect, it } from 'vitest';

import * as deploymentProtocol from './index.js';

it('opens a normalized target and rejects an unknown host Action reference', () => {
    const selector = { type: 'object', properties: {}, additionalProperties: false };
    const target = {
        v: 1, id: 'own-server', source: { kind: 'host', id: 'own-server' }, role: 'runtime', targetKind: 'ownServer',
        title: 'Own server', icon: 'server-outline', targetSchema: selector, linkSchema: selector,
        actions: {
            inspect: { kind: 'host', actionId: 'deployments.environments.get' },
            link: { kind: 'host', actionId: 'deployments.targets.link' },
            deploy: { kind: 'host', actionId: 'deployments.deploy' },
            observe: { kind: 'host', actionId: 'deployments.receipts.get' },
        },
    };

    expect(deploymentProtocol.DeploymentTargetV1Schema).toBeDefined();
    expect(deploymentProtocol.DeploymentTargetV1Schema.parse(target)).toEqual(target);
    expect(deploymentProtocol.DeploymentTargetV1Schema.safeParse({
        ...target, actions: { ...target.actions, inspect: { kind: 'host', actionId: 'invented.action' } },
    }).success).toBe(false);
});

it('preserves ordered Target Link membership and admits only a matching content envelope', () => {
    const metadata = {
        v: 1, id: 'link', environmentId: 'environment', revision: 1,
        role: 'runtime', source: { kind: 'host', id: 'own-server' }, targetKind: 'ownServer', state: 'deployed',
        machines: ['machine-a', 'machine-b'],
        members: [
            { machineId: 'machine-a', installationId: 'installation-a', state: 'active' },
            { machineId: 'machine-b', installationId: 'installation-b', state: 'joining' },
        ],
        createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 2,
    };
    const header = { ...metadata, contentArtifactId: 'artifact', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const record = { ...metadata, content: { t: 'plain', v: {} } };

    expect(deploymentProtocol.DeploymentTargetLinkHeaderV1Schema).toBeDefined();
    expect(deploymentProtocol.DeploymentTargetLinkHeaderV1Schema.parse(header)).toEqual(header);
    expect(deploymentProtocol.DeploymentTargetLinkHeaderV1Schema.safeParse({ ...header, members: [...header.members].reverse() }).success)
        .toBe(false);
    expect(deploymentProtocol.DeploymentTargetLinkV1Schema).toBeDefined();
    expect(deploymentProtocol.DeploymentTargetLinkV1Schema.parse(record)).toEqual(record);
    expect(deploymentProtocol.DeploymentTargetLinkV1Schema.safeParse({
        ...record, content: { t: 'encrypted', v: {} },
    }).success).toBe(false);
});
