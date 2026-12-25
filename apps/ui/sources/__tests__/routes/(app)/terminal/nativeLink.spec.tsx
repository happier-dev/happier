import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installTerminalRouteCommonModuleMocks, initializeTerminalRouteRuntimeForTests, renderTerminalRoute } from './terminalRouteTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const homeUrl = 'https://tapped-link-home.example.test';
const ownUrl = 'https://own-home.example.test';
const homeIdentity = 'srv_tapped_link_home';
const machineName = 'Ada & Bob\'s laptop';
const replaceMock = vi.fn();
let params: Record<string, string> = {};

installTerminalRouteCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({ Platform: { OS: 'ios' } });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { replace: replaceMock }, params: () => params, pathname: '/terminal' }).module;
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string, values?: object) => values ? `${key} ${Object.values(values).join(' ')}` : key });
    },
});
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const browser = await installBrowserRuntimeForTests({ url: 'https://ui.example.test/' });
const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
await initializeTerminalRouteRuntimeForTests();
const { redirectSystemPath } = await import('@/app/+native-intent');
const { buildTerminalConnectDeepLink, buildTerminalConnectWebHref } = await import('@/utils/path/terminalConnectUrl');
const routes: Record<string, () => Promise<{ default: React.ComponentType }>> = {
    '/terminal': () => import('@/app/(app)/terminal/index'),
    '/terminal/connect': () => import('@/app/(app)/terminal/connect'),
};
const credentials: AuthCredentials = { token: createAccountTokenForTests('tapped-link-account', { currentAccount: true }) };
afterAll(() => browser.restore());

