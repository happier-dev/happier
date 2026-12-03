import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

const routerPush = vi.fn();
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({
  useRouter: () => ({ push: routerPush }),
}));
vi.mock('../activation/projectOpenPresentation', () => ({
  useNavigateToProjectOpen: () => vi.fn(),
}));

const { useOpenDeploymentRecoveryDestination } = await import('./deploymentRecoveryNavigation');

describe('useOpenDeploymentRecoveryDestination', () => {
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
      expect(routerPush).toHaveBeenCalledWith('/projects/sources?source=src_1');
    } finally {
      await screen.unmount();
      standardCleanup();
    }
  });
});
