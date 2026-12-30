import { afterEach, expect, it } from 'vitest';
import { DeploymentBackupActionInputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
afterEach(async () => { await homes.reset(); });

it('carries requester Account content for an unconfirmed own-Machine backup history read', async () => {
    const serverId = await homes.addHome({ name: 'Backup Home', serverUrl: 'https://backup-action.test',
        serverIdentityId: 'srv_backup_action', accountId: 'owner', currentAccount: true });
    const actionId = 'deployments.backups.history';
    const input = DeploymentBackupActionInputSchemasV1[actionId].parse({ serverId: 'srv_backup_action',
        environmentId: 'environment', expectedRevision: 1, configRevision: 1,
        machineId: 'runtime', installationId: 'installed', targetLinkId: 'target', deploymentId: 'deployment' });
    const history = { kind: 'history', environmentId: input.environmentId, configRevision: 1, history: { entries: [] } };
    const effects: unknown[] = [];
    await answerExternalActionAccountForHome(homes, serverId, { actionId, machineId: 'runtime',
        installationId: 'installed', tokenEpoch: 0, execute: (operand, context) => {
            expect(context.invocation).toMatchObject({ surface: 'ui', caller: { kind: 'host' } });
            effects.push(DeploymentBackupActionInputSchemasV1[actionId].parse(operand));
            return history;
        } });

    const result = await createFrontDoorActionExecute()(actionId, input, {
        surface: 'ui', authority: 'present_user', serverId, expectedAccountId: 'owner',
    });

    expect(result).toEqual({ ok: true, result: history });
    expect(effects).toEqual([input]);
    expect(homes.requestsFor(`/v1/actions/${actionId}/execution-authorization`)).toHaveLength(1);
    expect(homes.requestsFor(`/v1/actions/${actionId}`)).toHaveLength(1);
});

it('sets backups up on the computer that keeps them when another computer controls the Environment', async () => {
    const serverId = await homes.addHome({ name: 'Backup Home', serverUrl: 'https://backup-setup.test',
        serverIdentityId: 'srv_backup_setup', accountId: 'owner', currentAccount: true });
    const actionId = 'deployments.backups.configure';
    const fixture = createDeploymentEnvironmentDetailV1();
    const targetLink = createDeploymentTargetLinkHeaderV1();
    const environment = { ...fixture.environment, controllerMachineId: 'controller', runtimeTargetLinkId: targetLink.id };
    const link = { ...targetLink, environmentId: environment.id, machines: ['runtime'],
        members: [{ machineId: 'runtime', installationId: 'installed', state: 'active' as const }] };
    homes.answer(serverId, `GET /v1/deployments/environments/${environment.id}`, {
        body: { ok: true, environment, targetLinks: [link] } });
    const input = DeploymentActionInputSchemasV1[actionId].parse({ serverId: 'srv_backup_setup', environmentId: environment.id,
        expectedRevision: environment.revision, intent: 'test', configuration: { configRevision: 1, occurrenceId: 'nightly',
            destinationRef: { pluginId: 'happier.backup.local', localId: 'local' }, config: { path: '/backups' }, credentialBindings: [],
            sources: [{ kind: 'dump', sourceId: 'db', service: 'db', consistency: 'logical' }],
            ownership: { environmentId: environment.id, prefix: '' } } });
    await answerExternalActionAccountForHome(homes, serverId, { actionId, machineId: 'runtime', installationId: 'installed',
        additionalMachines: [{ machineId: 'controller', installationId: 'controller-installed' }], tokenEpoch: 0,
        execute: () => ({ kind: 'notNeeded', environmentId: environment.id, revision: environment.revision }) });

    const result = await createFrontDoorActionExecute().confirmed(actionId, input, {
        surface: 'ui', authority: 'present_user', serverId, expectedAccountId: 'owner',
    });

    expect(result).toMatchObject({ ok: true });
    const admissions = homes.requestsFor(`/v1/actions/${actionId}/execution-authorization`).map(record =>
        ExternalActionExecutionAuthorizationRequestV1Schema.parse(record.input).envelope.target);
    expect(admissions).toEqual([{ kind: 'machine', machineId: 'runtime' }]);
});
