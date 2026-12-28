import { ExternalOAuthFinalizeAuthRequestSchema, ExternalOAuthFinalizeAuthSuccessResponseSchema } from '@happier-dev/protocol/auth/externalOAuth';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { encodeBase64 } from '@/encryption/base64';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { setOAuthRuntimeFetch as setRuntimeFetch, OAuthHarnessProvider, prepareOAuthHarness } from '@/auth/providers/github/test/oauthReturnHarness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';

import {
  clearPendingExternalAuthMock,
  flushOAuthEffects,
  getRandomBytesSpy,
  localSearchParamsMock,
  replaceSpy,
  resetOAuthHarness,
  setActiveServerSnapshot,
  setPendingExternalAuthState,
  oauthDefaultHome,
} from '@/auth/providers/github/test/oauthReturnHarness';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;


afterEach(() => {
  vi.unstubAllGlobals();
  resetRuntimeFetch();
  resetOAuthHarness();
});

describe('oauth/[provider] return (provisioning choice)', () => {
  function isReachabilityProbeUrl(url: string): boolean {
    return url.endsWith('/health') || url.endsWith('/v1/auth/ping');
  }

  async function renderOAuthReturnScreen() {
    await prepareOAuthHarness();
    const { default: Screen } = await import('@/app/(app)/oauth/[provider]');
    const screen = await renderScreen(<OAuthHarnessProvider><Screen /></OAuthHarnessProvider>);
    await flushOAuthEffects();
    expect(screen.findByTestId('oauth-return-wizard')).toBeTruthy();
    return screen;
  }

  it('shows the encryption choice on optional servers and finalizes plaintext (keyless) when chosen', async () => {
    replaceSpy.mockReset();
    clearPendingExternalAuthMock.mockClear();

    localSearchParamsMock.mockReturnValue({
      provider: 'github',
      flow: 'auth',
      pending: 'p3',
      storagePolicy: 'optional',
      provisioning: 'required',
    });
    setPendingExternalAuthState({ ...oauthDefaultHome, provider: 'github', proof: 'proof_3' });

    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = String(url);
      if (isReachabilityProbeUrl(rawUrl)) {
        return new Response('', { status: 200 });
      }
      if (typeof url === 'string' && rawUrl.includes('/v1/auth/external/github/finalize-keyless')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (body?.pending !== 'p3' || body?.proof !== 'proof_3') {
          return new Response(JSON.stringify({ error: 'invalid' }), { status: 400 });
        }
        return new Response(JSON.stringify(ExternalOAuthFinalizeAuthSuccessResponseSchema.parse({ success: true, token: createAccountTokenForTests('tok_3') })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 500 });
    });
    setRuntimeFetch(fetchMock);

    const screen = await renderOAuthReturnScreen();
    try {
      const nonReachabilityCalls = fetchMock.mock.calls.filter(([calledUrl]) => !isReachabilityProbeUrl(String(calledUrl)));
      expect(nonReachabilityCalls).toHaveLength(0);
      expect(replaceSpy).not.toHaveBeenCalledWith('/');

      const choice = screen.findByTestId('oauth-provisioning-choice-plain');
      expect(choice).toBeTruthy();
      if (!choice) {
        throw new Error('Expected oauth-provisioning-choice-plain to be rendered');
      }
      expect(typeof choice.props.onPress).toBe('function');

      await pressTestInstanceAsync(choice, 'oauth-provisioning-choice-plain');
      await vi.waitFor(async () => {
        expect(screen.findAllByTestId('oauth-provisioning-choice-plain')).toHaveLength(0);
        expect(fetchMock.mock.calls.some(([calledUrl]) => String(calledUrl).includes('/v1/auth/external/github/finalize-keyless'))).toBe(true);
        expect(clearPendingExternalAuthMock).toHaveBeenCalled();
        expect(await TokenStorage.getCredentials()).toEqual({ token: createAccountTokenForTests('tok_3') });
        expect(replaceSpy).toHaveBeenCalledWith('/');
      });
    } finally {
      await screen.unmount();
    }

  });

  it('persists and opens the immutable OAuth Home even when focus changes before finalization resolves', async () => {
    const profiles = await import('@/sync/domains/server/serverProfiles');
    const profile = await profiles.upsertServerProfile({
      serverUrl: 'https://oauth-home-a.test',
      source: 'manual',
    });
    await profiles.setServerProfileIdentityForUrl(profile.serverUrl, 'srv_oauth_home_a');
    setActiveServerSnapshot({
      serverId: 'srv_oauth_home_a',
      serverUrl: 'https://oauth-home-a.test',
      generation: 1,
    });
    localSearchParamsMock.mockReturnValue({
      provider: 'github',
      flow: 'auth',
      pending: 'p-exact-target',
      storagePolicy: 'optional',
      provisioning: 'required',
    });
    setPendingExternalAuthState({
      provider: 'github',
      proof: 'proof-exact-target',
      serverUrl: 'https://oauth-home-a.test',
      serverId: 'srv_oauth_home_a',
    });

    let resolveFinalize!: (response: Response) => void;
    const finalizeResponse = new Promise<Response>((resolve) => { resolveFinalize = resolve; });
    const fetchMock = vi.fn(async (url: unknown) => {
      const rawUrl = String(url);
      if (isReachabilityProbeUrl(rawUrl)) return new Response('', { status: 200 });
      if (rawUrl.includes('/v1/auth/external/github/finalize-keyless')) return await finalizeResponse;
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 500 });
    });
    setRuntimeFetch(fetchMock);

    const screen = await renderOAuthReturnScreen();
    try {
      const choice = screen.findByTestId('oauth-provisioning-choice-plain');
      if (!choice) throw new Error('Expected plaintext provisioning choice');
      const press = pressTestInstanceAsync(choice, 'oauth-provisioning-choice-plain');
      await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) =>
        String(url).includes('/v1/auth/external/github/finalize-keyless'))).toBe(true));

      setActiveServerSnapshot({
        serverId: 'srv_oauth_home_b',
        serverUrl: 'https://oauth-home-b.test',
        generation: 2,
      });
      await prepareOAuthHarness();
      resolveFinalize(new Response(JSON.stringify(ExternalOAuthFinalizeAuthSuccessResponseSchema.parse({ success: true, token: createAccountTokenForTests('token-home-a') })), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
      await press;

      // The choice is the shared button, whose press settles before the finalize it started.
      await vi.waitFor(() => expect(profiles.getActiveServerId()).toBe('srv_oauth_home_a'));
      expect(await TokenStorage.getCredentialsForServerUrl('https://oauth-home-a.test', { serverId: 'srv_oauth_home_a' }))
        .toEqual({ token: createAccountTokenForTests('token-home-a') });
      expect(await TokenStorage.getCredentialsForServerUrl('https://oauth-home-b.test', { serverId: 'srv_oauth_home_b' })).toBeNull();
    } finally {
      await screen.unmount();
    }
  });

  it('auto-finalizes plaintext (keyless) when provisioningModes only allows plain', async () => {
    replaceSpy.mockReset();
    clearPendingExternalAuthMock.mockClear();

    localSearchParamsMock.mockReturnValue({
      provider: 'github',
      flow: 'auth',
      pending: 'p4',
      storagePolicy: 'optional',
      provisioning: 'required',
      provisioningModes: 'plain',
    });
    setPendingExternalAuthState({ ...oauthDefaultHome, provider: 'github', proof: 'proof_4' });

    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl = String(url);
      if (isReachabilityProbeUrl(rawUrl)) {
        return new Response('', { status: 200 });
      }
      if (typeof url === 'string' && rawUrl.includes('/v1/auth/external/github/finalize-keyless')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        if (body?.pending !== 'p4' || body?.proof !== 'proof_4') {
          return new Response(JSON.stringify({ error: 'invalid' }), { status: 400 });
        }
        return new Response(JSON.stringify(ExternalOAuthFinalizeAuthSuccessResponseSchema.parse({ success: true, token: createAccountTokenForTests('tok_4') })), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 500 });
    });
    setRuntimeFetch(fetchMock);

    const screen = await renderOAuthReturnScreen();
    try {
      await flushOAuthEffects(8);

      expect(fetchMock.mock.calls.some(([calledUrl]) => String(calledUrl).includes('/v1/auth/external/github/finalize-keyless'))).toBe(true);
      expect(clearPendingExternalAuthMock).toHaveBeenCalled();
      expect(await TokenStorage.getCredentials()).toEqual({ token: createAccountTokenForTests('tok_4') });
      expect(replaceSpy).toHaveBeenCalledWith('/');

      expect(screen.findAllByTestId('oauth-provisioning-choice-plain')).toHaveLength(0);
    } finally {
      await screen.unmount();
    }

  });

  it.each(['received', 'lost'])('opens the joined Team with the original Account when the signup answer is %s', async (answer) => {
    setPendingExternalAuthState(null);
    const target = { kind: 'saved_profile', profileRef: oauthDefaultHome.serverId } as const;
    const request = {
      method: { id: 'github', enabledActions: [{ id: 'provision', mode: 'keyed' }] },
      action: { id: 'provision', mode: 'keyed' },
      execution: { kind: 'oauth', providerId: 'github', mode: 'keyed' },
      authority: { purpose: 'home', target },
      intendedHome: target,
    } satisfies WelcomeAuthenticationMethod;
    const returnTo = '/teams/team-1/sign-in?target=srv_server-a';
    const token = createAccountTokenForTests('joined-account', { currentAccount: true });
    let originalPublicKey: string | null = null;
    let refusedProofs = 0;
    let accountsCreated = 0;
    let existingAccountLookups = 0;
    setRuntimeFetch(async (url, init) => {
      const endpoint = new URL(String(url));
      if (endpoint.pathname === '/v1/auth/external/github/params') {
        originalPublicKey = endpoint.searchParams.get('publicKey');
        return Response.json({
          url: 'https://github.example.test/authorize',
          purpose: 'team_admission', teamId: 'team-1', admissionReference: 'attempt-team',
        });
      }
      if (endpoint.pathname === '/v1/auth/external/github/finalize') {
        const body = ExternalOAuthFinalizeAuthRequestSchema.parse(JSON.parse(String(init?.body)));
        if (body.publicKey !== originalPublicKey) {
          refusedProofs++;
          return Response.json({ error: 'invalid-signature' }, { status: 400 });
        }
        accountsCreated++;
        if (answer === 'lost') throw new TypeError('Network request failed');
        return Response.json(ExternalOAuthFinalizeAuthSuccessResponseSchema.parse({ success: true, token, accountCreated: true }));
      }
      if (endpoint.pathname === '/v1/auth') {
        const body = JSON.parse(String(init?.body));
        if (accountsCreated === 1 && body.publicKey === originalPublicKey && body.requireExistingAccount === true) {
          existingAccountLookups++;
          return Response.json({ success: true, token });
        }
      }
      return Response.json({ error: 'unexpected' }, { status: 500 });
    });
    await prepareOAuthHarness();
    const { executeHomeAuthentication } = await import('@/auth/flows/executeHomeAuthentication');
    const onExternalAuthStarted = vi.fn();
    await executeHomeAuthentication({
      request, returnTo, loginWithCredentials: vi.fn(), onExternalAuthStarted,
      teamAdmission: { teamId: 'team-1', invitationToken: 'I'.repeat(43), origin: 'home' },
    });
    expect(onExternalAuthStarted).toHaveBeenCalledOnce();
    localSearchParamsMock.mockReturnValue({
      provider: 'github', flow: 'auth', purpose: 'team_admission',
      pending: 'pending-team', admissionReference: 'attempt-team',
    });

    const { default: Screen } = await import('@/app/(app)/oauth/[provider]');
    const screen = await renderScreen(<OAuthHarnessProvider><Screen /></OAuthHarnessProvider>);
    try {
      await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledWith(returnTo));
      const credentials = await TokenStorage.getCredentialsForServerUrl(oauthDefaultHome.serverUrl);
      expect(credentials?.token === token).toBe(true);
      expect(credentials && 'secret' in credentials && credentials.secret === encodeBase64(new Uint8Array(32).fill(9), 'base64url')).toBe(true);
      expect(accountsCreated).toBe(1);
      expect(existingAccountLookups).toBe(answer === 'lost' ? 1 : 0);
      expect(refusedProofs).toBe(0);
    } finally {
      await screen.unmount();
    }
  });

  it.each(['received', 'lost'])('opens the Account with its original key after the encrypted signup answer is %s', async (answer) => {
    localSearchParamsMock.mockReturnValue({
      provider: 'github',
      flow: 'auth',
      pending: 'p5',
      storagePolicy: 'optional',
      provisioning: 'required',
    });
    setPendingExternalAuthState({ ...oauthDefaultHome, provider: 'github', proof: 'proof_5' });

    const token = createAccountTokenForTests('tok_5');
    let accountKey: string | undefined;
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/auth/external/github/finalize') {
        expect(accountKey).toBeUndefined();
        accountKey = ExternalOAuthFinalizeAuthRequestSchema.parse(JSON.parse(String(init?.body))).publicKey;
        if (answer === 'lost') throw new TypeError('Network request failed');
        return Response.json(ExternalOAuthFinalizeAuthSuccessResponseSchema.parse({ success: true, token, accountCreated: true }));
      }
      if (path === '/v1/auth') {
        const proof = JSON.parse(String(init?.body));
        expect(proof).toMatchObject({ publicKey: accountKey, requireExistingAccount: true });
        return Response.json({ success: true, token });
      }
      return Response.json({ error: 'unexpected' }, { status: 500 });
    });
    setRuntimeFetch(fetchMock);

    const screen = await renderOAuthReturnScreen();
    try {
      expect(getRandomBytesSpy).not.toHaveBeenCalled();
      expect(await TokenStorage.getCredentials()).toBeNull();

      const provisioningStartedAt = Date.now();
      await pressTestInstanceAsync(
        screen.findByTestId('oauth-provisioning-choice-e2ee'),
        'oauth-provisioning-choice-e2ee',
      );

      await vi.waitFor(async () => {
        expect(fetchMock.mock.calls.some(([calledUrl]) => String(calledUrl).includes('/v1/auth/external/github/finalize'))).toBe(true);
        expect(getRandomBytesSpy).toHaveBeenCalled();
        const credentials = await TokenStorage.getCredentials();
        const encryptionOffAtMs = credentials && 'encryptionOffAtMs' in credentials
          ? credentials.encryptionOffAtMs
          : undefined;
        expect(encryptionOffAtMs).toBeGreaterThanOrEqual(provisioningStartedAt);
        expect(encryptionOffAtMs).toBeLessThanOrEqual(Date.now());
        const secret = new Uint8Array(32).fill(9);
        expect(credentials).toEqual({ token, secret: encodeBase64(secret, 'base64url'), encryptionOffAtMs });
        expect(accountKey).toBe(encodeBase64(deriveAccountSigningPublicKey(secret)));
        expect(replaceSpy).toHaveBeenCalledWith('/');
      });
    } finally {
      await screen.unmount();
    }
  });
});
