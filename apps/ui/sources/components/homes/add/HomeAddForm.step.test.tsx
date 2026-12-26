import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { renderScreen } from '@/dev/testkit';
import { AuthProvider } from '@/auth/context/AuthContext';
import { buildHomeQrInviteDeepLink } from '@/auth/pairing/pairingUrl';
import { encodeBase64 } from '@/encryption/base64';
import { t } from '@/text';

const { network, routerPush } = vi.hoisted(() => ({ network: { fetch: vi.fn() }, routerPush: vi.fn() }));
installTokenStorageWebPlatformMocks();
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: routerPush } }).module;
});
// The Home's HTTP answers are the system boundary; the add-home flow, connect owner and sign-in pane are real.
// The module's other transports stay real and reach the platform fetch, which the test points at the same Home.
vi.mock('@/utils/system/runtimeFetch', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/system/runtimeFetch')>()),
    runtimeFetch: network.fetch,
}));

// Collect the real owner graph before the behavior test deadline starts.
await import('./HomeAddForm');

function answerAsHome(url: string, authEntry?: Promise<Response>) {
  const base = createRootLayoutFeaturesResponse();
  const features = createRootLayoutFeaturesResponse({
    capabilities: {
      server: { canonicalServerUrl: url },
      serverIdentity: { serverIdentityId: 'srv_direct_step' },
      auth: {
        ...base.capabilities.auth,
        methods: [
          {
            id: 'key_challenge',
            actions: [{ id: 'login', enabled: true, mode: 'keyed' }],
          },
        ],
        keyChallenge: { v2: true },
      },
    },
  });
  network.fetch.mockImplementation(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith('/health')) return new Response('{}', { status: 200 });
    if (authEntry && path.endsWith('/v1/auth/entry')) return authEntry;
    if (path.endsWith('/v1/features'))
      return new Response(JSON.stringify(features), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    return new Response('{}', { status: 404 });
  });
}

