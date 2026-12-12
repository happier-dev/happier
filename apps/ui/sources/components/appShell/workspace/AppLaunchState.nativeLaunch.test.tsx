import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { AppLaunchState } from './AppLaunchState';

const reducedMotion = vi.hoisted(() => ({ value: false }));
const splash = vi.hoisted(() => ({ hideAsync: vi.fn(async () => {}) }));

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock(
    { platformOS: 'ios' },
  ),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
vi.mock('@/hooks/ui/useReducedMotionPreference', async () => {
  const { createReducedMotionPreferenceModuleMock } = await import('@/dev/testkit/mocks/reducedMotionPreference');
  return createReducedMotionPreferenceModuleMock(() => reducedMotion.value);
});
vi.mock('@/components/atmosphere/glyph/glyphAtlas.native', async () => ({
  glyphAtlas: (await import('@/dev/testkit/mocks/reactNativeSkia'))
    .createGlyphAtlasRasterMock,
}));
// The native splash is a platform SDK: the Loading mark takes over from it.
vi.mock('expo-splash-screen', () => splash);
vi.mock('@shopify/react-native-skia', async () =>
  (
    await import('@/dev/testkit/mocks/reactNativeSkia')
  ).createReactNativeSkiaGlyphMock(),
);

afterEach(() => {
  standardCleanup();
  reducedMotion.value = false;
  splash.hideAsync.mockClear();
});

// Phones have no launch curtain: boot and Account restore continue the Expo splash's mark themselves.
it('continues the splash with the live Loading mark while Account restore is pending', async () => {
  const screen = await renderScreen(
    <AppLaunchState testID="workspace-account-restoring" />,
  );
  await vi.dynamicImportSettled();

  expect(screen.findHostByTestId('launch-curtain-live')).not.toBeNull();
});

it("keeps reduced motion on the splash's still mark", async () => {
  reducedMotion.value = true;
  const screen = await renderScreen(
    <AppLaunchState testID="workspace-account-restoring" />,
  );
  await vi.dynamicImportSettled();

  expect(screen.findHostByTestId('launch-curtain-still')).not.toBeNull();
  expect(screen.findHostByTestId('launch-curtain-live')).toBeNull();
});

// The splash poster is the Loading mark's first frame: the splash leaves as soon as the mark has drawn, not when boot
// completes, so the mark breathes and gathers digits while the app is still starting.
it('hands the native splash to the Loading mark once its Still frame has drawn', async () => {
  reducedMotion.value = true;
  const screen = await renderScreen(<AppLaunchState testID="app-boot-loading" />);
  await vi.dynamicImportSettled();
  expect(splash.hideAsync).not.toHaveBeenCalled();

  await React.act(async () => {
    screen.findHostByTestId('launch-curtain-still')?.props.onLoad?.();
  });

  expect(splash.hideAsync).toHaveBeenCalledTimes(1);
});

it('hands the native splash to the live Loading mark once it has painted', async () => {
  const screen = await renderScreen(<AppLaunchState testID="app-boot-loading" />);
  await vi.dynamicImportSettled();

  expect(screen.findHostByTestId('launch-curtain-live')).not.toBeNull();
  expect(splash.hideAsync).toHaveBeenCalled();
});
