import { describe, expect, it, vi } from 'vitest';
import type { ParsedPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/v2';

const mockDeclaration = vi.hoisted(() => ({ current: null as { manifest: ParsedPluginManifestV2 } | null }));

vi.mock('@/app/plugins/availability/currentDeclaration', () => ({
    resolveCurrentPluginDeclarationTx: vi.fn(async () => mockDeclaration.current),
    hasCurrentPluginDeclarationSelectionTx: vi.fn(async () => Boolean(mockDeclaration.current)),
}));

import { admitTeamCredentialActionDeclarationInTx } from './actionDeclarationAdmission';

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
    kind: 'connected_account' as const,
    target: { kind: 'account' as const, account: { service: railwayService, accountId: 'custodian-acct' } },
};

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
});
