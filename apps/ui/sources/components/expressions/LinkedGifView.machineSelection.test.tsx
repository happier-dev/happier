import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { createGifMediaSourceFixture } from '@/dev/testkit/fixtures/gifMediaSourceFixture';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { settingsDefaults, settingsParse } from '@/sync/domains/settings/settings';
import { saveAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import { getStorage } from '@/sync/domains/state/storageStore';

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('@legendapp/list/react-native', async () =>
  (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
const { LinkedGifContent, LinkedGifView } = await import('./LinkedGifView');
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
  onTestFinished(() => storage.setState({ settings: previous.settings,
    settingsScope: previous.settingsScope, settingsVersion: previous.settingsVersion }));
  const lifetime: ServerAccountScopeLifetime = {
    scope: { serverId: fixture.serverId, accountId: 'transcript-reader' },
    isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
  };
  const ask = { ...settingsDefaults, askBeforeLoadingExternalGifs: true };
  const always = { ...ask, askBeforeLoadingExternalGifs: false };
  saveAccountSettings(lifetime.scope, ask, 1);
  storage.setState({ settingsScope: lifetime.scope, settings: ask, settingsVersion: 1 });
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

it('waits for Load once in the picker and a posted GIF before another Home’s settings arrive', async () => {
  const network = await installSessionOpsNetworkBoundary();
  onTestFinished(() => network.dispose());
  const homeUrl = 'https://gif-pending-home.test';
  const home = await network.addHome(homeUrl, 'pending-gif-reader', { serverIdentityId: 'srv_gif_fixture' });
  const binding = await resolveServerCredentialAccountScope(home.id);
  if (binding.kind !== 'bound') throw new Error('Missing GIF reader Account');
  const lifetime = captureServerCredentialAccountScopeLifetime(binding);
  const fixture = createGifMediaSourceFixture({ serverId: lifetime.scope.serverId });
  onTestFinished(fixture.cleanup);
  const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
  const mediaHome = await createExternalActionAccountHttpBoundary({
    serverUrl: homeUrl, serverIdentityId: 'srv_gif_fixture', accountId: lifetime.scope.accountId,
    machineId: fixture.machineId, actionId: ACTION_INVOKE_ACTION_ID_V1, tokenEpoch: 0,
    requesterInvocation: 'optional',
    async execute(input) {
      const request = getActionSpec(ACTION_INVOKE_ACTION_ID_V1).inputSchema.parse(input);
      const response = await fixture.execute(fixture.machineId, {
        qualifiedActionId: buildQualifiedPluginContributionKey(request.action),
        input: request.input === undefined ? undefined : PluginJsonValueV2Schema.parse(request.input),
        executionSurface: 'ui',
      });
      if (!response.supported || !response.result.ok) throw new Error('Missing GIF provider fixture result');
      return response.result.result;
    },
  });
  network.setHttpResponder((input, init) => mediaHome.handle(new URL(String(input)), init));
  network.respond(RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ,
    { ok: true, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } });
  const storage = getStorage();
  const { settingsScope, settings, settingsVersion } = storage.getState();
  onTestFinished(() => storage.setState({ settingsScope, settings, settingsVersion }));
  storage.setState({ settingsScope: { serverId: 'focused-home', accountId: 'focused-reader' },
    settings: settingsDefaults, settingsVersion: 1 });
  await import('@/sync/syncEngine');
  const { ExpressionPicker } = await import('./ExpressionPicker');
  const render = (mount: string) => (
    <AppShellPluginUiProjectionValueProvider value={{
      pluginUiProjection: fixture.projection, pluginBrowserProjection: null, phase: 'current',
      interactionEnabled: true, machineId: fixture.machineId, serverId: fixture.serverId, accountLifetime: lifetime,
      platform: 'web', clientExecutableActivation: { status: 'ready' },
      reloadConnectedAccountProjection() {}, reloadClientExecutables() {},
    }}>
      <ExpressionPicker key={`picker-${mount}`} accountLifetime={lifetime} mode="compose"
        installedPacks={[]} onPick={() => {}} onClose={() => {}} />
      <LinkedGifView key={`posted-${mount}`} accountLifetime={lifetime} testID="pending-posted-gif"
        expression={{ kind: 'linked_gif', providerId: fixture.sourceId, vendorId: 'ship-it',
          label: 'Ship it', attribution: 'Gifly' }} />
    </AppShellPluginUiProjectionValueProvider>
  );
  const screen = await renderScreen(render('pending'));
  onTestFinished(() => screen.unmount());
  const loadPicker = 'expression-picker-gif-load-once';
  const loadPosted = 'pending-posted-gif';
  const providerActions = () => fixture.execute.mock.calls.map(([, request]) => request.qualifiedActionId);
  const hasPostedImage = () => screen.findAll(node => node.props.uri === 'https://media.example/ship-it.gif').length > 0;
  await screen.pressByTestIdAsync('expression-picker-tab:gifs');
  await flushHookEffects();
  expect.soft(screen.findByTestId(loadPicker)).not.toBeNull();
  expect.soft(screen.findByTestId(loadPosted)?.props.onPress).toEqual(expect.any(Function));
  expect(network.requests.filter(({ method }) => method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ
    || method === RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE)).toHaveLength(0);
  expect(network.httpRequests.filter(({ url }) => new URL(url).pathname.includes(`/actions/${ACTION_INVOKE_ACTION_ID_V1}`)))
    .toHaveLength(0);
  expect(providerActions()).toEqual([]);
  expect(hasPostedImage()).toBe(false);

  await screen.pressByTestIdAsync(loadPicker);
  await vi.waitFor(() => expect(providerActions()).toEqual(['acme.gifs/search']));
  await vi.waitFor(() => expect(screen.findByTestId('expression-gif-party-parrot')).not.toBeNull());
  await screen.pressByTestIdAsync(loadPosted);
  await vi.waitFor(() => expect(hasPostedImage()).toBe(true));
  expect(providerActions()).toEqual(['acme.gifs/search', 'acme.gifs/acquire']);

  await act(async () => saveAccountSettings(lifetime.scope,
    settingsParse({ askBeforeLoadingExternalGifs: true }), 1));
  await screen.update(render('accepted-ask'));
  await screen.pressByTestIdAsync('expression-picker-tab:gifs');
  await flushHookEffects();
  expect(screen.findByTestId(loadPicker)).not.toBeNull();
  expect(screen.findByTestId(loadPosted)?.props.onPress).toEqual(expect.any(Function));
  expect(providerActions()).toEqual(['acme.gifs/search', 'acme.gifs/acquire']);

  await act(async () => saveAccountSettings(lifetime.scope, settingsParse({}), 2));
  await vi.waitFor(() => {
    expect(screen.findByTestId('expression-gif-party-parrot')).not.toBeNull();
    expect(hasPostedImage()).toBe(true);
  });
  expect(providerActions().slice(2).sort()).toEqual(['acme.gifs/acquire', 'acme.gifs/search']);
});
