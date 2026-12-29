// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import {
  createMachineFixture,
  renderScreen,
  standardCleanup,
} from '@/dev/testkit';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { publishLocalDaemonStatus } from '@/components/settings/machines/localControl/localDaemonSharedState';
import { getSystemTasksRunner } from '@/components/systemTasks/systemTasksRuntime';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import {
  readPresentationNotices,
  retirePresentationNotice,
} from '@/components/sessions/presentation/presentationNotices';
import { Modal } from '@/modal';
import { useNavigationSurfacePlacement } from '@/components/ui/navigation/useNavigationSurfacePlacement';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import {
  ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1,
  TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1,
} from '@happier-dev/protocol/changes';
import { buildDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { readDeploymentProjectOwner } from '@/components/projects/deployments/useDeploymentProject';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { readNavigationPlacementPreferences } from '@/sync/domains/settings/navigationPlacement';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { AppRailArrivals, useAppRailArrivals } from './AppRailArrivals';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
vi.mock(
  '@/sync/ops/actions/frontDoorRuntimeActionExecutor',
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')
      >();
    const { createFrontDoorActionExecuteForVitest } =
      await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return {
      ...original,
      createFrontDoorActionExecute:
        createFrontDoorActionExecuteForVitest(original),
    };
  },
);
installDisconnectedServerSocketBoundary();
afterEach(async () => {
  await standardCleanup();
});

const TITLES = {
  deployments: 'Deployments',
  monitoring: 'Monitoring',
  'app-rail-machines': 'Machines',
} as const;
const MACHINES_NOTICE = 'app-rail-arrival:app-rail-machines';

/** The rail's arrival wiring as AppRail mounts it, with the recorded set drawn for the assertions. */
function Rail(props: Readonly<{ scope: ServerAccountScope }>) {
  const { preferences } = useNavigationSurfacePlacement('appRail');
  const arrived = useAppRailArrivals(props.scope);
  return (
    <>
      <Text testID="arrived">{[...arrived].sort().join(',')}</Text>
      <AppRailArrivals
        scope={props.scope}
        arrived={arrived}
        preferences={preferences}
        titles={TITLES}
      />
    </>
  );
}

async function withAccount(
  run: (scope: ServerAccountScope) => Promise<void>,
  options: Parameters<typeof createSecretSettingsTestHarness>[0] = {},
) {
  const locks = installWebLockManagerMock();
  const account = await createSecretSettingsTestHarness({
    ...options,
    settings: settingsParse({
      ...options.settings,
      actionsSettingsV1: options.settings?.actionsSettingsV1 ?? normalizeActionsSettingsV1({
        v: 1,
        approvalWaivedSurfaces: { 'settings.set': ['agent'] },
      }),
    }),
  });
  try {
    await run(account.scope);
  } finally {
    await standardCleanup();
    await account.dispose();
    locks.restore();
  }
}

async function addMachine(scope: ServerAccountScope, id: string) {
  await act(async () => {
    storage
      .getState()
      .applyMachines([createMachineFixture({ id })], false, {
        sourceServerId: scope.serverId,
        sourceAccountId: scope.accountId,
      });
  });
}

async function settleMachineList(scope: ServerAccountScope) {
  await act(async () => {
    storage.getState().markMachineListSettled(scope.serverId);
  });
}

const arrivedText = (screen: Awaited<ReturnType<typeof renderScreen>>) => {
  const node = screen.findHostByTestId('arrived');
  return node ? String(node.props.children ?? '') : null;
};
const savedRail = () =>
  readNavigationPlacementPreferences(
    storage.getState().localSettings.navigationSurfacePlacementsV1,
    'appRail',
  );

it('uses the scoped bootstrap on a fresh rail and pins the first deployment from a Home change', async () => {
  const requests: string[] = [];
  let environmentCount = 0;
  await withAccount(async (scope) => {
    storage.getState().applyProfileForScope(scope, { ...storage.getState().profile, deploymentArrival: false });
    const screen = await renderScreen(<Rail scope={scope} />);
    const lifetime = captureActiveServerAccountScopeLifetime();
    expect(lifetime?.scope).toEqual(scope);
    const { controller } = readDeploymentProjectOwner(lifetime!, undefined);
    expect(requests).toEqual([]);
    expect(arrivedText(screen)).toBe('');

    // A controller revalidation starts transport only while a borrower is active.
    await act(async () => { await controller.refreshDemanded(); });
    expect(requests, 'the settled rail still borrows deployment activity').toEqual([]);

    const environment = { projectSourceId: 'application', environmentId: 'production' };
    await act(async () => publishHomeAccountChange(scope.serverId,
      [buildDeploymentAccountChangeV1({ ...environment, revision: 1 }).entityId], { changeKinds: ['account'] }));
    expect(requests).toEqual([]);
    environmentCount = 1;
    await act(async () => publishHomeAccountChange(scope.serverId,
      [buildDeploymentAccountChangeV1({ ...environment, revision: 2, activityChanged: true }).entityId], { changeKinds: ['account'] }));
    await vi.waitFor(() => expect(arrivedText(screen)).toBe('deployments'));
    expect(requests).toEqual(['activity']);
    expect(readPresentationNotices().find(notice => notice.key === 'app-rail-arrival:deployments')?.action?.label)
      .toBe('navigationPlacement.moveToMore');
    await act(async () => { await controller.refreshDemanded(); });
    expect(requests).toEqual(['activity']);
  }, { mode: 'e2ee', async handleRequest(path) {
    const url = new URL(path, 'https://arrival.test');
    if (url.pathname !== '/v1/deployments/environments') return null;
    requests.push(url.searchParams.get('projection') ?? 'collection');
    return Response.json({ ok: true, items: [], nextCursor: null,
      activity: { environmentCount, running: false, failed: false, attentionCount: 0 } });
  } });
});

