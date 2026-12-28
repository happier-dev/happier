import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import * as machineAdminAccess from '@happier-dev/protocol/machines/adminAccessV1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(async () => {
    throw new Error('unused');
  }));

const { storage } = await import('@/sync/domains/state/storage');
const storeHooks = await import('@/sync/store/hooks');
const { t } = await import('@/text');
const { DeploymentDatabaseConnectSheet } = await import('./DeploymentDatabaseConnectSheet');
const presentation = await import('./deploymentPresentation');

afterEach(async () => {
  vi.restoreAllMocks();
  await standardCleanup();
});

describe('DeploymentDatabaseConnectSheet performance and refusal copy (Item 6)', () => {
  it('subscribes to the source Machine once and skips readMachineAdminAccessV1 on heartbeats', async () => {
    const previous = storage.getState();
    const lifetime = {
      scope: { serverId: 'srv-connect-perf', accountId: 'alice' },
      isCurrent: () => true,
      onRetire: () => ({ dispose() {} }),
    };
    const sourceMachineId = 'machine-db-1';
    const baseMachine = createMachineFixture({
      id: sourceMachineId,
      activeAt: 1_000,
      metadata: {
        host: 'db-box',
        platform: 'linux',
        happyCliVersion: '0.3.0',
        happyHomeDir: '/home/db',
        homeDir: '/home/db',
        adminAccessV1: { v: 1, mode: 'none' },
      } as never,
    });

    try {
      await publishMachineInventoryForTest(lifetime.scope, [baseMachine]);

      const detail = createDeploymentEnvironmentDetailV1();
      const source = {
        ...detail,
        builtInUrls: null, memberVersions: {}, secretRevisions: [],
        environment: {
          ...detail.environment,
          serverId: lifetime.scope.serverId,
          controllerMachineId: sourceMachineId,
        },
        runtimeTargetLink: {
          ...detail.targetLinks[0]!.targetLink,
          machines: [sourceMachineId],
        },
      };

      const controller = createDeploymentReadControllerV1({
        scope: { serverId: lifetime.scope.serverId, accountId: lifetime.scope.accountId, projectSourceId: source.environment.projectSourceId },
        transport: {
          listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
          readEnvironment: async () => ({ ok: true, value: source }),
          listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
          readReceipt: async () => { throw new Error('unused'); },
        },
      });

      const useMachineSpy = vi.spyOn(storeHooks, 'useServerScopedMachine');
      const readAdminSpy = vi.spyOn(machineAdminAccess, 'readMachineAdminAccessV1');

      let renders = 0;
      const screen = await renderScreen(
        <React.Profiler id="connect-sheet" onRender={() => { renders += 1; }}>
          <DeploymentDatabaseConnectSheet
            controller={controller}
            source={source}
            data={{ service: 'db', engine: 'postgres', credentials: [] } as never}
            lifetime={lifetime}
            onOpenMachineSettings={() => {}}
            onClose={() => {}}
            setChrome={() => {}}
          />
        </React.Profiler>,
      );

      try {
        const sourceSubCalls = useMachineSpy.mock.calls.filter(
          ([srv, mId]) => srv === lifetime.scope.serverId && mId === sourceMachineId,
        );
        expect(sourceSubCalls.length, 'should subscribe to sourceMachineId at most once per render').toBeLessThanOrEqual(renders);

        const initialAdminParses = readAdminSpy.mock.calls.length;
        expect(initialAdminParses).toBeGreaterThanOrEqual(1);

        // Simulate 3 Machine heartbeats (activeAt advances, metadata + daemonState unchanged)
        for (const activeAt of [2_000, 3_000, 4_000]) {
          await act(async () => {
            await publishMachineInventoryForTest(lifetime.scope, [{
              ...baseMachine,
              activeAt,
            }]);
          });
        }

        expect(
          readAdminSpy.mock.calls.length - initialAdminParses,
          'heartbeats must not re-run readMachineAdminAccessV1',
        ).toBe(0);
      } finally {
        await screen.unmount();
      }
    } finally {
      storage.setState(previous);
    }
  });

  it('exports and reuses describeDeploymentDomainAdminAccessRefusal for mode_none and not_preauthorized', () => {
    const helper = (presentation as Record<string, unknown>).describeDeploymentDomainAdminAccessRefusal as
      | ((causeCode: string | null | undefined, machineLabel: string | null) => string | null)
      | undefined;
    expect(typeof helper).toBe('function');
    expect(helper?.('mode_none', 'db-box')).toBe(
      t('projects.deployments.review.domainSetup.administratorOff', { machine: 'db-box' }),
    );
    expect(helper?.('not_preauthorized', 'db-box')).toBe(
      t('projects.deployments.review.domainSetup.passwordlessUnavailable', { machine: 'db-box' }),
    );
  });
});
