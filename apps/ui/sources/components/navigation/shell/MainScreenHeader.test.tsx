import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

const device = vi.hoisted(() => ({ type: 'desktop', pathname: '/boards' }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/platform/responsive')>()),
  useDeviceType: () => device.type,
}));
vi.mock('expo-router', async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return { ...createExpoRouterMock().module, usePathname: () => device.pathname };
});

const { MainScreenHeader } =
  await import('./MainScreenHeader');

describe('MainScreenHeader', () => {
  it("states the page's count line from the owner's counts, one line under the head", async () => {
    const screen = await renderScreen(
      <MainScreenHeader
        testID="machines"
        title="Machines"
        count={['12 Machines', null, '3 online', '']}
      />,
    );
    expect(screen.findByTestId('machines:count')).not.toBeNull();
    expect(screen.getTextContent()).toContain('12 Machines · 3 online');
    await screen.update(
      <MainScreenHeader testID="machines" title="Machines" count={[null]} />,
    );
    expect(screen.findByTestId('machines:count')).toBeNull();
    await screen.unmount();
  });

  // The Home line stands in the page's top corner and keeps the Side Chat launcher's room there; a title row under it
  // that took the launcher too left a hole beside the avatar (Store 390).
  it("leaves the Side Chat launcher to a phone main screen's Home line, and takes it on a pushed page with no bar", async () => {
    const { SideChatLauncherReserveContext } = await import('@/components/sessions/sideChat/sideChatLauncherReserve');
    const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/navigationTitleChrome');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    device.type = 'phone';
    const titleRowTakesLauncher = async (pathname: string) => {
      device.pathname = pathname;
      const screen = await renderScreen(
        <InjectedAuthProvider credentials={null}>
          <SideChatLauncherReserveContext.Provider value={60}>
            <NavigationTitleChromeProvider showsTitle={false} pageTopOpen>
              <MainScreenHeader testID="boards" title="Boards" />
            </NavigationTitleChromeProvider>
          </SideChatLauncherReserveContext.Provider>
        </InjectedAuthProvider>,
      );
      const takes = screen.findByTestId('boards-side-chat-reserve') !== null;
      await screen.unmount();
      return takes;
    };
    expect(await titleRowTakesLauncher('/boards')).toBe(false);
    expect(await titleRowTakesLauncher('/boards/alpha')).toBe(true);
  });
});