it('produces 0 destination activity reads on irrelevant PROJECT_SOURCES, TEAMS, currentness, and reconnect wakes, and 1 read on a real deployment activity change', async () => {
  const requests: string[] = [];
  let environmentCount = 0;
  await withAccount(async (scope) => {
    storage.getState().applyProfileForScope(scope, { ...storage.getState().profile, deploymentArrival: false });
    const screen = await renderScreen(<Rail scope={scope} />);
    expect(requests).toEqual([]);
    expect(arrivedText(screen)).toBe('');

    // Irrelevant generic Account wakes must produce 0 off-route deployment activity reads.
    for (const entityIds of [
      [PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1],
      [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1],
      ['self'],
      [ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1],
      undefined,
    ]) {
      await act(async () => {
        publishHomeAccountChange(scope.serverId, entityIds, entityIds ? { changeKinds: ['account'] } : { source: 'connected' });
        await Promise.resolve();
      });
    }
    expect(requests, 'irrelevant PROJECT_SOURCES/TEAMS/currentness/reconnect wakes must trigger 0 activity reads').toHaveLength(0);
    expect(arrivedText(screen)).toBe('');

    // A real deployment activity change (even batched with PROJECT_SOURCES) wakes exactly 1 time.
    environmentCount = 1;
    const deploymentActivity = buildDeploymentAccountChangeV1({
      projectSourceId: 'application',
      environmentId: 'production',
      revision: 1,
      activityChanged: true,
    });
    await act(async () => {
      publishHomeAccountChange(scope.serverId, [PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1, deploymentActivity.entityId], {
        changeKinds: ['account'],
      });
    });
    await vi.waitFor(() => expect(arrivedText(screen)).toBe('deployments'));
    expect(requests, 'a real deployment activity change wakes exactly 1 time').toEqual(['activity']);
  }, { mode: 'e2ee', async handleRequest(path) {
    const url = new URL(path, 'https://arrival.test');
    if (url.pathname !== '/v1/deployments/environments') return null;
    requests.push(url.searchParams.get('projection') ?? 'collection');
    return Response.json({ ok: true, items: [], nextCursor: null,
      activity: { environmentCount, running: false, failed: false, attentionCount: 0 } });
  } });
});

it('pins Deployments from an already populated Account bootstrap without an activity read', async () => {
  const requests: string[] = [];
  await withAccount(async scope => {
    storage.getState().applyProfileForScope(scope, { ...storage.getState().profile, deploymentArrival: true });
    const screen = await renderScreen(<Rail scope={scope} />);
    await vi.waitFor(() => expect(arrivedText(screen)).toBe('deployments'));
    expect(requests).toEqual([]);
    // The bootstrap is what the Account already had at sign-in: it joins the rail without announcing itself.
    expect(readPresentationNotices().some(notice => notice.key === 'app-rail-arrival:deployments')).toBe(false);
  }, { async handleRequest(path) {
    if (!path.startsWith('/v1/deployments/environments')) return null;
    requests.push(path);
    return Response.json({ ok: true, items: [], nextCursor: null,
      activity: { environmentCount: 0, running: false, failed: false } });
  } });
});

