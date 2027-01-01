import { afterEach, beforeEach, expect, it } from 'vitest';
import { ProvisionersCheckBatchInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { standardCleanup } from '@/dev/testkit';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { executeManagedMachineNativeAction } = await import('./managedMachineOrigination');
const { storage } = await import('@/sync/domains/state/storageStore');

beforeEach(() => homes.reset());
afterEach(async () => {
  await standardCleanup();
});

it('reuses settled own-controller machine custody for machines.provisioners.list and machines.provisioners.check with zero /v1/machines/read-batch calls', async () => {
  const serverId = await homes.addHome({
    name: 'Provisioner own controller',
    serverUrl: 'https://provisioner-own-controller-ph4b.test',
    serverIdentityId: 'srv_provisioner_own_ph4b',
    accountId: 'account-owner',
    currentAccount: true,
    accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId: 'account-owner' };
  storage.getState().activateProfileScope(scope);
  const controller = { machineId: 'ctrl-1', installationId: 'inst-1' };
  const contribution = { pluginId: 'acme.compute', localId: 'vm' };

  const listBoundary = await answerExternalActionAccountForHome(homes, serverId, {
    machineId: controller.machineId,
    installationId: controller.installationId,
    actionId: 'machines.provisioners.list',
    tokenEpoch: 0,
    requesterInvocation: 'optional',
    execute: () => ({ controller, provisioners: [] }),
  });
  await answerExternalActionAccountForHome(homes, serverId, {
    machineId: controller.machineId,
    installationId: controller.installationId,
    actionId: 'machines.provisioners.check',
    tokenEpoch: 0,
    requesterInvocation: 'optional',
    execute: (input) => {
      const parsed = ProvisionersCheckBatchInputV1Schema.parse(input);
      return { checks: parsed.contributions.map(() => ({ ok: true, result: { available: true } })) };
    },
  });

  const ownRow = {
    ...createPlainMachineRowFixture({
      id: controller.machineId,
      accountId: scope.accountId,
      machine: createMachineFixture({
        id: controller.machineId,
        active: true,
        activeAt: Date.now(),
        installationId: controller.installationId,
        installationMlDsa65PublicKey: listBoundary.machine.installationMlDsa65PublicKey,
        access: {
          role: 'manage',
          custodian: { accountId: scope.accountId, displayName: 'Owner' },
          resourceMode: 'plain',
          accessState: 'ready',
        },
      }),
    }),
    installationId: controller.installationId,
    installationMlDsa65PublicKey: listBoundary.machine.installationMlDsa65PublicKey,
  };
  await publishMachineInventoryForTest(scope, [
    createMachineFixture({
      id: controller.machineId,
      active: true,
      activeAt: Date.now(),
      storageMode: 'plain',
      installationId: controller.installationId,
      installationMlDsa65PublicKey: listBoundary.machine.installationMlDsa65PublicKey,
      access: {
        role: 'manage',
        custodian: { accountId: scope.accountId, displayName: 'Owner' },
        resourceMode: 'plain',
        accessState: 'ready',
      },
    }),
  ]);
  homes.answer(serverId, 'POST /v1/machines/read-batch', {
    select: async (body) => ({
      body: await createMachineReadBatchResponseFixture(body, (id) => (id === ownRow.id ? ownRow : null)).json(),
    }),
  });

  const account = await captureLazyActionAccountContext(serverId);
  try {
    const listed = await executeManagedMachineNativeAction({
      account,
      actionId: 'machines.provisioners.list',
      input: { homeId: 'srv_provisioner_own_ph4b', controller },
      context: { surface: 'ui', authority: 'present_user', actionRequestId: 'req-list-1' },
    });
    expect(listed.ok).toBe(true);

    const checked = await executeManagedMachineNativeAction({
      account,
      actionId: 'machines.provisioners.check',
      input: { homeId: 'srv_provisioner_own_ph4b', controller, contributions: [contribution] },
      context: { surface: 'ui', authority: 'present_user', actionRequestId: 'req-check-1' },
    });
    expect(checked.ok).toBe(true);
  } finally {
    account.dispose();
  }

  expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(0);
});

it('still reads fresh Home custody via /v1/machines/read-batch when the own controller installationMlDsa65PublicKey is absent from local store', async () => {
  const serverId = await homes.addHome({
    name: 'Provisioner unsettled controller',
    serverUrl: 'https://provisioner-unsettled-controller-ph4b.test',
    serverIdentityId: 'srv_provisioner_unsettled_ph4b',
    accountId: 'account-owner',
    currentAccount: true,
    accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId: 'account-owner' };
  storage.getState().activateProfileScope(scope);
  const controller = { machineId: 'ctrl-unsettled', installationId: 'inst-unsettled' };

  const listBoundary = await answerExternalActionAccountForHome(homes, serverId, {
    machineId: controller.machineId,
    installationId: controller.installationId,
    actionId: 'machines.provisioners.list',
    tokenEpoch: 0,
    requesterInvocation: 'optional',
    execute: () => ({ controller, provisioners: [] }),
  });

  const ownRow = {
    ...createPlainMachineRowFixture({
      id: controller.machineId,
      accountId: scope.accountId,
      machine: createMachineFixture({
        id: controller.machineId,
        active: true,
        activeAt: Date.now(),
        installationId: controller.installationId,
        installationMlDsa65PublicKey: listBoundary.machine.installationMlDsa65PublicKey,
        access: {
          role: 'manage',
          custodian: { accountId: scope.accountId, displayName: 'Owner' },
          resourceMode: 'plain',
          accessState: 'ready',
        },
      }),
    }),
    installationId: controller.installationId,
    installationMlDsa65PublicKey: listBoundary.machine.installationMlDsa65PublicKey,
  };
  // Local store lacks installationMlDsa65PublicKey -> must fall back to fresh /v1/machines/read-batch.
  await publishMachineInventoryForTest(scope, [
    createMachineFixture({
      id: controller.machineId,
      active: true,
      activeAt: Date.now(),
      storageMode: 'plain',
      installationId: controller.installationId,
      installationMlDsa65PublicKey: null,
      access: {
        role: 'manage',
        custodian: { accountId: scope.accountId, displayName: 'Owner' },
        resourceMode: 'plain',
        accessState: 'ready',
      },
    }),
  ]);
  homes.answer(serverId, 'POST /v1/machines/read-batch', {
    select: async (body) => ({
      body: await createMachineReadBatchResponseFixture(body, (id) => (id === ownRow.id ? ownRow : null)).json(),
    }),
  });

  const account = await captureLazyActionAccountContext(serverId);
  try {
    const listed = await executeManagedMachineNativeAction({
      account,
      actionId: 'machines.provisioners.list',
      input: { homeId: 'srv_provisioner_unsettled_ph4b', controller },
      context: { surface: 'ui', authority: 'present_user', actionRequestId: 'req-unsettled-list-1' },
    });
    expect(listed.ok).toBe(true);
  } finally {
    account.dispose();
  }

  expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(1);
});

it.each([
  {
    label: 'mismatched installationId',
    storeOverrides: { installationId: 'inst-stale' },
    confirmInFlow: false,
  },
  {
    label: 'foreign custodian',
    storeOverrides: { custodianAccountId: 'account-foreign' },
    confirmInFlow: false,
  },
  {
    label: 'confirmation in flight',
    storeOverrides: {},
    confirmInFlow: true,
  },
  {
    label: 'resourceMode !== accountMode',
    storeOverrides: { resourceMode: 'e2ee' as const },
    confirmInFlow: false,
  },
])('falls back to one /v1/machines/read-batch when PH-4B reuse is ineligible ($label)', async ({
  label,
  storeOverrides,
  confirmInFlow,
}) => {
  const slug = label.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
  const homeId = `srv_provisioner_fallback_${slug.replace(/-/g, '_')}`;
  const serverId = await homes.addHome({
    name: `Provisioner fallback ${label}`,
    serverUrl: `https://provisioner-fallback-${slug}.test`,
    serverIdentityId: homeId,
    accountId: 'account-owner',
    currentAccount: true,
    accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId: 'account-owner' };
  storage.getState().activateProfileScope(scope);
  const controller = { machineId: `ctrl-${slug}`, installationId: 'inst-current' };

  const listBoundary = await answerExternalActionAccountForHome(homes, serverId, {
    machineId: controller.machineId,
    installationId: controller.installationId,
    actionId: 'machines.provisioners.list',
    tokenEpoch: 0,
    requesterInvocation: 'optional',
    execute: () => ({ controller, provisioners: [] }),
  });

  const ownRow = {
    ...createPlainMachineRowFixture({
      id: controller.machineId,
      accountId: scope.accountId,
      machine: createMachineFixture({
        id: controller.machineId,
        active: true,
        activeAt: Date.now(),
        installationId: controller.installationId,
        installationMlDsa65PublicKey: listBoundary.machine.installationMlDsa65PublicKey,
        access: {
          role: 'manage',
          custodian: { accountId: scope.accountId, displayName: 'Owner' },
          resourceMode: 'plain',
          accessState: 'ready',
        },
      }),
    }),
    installationId: controller.installationId,
    installationMlDsa65PublicKey: listBoundary.machine.installationMlDsa65PublicKey,
  };
  const storeResourceMode = storeOverrides.resourceMode ?? 'plain';
  const storeCustodianId = storeOverrides.custodianAccountId ?? scope.accountId;
  await publishMachineInventoryForTest(scope, [
    createMachineFixture({
      id: controller.machineId,
      active: true,
      activeAt: Date.now(),
      storageMode: storeResourceMode,
      installationId: storeOverrides.installationId ?? controller.installationId,
      installationMlDsa65PublicKey: listBoundary.machine.installationMlDsa65PublicKey,
      access: {
        role: 'manage',
        custodian: { accountId: storeCustodianId, displayName: storeCustodianId === scope.accountId ? 'Owner' : 'Foreign' },
        resourceMode: storeResourceMode,
        accessState: 'ready',
      },
    }),
  ]);
  homes.answer(serverId, 'POST /v1/machines/read-batch', {
    select: async (body) => ({
      body: await createMachineReadBatchResponseFixture(body, (id) => (id === ownRow.id ? ownRow : null)).json(),
    }),
  });

  const account = await captureLazyActionAccountContext(serverId);
  try {
    const listed = await executeManagedMachineNativeAction({
      account,
      actionId: 'machines.provisioners.list',
      input: { homeId, controller },
      context: {
        surface: 'ui',
        authority: 'present_user',
        actionRequestId: `req-fallback-${slug}`,
        ...(confirmInFlow ? { runtimeAccountId: scope.accountId, serverIdentityId: homeId } : {}),
      },
      ...(confirmInFlow ? { confirmInFlow: true } : {}),
    });
    expect(listed.ok).toBe(true);
  } finally {
    account.dispose();
  }

  expect(homes.requestsFor('/v1/machines/read-batch')).toHaveLength(1);
});
