import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/deployment-protocol/testing/v1';
import {
  DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
  DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
} from '@happier-dev/deployment-protocol/v1';

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
  machineRpcWithServerScope: machineRpc,
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
// The test renderer has no DOM anchor geometry. Keep the actual list and its selection handling.
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('@legendapp/list/react-native', async importOriginal => {
  const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
  return {
    ...(await importOriginal<typeof import('@legendapp/list/react-native')>()),
    LegendList: createCapturingLegendListMock({ renderItems: true }).module.LegendList,
  };
});
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/utils/navigation/useOptionalScreenIsFocused', async importOriginal => ({
  ...await importOriginal<typeof import('@/utils/navigation/useOptionalScreenIsFocused')>(),
  useOptionalScreenIsFocused: () => true,
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { MachineFleetActivityView } = await import('./MachineFleetActivityView');
const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');

beforeEach(async () => {
  await homes.reset();
  machineRpc.mockReset();
});
afterEach(async () => {
  await standardCleanup();
});

it('holds 400 Machine filter labels on a non-name receipt and offers current disambiguated choices', async () => {
  const serverId = await homes.addHome({
    name: 'Activity name projection',
    serverUrl: 'https://fleet-activity-names.test',
    serverIdentityId: 'srv_fleet_activity_names',
    accountId: 'account-owner',
    currentAccount: true,
    accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId: 'account-owner' };
  const machines = Array.from({ length: 400 }, (_, index) => createMachineFixture({
    id: `fleet-${index}`,
    activeAt: Date.now(),
    metadataVersion: 1,
    metadata: createMachineMetadataFixture({
      displayName: index < 2 ? 'Build Box' : `Activity Fleet Member ${index}`,
      host: index === 0 ? 'alpha.local' : index === 1 ? 'beta.local' : `fleet-${index}.local`,
    }),
  }));
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
  storage.getState().activateProfileScope(scope);
  await publishMachineInventoryForTest(scope, machines);
  homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
  machineRpc.mockResolvedValue({ items: [], nextCursor: null });
  const screen = await renderScreen(
    <PluginSurfaceFocusEligibilityProvider active={true}>
      <MachineFleetActivityView />
    </PluginSurfaceFocusEligibilityProvider>,
  );
  try {
    const filter = 'machines.activity.filter.machine';
    expect(screen.findByTestId(filter)).toBeTruthy();
    const updateMetadata = async (machine: (typeof machines)[number], metadata: ReturnType<typeof createMachineMetadataFixture>) => {
      await act(async () => storage.getState().applyMachines(
        [{ ...machine, metadataVersion: 2, metadata }], false,
        { sourceServerId: serverId, sourceAccountId: scope.accountId },
      ));
    };
    const trim = String.prototype.trim;
    const map = Array.prototype.map;
    let unchangedNames = 0;
    let choiceBuilds = 0;
    const visits = vi.spyOn(String.prototype, 'trim').mockImplementation(function (this: string) {
      if (this.startsWith('Activity Fleet Member ') && this !== 'Activity Fleet Member 399') unchangedNames++;
      return trim.call(this);
    });
    const builds = vi.spyOn(Array.prototype, 'map').mockImplementation(function (this: unknown[], callback, thisArg) {
      const result = map.call(this, callback, thisArg);
      if (result.length >= 400 && result.some((choice) => choice !== null && typeof choice === 'object'
        && 'id' in choice && choice.id === 'fleet-0' && 'label' in choice && typeof choice.label === 'string')) {
        choiceBuilds++;
      }
      return result;
    });
    try {
      const other = machines[399]!;
      await updateMetadata(other, { ...other.metadata!, homeDir: '/new-home-dir' });
    } finally {
      visits.mockRestore();
      builds.mockRestore();
    }
    expect(resolveServerScopedMachine(storage.getState(), serverId, 'fleet-399')?.metadata?.homeDir).toBe('/new-home-dir');
    expect.soft(unchangedNames, 'unchanged name sources on metadata receipt').toBe(0);
    expect.soft(choiceBuilds, 'Machine choice rebuilds with filter closed').toBe(0);

    const peer = machines[1]!;
    await updateMetadata(peer, { ...peer.metadata!, displayName: 'Renamed Builder' });
    await act(async () => screen.pressByTestId(filter));
    await vi.waitFor(() => expect(screen.findByTestId(`${filter}:fleet-0`)).toBeTruthy());
    await act(async () => screen.pressByTestId(`${filter}:fleet-0`));
    expect(screen.findHostByTestId(filter)?.props.accessibilityLabel).toMatch(/: Build Box$/);
  } finally {
    await screen.unmount();
  }
});

it('does not issue a duplicate GET /v1/deployments/environments when fleet activity has no deployment receipts', async () => {
  const serverId = await homes.addHome({
    name: 'Activity empty',
    serverUrl: 'https://fleet-activity-ph4a-empty.test',
    serverIdentityId: 'srv_fleet_activity_ph4a_empty',
    accountId: 'account-owner',
    currentAccount: true,
    accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId: 'account-owner' };
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
  storage.getState().activateProfileScope(scope);
  const machine = createMachineFixture({ id: 'machine-1', active: true, activeAt: Date.now() });
  await publishMachineInventoryForTest(scope, [machine]);
  homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
  machineRpc.mockResolvedValue({ items: [], nextCursor: null });

  const screen = await renderScreen(
    <PluginSurfaceFocusEligibilityProvider active={true}>
      <MachineFleetActivityView />
    </PluginSurfaceFocusEligibilityProvider>,
  );
  try {
    await vi.waitFor(() => {
      expect(screen.findByTestId('machines.activity.loading')).toBeNull();
    });
    const envReads = homes.requests.filter(
      (request) => request.method === 'GET' && request.path.split('?')[0] === '/v1/deployments/environments',
    );
    expect(envReads).toHaveLength(1);
  } finally {
    await screen.unmount();
  }
});

it('loads deployment environment titles once a receipt row is present in fleet activity', async () => {
  const serverId = await homes.addHome({
    name: 'Activity receipt',
    serverUrl: 'https://fleet-activity-ph4a-receipt.test',
    serverIdentityId: 'srv_fleet_activity_ph4a_receipt',
    accountId: 'account-owner',
    currentAccount: true,
    accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId: 'account-owner' };
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
  storage.getState().activateProfileScope(scope);
  const machine = createMachineFixture({ id: 'machine-2', active: true, activeAt: Date.now() });
  await publishMachineInventoryForTest(scope, [machine]);
  const detail = createDeploymentEnvironmentDetailV1({
    environment: createDeploymentEnvironmentHeaderV1({ serverId }),
  });
  const receipt = createDeploymentReceiptDetailV1();
  const account = await captureLazyActionAccountContext(serverId);
  try {
    await account.createArtifactDocument({
      artifactId: detail.environment.contentArtifactId,
      header: {
        kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
        title: 'Production Web',
      },
      body: JSON.stringify({ ...detail.content, name: 'Production Web' }),
    });
    await account.createArtifactDocument({
      artifactId: receipt.deployment.contentArtifactId,
      header: {
        kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
        title: 'Deploy',
        steps: receipt.content.steps,
      },
      body: JSON.stringify(receipt.content),
    });
  } finally {
    account.dispose();
  }
  homes.answer(serverId, '/v1/deployments/environments', {
    body: { ok: true, items: [detail.environment], nextCursor: null },
  });
  homes.answer(serverId, `/v1/deployments/environments/${detail.environment.id}`, {
    body: { ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map((item) => item.targetLink) },
  });
  homes.answer(serverId, `/v1/deployments/environments/${detail.environment.id}/deployments`, {
    body: { ok: true, items: [receipt.deployment], nextCursor: null },
  });
  machineRpc.mockResolvedValue({ items: [], nextCursor: null });

  const screen = await renderScreen(
    <PluginSurfaceFocusEligibilityProvider active={true}>
      <MachineFleetActivityView />
    </PluginSurfaceFocusEligibilityProvider>,
  );
  try {
    await vi.waitFor(() => {
      const envReads = homes.requests.filter(
        (request) => request.method === 'GET' && request.path.split('?')[0] === '/v1/deployments/environments',
      );
      expect(envReads).toHaveLength(2);
      expect(screen.findByTestId(`machines.activity.receipt.${receipt.deployment.id}`)).toBeTruthy();
    });
  } finally {
    await screen.unmount();
  }
});

it('stays O(1) on deployment receipt reads and artifacts/read across a 60-Environment fleet on mount', async () => {
  const serverId = await homes.addHome({
    name: 'Activity large fleet',
    serverUrl: 'https://fleet-activity-large-fleet.test',
    serverIdentityId: 'srv_fleet_activity_large_fleet',
    accountId: 'account-owner',
    currentAccount: true,
    accountEncryptionMode: 'plain',
  });
  const scope = { serverId, accountId: 'account-owner' };
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);
  storage.getState().activateProfileScope(scope);
  const machines = Array.from({ length: 10 }, (_, index) =>
    createMachineFixture({ id: `fleet-machine-${index}`, active: index === 0, activeAt: index === 0 ? Date.now() : 1 }),
  );
  await publishMachineInventoryForTest(scope, machines);

  const envCount = 60;
  const deployedCount = 40;
  const details = Array.from({ length: envCount }, (_, index) =>
    createDeploymentEnvironmentDetailV1({
      environment: createDeploymentEnvironmentHeaderV1({
        id: `fleet-env-${index}`,
        serverId,
        projectSourceId: `fleet-src-${index}`,
        contentArtifactId: `fleet-env-art-${index}`,
      }),
    }),
  );
  const receipts = Array.from({ length: deployedCount }, (_, index) => {
    const base = createDeploymentReceiptDetailV1();
    const env = details[index]!.environment;
    const at = 1_700_000_000_000 + index * 2_000;
    return {
      ...base,
      deployment: {
        ...base.deployment,
        id: `fleet-dep-${index}`,
        environmentId: env.id,
        requestedAtMs: at,
        startedAtMs: at + 1,
        settledAtMs: at + 2,
        actionOperationId: `fleet-op-${index}`,
        contentArtifactId: `fleet-dep-art-${index}`,
      },
    };
  });
  // Add an older historical deployment on the newest Environment to verify multi-deployment history is preserved.
  const newestEnv = details[deployedCount - 1]!.environment;
  const newestAt = receipts[deployedCount - 1]!.deployment.requestedAtMs;
  const historicalBase = createDeploymentReceiptDetailV1();
  const historicalReceipt = {
    ...historicalBase,
    deployment: {
      ...historicalBase.deployment,
      id: `fleet-dep-${deployedCount - 1}-older`,
      environmentId: newestEnv.id,
      requestedAtMs: newestAt - 500,
      startedAtMs: newestAt - 499,
      settledAtMs: newestAt - 498,
      actionOperationId: `fleet-op-${deployedCount - 1}-older`,
      contentArtifactId: `fleet-dep-art-${deployedCount - 1}-older`,
    },
  };
  const allReceipts = [...receipts, historicalReceipt];

  const account = await captureLazyActionAccountContext(serverId);
  try {
    for (let index = 0; index < envCount; index++) {
      const detail = details[index]!;
      await account.createArtifactDocument({
        artifactId: detail.environment.contentArtifactId,
        header: {
          kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
          title: `Service ${index}`,
        },
        body: JSON.stringify({ ...detail.content, name: `Service ${index}` }),
      });
    }
    for (let index = 0; index < allReceipts.length; index++) {
      const receipt = allReceipts[index]!;
      await account.createArtifactDocument({
        artifactId: receipt.deployment.contentArtifactId!,
        header: {
          kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
          title: `Deploy ${index}`,
          steps: receipt.content.steps,
        },
        body: JSON.stringify(receipt.content),
      });
    }
  } finally {
    account.dispose();
  }

  homes.answer(serverId, '/v1/deployments/environments', {
    select: (_input, request) => {
      const url = new URL(request.url);
      const requestedIds = url.searchParams.getAll('environmentIds');
      if (requestedIds.length > 0) {
        const wanted = new Set(requestedIds);
        return {
          body: {
            ok: true,
            items: details.map((d) => d.environment).filter((env) => wanted.has(env.id)),
            nextCursor: null,
          },
        };
      }
      return {
        body: {
          ok: true,
          items: details.map((d) => d.environment),
          currentDeployments: receipts.map((r) => r.deployment),
          nextCursor: null,
        },
      };
    },
  });
  homes.answer(serverId, '/v1/deployments/environments/deployments/read-batch', {
    select: (input) => {
      const body = (input ?? {}) as { environmentIds?: readonly string[] };
      const requestedIds = body.environmentIds ?? [];
      return {
        body: {
          ok: true,
          results: requestedIds.map((environmentId) => {
            const items = allReceipts
              .map((r) => r.deployment)
              .filter((d) => d.environmentId === environmentId)
              .sort((a, b) => b.requestedAtMs - a.requestedAtMs);
            return { environmentId, items, nextCursor: null };
          }),
        },
      };
    },
  });
  for (let index = 0; index < envCount; index++) {
    const env = details[index]!.environment;
    const receipt = receipts[index];
    homes.answer(serverId, `/v1/deployments/environments/${env.id}/deployments`, {
      body: { ok: true, items: receipt ? [receipt.deployment] : [], nextCursor: null },
    });
  }
  machineRpc.mockResolvedValue({ items: [], nextCursor: null });
  // Reset recorded requests after fixture setup so we only measure screen mount traffic.
  homes.requests.length = 0;

  const screen = await renderScreen(
    <PluginSurfaceFocusEligibilityProvider active={true}>
      <MachineFleetActivityView />
    </PluginSurfaceFocusEligibilityProvider>,
  );
  try {
    const newestReceipt = receipts[deployedCount - 1]!;
    await vi.waitFor(() => {
      expect(screen.findByTestId(`machines.activity.receipt.${newestReceipt.deployment.id}`)).toBeTruthy();
      expect(screen.findByTestId(`machines.activity.receipt.${historicalReceipt.deployment.id}`)).toBeTruthy();
      expect(screen.findByTestId('machines.activity.older')).toBeTruthy();
      // Wait for the scoped visible-row Environment title read to complete as well.
      const envReads = homes.requests.filter(
        (request) => request.method === 'GET' && request.path.split('?')[0] === '/v1/deployments/environments',
      );
      expect(envReads).toHaveLength(2);
    });

    const batchDeploymentReads = homes.requests.filter(
      (request) =>
        request.method === 'POST' &&
        request.path.split('?')[0] === '/v1/deployments/environments/deployments/read-batch',
    );
    const perEnvDeploymentReads = homes.requests.filter(
      (request) =>
        request.method === 'GET' &&
        /^\/v1\/deployments\/environments\/[^/]+\/deployments$/.test(request.path.split('?')[0] ?? ''),
    );
    const artifactReads = homes.requests.filter(
      (request) => request.path.split('?')[0] === '/v1/artifacts/read',
    );
    const titleEnvRead = homes.requests
      .filter((request) => request.method === 'GET' && request.path.split('?')[0] === '/v1/deployments/environments')
      .at(1);
    const titleEnvIds = titleEnvRead
      ? new URL(titleEnvRead.path, 'https://fleet-activity-large-fleet.test').searchParams.getAll('environmentIds')
      : [];

    // 1 batched history request and zero per-Environment /deployments fan-out across the 60-Environment fleet!
    expect(batchDeploymentReads).toHaveLength(1);
    expect(perEnvDeploymentReads).toHaveLength(0);
    // Bounded O(1) batched artifact reads: 1 for <=30 visible receipts + 1 header-only read for visible Environment titles.
    expect(artifactReads.length).toBeLessThanOrEqual(2);
    // Title inventory lookup is strictly scoped to the 29 unique Environments among the 30 visible receipts, not the full 60-Environment fleet.
    expect(titleEnvIds).toHaveLength(29);
  } finally {
    await screen.unmount();
  }
});
