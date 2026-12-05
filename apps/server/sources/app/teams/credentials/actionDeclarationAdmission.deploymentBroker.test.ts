import { describe, expect, it, vi } from 'vitest';
import type { ParsedPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import type { TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';

const mockDeclaration = vi.hoisted(() => ({ current: null as { manifest: ParsedPluginManifestV2 } | null }));

vi.mock('@/app/plugins/availability/currentDeclaration', () => ({
    resolveCurrentPluginDeclarationTx: vi.fn(async () => mockDeclaration.current),
    hasCurrentPluginDeclarationSelectionTx: vi.fn(async () => Boolean(mockDeclaration.current)),
}));

import { admitTeamCredentialActionDeclarationInTx } from './actionDeclarationAdmission';
import { MANAGED_DELETE_ACTION_ID_V1, MANAGED_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';

const railwayService = { pluginId: 'happier.machine.railway', localId: 'railway-account' };

const manifest = {
    id: 'happier.deploy.railway',
    version: '1.0.0',
    hostAccess: {
        required: [{
            id: 'railway-manage',
            capability: 'connectedAccounts',
            scope: { operations: ['use'], serviceRefs: [railwayService] },
        }],
        optional: [],
    },
    contributes: {
        actions: [
            { id: 'targets-deploy-v1', hostAccess: ['railway-manage'] },
            { id: 'targets-create-v1', hostAccess: ['railway-manage'] },
            { id: 'targets-inspect-v1', readOnly: true, hostAccess: ['railway-manage'] },
            { id: 'targets-observe-v1', readOnly: true, hostAccess: ['railway-manage'] },
            { id: 'build-logs-read', readOnly: true, hostAccess: ['railway-manage'] },
            { id: 'domains-add', hostAccess: ['railway-manage'] },
            { id: 'domains-remove', hostAccess: ['railway-manage'] },
            { id: 'target-options-read', readOnly: true, hostAccess: ['railway-manage'] },
            { id: 'undeclared-side-action', hostAccess: ['railway-manage'] },
        ],
        deploymentTargets: [{
            id: 'railway',
            role: 'runtime',
            targetKind: 'railway',
            actions: {
                inspect: 'targets-inspect-v1',
                observe: 'targets-observe-v1',
                deploy: 'targets-deploy-v1',
                create: 'targets-create-v1',
                logs: { build: 'build-logs-read' },
                domains: { add: 'domains-add', remove: 'domains-remove' },
            },
        }],
        inputTypes: [{
            id: 'railway-project',
            title: 'Railway project',
            semantic: 'railwayProject',
            valueSchema: { type: 'string' },
            options: { resource: 'target-options' },
        }],
        resources: [{
            id: 'target-options',
            source: 'dynamic',
            kind: 'config',
            scope: 'global',
            contentType: 'application/json',
            optionsAction: 'target-options-read',
        }],
        systemTools: [],
    },
} as unknown as ParsedPluginManifestV2;

const source = {
    v: 1,
    kind: 'connected_account',
    target: { kind: 'account', account: { service: railwayService, accountId: 'custodian-acct' } },
    credentialIncarnation: 'railway-credential-v1',
} satisfies TeamCredentialSourceBindingV1;

it('admits declared managed broker roles without lending Delete authority to Inspect', async () => {
    const managedManifest = {
        ...manifest,
        contributes: {
            ...manifest.contributes,
            machineProvisioners: [{ actions: { inspect: 'targets-inspect-v1', destroy: 'targets-deploy-v1' },
                reconciliation: { action: 'targets-observe-v1' } }],
        },
    } as unknown as ParsedPluginManifestV2;
    mockDeclaration.current = { manifest: managedManifest };
    const admit = (rootActionId: string, localId: string) => admitTeamCredentialActionDeclarationInTx({} as never, {
        accountId: 'custodian',
        machineId: 'broker-machine',
        consumer: { kind: 'action_operation', operationId: 'managed-op', pluginVersion: manifest.version,
            actionId: `${manifest.id}/actions/${localId}`,
            purpose: { consumer: { pluginId: manifest.id, localId }, purpose: 'railway-manage' } },
        rootActionId,
        pluginVersion: manifest.version,
        source,
        preparedDeclaration: mockDeclaration.current as never,
    });

    await expect(admit(MANAGED_INSPECT_ACTION_ID_V1, 'targets-observe-v1')).resolves.toMatchObject({ ok: true });
    await expect(admit(MANAGED_DELETE_ACTION_ID_V1, 'targets-deploy-v1')).resolves.toMatchObject({ ok: true });
    await expect(admit(MANAGED_INSPECT_ACTION_ID_V1, 'targets-deploy-v1')).resolves.toEqual({ ok: false, reason: 'action_not_declared' });
});

describe('admitTeamCredentialActionDeclarationInTx for deployments.* reviewed children', () => {
    it('admits deployments.deploy and deployments.targets.link reviewed children declared in deploymentTargets', async () => {
        mockDeclaration.current = { manifest };
        const deployConsumer = {
            kind: 'action_operation' as const,
            operationId: 'op-1',
            actionId: 'happier.deploy.railway/actions/targets-deploy-v1',
            pluginVersion: '1.0.0',
            purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: 'targets-deploy-v1' }, purpose: 'railway-manage' },
        };
        const deployAdmitted = await admitTeamCredentialActionDeclarationInTx({} as never, {
            accountId: 'custodian',
            machineId: 'broker-machine',
            consumer: deployConsumer,
            rootActionId: 'deployments.deploy',
            admittedReviewedChildActionId: deployConsumer.actionId,
            pluginVersion: '1.0.0',
            source,
            preparedDeclaration: mockDeclaration.current as never,
        });
        expect(deployAdmitted.ok).toBe(true);

        const createConsumer = {
            kind: 'action_operation' as const,
            operationId: 'op-2',
            actionId: 'happier.deploy.railway/actions/targets-create-v1',
            pluginVersion: '1.0.0',
            purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: 'targets-create-v1' }, purpose: 'railway-manage' },
        };
        const createAdmitted = await admitTeamCredentialActionDeclarationInTx({} as never, {
            accountId: 'custodian',
            machineId: 'broker-machine',
            consumer: createConsumer,
            rootActionId: 'deployments.targets.link',
            admittedReviewedChildActionId: createConsumer.actionId,
            pluginVersion: '1.0.0',
            source,
            preparedDeclaration: mockDeclaration.current as never,
        });
        expect(createAdmitted.ok).toBe(true);
    });

    it('refuses undeclared or mismatched plugin actions under deployments.deploy with action_not_declared', async () => {
        mockDeclaration.current = { manifest };
        const undeclaredConsumer = {
            kind: 'action_operation' as const,
            operationId: 'op-3',
            actionId: 'happier.deploy.railway/actions/undeclared-side-action',
            pluginVersion: '1.0.0',
            purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: 'undeclared-side-action' }, purpose: 'railway-manage' },
        };
        const undeclaredResult = await admitTeamCredentialActionDeclarationInTx({} as never, {
            accountId: 'custodian',
            machineId: 'broker-machine',
            consumer: undeclaredConsumer,
            rootActionId: 'deployments.deploy',
            admittedReviewedChildActionId: undeclaredConsumer.actionId,
            pluginVersion: '1.0.0',
            source,
            preparedDeclaration: mockDeclaration.current as never,
        });
        expect(undeclaredResult).toEqual({ ok: false, reason: 'action_not_declared' });

        // Mismatched admittedReviewedChildActionId is also refused.
        const deployConsumer = {
            kind: 'action_operation' as const,
            operationId: 'op-4',
            actionId: 'happier.deploy.railway/actions/targets-deploy-v1',
            pluginVersion: '1.0.0',
            purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: 'targets-deploy-v1' }, purpose: 'railway-manage' },
        };
        const mismatchResult = await admitTeamCredentialActionDeclarationInTx({} as never, {
            accountId: 'custodian',
            machineId: 'broker-machine',
            consumer: deployConsumer,
            rootActionId: 'deployments.deploy',
            admittedReviewedChildActionId: 'happier.deploy.railway/actions/other',
            pluginVersion: '1.0.0',
            source,
            preparedDeclaration: mockDeclaration.current as never,
        });
        expect(mismatchResult).toEqual({ ok: false, reason: 'action_not_declared' });
    });

    it('action.options.resolve admits only explicitly declared optionsAction and refuses logs/observe/inspect', async () => {
        mockDeclaration.current = { manifest };
        const optionsConsumer = {
            kind: 'action_operation' as const,
            operationId: 'op-opt-1',
            actionId: 'happier.deploy.railway/actions/target-options-read',
            pluginVersion: '1.0.0',
            purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: 'target-options-read' }, purpose: 'railway-manage' },
        };
        const optionsAdmitted = await admitTeamCredentialActionDeclarationInTx({} as never, {
            accountId: 'custodian',
            machineId: 'broker-machine',
            consumer: optionsConsumer,
            rootActionId: 'action.options.resolve',
            pluginVersion: '1.0.0',
            source,
            preparedDeclaration: mockDeclaration.current as never,
        });
        expect(optionsAdmitted.ok).toBe(true);

        // deployments.environments.update with matching reviewed child also admits declared optionsAction.
        const updateOptionsAdmitted = await admitTeamCredentialActionDeclarationInTx({} as never, {
            accountId: 'custodian',
            machineId: 'broker-machine',
            consumer: optionsConsumer,
            rootActionId: 'deployments.environments.update',
            admittedReviewedChildActionId: optionsConsumer.actionId,
            pluginVersion: '1.0.0',
            source,
            preparedDeclaration: mockDeclaration.current as never,
        });
        expect(updateOptionsAdmitted.ok).toBe(true);

        // Other readOnly actions (build-logs-read, targets-observe-v1, targets-inspect-v1) MUST be refused under action.options.resolve!
        for (const forbiddenLocalId of ['build-logs-read', 'targets-observe-v1', 'targets-inspect-v1']) {
            const forbidden = await admitTeamCredentialActionDeclarationInTx({} as never, {
                accountId: 'custodian',
                machineId: 'broker-machine',
                consumer: {
                    kind: 'action_operation' as const,
                    operationId: `op-forbid-${forbiddenLocalId}`,
                    actionId: `happier.deploy.railway/actions/${forbiddenLocalId}`,
                    pluginVersion: '1.0.0',
                    purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: forbiddenLocalId }, purpose: 'railway-manage' },
                },
                rootActionId: 'action.options.resolve',
                pluginVersion: '1.0.0',
                source,
                preparedDeclaration: mockDeclaration.current as never,
            });
            expect(forbidden, forbiddenLocalId).toEqual({ ok: false, reason: 'action_not_declared' });
        }
    });

    it('admits declared optionsAction under matching deployment roots and direct same-plugin roots (without reviewedChild), while refusing non-options, non-deployment plugins, and cross-plugin roots', async () => {
        mockDeclaration.current = { manifest };
        const optionsConsumer = {
            kind: 'action_operation' as const,
            operationId: 'op-opt-child-1',
            actionId: 'happier.deploy.railway/actions/target-options-read',
            pluginVersion: '1.0.0',
            purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: 'target-options-read' }, purpose: 'railway-manage' },
        };

        // Live shape: deployments.targets.link / deployments.environments.create / deployments.targets.check
        // send admittedReviewedChildActionId = undefined on target-options-read broker opens.
        for (const rootActionId of ['deployments.targets.link', 'deployments.environments.create', 'deployments.targets.check']) {
            await expect(admitTeamCredentialActionDeclarationInTx({} as never, {
                accountId: 'custodian',
                machineId: 'broker-machine',
                consumer: optionsConsumer,
                rootActionId,
                pluginVersion: '1.0.0',
                source,
                preparedDeclaration: mockDeclaration.current as never,
            }), rootActionId).resolves.toMatchObject({ ok: true });
        }

        // Direct same-plugin root action admits target-options-read.
        await expect(admitTeamCredentialActionDeclarationInTx({} as never, {
            accountId: 'custodian',
            machineId: 'broker-machine',
            consumer: optionsConsumer,
            rootActionId: 'happier.deploy.railway/actions/targets-create-v1',
            pluginVersion: '1.0.0',
            source,
            preparedDeclaration: mockDeclaration.current as never,
        })).resolves.toMatchObject({ ok: true });

        // Security invariant: non-options readOnly actions MUST remain refused under deployments.targets.link.
        for (const forbiddenLocalId of ['build-logs-read', 'targets-observe-v1', 'targets-inspect-v1']) {
            await expect(admitTeamCredentialActionDeclarationInTx({} as never, {
                accountId: 'custodian',
                machineId: 'broker-machine',
                consumer: {
                    kind: 'action_operation' as const,
                    operationId: `op-link-forbid-${forbiddenLocalId}`,
                    actionId: `happier.deploy.railway/actions/${forbiddenLocalId}`,
                    pluginVersion: '1.0.0',
                    purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: forbiddenLocalId }, purpose: 'railway-manage' },
                },
                rootActionId: 'deployments.targets.link',
                pluginVersion: '1.0.0',
                source,
                preparedDeclaration: mockDeclaration.current as never,
            }), forbiddenLocalId).resolves.toEqual({ ok: false, reason: 'action_not_declared' });
        }

        // Security invariant: cross-plugin direct root MUST NOT admit target-options-read.
        await expect(admitTeamCredentialActionDeclarationInTx({} as never, {
            accountId: 'custodian',
            machineId: 'broker-machine',
            consumer: optionsConsumer,
            rootActionId: 'happier.deploy.vercel/actions/project-create',
            pluginVersion: '1.0.0',
            source,
            preparedDeclaration: mockDeclaration.current as never,
        })).resolves.toEqual({ ok: false, reason: 'action_not_declared' });

        // Security invariant: a plugin without a matching deploymentTarget role MUST NOT be admitted under deployments.targets.link.
        mockDeclaration.current = { manifest: { ...manifest, contributes: { ...manifest.contributes, deploymentTargets: [] } } };
        await expect(admitTeamCredentialActionDeclarationInTx({} as never, {
            accountId: 'custodian',
            machineId: 'broker-machine',
            consumer: optionsConsumer,
            rootActionId: 'deployments.targets.link',
            pluginVersion: '1.0.0',
            source,
            preparedDeclaration: mockDeclaration.current as never,
        })).resolves.toEqual({ ok: false, reason: 'action_not_declared' });
    });

    it('admits declared observe role under deployments.receipts.observe and refuses mutating or undeclared actions', async () => {
        mockDeclaration.current = { manifest };
        const observeConsumer = {
            kind: 'action_operation' as const,
            operationId: 'op-receipt-observe',
            actionId: 'happier.deploy.railway/actions/targets-observe-v1',
            pluginVersion: '1.0.0',
            purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: 'targets-observe-v1' }, purpose: 'railway-manage' },
        };
        await expect(admitTeamCredentialActionDeclarationInTx({} as never, {
            accountId: 'custodian',
            machineId: 'broker-machine',
            consumer: observeConsumer,
            rootActionId: 'deployments.receipts.observe',
            admittedReviewedChildActionId: observeConsumer.actionId,
            pluginVersion: '1.0.0',
            source,
            preparedDeclaration: mockDeclaration.current as never,
        })).resolves.toMatchObject({ ok: true });

        for (const forbiddenLocalId of ['targets-deploy-v1', 'targets-create-v1', 'undeclared-side-action']) {
            const forbiddenActionId = `happier.deploy.railway/actions/${forbiddenLocalId}`;
            await expect(admitTeamCredentialActionDeclarationInTx({} as never, {
                accountId: 'custodian',
                machineId: 'broker-machine',
                consumer: {
                    kind: 'action_operation' as const,
                    operationId: `op-receipt-observe-forbid-${forbiddenLocalId}`,
                    actionId: forbiddenActionId,
                    pluginVersion: '1.0.0',
                    purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: forbiddenLocalId }, purpose: 'railway-manage' },
                },
                rootActionId: 'deployments.receipts.observe',
                admittedReviewedChildActionId: forbiddenActionId,
                pluginVersion: '1.0.0',
                source,
                preparedDeclaration: mockDeclaration.current as never,
            }), forbiddenLocalId).resolves.toEqual({ ok: false, reason: 'action_not_declared' });
        }
    });

    it('admits declared domains.remove under deployments.teardown and refuses domains.add or deploy', async () => {
        mockDeclaration.current = { manifest };
        const removeConsumer = {
            kind: 'action_operation' as const,
            operationId: 'op-teardown-domain-remove',
            actionId: 'happier.deploy.railway/actions/domains-remove',
            pluginVersion: '1.0.0',
            purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: 'domains-remove' }, purpose: 'railway-manage' },
        };
        await expect(admitTeamCredentialActionDeclarationInTx({} as never, {
            accountId: 'custodian',
            machineId: 'broker-machine',
            consumer: removeConsumer,
            rootActionId: 'deployments.teardown',
            admittedReviewedChildActionId: removeConsumer.actionId,
            pluginVersion: '1.0.0',
            source,
            preparedDeclaration: mockDeclaration.current as never,
        })).resolves.toMatchObject({ ok: true });

        for (const forbiddenLocalId of ['domains-add', 'targets-deploy-v1', 'undeclared-side-action']) {
            const forbiddenActionId = `happier.deploy.railway/actions/${forbiddenLocalId}`;
            await expect(admitTeamCredentialActionDeclarationInTx({} as never, {
                accountId: 'custodian',
                machineId: 'broker-machine',
                consumer: {
                    kind: 'action_operation' as const,
                    operationId: `op-teardown-forbid-${forbiddenLocalId}`,
                    actionId: forbiddenActionId,
                    pluginVersion: '1.0.0',
                    purpose: { consumer: { pluginId: 'happier.deploy.railway', localId: forbiddenLocalId }, purpose: 'railway-manage' },
                },
                rootActionId: 'deployments.teardown',
                admittedReviewedChildActionId: forbiddenActionId,
                pluginVersion: '1.0.0',
                source,
                preparedDeclaration: mockDeclaration.current as never,
            }), forbiddenLocalId).resolves.toEqual({ ok: false, reason: 'action_not_declared' });
        }
    });
});
