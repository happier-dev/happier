import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);
vi.mock('@/modal', async () => {
  const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
  return createModalModuleMock({ renderCustomModals: true }).module;
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
afterEach(async () => { standardCleanup(); await homes.reset(); });

const { ProjectDeploymentsBody } = await import('./ProjectDeploymentsBody');

const checkout = {
  id: 'ref',
  machineId: 'machine',
  rootPath: '/repo',
  projectKey: 'anchor',
  createdAtMs: 1,
} satisfies Omit<WorkspaceRefV1, 'serverId'>;

describe('Project → Deployments without a source', () => {
  it('leads with Deploy an app, never asking to save a source first; saving this checkout stays beside it', async () => {
    const serverId = await homes.addHome({
      name: 'Project', serverUrl: 'https://project-deploy-source.test', accountId: 'alice', currentAccount: true,
    });
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
      features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: {} }) } });
    const previous = storage.getState();
    try {
      storage.getState().applySettingsLocal({ featureToggles: { ...previous.settings.featureToggles, deployments: true } });
      const { Modal } = await import('@/modal');
      const screen = await renderScreen(
        <ProjectDeploymentsBody workspaceRef={{ ...checkout, serverId }} isFocused />,
      );
      expect(screen.findByTestId('project-deployments.noSource')).not.toBeNull();
      expect(
        screen.findByTestId('project-deployments.noSource.save'),
      ).not.toBeNull();
      vi.mocked(Modal.show).mockClear();
      await screen.pressByTestIdAsync('project-deployments.noSource.deployApp');
      expect(vi.mocked(Modal.show).mock.calls.map(([config]) => (config as { chrome?: { testID?: string } }).chrome?.testID))
        .toEqual(['newApp.dialog']);
    } finally { storage.setState(previous); }
  });
});
