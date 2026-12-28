import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { useHomeChannelApps } from '@/components/plugins/homeChannelApps/useHomeChannelApps';
import { useGithubHomeAppReturn } from '@/components/settings/plugins/webhooks/useGithubHomeAppReturn';
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { AuthProvider } from '@/auth/context/AuthContext';
import { router } from 'expo-router';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { homeProfileForTests } from '@/auth/storage/tokenStorage.testHelpers';
import { getActiveServerId, getDeviceDefaultServerId, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import {
  isHomeChannelAppReturnFor,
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
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>>;
beforeEach(async () => {
  browser = await installBrowserRuntimeForTests({ url: 'https://app.happier.dev/oauth/slack' });
});
afterEach(async () => {
  await screen?.unmount();
  screen = undefined;
  recordHomeChannelAppReturn(null);
  await TokenStorage.clearPendingExternalConnect();
  browser.restore();
  vi.clearAllMocks();
});

async function seedApprovalHome() {
  const home = homeProfileForTests('home-a', 'https://home-a.test');
  await seedPersistedHomeProfilesForTests({ profiles: [home], activeServerId: home.id, browserStorage: browser.storage });
  await setActiveServerId(home.id, { scope: 'device' });
}

async function renderReturn(params: Record<string, string>) {
  boundary.params = { ...params };
  screen = await renderScreen(
    <AuthProvider initialCredentials={null}>
      <OAuthProviderReturn />
    </AuthProvider>,
  );
}

it.each([
  ['slack', '/channels?machineId=computer'],
  ['discord', '/channels?machineId=computer'],
  ['github', '/settings/plugins/webhooks'],
])('returns an approved %s app through the Home that asked even when another Home is focused', async (provider, returnTo) => {
  const homeAIdentity = 'srv_home_return_a';
  const homeBIdentity = 'srv_home_return_b';
  const homeA = homeProfileForTests('home-return-a', 'https://home-return-a.test', { serverIdentityId: homeAIdentity });
  const homeB = homeProfileForTests('home-return-b', 'https://home-return-b.test', { serverIdentityId: homeBIdentity });
  await seedPersistedHomeProfilesForTests({ profiles: [homeA, homeB], activeServerId: homeB.id, browserStorage: browser.storage });
  await setActiveServerId(homeB.id, { scope: 'device' });
  expect(getActiveServerId()).toBe(homeBIdentity);
  const requester = { serverId: homeAIdentity, accountId: 'account-a' };
  const otherAccount = { serverId: homeBIdentity, accountId: 'account-b' };
  expect(await TokenStorage.setPendingExternalConnect({
    provider, returnTo, ...requester, serverUrl: homeA.serverUrl,
  })).toBe(true);
  const channelAppInstallation = provider === 'github' ? JSON.stringify({
    installationId: '123',
    installationAuthorizationRef: 'approved-once',
    targetMaterialization: {
      machineId: 'computer', materializationId: 'github-on-computer', pluginId: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1.pluginId,
    },
  }) : provider === 'discord' ? JSON.stringify({
    applicationId: '100',
    scope: { kind: 'guildChannel', guildId: '200', channelId: '300', guildJoinedAtMs: 1 },
    installationAuthorizationRef: 'approved-once',
  }) : 'pending-approval';
  await renderReturn({ provider, flow: 'connect', channelAppInstallation });
  await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(returnTo));
  expect(getActiveServerId()).toBe(homeAIdentity);
  expect(getDeviceDefaultServerId()).toBe(homeB.id);
  const returned = readHomeChannelAppReturn();
  expect(returned).toMatchObject({ installation: channelAppInstallation, requestedBy: requester });
  if (!returned) throw new Error('Expected the delivered app approval');
  expect(isHomeChannelAppReturnFor(returned, otherAccount)).toBe(false);
  expect(isHomeChannelAppReturnFor(returned, { ...requester, accountId: otherAccount.accountId })).toBe(false);
  expect(isHomeChannelAppReturnFor(returned, requester)).toBe(true);
  expect(await TokenStorage.getPendingExternalConnect()).toBeNull();

  if (provider === 'github') {
    const executeAction = vi.fn(async (_action: string, _input: unknown) => ({
      webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAQ', revision: 1, readiness: 'ready',
      publicUrl: 'https://home-return-a.test/v1/plugins/webhooks/shared',
    }));
    const hook = await renderHook(scope => useGithubHomeAppReturn(executeAction, true, scope), { initialProps: otherAccount });
    try {
      expect(executeAction).not.toHaveBeenCalled();
      await hook.rerender(requester);
      await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ kind: 'connected' }));
      expect(executeAction).toHaveBeenCalledTimes(1);
      expect(readHomeChannelAppReturn()).toBeNull();
    } finally {
      await hook.unmount();
    }
  }
  if (provider === 'discord') {
    const lifetime = (scope: typeof requester) => ({
      scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }),
    });
    const destination = lifetime(requester);
    const hook = await renderHook(scope => useHomeChannelApps(scope, 'computer'), { initialProps: lifetime(otherAccount) });
    try {
      expect(hook.getCurrent().progress).toEqual({ kind: 'idle' });
      expect(readHomeChannelAppReturn()).toEqual(returned);
      await hook.rerender(destination);
      await vi.waitFor(() => expect(hook.getCurrent().progress).toMatchObject({
        kind: 'added', installationAuthorizationRef: 'approved-once',
      }));
      expect(readHomeChannelAppReturn()).toBeNull();
      await hook.unmount();
      const revisited = await renderHook(() => useHomeChannelApps(destination, 'computer'));
      try {
        expect(revisited.getCurrent().progress).toEqual({ kind: 'idle' });
      } finally {
        await revisited.unmount();
      }
    } finally {
      await hook.unmount();
    }
  }
});

it('takes an approved Slack app back to the page that asked for it', async () => {
  await seedApprovalHome();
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
  await seedApprovalHome();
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

it('returns to Webhooks without offering an unbound GitHub installation', async () => {
  await renderReturn({ provider: 'github', flow: 'connect', channelAppInstallation: '{"approved":true}' });
  await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/settings/plugins/webhooks'));
  expect(readHomeChannelAppReturn()).toEqual({
    pluginId: 'happier.scm.forge.github',
    error: 'approval_not_started',
  });
});

it('leaves a sign-in identity that has the same provider name to the sign-in page', async () => {
  await renderReturn({ provider: 'slack', flow: 'connect', error: 'access_denied' });
  await vi.waitFor(() => expect(router.replace).toHaveBeenCalled());
  expect(router.replace).not.toHaveBeenCalledWith('/settings/plugins/happier.channels/connections');
  expect(readHomeChannelAppReturn()).toBeNull();
});
