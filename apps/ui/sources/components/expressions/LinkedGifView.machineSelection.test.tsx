import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, onTestFinished, vi } from 'vitest';

import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { createGifMediaSourceFixture } from '@/dev/testkit/fixtures/gifMediaSourceFixture';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { saveAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { getStorage } from '@/sync/domains/state/storageStore';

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


it('keeps the posted GIF behind its reader’s consent when another Account changes focus', async () => {
  const network = await installSessionOpsNetworkBoundary();
  onTestFinished(() => network.dispose());
  const fixture = createGifMediaSourceFixture();
  onTestFinished(fixture.cleanup);
  const { PostedExpressionList } = await import('./PostedExpressionList');
  const storage = getStorage();
  const previous = storage.getState();
  onTestFinished(() => storage.setState({ settings: previous.settings, settingsScope: previous.settingsScope }));
  const lifetime: ServerAccountScopeLifetime = {
    scope: { serverId: fixture.serverId, accountId: 'transcript-reader' },
    isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
  };
  const ask = { ...settingsDefaults, askBeforeLoadingExternalGifs: true };
  const always = { ...ask, askBeforeLoadingExternalGifs: false };
  saveAccountSettings(lifetime.scope, ask, 1);
  storage.setState({ settingsScope: lifetime.scope, settings: ask });
  const otherScope = { serverId: fixture.serverId, accountId: 'other-account' };
  const otherLifetime = { ...lifetime, scope: otherScope };
  const render = (shellLifetime: ServerAccountScopeLifetime, readerLifetime: ServerAccountScopeLifetime | null = lifetime) => (
    <AppShellPluginUiProjectionValueProvider value={{
      pluginUiProjection: fixture.projection, pluginBrowserProjection: null, phase: 'current',
      interactionEnabled: true, machineId: fixture.machineId, serverId: shellLifetime.scope.serverId, accountLifetime: shellLifetime,
      platform: 'web', clientExecutableActivation: { status: 'ready' },
      reloadConnectedAccountProjection() {}, reloadClientExecutables() {},
    }}>
      <PostedExpressionList accountLifetime={readerLifetime} expressions={[{
        key: 'post', testID: 'post', expression: { kind: 'linked_gif', providerId: fixture.sourceId,
          vendorId: 'party-parrot', label: 'Party parrot', attribution: 'Gifly' },
      }]} />
    </AppShellPluginUiProjectionValueProvider>
  );
  const screen = await renderScreen(render(lifetime));
  onTestFinished(() => screen.unmount());
  await flushHookEffects();
  expect(screen.findByTestId('post')?.props.onPress).toEqual(expect.any(Function));

  await act(async () => storage.setState({ settingsScope: otherScope, settings: always }));
  await flushHookEffects();
  expect(screen.findByTestId('post')?.props.onPress).toEqual(expect.any(Function));

  // Another Account can project the same source ID without supplying this message's reader authority.
  await act(async () => storage.setState({ settings: ask }));
  await screen.update(render(otherLifetime));
  await flushHookEffects();
  expect(screen.findByTestId('post')?.props.onPress).toBeUndefined();
  expect(screen.getTextContent()).toContain('Party parrot');

  await screen.update(render(lifetime));
  await flushHookEffects();
  expect(screen.findByTestId('post')?.props.onPress).toEqual(expect.any(Function));

  await act(async () => storage.setState({ settings: always }));
  await screen.update(render(lifetime, null));
  await flushHookEffects();
  expect(screen.findByTestId('post')?.props.onPress).toBeUndefined();
  expect(screen.getTextContent()).toContain('Party parrot');
  expect(screen.findAll(node => node.props.uri === 'https://media.example/party-parrot.gif')).toHaveLength(0);
  expect(network.requests).toHaveLength(0);
  expect(network.httpRequests).toHaveLength(0);
  await screen.update(render(lifetime));

  await act(async () => fixture.publishBuiltInContentServices(false));
  await flushHookEffects();
  expect(screen.findByTestId('post')?.props.onPress).toBeUndefined();
  expect(screen.getTextContent()).toContain('Party parrot');
});
