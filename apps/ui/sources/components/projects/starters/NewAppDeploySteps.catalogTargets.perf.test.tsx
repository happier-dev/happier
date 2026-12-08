import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createMachineFixture,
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
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/components/ui/popover', async (importOriginal) =>
  (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);

const registryRead = vi.hoisted(() => ({
  current: {
    item: null as unknown,
    loading: true,
    stale: false,
    error: null as string | null,
    status: 'loading' as string,
    refresh: vi.fn(),
  },
}));
vi.mock('@/registries/useRegistryItem', () => ({
  useRegistryItem: () => registryRead.current,
}));

const declarationCalls = vi.hoisted(() => ({ families: [] as string[] }));
vi.mock('@/sync/domains/plugins/availability/projection', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/domains/plugins/availability/projection')>();
  return {
    ...actual,
    readPluginAccountAvailability: (...args: Parameters<typeof actual.readPluginAccountAvailability>) => {
      const reader = actual.readPluginAccountAvailability(...args);
      return {
        ...reader,
        ensureCurrentAccountExecutionDeclarations: ((options?: { family?: string }) => {
          declarationCalls.families.push(options?.family ?? 'all');
          return reader.ensureCurrentAccountExecutionDeclarations(options as never);
        }) as typeof reader.ensureCurrentAccountExecutionDeclarations,
      };
    },
  };
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { NewAppDeploySteps } = await import('./NewAppDeploySteps');
const { captureLazyActionAccountContext } =
  await import('@/sync/ops/actions/actionAccountContext');
const { publishMachineInventoryForTest } =
  await import('@/dev/testkit/harness/machinePresence');
const { storage } = await import('@/sync/domains/state/storageStore');
const { createDeploymentTargetsTestPlugin, DEPLOYMENT_TARGETS_TEST_EXECUTION } =
  await import('@/components/projects/deployments/deploymentPlatformTargetPlugin.testFixture');
const { installPortableAccountPluginReleaseForTest } =
  await import('@/dev/testkit/harness/portableAccountPlugin');
await import('@/sync/ops/actions/defaultActionExecutor');

describe('NewAppDeploySteps catalog app platform declarations overlap (F1)', () => {
  beforeEach(async () => {
    await homes.reset();
    declarationCalls.families.length = 0;
    registryRead.current = {
      item: null,
      loading: true,
      stale: false,
      error: null,
      status: 'loading',
      refresh: vi.fn(),
    };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    standardCleanup();
  });

  it('starts platform target declarations while the catalog item is still loading and reuses them without a second read', async () => {
    const serverId = await homes.addHome({
      name: 'Deploy catalog overlap',
      serverUrl: 'https://deploy-catalog-overlap.test',
      accountId: 'alice',
      serverIdentityId: `srv_${'c'.repeat(32)}`,
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const pluginId = 'com.example.catalog-overlap';
    const authoredPlugin = createDeploymentTargetsTestPlugin(pluginId);
    const installed = await installPortableAccountPluginReleaseForTest({
      manifest: authoredPlugin.manifest,
      activate: (api) =>
        authoredPlugin.activateAccount(
          api,
          DEPLOYMENT_TARGETS_TEST_EXECUTION.account,
        ),
      accountLifetime: account.accountLifetime,
      publishProjection: true,
    });
    try {
      homes.answer(serverId, 'GET /v1/projects/sources', {
        body: {
          ok: true,
          sources: [],
          coverage: { complete: true, nextCursor: null },
        },
      });
      await publishMachineInventoryForTest(account.accountLifetime.scope, [
        createMachineFixture({
          id: 'runtime',
          installationId: 'runtime-installation',
          activeAt: Date.now(),
        }),
      ]);

      declarationCalls.families.length = 0;

      const steps = { onFrame: () => {}, onExit: () => {} };
      const screen = await renderScreen(
        <NewAppDeploySteps
          setupActive={false}
          serverId={serverId}
          source={{ kind: 'catalogApp', app: { sourceId: 'store', itemId: 'team-wiki' } }}
          machineId={null}
          phone={false}
          steps={steps}
          onLeave={() => {}}
        />,
      );

      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('newApp.deploy.loading')).not.toBeNull();
        expect(
          declarationCalls.families.filter((family) => family === 'deploymentTargets').length,
          'platform target declarations must start in parallel while catalog item is still loading',
        ).toBe(1);
      });

      registryRead.current = {
        item: {
          summary: {
            kind: 'app',
            sourceId: 'store',
            itemId: 'team-wiki',
            title: 'Team Wiki',
            version: '1.2.3',
          },
          payload: {
            kind: 'app',
            state: 'ready',
            ref: 'sha256:deadbeef',
            app: {
              compose: 'services:\n  web:\n    image: wiki:1.2.3\n',
              variables: [],
              secrets: [],
              generatedSecrets: [],
              domains: [],
              data: [],
            },
          },
        },
        loading: false,
        stale: false,
        error: null,
        status: 'ready',
        refresh: vi.fn(),
      };

      await screen.update(
        <NewAppDeploySteps
          setupActive={false}
          serverId={serverId}
          source={{ kind: 'catalogApp', app: { sourceId: 'store', itemId: 'team-wiki' } }}
          machineId={null}
          phone={false}
          steps={steps}
          onLeave={() => {}}
        />,
      );

      await waitForHomeGovernance(() => {
        expect(screen.findHostByTestId('project-deployments.draft.target:own-server')).not.toBeNull();
      });

      expect(
        declarationCalls.families.filter((family) => family === 'deploymentTargets').length,
        'DeploymentEnvironmentDraft must reuse the overlapped declarations without issuing a second read',
      ).toBe(1);

      await screen.unmount();
    } finally {
      await installed.dispose();
      account.dispose();
      storage.setState(previous);
    }
  });

  it('preserves needs_review and unavailable catalog branches', async () => {
    const serverId = await homes.addHome({
      name: 'Deploy catalog branches',
      serverUrl: 'https://deploy-catalog-branches.test',
      accountId: 'alice',
      serverIdentityId: `srv_${'b'.repeat(32)}`,
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    try {
      registryRead.current = {
        item: {
          summary: {
            kind: 'app',
            sourceId: 'store',
            itemId: 'review-app',
            title: 'Review App',
            version: '1.0.0',
          },
          payload: {
            kind: 'app',
            state: 'needs_review',
            diagnostics: [{ field: 'compose', reason: 'needs review' }],
          },
        },
        loading: false,
        stale: false,
        error: null,
        status: 'ready',
        refresh: vi.fn(),
      };

      const steps = { onFrame: () => {}, onExit: () => {} };
      const screen = await renderScreen(
        <NewAppDeploySteps
          setupActive={false}
          serverId={serverId}
          source={{ kind: 'catalogApp', app: { sourceId: 'store', itemId: 'review-app' } }}
          machineId={null}
          phone={false}
          steps={steps}
          onLeave={() => {}}
        />,
      );

      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('newApp.deploy.catalogReview')).not.toBeNull();
      });

      registryRead.current = {
        item: {
          summary: {
            kind: 'app',
            sourceId: 'store',
            itemId: 'bad-app',
            title: 'Bad App',
          },
          payload: {
            kind: 'starter',
          },
        },
        loading: false,
        stale: false,
        error: null,
        status: 'ready',
        refresh: vi.fn(),
      };

      await screen.update(
        <NewAppDeploySteps
          setupActive={false}
          serverId={serverId}
          source={{ kind: 'catalogApp', app: { sourceId: 'store', itemId: 'bad-app' } }}
          machineId={null}
          phone={false}
          steps={steps}
          onLeave={() => {}}
        />,
      );

      await waitForHomeGovernance(() => {
        expect(screen.findByTestId('newApp.deploy.catalogUnavailable')).not.toBeNull();
      });

      await screen.unmount();
    } finally {
      account.dispose();
      storage.setState(previous);
    }
  });
});
