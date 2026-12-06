import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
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
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/utils/navigation/useOptionalScreenIsFocused', () => ({ useOptionalScreenIsFocused: () => true }));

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
