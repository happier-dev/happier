import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installTerminalRouteCommonModuleMocks, initializeTerminalRouteRuntimeForTests, renderTerminalRoute } from './terminalRouteTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const homeUrl = 'https://tapped-link-home.example.test';
const approvedUrl = 'https://other-address.example.test:8443';
const ownUrl = 'https://own-home.example.test';
const homeIdentity = 'srv_tapped_link_home';
const machineName = 'Ada & Bob\'s laptop';
const replaceMock = vi.fn();
const pushMock = vi.fn();
const platform = vi.hoisted(() => ({ os: 'ios' as 'ios' | 'web' }));
let params: Record<string, string> = {};

installTerminalRouteCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                get OS() { return platform.os; },
                select: <T,>(options: { web?: T; default?: T; native?: T; ios?: T }) =>
                    options[platform.os] ?? options.default ?? options.native,
            },
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { replace: replaceMock, push: pushMock }, params: () => params, pathname: '/terminal' }).module;
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string, values?: object) => values ? `${key} ${Object.values(values).join(' ')}` : key });
    },
});
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-device', () => ({ isDevice: true }));
vi.mock('expo-camera', () => ({
    CameraView: 'CameraView',
    useCameraPermissions: () => [{ granted: true }, async () => ({ granted: true })],
}));

