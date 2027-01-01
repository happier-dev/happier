import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createServerAccountConnectionProbeHttpResponse, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { renderScreen } from '@/dev/testkit';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';
import { createdSshHomeDescriptor, createPersonalHomeOverSshHost } from '@/dev/testkit/harness/personalHomeOverSshHost';
import { AuthProvider } from '@/auth/context/AuthContext';
import type { CustomModalChromeConfig } from '@/modal/types';

const { network } = vi.hoisted(() => ({ network: { fetch: vi.fn() } }));
installTokenStorageWebPlatformMocks();
installDisconnectedServerSocketBoundary();
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);
// The Home's HTTP answers are the system boundary; the flow, the connect owner and the sign-in pane are real.
// One setup runner serves the whole file; it talks to the simulated desktop.
vi.hoisted(() => { process.env.EXPO_PUBLIC_SYSTEM_TASKS_RUNNER_MODE = 'tauri'; });
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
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

/** The footer primary's label, read from the button that carries the sheet's primary test id. */
function primaryTitle(screen: Awaited<ReturnType<typeof renderScreen>>): unknown {
  return screen.findAllByTestId('add-home-sheet.primary').find((node) => typeof node.props.title === 'string')?.props.title;
}

describe('Add a Home as a flow sheet', () => {
  afterEach(async () => {
    network.fetch.mockReset();
    vi.unstubAllGlobals();
    (
      await import('@/sync/domains/server/serverProfiles')
    ).resetServerProfilesRuntimeForTests();
  });

  it.each([true, false])('closes once after reconnecting a signed-in Home (return to opener: %s)', async (returnToOpener) => {
    const url = 'https://addressed-return.example.test';
    vi.stubGlobal('location', { protocol: 'https:' });
    vi.stubGlobal('fetch', network.fetch);
    answerAsHome(url);
    const answer = network.fetch.getMockImplementation()!;
    network.fetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input));
      if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
      if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
      if (pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
      return createServerAccountConnectionProbeHttpResponse(pathname) ?? answer(input, init);
    });
    const { upsertServerProfile, setServerProfileIdentityForUrl, setActiveServerId, resolveServerProfileScopeId } =
      await import('@/sync/domains/server/serverProfiles');
    const { readUsableHomeServerIds } = await import('@/sync/domains/scope/usableHomeServerIds');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
    const profile = await upsertServerProfile({ serverUrl: url, source: 'manual' });
    const verified = await setServerProfileIdentityForUrl(url, 'srv_sheet_home', profile.id);
    expect(verified).not.toBeNull();
    await setActiveServerId(verified!.id, { scope: 'device' });
    const serverId = resolveServerProfileScopeId(verified!);
    const credentials = await TokenStorage.setCredentialsForServerUrlWithRollback(url, { serverId }, {
      token: createAccountTokenForTests('addressed-account'),
    });
    expect(credentials).toBeTruthy();
    await vi.waitFor(() => expect(readUsableHomeServerIds()).toContain(serverId));
    const onClose = vi.fn();
    const { HomeAddForm } = await import('./HomeAddForm');
    const screen = await renderScreen(<AuthProvider initialCredentials={null}>
      <ModalChromeHost>{setChrome => <HomeAddForm layout="flow" testID="add-home-sheet" setChrome={setChrome}
        initialAddress={url} returnToOpener={returnToOpener} onClose={onClose} />}</ModalChromeHost>
    </AuthProvider>);
    try {
      await screen.pressByTestIdAsync('add-home-sheet.primary');
      await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    } finally {
      await screen.unmount();
      await credentials?.rollback();
    }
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
    // Sign in (lab home-signin-1204 layout A): the third dot, the step's question, the Home's ways as choice rows with
    // the chosen one's form in place, and that form's submit as the sheet's one primary beside Back.
    await vi.waitFor(() =>
      expect(screen.findByTestId('restore-manual-secret-input')).not.toBeNull(),
    );
    const signIn = chromes.at(-1)!;
    expect(signIn).toMatchObject({
      header: 'question',
      screenKey: 'sign_in',
      subtitle: 'Use an account you already have there, or make a new one.',
    });
    // The Home answered with no name: the question names the host it answered at.
    expect(signIn.title).toBe('How will you sign in to sheet-home.example.test?');
    expect(screen.findByTestId('add-home-sheet.choice:direct')).toBeNull();
    expect(screen.findByTestId('already-use-happier.another-way')).toBeNull();
    expect(screen.findAllByTestId('welcome-way-rows').length).toBeGreaterThan(0);
    expect(screen.findByTestId('restore-manual-submit')).toBeNull();
    await vi.waitFor(() =>
      expect(primaryTitle(screen)).toBe('Sign in with key'),
    );
    expect(screen.getTextContent()).toContain('Your key stays on this device');

    // While the key signs in (the Home's answer held at the network boundary), Back holds still with the primary.
    const answering = network.fetch.getMockImplementation()!;
    network.fetch.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes('/v1/auth') ? new Promise<Response>(() => {}) : answering(input, init));
    await act(async () => {
      screen.findAllByTestId('restore-manual-secret-input').find((node) => typeof node.props.onChangeText === 'function')!
        .props.onChangeText('A'.repeat(43));
    });
    await act(async () => {
      void screen.findAllByTestId('add-home-sheet.primary').find((node) => typeof node.props.onPress === 'function')!.props.onPress();
    });
    await vi.waitFor(() => expect(chromes.at(-1)?.back?.disabled).toBe(true));
    network.fetch.mockImplementation(answering);
    expect(typeof signIn.back?.onPress).toBe('function');
    await act(async () => {
      signIn.back!.onPress();
    });
    expect(
      screen.findByTestId('already-use-happier.pane.direct'),
    ).not.toBeNull();
    expect(chromes.at(-1)).toMatchObject({ screenKey: 'where' });
    // The first step again has no Back: the sign-in step's did not outlive it.
    expect(chromes.at(-1)?.back).toBeUndefined();

    // Cancel is the footer's quiet dismissal.
    await screen.pressByTestIdAsync('add-home-sheet.cancel');
    expect(onClose).toHaveBeenCalledOnce();
    await screen.unmount();
  });

  it('keeps the SSH form while it steps on to the plan and back, in the desktop app', async () => {
    // The desktop shell is the system boundary; neither the SSH config nor a saved host can be read from it.
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string) => {
      if (command.endsWith('_read')) return null;
      throw new Error('no native answer in this test');
    } });
    const chromes: Card[] = [];
    const { HomeAddForm } = await import('./HomeAddForm');
    const screen = await renderScreen(
      <AuthProvider initialCredentials={null}>
        <ModalChromeHost onChrome={(chrome) => { if (chrome?.kind === 'card') chromes.push(chrome); }}>
          {(setChrome) => <HomeAddForm layout="flow" testID="add-home-sheet" setChrome={setChrome} initialPath="direct" onClose={vi.fn()} />}
        </ModalChromeHost>
      </AuthProvider>,
    );
    const ssh = 'add-home-sheet.serverHome.ssh';
    const field = (name: string) => screen.findAllByTestId(`${ssh}-ssh-${name}`).find((node) => typeof node.props.onChangeText === 'function');
    const continueOn = () => screen.pressByTestIdAsync('add-home-sheet.primary');
    await screen.pressByTestIdAsync('add-home-sheet.choice:server_home.ssh');
    // The host lookup fails here, so the form opens through New host.
    await vi.waitFor(() => expect(screen.findByTestId(`${ssh}-new-host`)).toBeTruthy());
    await screen.pressByTestIdAsync(`${ssh}-new-host`);
    await vi.waitFor(() => expect(field('sshHostInput')).toBeTruthy());
    await act(async () => { field('sshUsernameInput')!.props.onChangeText('dev'); });
    await act(async () => { field('sshHostInput')!.props.onChangeText('example.test'); });

    for (let round = 0; round < 2; round += 1) {
      await continueOn();
      // Set up shows only the plan: none of the paths, and nothing started yet.
      expect(chromes.at(-1)).toMatchObject({ screenKey: 'set_up' });
      expect(screen.findAllByTestId(`${ssh}-plan`).length).toBeGreaterThan(0);
      expect(screen.findByTestId('add-home-sheet.choice:direct')).toBeNull();
      expect(screen.findByTestId('add-home-sheet.choice:server_home.ssh')).toBeNull();

      await act(async () => { chromes.at(-1)!.back!.onPress(); });
      expect(chromes.at(-1)).toMatchObject({ screenKey: 'where' });
      expect(field('sshHostInput')!.props.value).toBe('example.test');
      expect(field('sshUsernameInput')!.props.value).toBe('dev');
      expect(screen.findByTestId('add-home-sheet.choice:direct')).not.toBeNull();
    }
    await screen.unmount();
  });

  it('keeps the SSH Home and opens sign-in when the server refuses App approval', async () => {
    const host = createPersonalHomeOverSshHost({ appSignInFailure: 'present_user_required' });
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('__TAURI_INTERNALS__', host.internals);
    const chromes: Card[] = [];
    const { HomeAddForm } = await import('./HomeAddForm');
    const screen = await renderScreen(
      <AuthProvider initialCredentials={null}>
        <ModalChromeHost onChrome={(chrome) => { if (chrome?.kind === 'card') chromes.push(chrome); }}>
          {(setChrome) => <HomeAddForm layout="flow" testID="add-home-sheet" setChrome={setChrome} initialPath="direct" onClose={vi.fn()} />}
        </ModalChromeHost>
      </AuthProvider>,
    );
    const field = (name: string) => screen.findAllByTestId(`add-home-sheet.serverHome.ssh-ssh-${name}`).find((node) => typeof node.props.onChangeText === 'function');
    await screen.pressByTestIdAsync('add-home-sheet.choice:server_home.ssh');
    await vi.waitFor(() => expect(field('sshHostInput')).toBeTruthy());
    await act(async () => { field('sshUsernameInput')!.props.onChangeText('dev'); });
    await act(async () => { field('sshHostInput')!.props.onChangeText('devbox'); });
    await screen.pressByTestIdAsync('add-home-sheet.primary');
    await screen.pressByTestIdAsync('add-home-sheet.primary');

    await vi.waitFor(() => expect(screen.findByTestId('already-use-happier.pane.home-sign-in')).not.toBeNull());
    expect(host.setups()).toEqual([expect.objectContaining({ params: expect.objectContaining({ signInInvokingApp: true }) })]);
    expect(chromes.at(-1)).toMatchObject({ screenKey: 'sign_in', title: 'How will you sign in to devbox?' });
    expect(chromes.at(-1)?.back).toBeUndefined();
    const { listServerProfiles } = await import('@/sync/domains/server/serverProfiles');
    expect(listServerProfiles().filter((home) => home.serverIdentityId === createdSshHomeDescriptor.homeServerIdentityId)).toEqual([
      expect.objectContaining({ name: 'devbox', homeConnectionDescriptor: createdSshHomeDescriptor }),
    ]);
    await screen.unmount();
  });

  async function renderResult(profile: Readonly<{ id: string; name: string; serverUrl: string }> & Readonly<Record<string, unknown>>,
    overrides: Partial<Pick<ReturnType<typeof import('./useAddHomeFlow').useAddHomeFlow>, 'openConnectedHome'>> = {}, savedHostNotice: string | null = null) {
    const { HomeAddFlowSheet, useAddHomeSheetSlots } = await import('./HomeAddFlowSheet');
    const { useAddHomeFlow } = await import('./useAddHomeFlow');
    const saved = { ...profile, createdAt: 0, updatedAt: 0, lastUsedAt: 0 };
    const chromes: Card[] = [];
    function Result(props: Readonly<{ setChrome: (chrome: CustomModalChromeConfig | null) => void }>) {
      const flow = useAddHomeFlow({ serviceStatus: 'not_offered', serviceHostsHome: false, canSetUpServerHome: false });
      const slots = useAddHomeSheetSlots();
      return (
        <HomeAddFlowSheet testID="add-home-sheet" flow={{ ...flow, ...overrides, completion: { kind: 'connected', profile: saved } }}
          slots={{ ...slots, savedHostNotice }} places={[]} presentPath={() => ({ glyph: null, title: '', subtitle: '' })}
          pane={null} notice={null} setChrome={props.setChrome} onClose={vi.fn()} />
      );
    }
    const screen = await renderScreen(
      <ModalChromeHost onChrome={(chrome) => { if (chrome?.kind === 'card') chromes.push(chrome); }}>
        {(setChrome) => <Result setChrome={setChrome} />}
      </ModalChromeHost>,
    );
    return { screen, chrome: chromes.at(-1)!, latestChrome: () => chromes.at(-1)! };
  }

  it('shows the result\'s address as a copyable field in the body, with Show all Homes bordered', async () => {
    const { screen, chrome } = await renderResult({ id: 'result-home', name: 'vps-ams', serverUrl: 'https://vps-ams.example.test:53443' });
    expect(chrome).toMatchObject({ screenKey: 'result', title: 'vps-ams is ready' });
    const address = screen.findAllByTestId('add-home.address').find((node) => typeof node.props.value === 'string');
    expect(address?.props.value).toContain('vps-ams.example.test');
    expect(screen.findAllByTestId('add-home.address:copy').length).toBeGreaterThan(0);
    const showAll = screen.findAllByTestId('add-home.show-all-homes').find((node) => typeof node.props.title === 'string');
    expect(showAll?.props).toMatchObject({ title: 'Show all Homes', display: 'secondary' });
    await screen.unmount();
  });

  it('says on the result what an SSH set-up could not do to its saved host, and nothing otherwise', async () => {
    const profile = { id: 'ssh-home', name: 'vps-ams', serverUrl: 'https://vps-ams.example.test:53443' };
    const plain = await renderResult(profile);
    expect(plain.screen.findHostByTestId('add-home.saved-host-notice')).toBeNull();
    await plain.screen.unmount();
    const { screen, chrome } = await renderResult(profile, {}, 'Prod box was not updated');
    expect(chrome).toMatchObject({ screenKey: 'result', title: 'vps-ams is ready' });
    expect(screen.findHostByTestId('add-home.saved-host-notice')).not.toBeNull();
    expect(screen.getTextContent()).toContain('Prod box was not updated');
    await screen.unmount();
  });

  it('keeps the shareable address in the field and says which address this device uses after a Keep', async () => {
    const advertised = 'https://kept.tailnet.example.ts.net:53443';
    const { screen } = await renderResult({
      id: 'kept-home', name: 'Studio', serverUrl: advertised, canonicalServerUrl: advertised, serverIdentityId: 'srv_kept_result',
      addressSelection: { serverIdentityId: 'srv_kept_result', enteredUrl: 'http://127.0.0.1:53288', canonicalServerUrl: advertised, useCanonical: false },
    });
    const address = screen.findAllByTestId('add-home.address').find((node) => typeof node.props.value === 'string');
    expect(address?.props.value).toContain('kept.tailnet.example.ts.net');
    expect(screen.getTextContent()).toContain('This device connects through http://127.0.0.1:53288.');
    expect(address?.props.accessibilityLabel).toBe('Address for other devices');
    await screen.unmount();
  });

  it('offers the address that connected when the Home\'s own address only works on its machine', async () => {
    const own = 'http://studio.localhost:19500';
    const { screen } = await renderResult({
      id: 'local-only-home', name: 'Studio', serverUrl: own, canonicalServerUrl: own, serverIdentityId: 'srv_local_only_result',
      addressSelection: { serverIdentityId: 'srv_local_only_result', enteredUrl: 'https://studio.tailnet.example.ts.net:19520', canonicalServerUrl: own, useCanonical: false },
    });
    const address = screen.findAllByTestId('add-home.address').find((node) => typeof node.props.value === 'string');
    expect(address?.props.value).toBe('https://studio.tailnet.example.ts.net:19520');
    expect(address?.props.accessibilityLabel).toBe('Your Home’s address');
    expect(screen.findAllByTestId('add-home.kept-address-note')).toHaveLength(0);
    await screen.unmount();
  });

  it('adds no note when the person did not keep another address', async () => {
    const { screen } = await renderResult({ id: 'plain-home', name: 'Studio', serverUrl: 'https://plain.example.test:53443' });
    expect(screen.findAllByTestId('add-home.kept-address-note')).toHaveLength(0);
    const address = screen.findAllByTestId('add-home.address').find((node) => typeof node.props.value === 'string');
    expect(address?.props.accessibilityLabel).toBe('Your Home’s address');
    await screen.unmount();
  });

  it('names an unnamed Home\'s result without its address, which stays only in the field', async () => {
    const { screen, chrome } = await renderResult({ id: 'unnamed-home', name: '', serverUrl: 'https://unnamed.example.test:53443' });
    expect(chrome).toMatchObject({ screenKey: 'result', title: 'Your Home is ready', subtitle: 'It’s connected to this device.' });
    const address = screen.findAllByTestId('add-home.address').find((node) => typeof node.props.value === 'string');
    expect(address?.props.value).toContain('unnamed.example.test');
    const open = screen.findAllByTestId('add-home.open-home').find((node) => typeof node.props.title === 'string');
    expect(open?.props.title).not.toContain('unnamed.example.test');
    await screen.unmount();
  });

  it.each([
    { home: 'older than this app needs', status: 404, cause: 'An update is required', guide: true },
    { home: 'that no longer accepts the sign-in', status: 401, cause: 'signed out of this Home', guide: false },
  ])('says why a connected Home $home did not open, naming the Home', async ({ status, cause, guide }) => {
    const { fetchAccountEncryptionIdentity } = await import('@/sync/api/account/apiAccountEncryptionMode');
    const { screen, chrome, latestChrome } = await renderResult({ id: 'old-home', name: '', serverUrl: 'http://127.0.0.1:57153' }, {
      // The switch fails at the Account read every Home switch makes; the Home's HTTP answer is the boundary.
      openConnectedHome: async () => {
        await fetchAccountEncryptionIdentity({ token: 'token', secret: 'secret' }, {
          usage: 'fresh-authority', request: async () => Response.json(status === 401 ? { error: 'invalid_token' } : {}, { status }),
        });
        return 'switched';
      },
    });
    const footer = await renderScreen(<>{chrome.footer}</>);
    await footer.pressByTestIdAsync('add-home.open-home');
    // The result heads with the failed open, never "ready" over its cause; the cause stands beneath, once.
    expect(latestChrome().title).toBe("Couldn't open 127.0.0.1");
    // The head drops the ready line: published as null, since an undefined subtitle keeps the one before it.
    expect(latestChrome().subtitle ?? null).toBeNull();
    const text = screen.getTextContent();
    expect(text).toContain(cause);
    expect(text).not.toContain("Couldn't open");
    expect(text).not.toContain('Operation failed');
    expect(screen.findAllByTestId('home-admission-update').length > 0).toBe(guide);
    await footer.unmount();
    await screen.unmount();
  });

  it('names the failed Show all Homes action in the connected Home pane', async () => {
    const { ConnectedHomePane } = await import('./ConnectedHomePane');
    const screen = await renderScreen(<ConnectedHomePane
      profile={{ id: 'named-home', name: 'Selected Home', serverUrl: 'https://selected.example.test', createdAt: 0, updatedAt: 0, lastUsedAt: 0 }}
      onOpened={vi.fn()}
      onShowAllHomes={async () => { throw new Error('device storage unavailable'); }}
    />);

    await screen.pressByTestIdAsync('add-home.show-all-homes');

    expect(screen.find((node) => node.props.accessibilityRole === 'header').props.children).toBe("Couldn't show all Homes");
    expect(screen.getTextContent()).not.toContain("Couldn't open Selected Home");
    expect(screen.findByTestId('add-home.open-failed')).not.toBeNull();
    await screen.unmount();
  });

  it('puts the Service path\'s Check in the footer, not beside its field', async () => {
    vi.stubGlobal('location', { protocol: 'https:' });
    vi.stubGlobal('fetch', network.fetch);
    answerAsHome('https://sheet-home.example.test');
    const { HomeAddForm } = await import('./HomeAddForm');
    const screen = await renderScreen(
      <AuthProvider initialCredentials={null}>
        <ModalChromeHost>
          {(setChrome) => (
            <HomeAddForm
              layout="flow"
              testID="add-home-sheet"
              setChrome={setChrome}
              initialPath="other_service"
              onClose={vi.fn()}
            />
          )}
        </ModalChromeHost>
      </AuthProvider>,
    );
    expect(
      screen.findByTestId('already-use-happier.pane.other-service'),
    ).not.toBeNull();
    expect(screen.findByTestId('already-use-happier.service-check')).toBeNull();
    expect(primaryTitle(screen)).toBe('Check');
    await screen.unmount();
  });

  it('goes on to connect to the Home when the address checked as a service is a Home', async () => {
    vi.stubGlobal('location', { protocol: 'https:' });
    vi.stubGlobal('fetch', network.fetch);
    answerAsHome('https://sheet-home.example.test');
    const { HomeAddForm } = await import('./HomeAddForm');
    const screen = await renderScreen(
      <AuthProvider initialCredentials={null}>
        <ModalChromeHost>
          {(setChrome) => (
            <HomeAddForm
              layout="flow"
              testID="add-home-sheet"
              setChrome={setChrome}
              initialPath="other_service"
              initialAddress="https://sheet-home.example.test"
              onClose={vi.fn()}
            />
          )}
        </ModalChromeHost>
      </AuthProvider>,
    );
    await screen.pressByTestIdAsync('add-home-sheet.primary');
    await vi.waitFor(() => expect(primaryTitle(screen)).toBe('Connect to it as a Home'));

    await screen.pressByTestIdAsync('add-home-sheet.primary');

    expect(screen.findByTestId('already-use-happier.pane.other-service')).toBeNull();
    expect(screen.findByTestId('already-use-happier.pane.direct')).not.toBeNull();
    expect(screen.findAll((node) => node.props.value === 'https://sheet-home.example.test').length).toBeGreaterThan(0);
    await screen.unmount();
  });
});
