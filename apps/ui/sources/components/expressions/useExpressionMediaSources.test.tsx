import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import {
  AppShellPluginUiProjectionValueProvider,
  type AppShellPluginUiProjectionValue,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createGifMediaSourceFixture } from '@/dev/testkit/fixtures/gifMediaSourceFixture';

vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);

const { useExpressionGifSource } = await import('./useExpressionMediaSources');

const cleanups: Array<() => void> = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  standardCleanup();
});

it('withdraws and restores the GIF source live when the Home turns built-in content services off and on', async () => {
  const fixture = createGifMediaSourceFixture();
  cleanups.push(fixture.cleanup);
  const value: AppShellPluginUiProjectionValue = {
    pluginUiProjection: fixture.projection,
    pluginBrowserProjection: null,
    phase: 'current',
    interactionEnabled: true,
    machineId: fixture.machineId,
    serverId: fixture.serverId,
    platform: 'web',
    accountLifetime: null,
    clientExecutableActivation: { status: 'ready' },
    reloadConnectedAccountProjection() {},
    reloadClientExecutables() {},
  };
  const hook = await renderHook(() => useExpressionGifSource(), {
    wrapper: (props) => (
      <AppShellPluginUiProjectionValueProvider value={value}>
        {props.children}
      </AppShellPluginUiProjectionValueProvider>
    ),
  });
  try {
    expect(hook.getCurrent().source?.id).toBe(fixture.sourceId);
    // Same projected map identity: only the Home bit changes.
    await act(async () => {
      fixture.publishBuiltInContentServices(false);
    });
    expect(hook.getCurrent().source).toBeNull();
    await act(async () => {
      fixture.publishBuiltInContentServices(true);
    });
    expect(hook.getCurrent().source?.id).toBe(fixture.sourceId);
  } finally {
    await hook.unmount();
  }
});