it('brings Machines onto the rail once there is a Machine besides this computer, offers Move to More once, and moves it through the placement Action', async () => {
  await withAccount(async (scope) => {
    const screen = await renderScreen(<Rail scope={scope} />);
    expect(arrivedText(screen)).toBe('');
    expect(
      readPresentationNotices().some(
        (notice) => notice.key === MACHINES_NOTICE,
      ),
    ).toBe(false);

    // The completed list had no other Machine; the one that joins afterwards is what the person did.
    await settleMachineList(scope);
    await addMachine(scope, 'build-box');
    await vi.waitFor(() =>
      expect(arrivedText(screen)).toBe('app-rail-machines'),
    );
    const notice = readPresentationNotices().find(
      (candidate) => candidate.key === MACHINES_NOTICE,
    );
    expect(notice?.action?.label).toBe('navigationPlacement.moveToMore');

    await act(async () => {
      notice!.action!.run();
    });
    await vi.waitFor(() =>
      expect(savedRail()?.placements['app-rail-machines']).toBe('overflow'),
    );
    await act(async () => {
      retirePresentationNotice(MACHINES_NOTICE);
    });

    // Recorded once on this device: a later mount neither announces again nor drops the arrival.
    const again = await renderScreen(<Rail scope={scope} />);
    await addMachine(scope, 'second-box');
    expect(arrivedText(again)).toBe('app-rail-machines');
    expect(
      readPresentationNotices().some(
        (candidate) => candidate.key === MACHINES_NOTICE,
      ),
    ).toBe(false);
  });
});

it('explains why Move to More was refused and keeps Machines in place', async () => {
  const alert = vi.mocked(Modal.alert);
  alert.mockClear();
  await withAccount(async scope => {
    await act(async () => {
      storage.getState().applyLocalSettings(
        { navigationSurfacePlacementsV1: { appRail: { orderedIds: [], placements: {} } } },
        { persist: false },
      );
    });
    const screen = await renderScreen(<Rail scope={scope} />);
    await settleMachineList(scope);
    await addMachine(scope, 'build-box');
    await vi.waitFor(() => expect(arrivedText(screen)).toBe('app-rail-machines'));
    const notice = readPresentationNotices().find(candidate => candidate.key === MACHINES_NOTICE);
    expect(notice?.action?.label).toBe('navigationPlacement.moveToMore');
    await act(async () => { notice!.action!.run(); });
    await vi.waitFor(() => expect(alert).toHaveBeenCalledOnce());
    expect(alert.mock.calls[0]?.[1]).toBe('actionConfirmations.turnedOffMessage');
    const preferences = savedRail();
    if (!preferences) throw new Error('Expected saved rail placement preferences');
    expect(preferences.placements['app-rail-machines']).toBeUndefined();
  }, {
    settings: settingsParse({
      actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } },
    }),
  });
});

it('brings Machines onto the rail without a notice when the Account already had one before its list completed', async () => {
  await withAccount(async (scope) => {
    // The previous test moved Machines to More; a placement is this device's, so it outlives the Account harness.
    await act(async () => {
      storage.getState().applyLocalSettings(
        { navigationSurfacePlacementsV1: { appRail: { orderedIds: [], placements: {} } } },
        { persist: false },
      );
    });
    const screen = await renderScreen(<Rail scope={scope} />);
    expect(arrivedText(screen)).toBe('');

    // Signing in: the Machine rows arrive from the socket or warm hydration before the list read completes.
    await addMachine(scope, 'build-box');
    await vi.waitFor(() =>
      expect(arrivedText(screen)).toBe('app-rail-machines'),
    );
    // The completed list then confirms what the Account already had; it is not news.
    await settleMachineList(scope);
    await act(async () => {});
    expect(
      readPresentationNotices().some(
        (notice) => notice.key === MACHINES_NOTICE,
      ),
    ).toBe(false);
  });
});

it('quietly adds an existing remote Machine after this computer reports no registration', async () => {
  vi.stubGlobal('isTauri', true);
  vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
  try {
    await withAccount(async scope => {
      const runner = getSystemTasksRunner();
      try {
        publishLocalDaemonStatus(runner, null);
        const screen = await renderScreen(<Rail scope={scope} />);
        await addMachine(scope, 'build-box');
        await settleMachineList(scope);
        expect(arrivedText(screen)).toBe('');
        await act(async () => {
          publishLocalDaemonStatus(runner, { serviceInstalled: false, daemonRunning: false, needsAuth: false, machineId: null });
        });
        expect(arrivedText(screen)).toBe('app-rail-machines');
        expect(readPresentationNotices().some(notice => notice.key === MACHINES_NOTICE)).toBe(false);
      } finally {
        await act(async () => publishLocalDaemonStatus(runner, null));
      }
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('leaves a destination the person placed alone: no arrival, no notice', async () => {
  await withAccount(async (scope) => {
    await act(async () => {
      storage.getState().applyLocalSettings(
        {
          navigationSurfacePlacementsV1: {
            appRail: {
              orderedIds: [],
              placements: { 'app-rail-machines': 'hidden' },
            },
          },
        },
        { persist: false },
      );
    });
    const screen = await renderScreen(<Rail scope={scope} />);
    expect(arrivedText(screen), 'before').toBe('');
    await addMachine(scope, 'build-box');
    await act(async () => {});
    expect(arrivedText(screen)).toBe('');
    expect(
      readPresentationNotices().some(
        (candidate) => candidate.key === MACHINES_NOTICE,
      ),
    ).toBe(false);
  });
});