describe('Add Home as a step of a host page (the Welcome wizard)', () => {
  afterEach(async () => {
    network.fetch.mockReset();
    routerPush.mockClear();
    vi.unstubAllGlobals();
    const { resetServerProfilesRuntimeForTests } =
      await import('@/sync/domains/server/serverProfiles');
    resetServerProfilesRuntimeForTests();
  });

  it('opens a pairing link pasted in the same field used for a Home address', async () => {
    const { HomeAddForm } = await import('./HomeAddForm');
    const onClose = vi.fn();
    const screen = await renderScreen(
      <AuthProvider initialCredentials={null}>
        <HomeAddForm layout="step" testID="welcome-connect-home" initialPath="direct" onClose={onClose} />
      </AuthProvider>,
    );
    expect(screen.findByTestId('already-use-happier.home-link')).toBeNull();
    const homeUrl = 'https://paired-home.example.test';
    const now = Date.now();
    const invitation = buildHomeQrInviteDeepLink({ invite: {
      v: 2,
      intent: 'home_device',
      direction: 'trusted_home_displays',
      pairId: 'pair-1',
      home: {
        v: 1,
        homeServerIdentityId: 'srv_paired_home',
        canonicalServerUrl: homeUrl,
        revision: 1,
        endpoints: [{ kind: 'https', url: homeUrl }],
      },
      qrSecretBase64Url: encodeBase64(new Uint8Array(32).fill(3), 'base64url'),
      issuedAtMs: now,
      expiresAtMs: now + 60_000,
    } });
    await act(async () => {
      screen.findByTestId('already-use-happier.home-address')?.props.onChangeText?.(invitation);
    });
    await screen.pressByTestIdAsync('already-use-happier.home-connect');
    expect(onClose).toHaveBeenCalledOnce();
    expect(routerPush).toHaveBeenCalledWith(expect.stringMatching(/^\/restore\?/));
    expect(network.fetch).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('signs in to a directly connected Home with the host back control as the only way back', async () => {
    vi.stubGlobal('location', { protocol: 'https:' });
    // The feature probe uses the platform fetch and the reachability probe runtimeFetch: one fake Home answers both.
    vi.stubGlobal('fetch', network.fetch);
    const catalog = createDeferred<Response>();
    answerAsHome('https://accounts.example.test', catalog.promise);
    const backChanges: Array<Readonly<{ onPress?: () => void }> | null> = [];
    const { HomeAddForm } = await import('./HomeAddForm');
    const screen = await renderScreen(
      <AuthProvider initialCredentials={null}>
      <HomeAddForm
        layout="step"
        testID="welcome-connect-home"
        initialPath="direct"
        initialAddress="https://accounts.example.test/"
        onClose={() => {}}
        onBackChange={(next) => {
          backChanges.push(next);
        }}
      />
      </AuthProvider>,
    );

    // The direct pane leaves back to its host (the wizard returns to the welcome).
    expect(
      screen.findByTestId('already-use-happier.pane.direct'),
    ).not.toBeNull();
    expect(backChanges.at(-1) ?? null).toBeNull();

    await screen.pressByTestIdAsync('already-use-happier.home-connect');
    await vi.waitFor(() =>
      expect(
        screen.findByTestId('already-use-happier.pane.home-sign-in'),
      ).not.toBeNull(),
    );
    // One way back: the host's control, not a pane link plus a Back card under the methods.
    expect(screen.findByTestId('already-use-happier.another-way')).toBeNull();
    const welcome = screen.findByTestId('welcome-decision-panel');
    expect(welcome).not.toBeNull();
    const rows = welcome!.findAll(({ props }) =>
      props.testID === 'welcome-doors' || props.testID === 'welcome-notice-slot',
    );
    expect([...new Set(rows.map(({ props }) => props.testID))]).toEqual([
      'welcome-doors',
      'welcome-notice-slot',
    ]);
    await act(async () => catalog.resolve(new Response('{}', { status: 404 })));
    await vi.waitFor(() =>
      expect(
        screen.findByTestId('welcome-auth-loading'),
      ).toBeNull(),
    );
    expect(screen.findByTestId('home-auth-back')).toBeNull();
    // The Home answers with its own welcome (FO-TASTE-1 F5): the one welcome view, named by that Home,
    // whose door opens the chosen way in the Home sign-in owner.
    expect(screen.findByTestId('welcome-decision-panel')).not.toBeNull();
    expect(screen.findByTestId('welcome-home-context')).not.toBeNull();
    // Choosing another Home is the previous step, not a locked choice on this one.
    expect(screen.findByTestId('welcome-home-change-unavailable')).toBeNull();
    // "I already use Happier" opens this Home's ways; the key leads them and opens the key form.
    await screen.pressByTestIdAsync('welcome-scan-existing-home');
    await screen.pressByTestIdAsync('welcome-home-key');
    await vi.waitFor(() => expect(screen.findByTestId('restore-manual-secret-input')).not.toBeNull());
    expect(screen.findByTestId('welcome-decision-panel')).toBeNull();
    // The key page says which Home and which key it asks for.
    expect(screen.getTextContent()).toContain(t('setupOnboarding.authSecretKeyTitle'));
    expect(screen.findByTestId('home-sign-in-key-home')).not.toBeNull();
    const pressBack = async () => {
      const back = backChanges.at(-1);
      expect(typeof back?.onPress).toBe('function');
      await act(async () => {
        back!.onPress!();
      });
    };
    // Back leads through the ways of signing in and this Home's welcome before it returns to the address.
    await pressBack();
    expect(screen.findByTestId('restore-manual-secret-input')).toBeNull();
    expect(screen.findByTestId('welcome-home-key')).not.toBeNull();
    await pressBack();
    expect(screen.findByTestId('welcome-home-key')).toBeNull();
    expect(screen.findByTestId('welcome-scan-existing-home')).not.toBeNull();
    await pressBack();
    expect(
      screen.findByTestId('already-use-happier.pane.direct'),
    ).not.toBeNull();
    expect(screen.findByTestId('already-use-happier.home-address')?.props.value).toBe('https://accounts.example.test/');
    expect(backChanges.at(-1) ?? null).toBeNull();
    await screen.unmount();
  });
});
