import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '@/auth/context/AuthContext';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';

const { network, confirmCanonical } = vi.hoisted(() => ({
  network: { fetch: vi.fn() },
  confirmCanonical: vi.fn(async () => false),
}));
installTokenStorageWebPlatformMocks();
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/utils/system/runtimeFetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/system/runtimeFetch')>()),
  runtimeFetch: network.fetch,
}));
// The person's Keep/Use answer is the only presentation boundary; the connect owner and the sign-in pane are real.
vi.mock('./homeConnectPresentation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./homeConnectPresentation')>()),
  confirmCanonicalHomeUrl: confirmCanonical,
}));

await import('./HomeAddForm');

const ENTERED = 'http://127.0.0.1:53288';
const ADVERTISED = 'https://home.tailnet.example.ts.net:53443';
const origin = (input: RequestInfo | URL) => new URL(String(input)).origin;

function answerAsHome() {
  const base = createRootLayoutFeaturesResponse();
  const features = createRootLayoutFeaturesResponse({
    capabilities: {
      server: { canonicalServerUrl: ADVERTISED },
      serverIdentity: { serverIdentityId: 'srv_keep_address' },
      auth: {
        ...base.capabilities.auth,
        methods: [{ id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] }],
        keyChallenge: { v2: true },
      },
    },
  });
  network.fetch.mockImplementation(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith('/health')) return new Response('{}', { status: 200 });
    if (path.endsWith('/v1/features')) {
      return new Response(JSON.stringify(features), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  });
}

describe('Keep the entered Home address', () => {
  afterEach(async () => {
    network.fetch.mockReset();
    confirmCanonical.mockClear();
    vi.unstubAllGlobals();
    const { resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');
    resetServerProfilesRuntimeForTests();
  });

  it('names the kept address, never the advertised one, on the Home sign-in step and contacts only the kept address', async () => {
    vi.stubGlobal('location', { protocol: 'http:' });
    vi.stubGlobal('fetch', network.fetch);
    answerAsHome();
    const { HomeAddForm } = await import('./HomeAddForm');
    const screen = await renderScreen(
      <AuthProvider initialCredentials={null}>
        <HomeAddForm layout="step" testID="welcome-connect-home" initialPath="direct" initialAddress={ENTERED}
          onClose={() => {}} />
      </AuthProvider>,
    );
    await screen.pressByTestIdAsync('already-use-happier.home-connect');
    await vi.waitFor(() => expect(screen.findByTestId('already-use-happier.pane.home-sign-in')).not.toBeNull());
    expect(confirmCanonical).toHaveBeenCalledOnce();
    const context = screen.findByTestId('welcome-home-context');
    expect(context).not.toBeNull();
    expect(context!.props.accessibilityLabel).toContain('127.0.0.1:53288');
    expect(context!.props.accessibilityLabel).not.toContain('tailnet');
    // Choosing Keep sends nothing to the Home's advertised address; the sign-in service is a different party.
    const contacted = new Set(network.fetch.mock.calls.map(([input]) => origin(input)));
    expect(contacted).toContain(ENTERED);
    expect(contacted).not.toContain(new URL(ADVERTISED).origin);
    await screen.unmount();
  });
});
