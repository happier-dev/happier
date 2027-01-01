import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import {
  createMachineFixture,
  createMachineReadBatchResponseFixture,
  createPlainMachineRowFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { DEPLOYMENT_BACKUP_INVENTORY_ACTION_ID_V1 as ACTION_ID } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { standardCleanup } from '@/dev/testkit';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
const execute = createFrontDoorActionExecute();
const { storage } = await import('@/sync/domains/state/storageStore');

beforeEach(() => homes.reset());
afterEach(async () => {
  await standardCleanup();
});

async function setupDeploymentInventoryHome(name: string, options?: Readonly<{
  publishOwnMachine?: boolean;
  publishForeignMachine?: boolean;
  staleInstallationId?: string;
  readBatchReturnsNull?: boolean;
}>) {
  const serverIdentityId = `srv_own_custody_${name}`;
  const serverId = await homes.addHome({
    name: `Own custody ${name}`,
    serverUrl: `https://own-custody-${name}.test`,
    serverIdentityId,
    accountId: 'owner',
    currentAccount: true,
    accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId: 'owner' };
  storage.getState().activateProfileScope(scope);
  const environment = createDeploymentEnvironmentHeaderV1({ serverId: serverIdentityId });
  const machineId = environment.controllerMachineId;
  const installationId = 'inst-own-1';
  homes.answer(serverId, `/v1/deployments/environments/${environment.id}`, {
    body: { ok: true, environment, targetLinks: [] },
  });
  const boundary = await answerExternalActionAccountForHome(homes, serverId, {
    machineId,
    installationId,
    actionId: ACTION_ID,
    tokenEpoch: 0,
    requesterInvocation: 'required',
    execute: () => ({
      kind: 'inventory',
      environmentId: environment.id,
      configRevision: 1,
      repositoryId: 'a'.repeat(64),
      snapshots: [],
    }),
  });
  const ownRow = {
    ...createPlainMachineRowFixture({
      id: machineId,
      accountId: scope.accountId,
      machine: createMachineFixture({
        id: machineId,
        active: true,
        activeAt: Date.now(),
        installationId,
        installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
        access: {
          role: 'manage',
          custodian: { accountId: scope.accountId, displayName: 'Owner' },
          resourceMode: 'plain',
          accessState: 'ready',
        },
      }),
    }),
    installationId,
    installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
  };
  homes.answer(serverId, 'POST /v1/machines/read-batch', {
    select: async (body) => ({
      body: await createMachineReadBatchResponseFixture(body, (id) => {
        if (options?.readBatchReturnsNull) return null;
        return id === ownRow.id ? ownRow : null;
      }).json(),
    }),
  });
  if (options?.publishOwnMachine) {
    await publishMachineInventoryForTest(scope, [
      createMachineFixture({
        id: machineId,
        active: true,
        activeAt: Date.now(),
        storageMode: 'plain',
        installationId: options.staleInstallationId ?? installationId,
        installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
        access: {
          role: 'manage',
          custodian: { accountId: scope.accountId, displayName: 'Owner' },
          resourceMode: 'plain',
          accessState: 'ready',
        },
      }),
    ]);
  }
  if (options?.publishForeignMachine) {
    await publishMachineInventoryForTest(scope, [
      createMachineFixture({
        id: machineId,
        active: true,
        activeAt: Date.now(),
        storageMode: 'plain',
        installationId,
        installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey,
        access: {
          role: 'use',
          custodian: { accountId: 'other-account', displayName: 'Other' },
          resourceMode: 'plain',
          accessState: 'ready',
        },
      }),
    ]);
  }
  const input = {
    serverId,
    environmentId: environment.id,
    expectedRevision: 1,
    machineId,
    installationId,
    targetLinkId: 'target-link',
    deploymentId: 'deployment-a',
    configRevision: 1,
  };
  const context = {
    surface: 'ui' as const,
    authority: 'present_user' as const,
    actionCaller: { kind: 'host' as const },
    serverId,
    expectedAccountId: scope.accountId,
    actionRequestId: `req-${name}`,
  };
  return { input, context };
}

it('reuses settled own-Machine custody for UI deployment actions with params.invocation with 0 /v1/machines/read-batch calls while keeping /execution-authorization live', async () => {
  const { input, context } = await setupDeploymentInventoryHome('settled', { publishOwnMachine: true });
  const result = await execute(ACTION_ID, input, context);
  expect(result).toMatchObject({ ok: true, result: { kind: 'inventory', environmentId: input.environmentId } });
  expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(0);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}/execution-authorization`)).toHaveLength(1);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}`)).toHaveLength(1);
});

it('fetches /v1/machines/read-batch when the target Machine is not settled in local own-Machine inventory', async () => {
  const { input, context } = await setupDeploymentInventoryHome('unknown', { publishOwnMachine: false });
  const result = await execute(ACTION_ID, input, context);
  expect(result).toMatchObject({ ok: true, result: { kind: 'inventory', environmentId: input.environmentId } });
  expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(1);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}/execution-authorization`)).toHaveLength(1);
});

it('never bypasses /v1/machines/read-batch for a non-own (cross-account) Machine and fails closed when withdrawn', async () => {
  const { input, context } = await setupDeploymentInventoryHome('foreign', {
    publishForeignMachine: true,
    readBatchReturnsNull: true,
  });
  const result = await execute(ACTION_ID, input, context);
  expect(result).toMatchObject({ ok: false, errorCode: 'access_denied', effectAttempted: false });
  expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(1);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}/execution-authorization`)).toHaveLength(0);
});

it('fails closed at live /execution-authorization when local own-Machine installationId is stale/rotated', async () => {
  const { input, context } = await setupDeploymentInventoryHome('rotated', {
    publishOwnMachine: true,
    staleInstallationId: 'inst-stale-rotated',
  });
  const result = await execute(ACTION_ID, input, context);
  expect(result).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
  expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(0);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}/execution-authorization`)).toHaveLength(1);
  expect(homes.requestsFor(`/v1/actions/${ACTION_ID}`)).toHaveLength(0);
});
