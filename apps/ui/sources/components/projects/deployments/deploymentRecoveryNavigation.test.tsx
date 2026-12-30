import * as React from 'react';
import { readDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { describe, expect, it, vi } from 'vitest';

import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { getActiveServerSnapshot, setActiveServer } from '@/sync/domains/server/serverRuntime';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';

const routerPush = vi.fn();
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
  useRouter: () => ({ push: routerPush }),
}));
vi.mock('../activation/projectOpenPresentation', () => ({
  useNavigateToProjectOpen: () => vi.fn(),
}));

installDisconnectedServerSocketBoundary();

const { useOpenDeploymentRecoveryDestination } = await import('./deploymentRecoveryNavigation');

describe('useOpenDeploymentRecoveryDestination', () => {
  it('opens Connected accounts from a failed deploy on its addressed Home, including a second press', async () => {
    const previous = getActiveServerSnapshot();
    const webLocks = installWebLockManagerMock();
    try {
        const homes = await serveActionHomes({
            homes: [
                { key: 'target', serverUrl: 'https://recovery-target.example', accountId: 'target-account', currentAccount: true },
                { key: 'active', serverUrl: 'https://recovery-active.example', accountId: 'active-account', currentAccount: true },
            ],
            route: () => undefined,
        });
        try {
            const { target, active } = homes.homes;
            const opened: string[] = [];
            routerPush.mockReset();
            routerPush.mockImplementation(() => { opened.push(getActiveServerSnapshot().serverId); });
            let openRecovery: ReturnType<typeof useOpenDeploymentRecoveryDestination> | null = null;
            function Harness() {
              openRecovery = useOpenDeploymentRecoveryDestination({
                serverId: target.id, sourceId: null, openEnvironmentTab: () => {}, openReceipt: () => {},
              });
              return null;
            }
            const screen = await renderScreen(<Harness />);
            try {
              expect(getActiveServerSnapshot().serverId).toBe(active.id);
              openRecovery!('connectedAccounts');
              await vi.waitFor(() => expect(routerPush).toHaveBeenCalledTimes(1));
              expect(opened).toEqual([target.id]);
              openRecovery!('connectedAccounts');
              await vi.waitFor(() => expect(routerPush).toHaveBeenCalledTimes(2));
              expect(opened).toEqual([target.id, target.id]);
              expect(routerPush.mock.calls).toEqual([[SETTINGS_ROUTES.connectedServices], [SETTINGS_ROUTES.connectedServices]]);
            } finally {
              await screen.unmount();
            }
        } finally {
            await homes.dispose();
            await setActiveServer({ serverId: previous.serverId, scope: 'device' });
            standardCleanup();
            routerPush.mockReset();
        }
    } finally {
        webLocks.restore();
    }
  });

  it('brings administrator access into view on the Machine that needs it', async () => {
    routerPush.mockReset();
    let openRecovery: ReturnType<typeof useOpenDeploymentRecoveryDestination> | null = null;
    function Harness() {
      openRecovery = useOpenDeploymentRecoveryDestination({ serverId: 'srv_1', sourceId: null, openEnvironmentTab: () => {}, openReceipt: () => {} });
      return null;
    }
    const screen = await renderScreen(<Harness />);
    try {
      openRecovery!('machineAdminAccess', { machineId: 'machine_1' });
      expect(new URL(String(routerPush.mock.calls[0]?.[0]), 'https://app.example').searchParams.get('reveal')).toBe('admin');
    } finally {
      await screen.unmount();
      standardCleanup();
    }
  });

  it('opens Environment Settings for source recovery on a stored Compose Environment and Project Source for repository Environments', async () => {
    routerPush.mockReset();
    const openEnvironmentTab = vi.fn();
    const openReceipt = vi.fn();
    let openRecovery: ReturnType<typeof useOpenDeploymentRecoveryDestination> | null = null;
    function Harness() {
      openRecovery = useOpenDeploymentRecoveryDestination({
        serverId: 'srv_1',
        sourceId: 'src_1',
        openEnvironmentTab,
        openReceipt,
      });
      return null;
    }
    const screen = await renderScreen(<Harness />);
    try {
      openRecovery!('source', { storedDefinition: true });
      expect(openEnvironmentTab).toHaveBeenCalledWith({ tab: 'settings', section: null });
      expect(routerPush).not.toHaveBeenCalled();

      openEnvironmentTab.mockReset();
      openRecovery!('source');
      expect(openEnvironmentTab).not.toHaveBeenCalled();
      expect(routerPush).toHaveBeenLastCalledWith('/projects/sources?source=src_1&serverId=srv_1');

      routerPush.mockClear();
      const pagesRecovery = readDeploymentFailureRecoveryV1('cloudflare_pages_build_failed');
      openRecovery!(pagesRecovery.nextAction.destination);
      expect(openEnvironmentTab).toHaveBeenCalledWith({ tab: 'settings', section: 'servers-build' });
      expect(routerPush).not.toHaveBeenCalled();

      openRecovery!('project');
      expect(routerPush).toHaveBeenLastCalledWith('/projects/sources?source=src_1&serverId=srv_1');
    } finally {
      await screen.unmount();
      standardCleanup();
    }
  });
});
