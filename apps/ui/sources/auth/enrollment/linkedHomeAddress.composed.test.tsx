import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from "@happier-dev/protocol/auth/accountPasswordCredential";
import * as React from 'react';
import { act } from 'react-test-renderer';
import { MMKV } from 'react-native-mmkv';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse, renderScreen, standardCleanup } from '@/dev/testkit';
import { createKeyChallengeIssueFixture } from '@/dev/testkit/fixtures/keyChallengeFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { AuthProvider, getCurrentAuth } from '@/auth/context/AuthContext';
import { executeHomeAuthentication } from '@/auth/flows/executeHomeAuthentication';
import { resolveHomeAuthenticationTarget } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { acquireHomeAuthenticationTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { withHomeAuthenticationTransport } from '@/auth/flows/withHomeAuthenticationTransport';
import { HappyError } from '@/utils/errors/errors';
import { readStorageScopeFromEnv, scopedStorageId } from '@/utils/system/storageScope';
import { primeServerFeaturesSnapshot, probeServerFeaturesAtUrl, refreshAuthenticatedServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { adoptHomeProfile, captureActiveServerRuntimeTarget, consumeWebServerUrlOverrideFromLocation, getAccountServiceEndpointSnapshot, getActiveServerSnapshot, getServerProfileById, publishActiveServerRuntimeOrigin, readWebServerEntry, resolveHomeCarrierDescriptor, resolveLinkOnlyHomeDescriptor, resolveServerProfileForPortableIdentity, setActiveServerId, setServerProfileIdentityForUrl, upsertServerProfile, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { getIrohHomeTunnelRuntime, disposeIrohHomeTunnelRuntime } from '@/sync/runtime/nativeIrohTunnels/runtime';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { t } from '@/text';
import { Modal } from '@/modal';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('linked-home-address', { preserveGenerations: true });
const route = vi.hoisted(() => ({ params: {} as Record<string, string> }));
vi.mock('expo-router', async () => ({
    ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
    useLocalSearchParams: () => route.params,
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);

await initializeAuthRouteRuntimeForTests();
const { EmailPasswordAuthPanel } = await import('@/components/account/auth/emailPassword/EmailPasswordAuthPanel');
const { NativeAuthEmailVerifyScreen, NativeAuthPasswordResetScreen } = await import('@/components/account/auth/emailPassword/NativeAuthLandingScreens');
const { E2eePasswordRecoveryScreen } = await import('@/components/account/auth/emailPassword/E2eePasswordRecoveryScreen');
const { SecretKeyLoginForm } = await import('@/components/account/restore/SecretKeyLoginForm');
const { LostAccessView } = await import('@/components/account/restore/LostAccessView');
const { RestoreQrView } = await import('@/components/account/restore/RestoreQrView');
const { TeamJoinScreen } = await import('@/components/teams/join/TeamJoinScreen');
const { createTeamInvitationTargetBindingV1 } = await import('@happier-dev/protocol/teams');
const { resolveHomeDisplayLabel, resolveLinkedHomeDisplayAddress } = await import('@/components/settings/server/homeDisplayName');
const { useAuthEntryOptions } = await import('@/components/account/auth/useAuthEntryOptions');
const { default: RestoreManualRoute } = await import('@/app/(app)/restore/manual');
const { default: OAuthProviderReturn } = await import('@/app/(app)/oauth/[provider]');

const IDENTITY = 'srv_linked_home';
const TRUSTED = 'https://trusted-home.example.test';
const OTHER = 'https://other-address.example.test';
const INVITATION = 'I'.repeat(43);
const PASSWORD = 'correct horse battery staple';
const KEY = 'A'.repeat(43);

type Link = Readonly<{ claimed: string; leadsTo: string }>;
type Saved = Link & Readonly<{ home: ServerProfile; reached: string }>;
const LINKS = {
    'claims the trusted address and leads elsewhere': { claimed: TRUSTED, leadsTo: OTHER },
    'claims another address and leads to the trusted one': { claimed: OTHER, leadsTo: TRUSTED },
} as const satisfies Record<string, Link>;

const descriptorOf = ({ claimed, leadsTo }: Link) => ({ v: 1 as const, homeServerIdentityId: IDENTITY, canonicalServerUrl: claimed, revision: 1,
    endpoints: [{ kind: 'https' as const, url: leadsTo }] });
const carrierOf = (link: Link) => JSON.stringify({ kind: 'descriptor', authority: 'trusted_enrollment', descriptor: descriptorOf(link) });

let asked: { origin: string; path: string; body: string; bearer: string | null }[] = [];
let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
let restoreStorage: () => void;

/** Whoever holds either address answers as the Home: the public questions cannot tell them apart. */
function answerAsHome(claimed: string, publishes = claimed.startsWith('https:'), readAuthenticatedAddress?: () => string | undefined) {
    const features = createRootLayoutFeaturesResponse({
        features: { auth: { recovery: { providerReset: { enabled: true } } } },
        capabilities: {
            auth: { keyChallenge: { v2: true }, recovery: { providerReset: { providers: ['github'] } } },
            serverIdentity: { serverIdentityId: IDENTITY }, server: { canonicalServerUrl: claimed },
        },
    });
    if (!tryWriteServerEnabledBitInPlace(features, 'auth.pairing.boundQrV2', true)) throw new Error('Expected the pairing feature');
    setRuntimeFetch(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        asked.push({ origin: url.origin, path: url.pathname, body: typeof init?.body === 'string' ? init.body : '',
            bearer: new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get('authorization') });
        const authenticate = { kind: 'authenticate', methodId: 'email_password', mode: 'keyless', origin: 'home', presentation: { displayName: 'Email' } };
        switch (url.pathname) {
            case '/v1/features/authenticated': {
                const authenticatedAddress = readAuthenticatedAddress?.();
                if (authenticatedAddress) return Response.json({ ...features,
                    homeConnectionDescriptor: descriptorOf({ claimed, leadsTo: authenticatedAddress }) });
                return Response.json({ error: 'refused' }, { status: 404 });
            }
            case '/v1/features': return Response.json(readAuthenticatedAddress && !readAuthenticatedAddress()
                ? createRootLayoutFeaturesResponse() : { ...features,
                // A Home publishes no plain HTTP address.
                ...(publishes ? { homeConnectionDescriptor: descriptorOf({ claimed, leadsTo: claimed }) } : {}) });
            case '/health': case '/v1/auth/ping': return Response.json({ ok: true });
            case '/v2/auth/account/request': return Response.json({ state: 'requested' });
            case '/v1/auth/challenge': return Response.json(createKeyChallengeIssueFixture(claimed, IDENTITY));
            case '/v1/auth/email/prelogin': return Response.json({ v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } });
            case '/v1/auth/entry': return Response.json({ v: 1, scope: { kind: 'home' }, state: 'ready', autoRedirect: null,
                actions: [{ ...authenticate, action: 'login', passwordReset: 'email' }, { ...authenticate, action: 'provision' }] });
            case '/v1/auth/email/provision': return Response.json({ token: createAccountTokenForTests('service-account'), accountId: 'service-account', teamId: null });
            case '/v1/auth/request/status': return Response.json({ status: 'pending', supportsV2: true });
            case '/v1/auth/email/verify/preview': return Response.json({ v: 1, valid: true, maskedDestination: 'p•••@example.test', continuation: 'account_admission' });
            case '/v1/auth/password/reset/preview': return Response.json({ v: 1, valid: true });
            case '/v1/auth/password/reset/submit': return Response.json({ v: 1, status: 'password_reset' });
            case '/v1/auth/external/github/params': return Response.json({ url: 'https://github.com/login/oauth/authorize?state=linked' });
            default: return Response.json({ error: 'refused' }, { status: 400 });
        }
    });
}

async function save(descriptor: ReturnType<typeof descriptorOf>, established = false) {
    const home = await adoptHomeProfile({ descriptor, source: 'qr', descriptorAuthority: established ? 'current_connection_observation' : 'advisory' });
    await setActiveServerId(home.id, { scope: 'device' });
    return home;
}
const askedFor = (path: string) => asked.filter((request) => request.path === path).map(({ origin }) => origin);
const origins = () => [...new Set(asked.map(({ origin }) => origin))];
async function mount(element: React.ReactElement) {
    screen = await renderScreen(<AuthProvider initialCredentials={null}>{element}</AuthProvider>);
    return screen;
}
async function until(id: string) { await vi.waitFor(() => expect(screen!.findByTestId(id), `${id}: ${screen!.getTextContent()}`).not.toBeNull()); }
async function fill(id: string, value: string) { await act(async () => { screen!.changeTextByTestId(id, value); }); }
async function sent(path: string) { await vi.waitFor(() => expect(askedFor(path), JSON.stringify(asked)).not.toEqual([])); }

const savedTarget = ({ home }: Saved) => ({ kind: 'saved_profile', profileRef: home.id } as const);
function authenticate(saved: Saved, execution: Parameters<typeof executeHomeAuthentication>[0]['request']['execution'], invitationToken?: string) {
    const target = savedTarget(saved);
    const oauth = execution.kind === 'oauth';
    const action = { id: oauth ? 'login' : 'provision', mode: oauth ? 'keyless' : 'keyed' } as const;
    return executeHomeAuthentication({
        request: { method: { id: oauth ? 'github' : 'key_challenge', enabledActions: [action] }, action, execution,
            authority: { purpose: 'home', target }, intendedHome: target },
        loginWithCredentials: async () => ({ kind: 'completed' }),
        returnTo: '/',
        ...(invitationToken ? { teamAdmission: { teamId: 'team-1', invitationToken, origin: 'home' } } : {}),
    });
}
async function withBrowser(run: () => Promise<unknown>) {
    const assign = vi.fn();
    vi.stubGlobal('window', { ...globalThis.window, localStorage: globalThis.localStorage, location: { ...globalThis.window?.location, assign } });
    await run();
    return assign;
}

type Way = Readonly<{ secret: string; shows?: string; go: (saved: Saved) => Promise<unknown> }>;
/** `secret` is the request that carries what the person entrusts to the Home. `shows` is the element naming its address. */
const WAYS: Readonly<Record<string, Way>> = {
    'e-mail and password': { secret: '/v1/auth/email/login', go: async (saved) => {
        await mount(<EmailPasswordAuthPanel target={resolveHomeAuthenticationTarget(savedTarget(saved))!} recoveryTarget={IDENTITY}
            action="login" mode="either" onAuthenticated={() => {}} />);
        await fill('email-password-email', 'person@example.test');
        await fill('email-password-password', PASSWORD);
        await screen!.pressByTestIdAsync('email-password-submit');
    } },
    'a new key': { secret: '/v1/auth', go: (saved) => authenticate(saved, { kind: 'generated_key' }) },
    'key entry': { secret: '/v1/auth', go: async (saved) => {
        await mount(<SecretKeyLoginForm target={resolveHomeAuthenticationTarget(savedTarget(saved))!} onAuthenticated={() => {}} />);
        await fill('restore-manual-secret-input', KEY);
        await screen!.pressByTestIdAsync('restore-manual-submit');
    } },
    'the recovery key page': { secret: '/v1/auth', shows: 'restore-manual-home', go: async () => {
        await mount(<RestoreManualRoute />);
        await fill('restore-manual-secret-input', KEY);
        await screen!.pressByTestIdAsync('restore-manual-submit');
    } },
    'provider start': { secret: '/v1/auth/external/github/params', go: (saved) => withBrowser(() => (
        authenticate(saved, { kind: 'oauth', providerId: 'github', mode: 'keyless' }))) },
    'provider reset start': { secret: '/v1/auth/external/github/params', go: async ({ home }) => {
        primeServerFeaturesSnapshot({ serverId: home.id, snapshot: await probeServerFeaturesAtUrl({ endpointUrl: home.serverUrl, serverId: home.id, force: true }) });
        asked = [];
        await mount(<LostAccessView returnTo="/" onStartNew={() => {}} />);
        await until('lost-access-provider-github');
        await withBrowser(() => screen!.pressByTestIdAsync('lost-access-provider-github'));
    } },
    'provider return': { secret: '/v1/auth/external/github/finalize-keyless', go: async ({ home }) => {
        const target = { serverUrl: home.serverUrl, serverId: home.id };
        await TokenStorage.setPendingExternalAuth({ provider: 'github', proof: 'one-time-proof', returnTo: '/', ...target }, target);
        route.params = { provider: 'github', flow: 'auth', pending: 'provider-handle', accountMode: 'plain' };
        await mount(<OAuthProviderReturn />);
    } },
    'a code for another device': { secret: '/v2/auth/account/request', shows: 'restore-requester-host', go: async ({ home }) => {
        await mount(<RestoreQrView targetProfileId={home.id} entryIntent="enter_home" />);
    } },
    'creating an Account for a Team invitation': { secret: '/v1/auth', go: (saved) => authenticate(saved, { kind: 'generated_key' }, INVITATION) },
    'a mailed password reset': { secret: '/v1/auth/password/reset/submit', go: async (saved) => {
        await mount(<NativeAuthPasswordResetScreen token={'R'.repeat(43)} homeTarget={carrierOf(saved)} />);
        await until('native-auth-reset-password');
        await fill('native-auth-reset-password', PASSWORD);
        await fill('native-auth-reset-confirm', PASSWORD);
        await screen!.pressByTestIdAsync('native-auth-reset-submit');
        await sent('/v1/auth/entry');
    } },
    'a mailed address check': { secret: '/v1/auth/entry', go: async (saved) => {
        await mount(<NativeAuthEmailVerifyScreen token={'V'.repeat(43)} homeTarget={carrierOf(saved)} />);
    } },
    'a forgotten password replaced with the recovery key': { secret: '/v1/auth', go: async (saved) => {
        await mount(<E2eePasswordRecoveryScreen homeTarget={carrierOf(saved)} />);
        await until('restore-manual-secret-input');
        await fill('restore-manual-secret-input', KEY);
        await screen!.pressByTestIdAsync('restore-manual-submit');
    } },
};

beforeEach(() => {
    installPasswordKdfWorkerBoundary();
    restoreStorage = installLocalStorageMock().restore;
    resetServerFeaturesClientForTests();
    asked = [];
    route.params = {};
});
afterEach(async () => {
    await screen?.unmount();
    screen = undefined;
    vi.unstubAllGlobals();
    await disposeIrohHomeTunnelRuntime();
    await TokenStorage.clearPendingExternalAuth();
    await standardCleanup();
    restoreStorage();
});

describe.each(Object.keys(LINKS) as (keyof typeof LINKS)[])('a Home known only from a link that %s', (name) => {
    const link = LINKS[name];
    it.each(Object.keys(WAYS))('is contacted where the link leads: %s', async (way) => {
        answerAsHome(link.claimed);
        const home = await save(descriptorOf(link));
        await WAYS[way]!.go({ ...link, home, reached: link.leadsTo });
        await sent(WAYS[way]!.secret);
        expect(origins()).toEqual([link.leadsTo]);
        const { shows } = WAYS[way]!;
        if (shows) {
            const shown = screen!.findByTestId(shows);
            expect(shown, screen!.getTextContent()).not.toBeNull();
            expect(screen!.getTextContent()).toContain(new URL(link.leadsTo).host);
            expect(screen!.getTextContent()).not.toContain(new URL(link.claimed).host);
        }
    });
});

describe('a private HTTP Home known only from a link', () => {
    const address = 'http://10.200.94.10:3005';
    const link = { claimed: address, leadsTo: address };
    const sentences = () => screen!.getTextContent().split(t('errors.privateHomeHttpNotice')).length - 1;
    beforeEach(() => { answerAsHome(address); vi.spyOn(Modal, 'confirm').mockResolvedValue(false); });
    afterEach(() => { vi.mocked(Modal.confirm).mockRestore(); });

    it.each(['a new key', 'a mailed password reset', 'a mailed address check', 'a forgotten password replaced with the recovery key',
    ])('is used without another question: %s', async (way) => {
        const home = await save(descriptorOf(link));
        await WAYS[way]!.go({ ...link, home, reached: address });
        await sent(WAYS[way]!.secret);
        expect(origins()).toEqual([address]);
        expect(Modal.confirm).not.toHaveBeenCalled();
    });

    it.each([
        ['the password reset page', 'native-auth-reset-password', <NativeAuthPasswordResetScreen token={'R'.repeat(43)} homeTarget={carrierOf(link)} />],
        ['the recovery page', 'restore-manual-secret-input', <E2eePasswordRecoveryScreen homeTarget={carrierOf(link)} />],
        ['the address check page', 'native-auth-verify-create-account', <NativeAuthEmailVerifyScreen token={'V'.repeat(43)} homeTarget={carrierOf(link)} />],
    ] as const)('says once on %s that the address is not encrypted', async (_page, ready, page) => {
        await mount(page);
        await until(ready);
        expect(sentences()).toBe(1);
        expect(Modal.confirm).not.toHaveBeenCalled();
    });

    it('says once beside the code for another device that the address is not encrypted', async () => {
        // Only a Home that published its connection facts can offer this code.
        const home = await save(descriptorOf(link), true);
        await WAYS['a code for another device']!.go({ ...link, home, reached: address });
        await until('restore-requester-host');
        await vi.waitFor(() => expect(sentences(), screen!.getTextContent()).toBe(1));
        expect(origins()).toEqual([address]);
    });

    it('receives its Team invitation without another question', async () => {
        const homeTarget = carrierOf(link);
        await mount(<TeamJoinScreen token={INVITATION} homeTarget={homeTarget}
            targetBinding={createTeamInvitationTargetBindingV1({ token: INVITATION, homeTarget })} />);
        const invited = () => asked.filter(({ body }) => body.includes(INVITATION)).map(({ origin }) => origin);
        await vi.waitFor(() => expect(invited(), screen!.getTextContent()).not.toEqual([]));
        expect(new Set(invited())).toEqual(new Set([address]));
        expect(Modal.confirm).not.toHaveBeenCalled();
    });
});

describe('a Home known only from a link that keeps a sign-in', () => {
    const second = 'http://10.200.94.20:3005';
    beforeEach(() => { vi.spyOn(Modal, 'confirm').mockResolvedValue(false); });
    afterEach(() => { vi.mocked(Modal.confirm).mockRestore(); });
    const SECRET = 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE';
    const terminalLink = () => ({ wireVersion: 4 as const, publicKeyB64Url: KEY, serverUrl: null, serverIdentityId: IDENTITY,
        homeConnectionDescriptor: descriptorOf({ claimed: second, leadsTo: second }),
        pairing: { secretB64Url: SECRET, createdAtMs: Date.now(), expiresAtMs: Date.now() + 60_000 } });
    /** Opens the first link and signs in there, at a Home that publishes no connection facts of its own. */
    async function signInThrough(address: string) {
        answerAsHome(address, false);
        const home = await save(descriptorOf({ claimed: address, leadsTo: address }));
        await mount(<></>);
        const connection = await import('@/sync/runtime/orchestration/connectionManager');
        await act(async () => {
            expect(await getCurrentAuth()!.loginWithCredentials({ token: createAccountTokenForTests('kept-sign-in') })).toEqual({ kind: 'completed' });
            await connection.switchConnectionToActiveServer();
        });
        await vi.waitFor(() => expect(asked.some(({ bearer }) => bearer)).toBe(true));
        await act(async () => { await connection.disconnectActiveServerConnection(); });
        // Signing in doesn't confirm what the link said: only a description the Home publishes does.
        expect(resolveLinkOnlyHomeDescriptor(getServerProfileById(home.id)!)).not.toBeNull();
        expect(await TokenStorage.getCredentialsForServerUrl(address, { serverId: home.id })).not.toBeNull();
        return home;
    }
    const SECOND_LINKS: Readonly<Record<string, () => Promise<string>>> = {
        'an http link': async () => {
            const { connectHomeAtAddress } = await import('@/sync/ops/home/connectHomeAtAddress');
            const { homeAddressQuestions } = await import('@/components/homes/add/homeConnectPresentation');
            return (await connectHomeAtAddress({ serverUrl: second, source: 'url', ...homeAddressQuestions(new AbortController().signal) })).kind;
        },
        'a terminal link': async () => {
            const { resolveTerminalConnectLinkState } = await import('@/auth/terminal/terminalConnectContinuation');
            return (await resolveTerminalConnectLinkState(terminalLink(), { isAuthenticated: true, refreshAuth: async () => {} })).kind;
        },
    };

    it.each(Object.keys(SECOND_LINKS))('asks before %s leads it to another private HTTP address', async (way) => {
        const first = 'http://10.200.94.10:3005';
        const home = await signInThrough(first);
        answerAsHome(second, false);
        asked = [];
        expect(await SECOND_LINKS[way]!()).toBe('declined');
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
        expect(asked.filter(({ bearer }) => bearer)).toEqual([]);
        expect(getServerProfileById(home.id)).toMatchObject({ serverUrl: first });
    });

    it.each(Object.keys(SECOND_LINKS))('is never led from its HTTPS address to a private HTTP one by %s', async (way) => {
        const home = await signInThrough(TRUSTED);
        asked = [];
        await SECOND_LINKS[way]!();
        expect(asked.filter(({ origin, bearer }) => bearer && origin !== TRUSTED)).toEqual([]);
        expect(getServerProfileById(home.id)).toMatchObject({ serverUrl: TRUSTED });
    });

    it.each(Object.keys(SECOND_LINKS))('keeps its sign-in back from %s when several saved Homes have its identity', async (way) => {
        const first = 'http://10.200.94.10:3005';
        const home = await signInThrough(first);
        const other = await adoptHomeProfile({ source: 'manual', descriptorAuthority: 'current_connection_observation',
            descriptor: { ...descriptorOf({ claimed: OTHER, leadsTo: OTHER }), homeServerIdentityId: 'srv_other_home' } });
        const storage = new MMKV({ id: scopedStorageId('server-profiles', readStorageScopeFromEnv()) });
        const state = JSON.parse(storage.getString('server-state-v1')!);
        state.servers[other.id].legacyServerIds = [IDENTITY];
        storage.set('server-state-v1', JSON.stringify(state));
        expect(resolveServerProfileForPortableIdentity(IDENTITY).kind).toBe('ambiguous');
        answerAsHome(second, false);
        asked = [];
        await SECOND_LINKS[way]!().catch(() => {});
        if (way === 'a terminal link') {
            const { resolveTerminalApprovalTarget } = await import('@/auth/terminal/resolveTerminalApprovalTarget');
            expect((await resolveTerminalApprovalTarget({ parsed: terminalLink(), allowLoopbackServerOverride: false })).credentials).toBeNull();
        }
        expect(asked.filter(({ bearer }) => bearer)).toEqual([]);
        expect(getServerProfileById(home.id)).toMatchObject({ serverUrl: first });
    });
});

describe('the address the person chose, and a Home that confirmed its own', () => {
    it.each(Object.keys(WAYS))('is used whatever a link said: %s', async (way) => {
        const link = LINKS['claims the trusted address and leads elsewhere'];
        answerAsHome(link.claimed);
        const linked = await save(descriptorOf(link));
        const { connectHomeAtAddress } = await import('@/sync/ops/home/connectHomeAtAddress');
        expect(await connectHomeAtAddress({ serverUrl: TRUSTED, confirmCanonicalUrl: async () => false }))
            .toMatchObject({ kind: 'connected', profile: { id: linked.id } });
        asked = [];
        await WAYS[way]!.go({ ...link, home: linked, reached: TRUSTED });
        await sent(WAYS[way]!.secret);
        expect(origins()).toEqual([TRUSTED]);
        if (WAYS[way]!.shows) expect(screen!.getTextContent()).not.toContain(new URL(OTHER).host);
    });

    it.each(Object.keys(WAYS))('is unchanged for an established Home: %s', async (way) => {
        const link = { claimed: TRUSTED, leadsTo: TRUSTED };
        answerAsHome(TRUSTED);
        const home = await save(descriptorOf(link), true);
        await WAYS[way]!.go({ ...link, home, reached: TRUSTED });
        await sent(WAYS[way]!.secret);
        expect(origins()).toEqual([TRUSTED]);
        expect(screen?.findByTestId('restore-manual-home') ?? null).toBeNull();
    });
});

describe('a Team invitation after an earlier link', () => {
    const open = async (homeTarget: string) => mount(<TeamJoinScreen token={INVITATION} homeTarget={homeTarget}
        targetBinding={homeTarget === IDENTITY ? null : createTeamInvitationTargetBindingV1({ token: INVITATION, homeTarget })} />);
    const whoGotTheToken = () => [...new Set(asked.filter(({ body }) => body.includes(INVITATION)).map(({ origin }) => origin))];

    it.each([
        ['claimed the trusted address', { claimed: TRUSTED, leadsTo: OTHER }],
        ['claimed another address', { claimed: OTHER, leadsTo: TRUSTED }],
        ['led elsewhere altogether', { claimed: OTHER, leadsTo: OTHER }],
    ] as const)('goes to the address the invitation names when the earlier link %s', async (_name, earlier) => {
        answerAsHome(TRUSTED);
        await save(descriptorOf(earlier));
        await open(carrierOf({ claimed: TRUSTED, leadsTo: TRUSTED }));
        await vi.waitFor(() => expect(whoGotTheToken(), screen!.getTextContent()).toEqual([TRUSTED]));
        expect(asked.filter(({ origin }) => origin === OTHER)).toEqual([]);
    });

    it('goes to the address the invitation names when an earlier invitation led elsewhere', async () => {
        answerAsHome(OTHER);
        await open(carrierOf({ claimed: OTHER, leadsTo: OTHER }));
        await vi.waitFor(() => expect(whoGotTheToken()).toEqual([OTHER]));
        await screen!.unmount();
        answerAsHome(TRUSTED);
        asked = [];
        await open(carrierOf({ claimed: TRUSTED, leadsTo: TRUSTED }));
        await vi.waitFor(() => expect(whoGotTheToken(), screen!.getTextContent()).toEqual([TRUSTED]));
        expect(asked.filter(({ origin }) => origin === OTHER)).toEqual([]);
    });

    it('asks for the Home when the invitation names no address and only an earlier link does', async () => {
        answerAsHome(TRUSTED);
        await save(descriptorOf({ claimed: TRUSTED, leadsTo: OTHER }));
        await open(IDENTITY);
        await until('team-join-unknown-home');
        expect(whoGotTheToken()).toEqual([]);
        // Adding it by its address is the person's own choice, also when an earlier link named the same one.
        const { connectHomeAtAddress } = await import('@/sync/ops/home/connectHomeAtAddress');
        await act(async () => { await connectHomeAtAddress({ serverUrl: TRUSTED, confirmCanonicalUrl: async () => false }); });
        await vi.waitFor(() => expect(whoGotTheToken(), screen!.getTextContent()).toEqual([TRUSTED]));
    });

    it.each(['signed in', 'established'] as const)('stays with a Home this device already uses (%s)', async (state) => {
        answerAsHome(TRUSTED);
        const home = await save(descriptorOf({ claimed: TRUSTED, leadsTo: TRUSTED }), state === 'established');
        if (state === 'signed in') await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token: createAccountTokenForTests('account-a') });
        await open(carrierOf({ claimed: OTHER, leadsTo: OTHER }));
        await vi.waitFor(() => expect(whoGotTheToken(), screen!.getTextContent()).toEqual([TRUSTED]));
        expect(asked.filter(({ origin }) => origin === OTHER)).toEqual([]);
    });
});

describe('a page address that names the Home', () => {
    /** The page's own address; without a Home it is any page of the web app. */
    function openPage(search = '') {
        const href = `https://web-app.example.test/${search}`;
        const page = { localStorage: globalThis.localStorage, location: { origin: new URL(href).origin, href },
            history: { state: null, replaceState: (_state: unknown, _title: string, url: string) => { page.location.href = new URL(url, href).href; } } };
        vi.stubGlobal('window', page);
        vi.stubGlobal('document', { getElementById: () => ({}) });
    }
    async function welcomeAddress() {
        let options: ReturnType<typeof useAuthEntryOptions> | undefined;
        function Welcome() { options = useAuthEntryOptions(); return null; }
        await mount(<Welcome />);
        await vi.waitFor(() => expect(options?.serverAvailability).toBe('ready'));
        await screen!.unmount();
        return options?.homeAddress;
    }
    const ways = ['provider start', 'provider return', 'a code for another device'] as const;

    it.each(Object.keys(LINKS) as (keyof typeof LINKS)[])('leaves every step on the address shown after a link that %s', async (name) => {
        const link = LINKS[name];
        const page = `?server=${encodeURIComponent(link.claimed)}`;
        openPage(page);
        answerAsHome(link.claimed);
        const saved = { ...link, home: await save(descriptorOf(link)), reached: link.leadsTo };
        expect(await welcomeAddress()).toBe(link.leadsTo);
        const contacted: Record<string, string[]> = { welcome: origins() };
        for (const way of ways) {
            // The provider comes back to a fresh page, without the parameter.
            openPage(way === 'provider return' ? '' : page);
            asked = [];
            await WAYS[way]!.go(saved);
            await sent(WAYS[way]!.secret);
            contacted[way] = origins();
        }
        expect(screen!.getTextContent()).toContain(new URL(link.leadsTo).host);
        expect(contacted).toEqual({ welcome: [link.leadsTo], ...Object.fromEntries(ways.map((way) => [way, [link.leadsTo]])) });
    });

    it('still counts as entered from that page once its parameter is gone, on the address of the link', async () => {
        const link = LINKS['claims the trusted address and leads elsewhere'];
        openPage(`?server=${encodeURIComponent(link.claimed)}`);
        answerAsHome(link.claimed);
        await save(descriptorOf(link));
        expect(readWebServerEntry()).toEqual({ serverUrl: link.claimed, isAdmitted: true });
        consumeWebServerUrlOverrideFromLocation({ serverUrl: link.claimed, retainSelection: true });
        expect(window.location.href).not.toContain('server=');
        expect(readWebServerEntry()).toEqual({ serverUrl: link.claimed, isAdmitted: true });
        expect(await welcomeAddress()).toBe(link.leadsTo);
        expect(origins()).toEqual([link.leadsTo]);
    });

    it('keeps an established Home on that address', async () => {
        openPage(`?server=${encodeURIComponent(TRUSTED)}`);
        answerAsHome(TRUSTED);
        await save(descriptorOf({ claimed: TRUSTED, leadsTo: OTHER }), true);
        expect(await welcomeAddress()).toBe(TRUSTED);
        expect(origins()).toEqual([TRUSTED]);
    });
});

describe('after signing in at an address the person chose', () => {
    it('returns the terminal question when the Home announces a different canonical address', async () => {
        const canonical = 'http://canonical-home.localhost:19500';
        let authenticatedAddress: string | undefined;
        answerAsHome(canonical, false, () => authenticatedAddress);
        const home = await upsertServerProfile({ serverUrl: TRUSTED, source: 'manual' });
        await setActiveServerId(home.id, { scope: 'device' });
        await mount(<></>);

        const { captureTerminalConnect, resolveTerminalConnectPostAuthResume } = await import('@/auth/terminal/terminalConnectContinuation');
        const { getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
        const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
        const connection = await import('@/sync/runtime/orchestration/connectionManager');
        expect(getServerProfileById(home.id)?.serverIdentityId).toBeUndefined();
        const createdAtMs = Date.now();
        const pairing = { secretB64Url: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE', createdAtMs, expiresAtMs: createdAtMs + 60_000 };
        expect(captureTerminalConnect({
            wireVersion: 4, publicKeyB64Url: KEY, serverUrl: TRUSTED, serverIdentityId: IDENTITY, pairing,
        }, TRUSTED, undefined, null)).toBe(true);
        expect(getPendingTerminalConnect()?.serverUrl).toBe(TRUSTED);

        const { setPendingNotificationNav, getPendingNotificationNav, clearPendingNotificationNav } = await import('@/sync/domains/pending/pendingNotificationNav');
        const notification = { serverUrl: TRUSTED, route: '/session/linked', accountId: 'terminal-account' };
        setPendingNotificationNav(notification);
        expect(getPendingNotificationNav()).toEqual(notification);

        const credentials = { token: createAccountTokenForTests('terminal-account') };
        try {
            await act(async () => {
                await expect(getCurrentAuth()!.loginWithCredentials(credentials), 'sign-in at the chosen address').resolves.toEqual({ kind: 'completed' });
                expect(getActiveServerSnapshot().serverUrl).toBe(TRUSTED);
                expect(getServerProfileById(home.id)?.serverIdentityId).toBeUndefined();
                expect(resolveTerminalConnectPostAuthResume()).toMatchObject({ kind: expect.stringMatching(/^(ready|awaiting_account)$/) });
                expect(getPendingTerminalConnect()).toMatchObject({ serverUrl: TRUSTED, serverIdentityId: IDENTITY, pairing });
            });
            await act(async () => {
                await expect(connection.switchConnectionToActiveServer(), 'apply the signed-in connection at the chosen address').resolves.toEqual(credentials);
            });
            expect(getServerProfileById(home.id)?.serverIdentityId).toBeUndefined();
            expect(getPendingTerminalConnect()).toMatchObject({ serverUrl: TRUSTED, serverIdentityId: IDENTITY, pairing });

            authenticatedAddress = TRUSTED;
            await act(async () => {
                await expect(refreshAuthenticatedServerFeaturesSnapshot({ credentials, force: true }), 'learn the identity and canonical address').resolves.toMatchObject({ status: 'ready' });
            });
            expect(getActiveServerSnapshot()).toMatchObject({ serverUrl: canonical, selectedConnectionAddress: TRUSTED });
            expect(getPendingTerminalConnect()).toMatchObject({ serverUrl: TRUSTED, serverIdentityId: IDENTITY, pairing });
            await act(async () => {
                await expect(connection.switchConnectionToActiveServer(), 'apply the identified Home').resolves.toEqual(credentials);
            });
            expect(getActiveServerAccountScope()).toMatchObject({ serverId: IDENTITY, accountId: 'terminal-account' });
            expect(askedFor('/v1/features/authenticated')).toContain(TRUSTED);
            expect([...new Set(asked.filter(({ bearer }) => bearer).map(({ origin }) => origin))]).toEqual([TRUSTED]);

            expect(resolveTerminalConnectPostAuthResume()).toEqual({ kind: 'ready', href: '/terminal/connect' });
            expect(getPendingTerminalConnect()).toMatchObject({ serverUrl: TRUSTED, serverIdentityId: IDENTITY, pairing });

            expect(getPendingNotificationNav()).toBeNull();
            const canonicalNotification = { ...notification, serverUrl: canonical };
            setPendingNotificationNav(canonicalNotification);
            expect(getPendingNotificationNav()).toEqual(canonicalNotification);
        } finally {
            clearPendingNotificationNav();
            await act(async () => { await connection.disconnectActiveServerConnection(); });
        }
    });

    it('sends the sign-in only there', async () => {
        const link = LINKS['claims the trusted address and leads elsewhere'];
        answerAsHome(link.claimed);
        const home = await save(descriptorOf(link));
        const { connectHomeAtAddress } = await import('@/sync/ops/home/connectHomeAtAddress');
        expect(await connectHomeAtAddress({ serverUrl: TRUSTED, confirmCanonicalUrl: async () => false })).toMatchObject({ kind: 'connected' });
        await setActiveServerId(home.id, { scope: 'device' });
        await mount(<></>);
        asked = [];
        const connection = await import('@/sync/runtime/orchestration/connectionManager');
        try {
            await act(async () => {
                expect(await getCurrentAuth()!.loginWithCredentials({ token: createAccountTokenForTests('chosen-address') })).toEqual({ kind: 'completed' });
                await connection.switchConnectionToActiveServer();
            });
            await vi.waitFor(() => expect(asked.some(({ bearer }) => bearer)).toBe(true));
            expect([...new Set(asked.filter(({ bearer }) => bearer).map(({ origin }) => origin))]).toEqual([TRUSTED]);
            expect(origins()).toEqual([TRUSTED]);
        } finally {
            await act(async () => { await connection.disconnectActiveServerConnection(); });
        }
    });

    type SignedInHome = Readonly<{ home: ServerProfile; credentials: { token: string } }>;
    /** What a signed-in person sets off for a Home that is not in focus. */
    const SIGNED_IN: Readonly<Record<string, (signedIn: SignedInHome) => Promise<unknown>>> = {
        'its own connection while another Home is in focus': async ({ home, credentials }) => {
            const { resolveConcurrentTargets } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
            const { resolveServerScopedTransport } = await import('@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport');
            const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
            const [target] = resolveConcurrentTargets({ activeServerId: 'srv_in_focus', profiles: [getServerProfileById(home.id)!], settings: {}, observedServerIds: [home.id] });
            const transport = await resolveServerScopedTransport({ profile: target!, credentials });
            await createServerFetchAtEndpoint({ endpointUrl: transport.canonicalServerUrl, runtimeOrigin: transport.runtimeOrigin,
                serverId: home.id, credentials, isCurrent: () => true })('/v1/account/profile');
        },
        'a code for another device': async ({ home }) => {
            const { startPairingForHome } = await import('@/auth/pairing/startPairingForHome');
            await startPairingForHome({ targetProfileId: home.id, signal: new AbortController().signal });
        },
        'forgetting the Home, which also withdraws this device from its notifications': ({ home }) => forgetWithPushToken(home),
    };
    async function forgetWithPushToken({ id, serverUrl }: ServerProfile) {
        const { saveLastRegisteredExpoPushToken, clearLastRegisteredExpoPushToken } = await import('@/sync/domains/state/pushTokenRegistration');
        const { removeServerProfileUiAction } = await import('@/components/serverProfiles/removeServerProfileUiAction');
        saveLastRegisteredExpoPushToken('ExponentPushToken[this-device]');
        try {
            expect(await removeServerProfileUiAction({ profileId: id, serverUrl, thisComputer: 'disconnected' })).toEqual({ kind: 'completed' });
            await vi.waitFor(() => expect(asked.filter(({ path, bearer }) => bearer && path.startsWith('/v1/push-tokens')), JSON.stringify(asked)).not.toEqual([]));
            expect(getServerProfileById(id)).toBeNull();
        } finally {
            clearLastRegisteredExpoPushToken();
        }
    }
    it.each(Object.keys(SIGNED_IN))('sends the sign-in only there: %s', async (use) => {
        const link = LINKS['claims the trusted address and leads elsewhere'];
        answerAsHome(link.claimed);
        const home = await save(descriptorOf(link));
        const { connectHomeAtAddress } = await import('@/sync/ops/home/connectHomeAtAddress');
        expect(await connectHomeAtAddress({ serverUrl: TRUSTED, confirmCanonicalUrl: async () => false })).toMatchObject({ kind: 'connected' });
        const credentials = { token: createAccountTokenForTests('chosen-address') };
        await TokenStorage.setCredentialsForServerUrl(TRUSTED, { serverId: home.id }, credentials);
        const other = 'https://home-in-focus.example.test';
        const focused = await adoptHomeProfile({ source: 'manual', descriptorAuthority: 'current_connection_observation',
            descriptor: { ...descriptorOf({ claimed: other, leadsTo: other }), homeServerIdentityId: 'srv_in_focus' } });
        await setActiveServerId(focused.id, { scope: 'device' });
        asked = [];
        await SIGNED_IN[use]!({ home, credentials });
        expect([...new Set(asked.filter(({ bearer }) => bearer).map(({ origin }) => origin))], JSON.stringify(asked)).toEqual([TRUSTED]);
        expect(origins()).toEqual([TRUSTED]);
    });

    it('still withdraws this device from a forgotten Home saved at a plain HTTP address without a link', async () => {
        const address = 'http://192.168.1.20:3005';
        answerAsHome(address);
        await upsertServerProfile({ serverUrl: address, name: 'Plain' });
        await setServerProfileIdentityForUrl(address, IDENTITY);
        const home = getServerProfileById(IDENTITY)!;
        expect(home).toMatchObject({ serverIdentityId: IDENTITY });
        expect(home.homeConnectionDescriptor).toBeUndefined();
        await TokenStorage.setCredentialsForServerUrl(address, { serverId: home.id }, { token: createAccountTokenForTests('plain-home') });
        asked = [];
        await forgetWithPushToken(home);
        expect(origins()).toEqual([address]);
    });

    it('leaves the ways of a Home from the Account directory as they are', async () => {
        answerAsHome(TRUSTED);
        const descriptor = { ...descriptorOf({ claimed: TRUSTED, leadsTo: TRUSTED }),
            endpoints: [{ kind: 'https' as const, url: TRUSTED }, { kind: 'iroh' as const, endpointId: 'a'.repeat(64) }] };
        const home = await adoptHomeProfile({ descriptor, source: 'account-directory', descriptorAuthority: 'advisory',
            addressSelection: { serverIdentityId: IDENTITY, enteredUrl: OTHER, canonicalServerUrl: TRUSTED, useCanonical: false } });
        expect(getServerProfileById(home.id)).toMatchObject({ source: 'account-directory', descriptorProvenance: 'advisory-only', addressSelection: { enteredUrl: OTHER } });
        expect(resolveHomeCarrierDescriptor(getServerProfileById(home.id)!)).toEqual(home.homeConnectionDescriptor);
    });
});

it.each(['success', 'typed failure'] as const)('preserves %s when a Home transport fails to close', async (outcome) => {
    vi.stubGlobal('isTauri', true);
    const descriptor = { ...descriptorOf({ claimed: TRUSTED, leadsTo: TRUSTED }),
        endpoints: [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64) }] };
    const close = vi.fn(async () => {}).mockRejectedValueOnce(new Error('close failed'));
    getIrohHomeTunnelRuntime({ native: {
        ensureHomeTunnel: async () => ({ homeServerIdentityId: IDENTITY, homeEndpointId: 'a'.repeat(64), leaseId: IDENTITY,
            runtimeOrigin: 'http://127.0.0.1:43123', carrier: 'iroh', observedPath: 'relay', startedAtMs: 1 }),
        releaseHomeTunnel: close,
    } });
    answerAsHome(TRUSTED);
    await adoptHomeProfile({ descriptor, source: 'qr', descriptorAuthority: 'advisory' });
    const target = resolveHomeAuthenticationTarget({ kind: 'descriptor', authority: 'trusted_enrollment', descriptor })!;
    const primaryFailure = new HappyError('Sign-in refused', false, { kind: 'auth', code: 'authentication_failed' });
    const primaryResult = { kind: 'completed' };
    const reported = vi.spyOn(console, 'warn');
    try {
        const result = withHomeAuthenticationTransport(target, async ({ runtimeOrigin }) => {
            expect(runtimeOrigin).toBe('http://127.0.0.1:43123');
            if (outcome === 'typed failure') throw primaryFailure;
            return primaryResult;
        });
        if (outcome === 'typed failure') await expect(result).rejects.toBe(primaryFailure);
        else await expect(result).resolves.toBe(primaryResult);
        expect(close).toHaveBeenCalledWith(IDENTITY);
        expect(reported).toHaveBeenCalledWith('[homeAuthentication] Could not release the Home transport');
    } finally {
        reported.mockRestore();
    }
});

describe('a local address left from an earlier connection to an HTTPS Home', () => {
    const LEFT = 'http://127.0.0.1:43999';

    it('does not stop a recovery key entered again after signing out, and never receives the proof', async () => {
        vi.stubGlobal('isTauri', true);
        const endpointId = 'a'.repeat(64);
        const direct = 'http://127.0.0.1:43123';
        getIrohHomeTunnelRuntime({ native: {
            ensureHomeTunnel: async () => ({ homeServerIdentityId: IDENTITY, homeEndpointId: endpointId, leaseId: IDENTITY,
                runtimeOrigin: direct, carrier: 'iroh', observedPath: 'relay', startedAtMs: 1 }),
            releaseHomeTunnel: async () => {},
        } });
        answerAsHome(TRUSTED);
        await save({ ...descriptorOf({ claimed: TRUSTED, leadsTo: TRUSTED }), endpoints: [{ kind: 'iroh', endpointId }] } as never, true);
        expect(publishActiveServerRuntimeOrigin({ target: captureActiveServerRuntimeTarget(), leaseId: 'app-connection',
            runtimeOrigin: LEFT, carrier: 'iroh' })).toBe(true);
        asked = [];
        vi.mocked(Modal.confirm).mockClear();
        await mount(<SecretKeyLoginForm />);
        await fill('restore-manual-secret-input', KEY);
        await screen!.pressByTestIdAsync('restore-manual-submit');
        await sent('/v1/auth');
        expect([...new Set(askedFor('/v1/auth'))]).toEqual([direct]);
        expect(origins()).not.toContain(LEFT);
        expect(vi.mocked(Modal.confirm).mock.calls.map(([title]) => title)).not.toContain(t('errors.homeAddressMismatchTitle'));
    });

    it.each([
        ['its own address', undefined, TRUSTED],
        ['the address a link leads to', OTHER, OTHER],
    ] as const)('is replaced by %s for a Home this device has not saved', async (_name, savedAddress, reached) => {
        const { transport, close } = await acquireHomeAuthenticationTransport({ serverIdentityId: 'srv_not_saved', canonicalServerUrl: TRUSTED,
            ...(savedAddress ? { savedAddress } : {}), certificateScope: 'home' }, { runtimeOrigin: LEFT });
        expect(transport.runtimeOrigin).toBe(reached);
        await close();
    });
});

describe('a sign-in service joined from a mail link that names no address', () => {
    const direct = { ...descriptorOf({ claimed: OTHER, leadsTo: OTHER }), endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }] } as never;
    it.each([
        ['is saved where the earlier link leads', descriptorOf(LINKS['claims another address and leads to the trusted one']), false, TRUSTED],
        ['is saved where the earlier link leads, whatever it claims', descriptorOf(LINKS['claims the trusted address and leads elsewhere']), false, OTHER],
        ['is not saved when the earlier link only leads there directly', direct, false, null],
        ['is saved at the address of an established Home', descriptorOf({ claimed: TRUSTED, leadsTo: OTHER }), true, TRUSTED],
    ] as const)('%s', async (_name, descriptor, established, saved) => {
        // The desktop app is the web build that can reach a Home directly.
        if (!saved) vi.stubGlobal('isTauri', true);
        await disposeIrohHomeTunnelRuntime();
        getIrohHomeTunnelRuntime({ native: {
            ensureHomeTunnel: async () => ({ homeServerIdentityId: IDENTITY, homeEndpointId: 'a'.repeat(64), leaseId: IDENTITY,
                runtimeOrigin: 'http://127.0.0.1:43123', carrier: 'iroh', observedPath: 'relay', startedAtMs: 1 }),
            releaseHomeTunnel: async () => {},
        } });
        answerAsHome((descriptor as ReturnType<typeof descriptorOf>).canonicalServerUrl);
        await save(descriptor, established);
        await mount(<NativeAuthEmailVerifyScreen token={'V'.repeat(43)} homeTarget={IDENTITY} purpose="account_service" />);
        await until('native-auth-verify-create-account');
        await screen!.pressByTestIdAsync('native-auth-verify-create-account');
        await until('email-password-password');
        await fill('email-password-email', 'person@example.test');
        await fill('email-password-password', PASSWORD);
        await fill('email-password-confirm', PASSWORD);
        await screen!.pressByTestIdAsync('email-password-create');
        await sent('/v1/auth/email/provision');
        if (saved) await vi.waitFor(async () => expect(getAccountServiceEndpointSnapshot(), screen!.getTextContent()).toMatchObject({ url: saved, serverIdentityId: IDENTITY }));
        else await vi.waitFor(() => expect(screen!.findByTestId('email-password-progress')).toBeNull());
        await act(async () => { await Promise.resolve(); });
        if (!saved) expect(getAccountServiceEndpointSnapshot()?.serverIdentityId).not.toBe(IDENTITY);
        const signInAt = async (endpoint: string) => (await TokenStorage.accountDirectoryAuthCredentials.get({ endpoint, serverIdentityId: IDENTITY }))?.token ?? null;
        for (const endpoint of [TRUSTED, OTHER]) {
            expect(await signInAt(endpoint), endpoint).toEqual(endpoint === saved ? expect.any(String) : null);
        }
    });
});