/** What the system does with a tapped link: the App's intent hook, then the router's path and parameters. */
async function openTappedLink(link: string, signedInAs: AuthCredentials | null = credentials) {
    const href = new URL(redirectSystemPath({ path: link, initial: true }).replace(/^happier:\/\//, '/'), 'https://native.invalid');
    params = { ...Object.fromEntries(href.searchParams), ...(href.hash ? { '#': href.hash.slice(1) } : {}) };
    return await renderTerminalRoute((await routes[href.pathname]!()).default, signedInAs);
}

describe('a computer link tapped in another app on a phone', () => {
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>>;
    let approvals: unknown[];
    let requestStatus: string;
    let link: Parameters<typeof buildTerminalConnectDeepLink>[0];
    const descriptor = {
        v: 1 as const, homeServerIdentityId: homeIdentity, canonicalServerUrl: homeUrl, revision: 1,
        endpoints: [{ kind: 'https' as const, url: homeUrl }],
    };

    beforeEach(async () => {
        browser.activate();
        replaceMock.mockClear();
        approvals = [];
        requestStatus = 'pending';
        const { adoptHomeProfile, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        const home = await adoptHomeProfile({ descriptor, source: 'manual', descriptorAuthority: 'current_connection_observation' });
        await setActiveServerId(home.id, { scope: 'device' });
        connection = await restoreServerAccountForTest({
            serverUrl: homeUrl, serverIdentityId: homeIdentity, accountId: 'tapped-link-account', credentials,
            request: async (input, init) => {
                const { pathname } = new URL(String(input));
                if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (pathname.startsWith('/v1/features')) return Response.json(createRootLayoutFeaturesResponse({
                    features: { encryption: { plaintextStorage: { enabled: true } }, e2ee: { keylessAccounts: { enabled: true } } },
                }));
                if (pathname === '/v1/auth/request/status') return Response.json({ status: requestStatus, supportsV2: true });
                if (pathname === '/v1/auth/response') {
                    approvals.push(JSON.parse(String(init?.body)));
                    return Response.json({ success: true });
                }
                if (pathname === '/v1/auth/ping') return Response.json({});
                return null;
            },
        });
        const createdAtMs = Date.now();
        link = {
            publicKeyB64Url: Buffer.from(tweetnacl.box.keyPair().publicKey).toString('base64url'),
            serverUrl: homeUrl,
            serverIdentityId: homeIdentity,
            pairing: { secretB64Url: Buffer.alloc(32, 1).toString('base64url'), createdAtMs, expiresAtMs: createdAtMs + 60_000 },
            supportsTokenOnly: true,
            machineName,
        };
        const { clearPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
        clearPendingTerminalConnect();
    });
    afterEach(async () => {
        const { clearTerminalConnectPresentation } = await import('@/auth/terminal/terminalConnectContinuation');
        clearTerminalConnectPresentation();
        await standardCleanup();
        const { listServerProfiles, removeServerProfile } = await import('@/sync/domains/server/serverProfiles');
        for (const home of listServerProfiles().filter(({ serverIdentityId }) => serverIdentityId === homeIdentity)) await removeServerProfile(home.id);
        await connection.dispose();
    });

    it.each([
        ['the App\'s own link with the Home\'s connection facts', () => buildTerminalConnectDeepLink({ ...link, homeConnectionDescriptor: descriptor })],
        ['the App\'s own link with the Home\'s address', () => buildTerminalConnectDeepLink(link)],
        ['a web link the system hands to the App', () => `https://app.example.test${buildTerminalConnectWebHref(link)}`],
    ])('asks once, naming the computer and the Home, and connects only on the press: %s', async (_name, build) => {
        const screen = await openTappedLink(build());
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
        expect(screen.getTextContent()).toContain(`terminal.connectNamedMachine ${machineName}`);
        expect(screen.getTextContent()).toContain(new URL(homeUrl).host);
        expect(approvals).toHaveLength(0);

        await screen.pressByTestIdAsync('terminal-connect-approve');
        await vi.waitFor(() => expect(approvals).toHaveLength(1));
        await vi.waitFor(() => expect(replaceMock).toHaveBeenCalledOnce());
    });

    /** The person is at another Home, and the link's Home isn't saved on this phone. */
    async function startAtOwnHome() {
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const own = await profiles.adoptHomeProfile({ descriptor: { serverUrl: ownUrl }, source: 'manual' });
        await profiles.setActiveServerId(own.id, { scope: 'device' });
        await profiles.removeServerProfile(profiles.resolveUniqueServerProfileByUrl(homeUrl)!.id);
        return profiles;
    }

    it.each([
        ['connection facts', () => buildTerminalConnectDeepLink({ ...link, homeConnectionDescriptor: descriptor })],
        ['address', () => buildTerminalConnectDeepLink(link)],
    ])('leaves a signed-out person at their own Home until they press, then asks after the sign-in: %s', async (_name, build) => {
        const profiles = await startAtOwnHome();
        const saved = () => profiles.listServerProfiles().map(home => home.serverUrl);
        const savedBefore = saved();
        expect(savedBefore).not.toContain(homeUrl);

        const signedOut = await openTappedLink(build(), null);
        await vi.waitFor(() => expect(signedOut.findByTestId('terminal-connect-sign-in')).not.toBeNull());
        expect(signedOut.findByTestId('terminal-connect-approve')).toBeNull();
        expect(signedOut.getTextContent()).toContain(new URL(homeUrl).host);
        expect(profiles.getActiveServerUrl()).toBe(ownUrl);
        expect(saved()).toEqual(savedBefore);

        await signedOut.pressByTestIdAsync('terminal-connect-sign-in');
        await vi.waitFor(() => expect(replaceMock).toHaveBeenCalledWith(`/?server=${encodeURIComponent(homeUrl)}`));
        expect(profiles.getActiveServerUrl()).toBe(homeUrl);
        await signedOut.unmount();

        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        await TokenStorage.setCredentialsForServerUrl(homeUrl, { serverId: homeIdentity }, credentials);
        params = {};
        const signedIn = await renderTerminalRoute((await routes['/terminal']!()).default, credentials);
        await vi.waitFor(() => expect(signedIn.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
        expect(signedIn.getTextContent()).toContain(machineName);
        expect(approvals).toHaveLength(0);
    });

    it('opens a Home saved while the question was open at its saved address, not at the link\'s', async () => {
        const profiles = await startAtOwnHome();
        const screen = await openTappedLink(buildTerminalConnectDeepLink(link), null);
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-sign-in')).not.toBeNull());

        const chosenUrl = 'https://chosen-address.example.test';
        await profiles.adoptHomeProfile({
            descriptor: { ...descriptor, canonicalServerUrl: chosenUrl, endpoints: [{ kind: 'https', url: chosenUrl }] },
            source: 'manual', descriptorAuthority: 'current_connection_observation',
        });
        await screen.pressByTestIdAsync('terminal-connect-sign-in');
        await vi.waitFor(() => expect(replaceMock).toHaveBeenCalledWith(`/?server=${encodeURIComponent(chosenUrl)}`));
        expect(profiles.getActiveServerUrl()).toBe(chosenUrl);
        expect(profiles.listServerProfiles().filter(home => home.serverIdentityId === homeIdentity).map(home => home.serverUrl)).toEqual([chosenUrl]);
    });

    it('lets a signed-out person refuse and stay at their own Home', async () => {
        const profiles = await startAtOwnHome();
        const screen = await openTappedLink(buildTerminalConnectDeepLink(link), null);
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-sign-in')).not.toBeNull());
        await screen.pressByTestIdAsync('terminal-connect-reject');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('terminal.connectDeclined'));
        expect(screen.findByTestId('terminal-connect-go-home')).not.toBeNull();
        expect(profiles.getActiveServerUrl()).toBe(ownUrl);
        expect(profiles.resolveUniqueServerProfileByUrl(homeUrl)).toBeNull();
    });

    it('keeps a link pasted while signed out when its page is mounted again', async () => {
        await startAtOwnHome();
        const { openTerminalConnectApproval } = await import('@/auth/terminal/terminalConnectContinuation');
        const { parseTerminalConnectUrl } = await import('@/utils/path/terminalConnectUrl');
        await openTerminalConnectApproval(parseTerminalConnectUrl(buildTerminalConnectDeepLink(link)), {
            isAuthenticated: false, refreshAuth: async () => {}, navigate: () => {},
        });
        params = {};
        const Screen = (await routes['/terminal']!()).default;
        for (let mount = 0; mount < 2; mount += 1) {
            const screen = await renderTerminalRoute(Screen, null);
            await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-sign-in')).not.toBeNull());
            expect(screen.getTextContent()).toContain(machineName);
            await screen.unmount();
        }
    });

    it('asks again for the next link opened on the same page after a refusal', async () => {
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const screen = await openTappedLink(buildTerminalConnectDeepLink(link));
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-reject')).not.toBeNull());
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('terminal-connect-reject');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('terminal.connectDeclined'));

        const next = { ...link, publicKeyB64Url: Buffer.from(tweetnacl.box.keyPair().publicKey).toString('base64url'), machineName: 'second laptop' };
        const href = new URL(redirectSystemPath({ path: buildTerminalConnectDeepLink(next), initial: false }), 'https://native.invalid');
        params = Object.fromEntries(href.searchParams);
        const Screen = (await routes['/terminal']!()).default;
        await screen.update(<InjectedAuthProvider credentials={credentials}><Screen /></InjectedAuthProvider>);
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
        expect(screen.getTextContent()).toContain('second laptop');
        expect(screen.getTextContent()).not.toContain('terminal.connectDeclined');
    });

    it.each([
        ['expired', 'modals.authRequestExpired', () => buildTerminalConnectDeepLink({ ...link, pairing: { ...link.pairing!, createdAtMs: 1, expiresAtMs: 2 } })],
        ['used', 'terminal.linkUsed', () => { requestStatus = 'authorized'; return buildTerminalConnectDeepLink(link); }],
        ['incomplete', 'terminal.invalidConnectionLink', () => 'happier://terminal?key=abc&pairingSecret=secret'],
        ['incomplete web', 'terminal.invalidConnectionLink', () => 'https://app.example.test/terminal/connect#key=abc&pairingSecret=secret'],
    ])('says what is wrong with an %s link and offers no approval', async (_name, title, build) => {
        const screen = await openTappedLink(build());
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(title));
        expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
        expect(approvals).toHaveLength(0);
    });
});
