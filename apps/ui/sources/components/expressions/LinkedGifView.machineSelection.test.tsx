import * as React from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';

import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { createGifMediaSourceFixture } from '@/dev/testkit/fixtures/gifMediaSourceFixture';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { LinkedGifContent } = await import('./LinkedGifView');
const { useExpressionMediaSourceContext } = await import('./useExpressionMediaSources');

it('keeps a posted GIF resolved when only the active Machine selection changes', async () => {
  const fixture = createGifMediaSourceFixture();
  onTestFinished(fixture.cleanup);
  const expression = {
    kind: 'linked_gif', providerId: fixture.sourceId, vendorId: 'party-parrot',
    label: 'Party parrot', attribution: 'Gifly',
  } as const;

  function PostedGif() {
    const { context, mediaSourcesRevision } = useExpressionMediaSourceContext();
    const withActionTransport = React.useMemo(() => ({ ...context, execute: fixture.execute }), [context]);
    return <LinkedGifContent expression={expression} context={withActionTransport}
      mediaSourcesRevision={mediaSourcesRevision} askBeforeLoadingExternalGifs={false} />;
  }
  const render = (machineId: string) => (
    <AppShellPluginUiProjectionValueProvider value={{
      pluginUiProjection: fixture.projection, pluginBrowserProjection: null, phase: 'current',
      interactionEnabled: true, machineId, serverId: fixture.serverId, accountLifetime: null,
      platform: 'web', clientExecutableActivation: { status: 'ready' },
      reloadConnectedAccountProjection() {}, reloadClientExecutables() {},
    }}>
      <PostedGif />
    </AppShellPluginUiProjectionValueProvider>
  );
  const screen = await renderScreen(render(fixture.machineId));
  onTestFinished(() => screen.unmount());
  const shown = () => screen.findAll(node => node.props.uri === 'https://media.example/party-parrot.gif').length > 0;
  await flushHookEffects();
  expect(shown()).toBe(true);
  expect(fixture.execute).toHaveBeenCalledTimes(1);

  await screen.update(render('another-active-machine'));
  await flushHookEffects();
  expect(shown()).toBe(true);
  expect(fixture.execute).toHaveBeenCalledTimes(1);

  fixture.publishBuiltInContentServices(false);
  await flushHookEffects();
  expect(shown()).toBe(false);
  expect(fixture.execute).toHaveBeenCalledTimes(1);
});
