import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { AuthProvider } from '@/auth/context/AuthContext';
import { router } from 'expo-router';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import {
  readHomeChannelAppReturn,
  recordHomeChannelAppReturn,
} from '@/components/plugins/homeChannelApps/homeChannelAppReturn';

installTokenStorageWebPlatformMocks();
const boundary = vi.hoisted(() => ({ params: {} as Record<string, string> }));
vi.mock('socket.io-client', async (original) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(original),
);
vi.mock('expo-router', async () => ({
  ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
  useLocalSearchParams: () => boundary.params,
}));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock(
  '@/modal',
  async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);

await initializeAuthRouteRuntimeForTests();
const { default: OAuthProviderReturn } = await import('./[provider]');

let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
afterEach(async () => {
  await screen?.unmount();
  screen = undefined;
  recordHomeChannelAppReturn(null);
  await TokenStorage.clearPendingExternalConnect();
  vi.clearAllMocks();
});

async function renderReturn(params: Record<string, string>) {
  boundary.params = { ...params };
  screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <OAuthProviderReturn />
    </AuthProvider>,
  );
}

it('takes an approved Slack app back to the page that asked for it', async () => {
  await TokenStorage.setPendingExternalConnect({
    provider: 'slack',
    returnTo: '/channels?machineId=computer',
    serverId: 'home-a',
    accountId: 'account-a',
    serverUrl: 'https://home-a.test',
  });
  await renderReturn({ provider: 'slack', flow: 'connect', channelAppInstallation: 'pending-approval' });
  await vi.waitFor(() =>
    expect(router.replace).toHaveBeenCalledWith('/channels?machineId=computer'),
  );
  expect(readHomeChannelAppReturn()).toEqual({
    pluginId: 'happier.channel.slack',
    installation: 'pending-approval',
    requestedBy: { serverId: 'home-a', accountId: 'account-a' },
  });
  expect(await TokenStorage.getPendingExternalConnect()).toBeNull();
});

it('takes a refusal to the Channels page when this browser does not know who asked', async () => {
  await renderReturn({ provider: 'slack', flow: 'connect', channelAppError: 'access_denied' });
  await vi.waitFor(() =>
    expect(router.replace).toHaveBeenCalledWith('/settings/plugins/happier.channels/connections'),
  );
  expect(readHomeChannelAppReturn()).toEqual({
    pluginId: 'happier.channel.slack',
    error: 'access_denied',
  });
});

it('takes an approved Discord place back to the page that asked for it', async () => {
  await TokenStorage.setPendingExternalConnect({
    provider: 'discord',
    returnTo: '/channels?machineId=computer',
    serverId: 'home-a',
    accountId: 'account-a',
    serverUrl: 'https://home-a.test',
  });
  await renderReturn({ provider: 'discord', flow: 'connect', channelAppInstallation: '{"approved":true}' });
  await vi.waitFor(() =>
    expect(router.replace).toHaveBeenCalledWith('/channels?machineId=computer'),
  );
  expect(readHomeChannelAppReturn()).toEqual({
    pluginId: 'happier.channel.discord',
    installation: '{"approved":true}',
    requestedBy: { serverId: 'home-a', accountId: 'account-a' },
  });
});

it('takes an approved GitHub app to the page that finishes webhooks', async () => {
  await renderReturn({ provider: 'github', flow: 'connect', channelAppInstallation: '{"approved":true}' });
  await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/settings/plugins/webhooks'));
  expect(readHomeChannelAppReturn()).toEqual({
    pluginId: 'happier.scm.forge.github',
    installation: '{"approved":true}',
  });
});

it('leaves a sign-in identity that has the same provider name to the sign-in page', async () => {
  await renderReturn({ provider: 'slack', flow: 'connect', error: 'access_denied' });
  await vi.waitFor(() => expect(router.replace).toHaveBeenCalled());
  expect(router.replace).not.toHaveBeenCalledWith('/settings/plugins/happier.channels/connections');
  expect(readHomeChannelAppReturn()).toBeNull();
});
