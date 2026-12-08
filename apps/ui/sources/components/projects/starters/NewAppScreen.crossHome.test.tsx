import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createMachineFixture,
  flushHookEffects,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock({});
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(
    importOriginal,
  ),
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);

const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { NewAppScreen } = await import('./NewAppScreen');
const { captureLazyActionAccountContext } =
  await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } =
  await import('@/dev/testkit/harness/machinePresence');
await import('@/sync/ops/actions/defaultActionExecutor');

const repositoryFor = (nameWithOwner: string) => ({
  provider: {
    id: 'happier.scm.forge.github/github',
    kind: 'github',
    displayName: 'GitHub',
    baseUrl: 'https://github.com',
  },
  repository: {
    nameWithOwner,
    cloneUrl: `https://github.com/${nameWithOwner}.git`,
    visibility: 'private',
  },
  protocol: 'https',
});

describe('NewAppScreen cross-Home binding (PC-DEPLOY-PLATFORMS-1207 P60 R27)', () => {
  beforeEach(async () => {
    await homes.reset();
  });

  afterEach(() => {
    routerMock.resetParams();
    standardCleanup();
  });

  async function createTwoHomeFixture() {
    const activeServerId = await homes.addHome({
      name: 'Active Home',
      serverUrl: 'https://new-app-active-home.test',
      accountId: 'alice-active',
      serverIdentityId: `srv_${'a'.repeat(32)}`,
      currentAccount: true,
    });
    const secondaryServerId = await homes.addHome({
      name: 'Secondary Home',
      serverUrl: 'https://new-app-secondary-home.test',
      accountId: 'alice-secondary',
      serverIdentityId: `srv_${'b'.repeat(32)}`,
      currentAccount: false,
      active: false,
    });

    const activeAccount = await captureLazyActionAccountContext(activeServerId);
    const secondaryAccount = await captureLazyActionAccountContext(secondaryServerId);

    const activeSource = {
      id: 'source-active',
      revision: 1,
      name: 'active-app',
      repository: repositoryFor('acme/active-app'),
      defaultRef: 'main',
      audience: [],
      createdByAccountId: 'alice-active',
    };
    const secondarySource = {
      id: 'source-secondary',
      revision: 1,
      name: 'secondary-app',
      repository: repositoryFor('acme/secondary-app'),
      defaultRef: 'main',
      audience: [],
      createdByAccountId: 'alice-secondary',
    };

    homes.answer(activeServerId, 'GET /v1/projects/sources', {
      body: { ok: true, sources: [activeSource], coverage: { complete: true, nextCursor: null } },
    });
    homes.answer(activeServerId, 'GET /v1/projects/sources/source-active', {
      body: { ok: true, canManage: true, source: activeSource },
    });
    homes.answer(secondaryServerId, 'GET /v1/projects/sources', {
      body: { ok: true, sources: [secondarySource], coverage: { complete: true, nextCursor: null } },
    });
    homes.answer(secondaryServerId, 'GET /v1/projects/sources/source-secondary', {
      body: { ok: true, canManage: true, source: secondarySource },
    });

    await publishMachineInventoryForTest(activeAccount.accountLifetime.scope, [
      createMachineFixture({
        id: 'machine-active',
        installationId: 'inst-active',
        activeAt: Date.now(),
        metadata: { displayName: 'Active Box', host: 'active-box.local', homeDir: '/home/active', platform: 'linux' },
      }),
    ]);
    await publishMachineInventoryForTest(secondaryAccount.accountLifetime.scope, [
      createMachineFixture({
        id: 'machine-secondary',
        installationId: 'inst-secondary',
        activeAt: Date.now(),
        metadata: { displayName: 'Secondary Box', host: 'secondary-box.local', homeDir: '/home/secondary', platform: 'linux' },
      }),
    ]);

    return { activeServerId, secondaryServerId };
  }

  it('binds What (Sources) and Where (Machines + lifetime + Actions) to the explicit non-active Home when opened for a secondary Home machine', async () => {
    const { activeServerId, secondaryServerId } = await createTwoHomeFixture();
    const requestBaseline = homes.requests.length;

    const screen = await renderScreen(
      <NewAppScreen
        onClose={vi.fn()}
        machine={{ serverId: secondaryServerId, machineId: 'machine-secondary' }}
      />,
    );
    try {
      // What (Sources) must read from the secondary Home, never the active Home.
      await waitForHomeGovernance(() =>
        expect(
          screen.findByTestId('newApp.code:source-secondary'),
          'secondary Home repository Project is offered as Your code',
        ).toBeTruthy(),
      );
      expect(
        screen.findByTestId('newApp.code:source-active'),
        'active Home repository Project must not leak into a secondary Home New App entry',
      ).toBeNull();

      const startRequests = homes.requests.slice(requestBaseline);
      expect(
        startRequests.filter((r) => r.serverId === activeServerId && r.path.startsWith('/v1/projects/sources')),
        'active Home must receive zero Sources requests',
      ).toEqual([]);
      expect(
        startRequests.some((r) => r.serverId === secondaryServerId && r.path.startsWith('/v1/projects/sources')),
        'secondary Home must receive Sources request',
      ).toBe(true);

      // Continuing to Where must stay bound to the secondary Home lifetime and its preselected Machine.
      await screen.pressByTestIdAsync('newApp.code:source-secondary');
      await screen.pressByTestIdAsync('newApp.continue');
      await waitForHomeGovernance(() =>
        expect(screen.findByTestId('project-deployments.draft')).toBeTruthy(),
      );
      await waitForHomeGovernance(() =>
        expect(screen.getTextContent()).toContain('Secondary Box'),
      );
      await flushHookEffects({ cycles: 4 });

      const allRequests = homes.requests.slice(requestBaseline);
      expect(
        allRequests.filter((r) => r.serverId === activeServerId && r.path.startsWith('/v1/projects/sources')),
        'active Home must never receive Sources requests during What or Where',
      ).toEqual([]);
      expect(screen.getTextContent()).not.toContain('Active Box');
    } finally {
      await screen.unmount();
    }
  });

  it('binds What and Where to projectSourceServerId when opened for a Project on a non-active Home', async () => {
    const { activeServerId, secondaryServerId } = await createTwoHomeFixture();
    const requestBaseline = homes.requests.length;

    const screen = await renderScreen(
      <NewAppScreen
        onClose={vi.fn()}
        projectSourceId="source-secondary"
        projectSourceServerId={secondaryServerId}
      />,
    );
    try {
      await waitForHomeGovernance(() =>
        expect(
          screen.findByTestId('newApp.code:source-secondary'),
          'secondary Home Project is offered as Your code',
        ).toBeTruthy(),
      );
      expect(screen.findByTestId('newApp.code:source-active')).toBeNull();

      await screen.pressByTestIdAsync('newApp.continue');
      await waitForHomeGovernance(() =>
        expect(screen.findByTestId('project-deployments.draft')).toBeTruthy(),
      );
      await waitForHomeGovernance(() =>
        expect(screen.getTextContent()).toContain('Secondary Box'),
      );

      const requests = homes.requests.slice(requestBaseline);
      expect(
        requests.filter((r) => r.serverId === activeServerId && r.path.startsWith('/v1/projects/sources')),
      ).toEqual([]);
      expect(screen.getTextContent()).not.toContain('Active Box');
    } finally {
      await screen.unmount();
    }
  });
});
