import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { renderScreen } from '@/dev/testkit';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';
import { AuthProvider } from '@/auth/context/AuthContext';
import type { CustomModalChromeConfig } from '@/modal/types';

const { network } = vi.hoisted(() => ({ network: { fetch: vi.fn() } }));
installTokenStorageWebPlatformMocks();
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
// The Home's HTTP answers are the system boundary; the flow, the connect owner and the sign-in pane are real.
vi.mock('@/utils/system/runtimeFetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/system/runtimeFetch')>()),
  runtimeFetch: network.fetch,
}));

// Collect the real owner graph before the behavior test deadline starts.
await import('./HomeAddForm');

function answerAsHome(url: string) {
  const base = createRootLayoutFeaturesResponse();
  const features = createRootLayoutFeaturesResponse({
    capabilities: {
      server: { canonicalServerUrl: url },
      serverIdentity: { serverIdentityId: 'srv_sheet_home' },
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
    if (path.endsWith('/v1/features'))
      return new Response(JSON.stringify(features), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    return new Response('{}', { status: 404 });
  });
}

type Card = Extract<CustomModalChromeConfig, { kind: 'card' }>;

describe('Add a Home as a flow sheet', () => {
  afterEach(async () => {
    network.fetch.mockReset();
    vi.unstubAllGlobals();
    (
      await import('@/sync/domains/server/serverProfiles')
    ).resetServerProfilesRuntimeForTests();
  });

  it('asks where the Home lives with the paths as choice rows, the chosen one holding its pane and its primary in the footer', async () => {
    vi.stubGlobal('location', { protocol: 'https:' });
    vi.stubGlobal('fetch', network.fetch);
    answerAsHome('https://sheet-home.example.test');
    const chromes: Card[] = [];
    const onClose = vi.fn();
    const { HomeAddForm } = await import('./HomeAddForm');
    const screen = await renderScreen(
      <AuthProvider initialCredentials={null}>
        <ModalChromeHost
          onChrome={(chrome) => {
            if (chrome?.kind === 'card') chromes.push(chrome);
          }}
        >
          {(setChrome) => (
            <HomeAddForm
              layout="flow"
              testID="add-home-sheet"
              setChrome={setChrome}
              initialPath="direct"
              initialAddress="https://sheet-home.example.test"
              onClose={onClose}
            />
          )}
        </ModalChromeHost>
      </AuthProvider>,
    );

    // Where: the question head with the flow's dots, no Back, every path a row; the chosen row holds its pane.
    const where = chromes.at(-1)!;
    expect(where).toMatchObject({
      header: 'question',
      screenKey: 'where',
      title: 'Where should this Home live?',
    });
    expect(where.headerTop).toBeTruthy();
    expect(where.back).toBeUndefined();
    expect(screen.findByTestId('add-home-sheet.choice:direct')).not.toBeNull();
    expect(
      screen.findByTestId('add-home-sheet.choice:other_service'),
    ).not.toBeNull();
    expect(
      screen.findByTestId('already-use-happier.pane.direct'),
    ).not.toBeNull();
    // The pane's Connect is the sheet's one primary, not a button beside the field.
    expect(screen.findByTestId('already-use-happier.home-connect')).toBeNull();

    await screen.pressByTestIdAsync('add-home-sheet.primary');
    await vi.waitFor(() =>
      expect(
        screen.findByTestId('already-use-happier.pane.home-sign-in'),
      ).not.toBeNull(),
    );
    // Sign in: the third dot, the rows gone, and the sheet's Back the one way back to Where.
    const signIn = chromes.at(-1)!;
    expect(signIn).toMatchObject({
      header: 'question',
      screenKey: 'sign_in',
      title: 'Sign in',
    });
    expect(screen.findByTestId('add-home-sheet.choice:direct')).toBeNull();
    expect(screen.findByTestId('already-use-happier.another-way')).toBeNull();
    expect(typeof signIn.back?.onPress).toBe('function');
    await act(async () => {
      signIn.back!.onPress();
    });
    expect(
      screen.findByTestId('already-use-happier.pane.direct'),
    ).not.toBeNull();
    expect(chromes.at(-1)).toMatchObject({ screenKey: 'where' });

    // Cancel is the footer's quiet dismissal.
    await screen.pressByTestIdAsync('add-home-sheet.cancel');
    expect(onClose).toHaveBeenCalledOnce();
    await screen.unmount();
  });
});