const browser = await installBrowserRuntimeForTests({ url: 'https://ui.example.test/' });
const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
await initializeTerminalRouteRuntimeForTests();
const { redirectSystemPath } = await import('@/app/+native-intent');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { useConnectTerminal } = await import('@/hooks/session/useConnectTerminal');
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
    let approvals: string[];
    let requestStatus: string;
    let holdStatus: (() => Promise<Response>) | undefined;
    let link: Parameters<typeof buildTerminalConnectDeepLink>[0];
    const descriptor = {
        v: 1 as const, homeServerIdentityId: homeIdentity, canonicalServerUrl: homeUrl, revision: 1,
        endpoints: [{ kind: 'https' as const, url: homeUrl }],
    };

    beforeEach(async () => {
        browser.activate();
        browser.reconfigureUrl('https://ui.example.test/');
        replaceMock.mockClear();
        pushMock.mockClear();
        approvals = [];
        requestStatus = 'pending';
        holdStatus = undefined;
        const { adoptHomeProfile, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        const home = await adoptHomeProfile({ descriptor, source: 'manual', descriptorAuthority: 'current_connection_observation' });
        await setActiveServerId(home.id, { scope: 'device' });
        connection = await restoreAtHome('tapped-link-account', credentials);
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

    function restoreAtHome(accountId: string, accountCredentials?: AuthCredentials) {
        return restoreServerAccountForTest({
            serverUrl: homeUrl, serverIdentityId: homeIdentity, accountId, credentials: accountCredentials,
            additionalRequestOrigins: [approvedUrl],
            request: async (input) => {
                const { pathname } = new URL(String(input));
                if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (pathname.startsWith('/v1/features')) return Response.json(createRootLayoutFeaturesResponse({
                    features: { encryption: { plaintextStorage: { enabled: true } }, e2ee: { keylessAccounts: { enabled: true } } },
                    capabilities: { serverIdentity: { serverIdentityId: homeIdentity } },
                }));
                if (pathname === '/v1/auth/request/status') return holdStatus ? holdStatus() : Response.json({ status: requestStatus, supportsV2: true });
                if (pathname === '/v1/auth/response') {
                    approvals.push(new URL(String(input)).origin);
                    return Response.json({ success: true });
                }
                if (pathname === '/v1/auth/ping') return Response.json({});
                return null;
            },
        });
    }

    it.each([false, true])('uses the shown address only while it is current (changed: %s)', async (changed) => {
        const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
        const publish = (revision: number, url: string) => adoptHomeProfile({ source: 'manual',
            descriptor: { ...descriptor, revision, endpoints: [{ kind: 'https', url }] },
            descriptorAuthority: 'current_connection_observation' });
        await publish(2, approvedUrl);
        const screen = await openTappedLink(buildTerminalConnectDeepLink(link));
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled, screen.getTextContent()).toBe(false));
        const asked = screen.getTextContent();
        if (changed) await publish(3, homeUrl);
        await screen.pressByTestIdAsync('terminal-connect-approve');
        if (changed) expect(screen.getTextContent()).toContain('welcome.serverUnavailableTitle');
        else expect(asked).toContain(approvedUrl);
        await vi.waitFor(() => expect(approvals).toEqual(changed ? [] : [approvedUrl]));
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

    describe.each(['ios', 'web'] as const)('a scanner handoff on %s', os => {
        beforeEach(() => {
            platform.os = os;
            params = {};
            browser.reconfigureUrl(`https://ui.example.test${os === 'web' ? '/terminal/connect' : '/terminal'}`);
        });
        afterEach(() => { platform.os = 'ios'; });

        async function scan(signedInAs: AuthCredentials | null) {
            const wrapper = ({ children }: React.PropsWithChildren) =>
                <InjectedAuthProvider credentials={signedInAs}>{children}</InjectedAuthProvider>;
            const scanner = await renderHook(() => useConnectTerminal(), { wrapper });
            try {
                await act(async () => { await scanner.getCurrent().connectWithUrl(buildTerminalConnectDeepLink(link)); });
                const href = os === 'web' ? '/terminal/connect' : '/terminal';
                expect(pushMock).toHaveBeenCalledWith(href);
                return (await routes[href]!()).default;
            } finally { await scanner.unmount(); }
        }

        it('lets the signed-out question survive reopening and hands it to sign-in', async () => {
            await startAtOwnHome();
            const Screen = await scan(null);
            const opened = await renderTerminalRoute(Screen, null);
            try {
                await vi.waitFor(() => expect(opened.findByTestId('terminal-connect-sign-in')).not.toBeNull());
                expect(opened.getTextContent()).toContain(machineName);
            } finally { await opened.unmount(); }

            const reopened = await renderTerminalRoute(Screen, null);
            try {
                await vi.waitFor(() => expect(reopened.findByTestId('terminal-connect-sign-in')).not.toBeNull());
                expect(reopened.getTextContent()).toContain(machineName);
                await reopened.pressByTestIdAsync('terminal-connect-sign-in');
                await vi.waitFor(() => expect(replaceMock).toHaveBeenCalledWith(`/?server=${encodeURIComponent(homeUrl)}`));
            } finally { await reopened.unmount(); }

            const signedIn = await restoreAtHome('tapped-link-account', credentials);
            try {
                const approval = await renderTerminalRoute(Screen, signedIn.credentials);
                try {
                    await vi.waitFor(() => expect(approval.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
                    expect(approval.getTextContent()).toContain(machineName);
                    expect(approvals).toHaveLength(0);
                } finally { await approval.unmount(); }
            } finally { await signedIn.dispose(); }
        });

        it('drops the question from the first Account in the same route when another Account takes over the Home', async () => {
            const owner = await restoreAtHome('tapped-link-account', credentials);
            const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
            const { getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
            try {
                expect(getActiveServerAccountScope()?.accountId).toBe('tapped-link-account');
                const Screen = await scan(owner.credentials);
                const screen = await renderTerminalRoute(Screen, owner.credentials);
                try {
                    await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
                    expect(screen.getTextContent()).toContain(machineName);

                    const other = await restoreAtHome('other-link-account');
                    try {
                        expect(getActiveServerAccountScope()?.accountId).toBe('other-link-account');
                        expect(getPendingTerminalConnect()).toBeNull();
                        // Applied Sync can publish the successor before the Auth provider receives those credentials.
                        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')).toBeNull());
                        expect(screen.getTextContent()).not.toContain(machineName);

                        await screen.update(<InjectedAuthProvider credentials={other.credentials}><Screen /></InjectedAuthProvider>);
                        await vi.waitFor(() => expect(screen.getTextContent()).toContain('terminal.invalidConnectionLink'));
                        expect(screen.getTextContent()).not.toContain(machineName);
                        expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
                        expect(screen.findByTestId('terminal-connect-go-home')).not.toBeNull();
                        expect(approvals).toHaveLength(0);
                    } finally { await other.dispose(); }
                } finally { await screen.unmount(); }
            } finally { await owner.dispose(); }
        });
    });

    it('keeps a late scanner capture with the Account that started it', async () => {
        const owner = await restoreAtHome('tapped-link-account', credentials);
        const reachedStatus = createDeferred<void>();
        const heldStatus = createDeferred<Response>();
        holdStatus = () => {
            reachedStatus.resolve();
            return heldStatus.promise;
        };
        const wrapper = ({ children }: React.PropsWithChildren) =>
            <InjectedAuthProvider credentials={owner.credentials}>{children}</InjectedAuthProvider>;
        const scanner = await renderHook(() => useConnectTerminal(), { wrapper });
        let opening: Promise<boolean> | undefined;
        try {
            await act(async () => { opening = scanner.getCurrent().connectWithUrl(buildTerminalConnectDeepLink(link)); });
            await reachedStatus.promise;
            const other = await restoreAtHome('other-link-account');
            try {
                const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
                expect(getActiveServerAccountScope()?.accountId).toBe('other-link-account');
                await act(async () => {
                    heldStatus.resolve(Response.json({ status: 'pending', supportsV2: true }));
                    await opening;
                });
                const { getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
                expect(getPendingTerminalConnect()?.publicKeyB64Url === link.publicKeyB64Url).toBe(false);
                expect(approvals).toHaveLength(0);
            } finally { await other.dispose(); }
        } finally {
            heldStatus.resolve(Response.json({ status: 'pending', supportsV2: true }));
            await scanner.unmount();
            await owner.dispose();
        }
    });

    it.each(['native params', 'scrubbed web hash', 'inline scanner'] as const)('drops the original Account question from %s', async entry => {
        const owner = await restoreAtHome('tapped-link-account', credentials);
        try {
            if (entry === 'scrubbed web hash') {
                platform.os = 'web';
                params = {};
                browser.reconfigureUrl(`https://ui.example.test${buildTerminalConnectWebHref(link)}`);
            } else if (entry === 'native params') {
                const entered = new URL(redirectSystemPath({ path: buildTerminalConnectDeepLink(link), initial: true })
                    .replace(/^happier:\/\//, '/'), 'https://native.invalid');
                params = Object.fromEntries(entered.searchParams);
            }
            const Screen = entry === 'inline scanner' ? (await import('@/app/(app)/scan/terminal')).default
                : (await routes[entry === 'scrubbed web hash' ? '/terminal/connect' : '/terminal']!()).default;
            const screen = await renderTerminalRoute(Screen, owner.credentials);
            try {
                if (entry === 'inline scanner') {
                    await act(async () => {
                        await screen.findByTestId('scan-terminal-camera')!.props.onBarcodeScanned({ data: buildTerminalConnectDeepLink(link) });
                    });
                }
                await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
                expect(screen.getTextContent()).toContain(machineName);
                if (entry === 'scrubbed web hash') expect(browser.window.location.hash).toBe('');
                const other = await restoreAtHome('other-link-account');
                try {
                    await screen.update(<InjectedAuthProvider credentials={other.credentials}><Screen /></InjectedAuthProvider>);
                    await vi.waitFor(() => expect(Boolean(screen.findByTestId('terminal-connect-approve'))).toBe(false));
                    expect(screen.getTextContent()).not.toContain(machineName);
                    expect(approvals).toHaveLength(0);
                } finally { await other.dispose(); }
            } finally { await screen.unmount(); }
        } finally {
            await owner.dispose();
            platform.os = 'ios';
        }
    });

    it('drops an unsettled question on Account change even if the native parameters stay mounted', async () => {
        const reachedStatus = createDeferred<void>();
        const heldStatus = createDeferred<Response>();
        let statusReads = 0;
        holdStatus = () => {
            statusReads += 1;
            reachedStatus.resolve();
            return heldStatus.promise;
        };
        const screen = await openTappedLink(buildTerminalConnectDeepLink(link));
        await reachedStatus.promise;
        const Screen = (await routes['/terminal']!()).default;
        const other = await restoreAtHome('other-link-account');
        try {
            await screen.update(<InjectedAuthProvider credentials={other.credentials}><Screen /></InjectedAuthProvider>);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('terminal.invalidConnectionLink'));
            expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
            await act(async () => heldStatus.resolve(Response.json({ status: 'pending', supportsV2: true })));

            const returned = await restoreAtHome('tapped-link-account', credentials);
            try {
                await screen.update(<InjectedAuthProvider credentials={returned.credentials}><Screen /></InjectedAuthProvider>);
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('terminal.invalidConnectionLink'));
                expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
                const reopened = await renderTerminalRoute(Screen, returned.credentials);
                try {
                    await vi.waitFor(() => expect(reopened.getTextContent()).toContain('terminal.invalidConnectionLink'));
                    expect(reopened.findByTestId('terminal-connect-approve')).toBeNull();
                    expect(statusReads).toBe(1);
                } finally { await reopened.unmount(); }
            } finally { await returned.dispose(); }
        } finally {
            heldStatus.resolve(Response.json({ status: 'pending', supportsV2: true }));
            await other.dispose();
            await screen.unmount();
        }
    });

    it('resumes a captured web question when its Account becomes active on a mounted, empty URL', async () => {
        platform.os = 'web';
        params = {};
        browser.reconfigureUrl('https://ui.example.test/terminal/connect');
        const { setPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
        setPendingTerminalConnect({ ...link, serverUrl: homeUrl, serverIdentityId: homeIdentity, supportsTokenOnly: true });
        let statusReads = 0;
        holdStatus = async () => {
            statusReads += 1;
            return Response.json({ status: 'pending', supportsV2: true });
        };
        const Screen = (await routes['/terminal/connect']!()).default;
        const other = await restoreAtHome('other-link-account');
        try {
            const screen = await renderTerminalRoute(Screen, other.credentials);
            try {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('terminal.invalidConnectionLink'));
                const owner = await restoreAtHome('tapped-link-account', credentials);
                try {
                    await screen.update(<InjectedAuthProvider credentials={owner.credentials}><Screen /></InjectedAuthProvider>);
                    await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
                    expect(screen.getTextContent()).toContain(machineName);
                    expect(statusReads).toBe(1);
                } finally { await owner.dispose(); }
                const successor = await restoreAtHome('other-link-account', other.credentials);
                try {
                    await screen.update(<InjectedAuthProvider credentials={successor.credentials}><Screen /></InjectedAuthProvider>);
                    await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')).toBeNull());
                    expect(screen.getTextContent()).not.toContain(machineName);
                } finally { await successor.dispose(); }
            } finally { await screen.unmount(); }
        } finally {
            await other.dispose();
            platform.os = 'ios';
        }
    });

    it('asks again for the next link opened on the same page after a refusal', async () => {
        const screen = await openTappedLink(buildTerminalConnectDeepLink(link));
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-reject')).not.toBeNull());
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('terminal-connect-reject');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('terminal.connectDeclined'));

        const next = { ...link, publicKeyB64Url: Buffer.from(tweetnacl.box.keyPair().publicKey).toString('base64url'), machineName: 'second laptop' };
        const href = new URL(redirectSystemPath({ path: buildTerminalConnectDeepLink(next), initial: false }) ?? '', 'https://native.invalid');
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