it('shows the address the person chose wherever a link to the same Home is opened', async () => {
    const link = LINKS['claims the trusted address and leads elsewhere'];
    answerAsHome(link.claimed);
    await save(descriptorOf(link));
    const { connectHomeAtAddress } = await import('@/sync/ops/home/connectHomeAtAddress');
    await connectHomeAtAddress({ serverUrl: TRUSTED, confirmCanonicalUrl: async () => false });
    expect(resolveLinkedHomeDisplayAddress({ homeServerIdentityId: IDENTITY, claimedUrl: TRUSTED, contactedUrl: OTHER })).toBe(TRUSTED);
    asked = [];
    let options: ReturnType<typeof useAuthEntryOptions> | undefined;
    function Welcome() { options = useAuthEntryOptions(); return null; }
    await mount(<Welcome />);
    await vi.waitFor(() => expect(options?.serverAvailability).toBe('ready'));
    expect(options?.homeAddress).toBe(TRUSTED);
    expect(origins()).toEqual([TRUSTED]);
});

it('names an unnamed Home by where its link leads, never by its claim', async () => {
    const home = await adoptHomeProfile({ descriptor: descriptorOf(LINKS['claims the trusted address and leads elsewhere']), source: 'qr', descriptorAuthority: 'advisory' });
    expect(resolveHomeDisplayLabel(home, home.id, 'another-home')).toBe(OTHER);
});

it('names a direct link\'s address as unchecked on the recovery key page', async () => {
    answerAsHome(TRUSTED);
    await save({ ...descriptorOf({ claimed: TRUSTED, leadsTo: OTHER }), endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }] } as never);
    await mount(<RestoreManualRoute />);
    expect(screen!.getTextContent()).toContain(t('terminal.linkAddressUnchecked', { address: TRUSTED }));
});
