import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { Dimensions } from 'react-native';
import { MMKV } from 'react-native-mmkv';
import tweetnacl from 'tweetnacl';
import { encodeTerminalConnectLinkV4Payload } from '@happier-dev/protocol/auth/terminalConnectLinkV4';
import { standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';
import { installTerminalRouteCommonModuleMocks, initializeTerminalRouteRuntimeForTests, renderTerminalRoute } from './terminalRouteTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const backMock = vi.fn();
const replaceMock = vi.fn();
const canGoBackMock = vi.fn(() => false);
const homeUrl = 'https://navigation-home.example.test';
const homeIdentity = 'srv_navigation_home';
const approvals: unknown[] = [];
let platform: 'web' | 'ios' = 'web';

installTerminalRouteCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({ Platform: { get OS() { return platform; } } });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { back: backMock, replace: replaceMock, canGoBack: canGoBackMock }, pathname: '/terminal/connect' }).module;
    },
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});
const browser = await installBrowserRuntimeForTests({ url: 'https://ui.example.test/terminal/connect' });
const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const credentials = { token: createAccountTokenForTests('terminal-navigation-account', { currentAccount: true }) };
await initializeTerminalRouteRuntimeForTests();
afterAll(() => browser.restore());

describe('TerminalConnectScreen safe navigation', () => {
    let approvalReceipt: { success: true; unattendedTeamAccess?: string };
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    let statusReads: number;
    let carrierUnavailable: boolean;
    beforeEach(async () => {
        browser.activate();
        browser.window.sessionStorage.clear();
        backMock.mockClear();
        replaceMock.mockClear();
        canGoBackMock.mockClear();
        approvals.length = 0;
        statusReads = 0;
        carrierUnavailable = false;
        approvalReceipt = { success: true };
        const descriptor = { v: 1 as const, homeServerIdentityId: homeIdentity, canonicalServerUrl: homeUrl, revision: 1, endpoints: [{ kind: 'https' as const, url: homeUrl }] };
        const { adoptHomeProfile, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        const home = await adoptHomeProfile({ descriptor, source: 'manual', descriptorAuthority: 'current_connection_observation' });
        await setActiveServerId(home.id, { scope: 'device' });
        connection = await restoreServerAccountForTest({ serverUrl: homeUrl, serverIdentityId: homeIdentity,
            accountId: 'terminal-navigation-account', credentials, request: async (input, init) => {
            const url = new URL(String(input));
            expect(url.origin).toBe(homeUrl);
            const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
            if (url.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 1 });
            if (url.pathname === '/v1/account/encryption/currentness') return json(createPlainAccountEncryptionCurrentnessFixture());
            if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') return json(createRootLayoutFeaturesResponse({ features: { encryption: { plaintextStorage: { enabled: true } }, e2ee: { keylessAccounts: { enabled: true } } } }));
            if (url.pathname === '/v1/auth/request/status') {
                statusReads++;
                return json({ status: 'pending', supportsV2: true });
            }
            if (url.pathname === '/v1/auth/response') {
                if (carrierUnavailable) throw new ServerScopedTransportUnavailableError();
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + credentials.token);
                approvals.push(JSON.parse(String(init?.body)));
                return json(approvalReceipt);
            }
            if (url.pathname === '/v1/auth/ping') return json({});
            return null;
        } });
        const createdAtMs = Date.now();
        const payload = encodeTerminalConnectLinkV4Payload({
            v: 4,
            publicKeyB64Url: Buffer.from(tweetnacl.box.keyPair().publicKey).toString('base64url'),
            pairing: { v: 3, secretB64Url: Buffer.from(new Uint8Array(32).fill(1)).toString('base64url'), createdAtMs, expiresAtMs: createdAtMs + 60_000, homeServerIdentityId: homeIdentity, supportsTokenOnly: true },
            homeConnectionDescriptor: descriptor,
        });
        const href = 'https://ui.example.test/terminal/connect#v4=' + encodeURIComponent(payload);
        browser.reconfigureUrl(href);
        const { clearPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
        clearPendingTerminalConnect();
    });
    afterEach(async () => {
        standardCleanup();
        await connection?.dispose();
        connection = undefined;
    });

    it.each([undefined, 'authentication_evidence_unavailable'])(
        'lands directly on Home after Accept with Team access outcome %s',
        async (unattendedTeamAccess) => {
            approvalReceipt = { success: true, unattendedTeamAccess };
            const Screen = (await import('@/app/(app)/terminal/connect')).default;
            const screen = await renderTerminalRoute(Screen, credentials);
            await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
            await act(async () => { screen.pressByTestId('terminal-connect-approve'); });
            await vi.waitFor(() => expect(replaceMock).toHaveBeenCalledWith('/'));
            expect(screen.findByTestId('terminal-connect-continue')).toBeNull();
            expect(approvals).toEqual([expect.objectContaining({ responseKind: 'tokenOnly', authorizeUnattendedTeamAccess: true })]);
            expect(backMock).not.toHaveBeenCalled();
        },
    );

    it('opens the phone Home composer when terminal approval succeeds on a narrow screen', async () => {
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        try {
            const Screen = (await import('@/app/(app)/terminal/connect')).default;
            const screen = await renderTerminalRoute(Screen, credentials);
            await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
            await act(async () => { screen.pressByTestId('terminal-connect-approve'); });
            await vi.waitFor(() => expect(replaceMock).toHaveBeenCalledWith('/home'));
            expect(approvals).toHaveLength(1);
        } finally {
            dimensions.mockRestore();
        }
    });

    it('writes one scoped custody record before offering same-Home consent', async () => {
        const write = vi.spyOn(MMKV.prototype, 'set');
        try {
            const Screen = (await import('@/app/(app)/terminal/connect')).default;
            const screen = await renderTerminalRoute(Screen, credentials);
            await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
            const keys = write.mock.calls.map(([key]) => key).filter(key => key.startsWith('record:v2:'));
            expect(keys).toHaveLength(1);
            const { getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
            expect(getPendingTerminalConnect()).toMatchObject({ serverUrl: homeUrl, serverIdentityId: homeIdentity });
            expect(statusReads).toBe(1);
            expect(approvals).toHaveLength(0);
        } finally {
            write.mockRestore();
        }
    });

    it('retries the admitted request after losing its carrier during approval', async () => {
        const Screen = (await import('@/app/(app)/terminal/connect')).default;
        const screen = await renderTerminalRoute(Screen, credentials);
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
        expect(statusReads).toBe(1);
        carrierUnavailable = true;
        await screen.pressByTestIdAsync('terminal-connect-approve');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('common.retry'));
        expect(replaceMock).not.toHaveBeenCalled();
        carrierUnavailable = false;
        await screen.pressByTestIdAsync('terminal-connect-next');
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync('terminal-connect-approve');
        await vi.waitFor(() => expect(replaceMock).toHaveBeenCalledWith('/'));
        expect(statusReads).toBe(1);
        expect(approvals).toHaveLength(1);
    });

    it.each([
        ['terminal/connect', () => import('@/app/(app)/terminal/connect')],
        ['terminal', () => import('@/app/(app)/terminal/index')],
    ] as const)('opens phone Home from native %s recovery without admitting a link', async (_route, loadScreen) => {
        const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        platform = 'ios';
        try {
            const { default: Screen } = await loadScreen();
            const screen = await renderTerminalRoute(Screen, credentials);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('terminal.nativeDirectTitle'));
            await screen.pressByTestIdAsync('terminal-connect-go-home');
            expect(replaceMock).toHaveBeenCalledExactlyOnceWith('/home');
            expect(statusReads).toBe(0);
            expect(approvals).toHaveLength(0);
            await screen.unmount();
        } finally {
            platform = 'web';
            dimensions.mockRestore();
        }
    });

    it('shows the shared decline outcome and goes to Home only when asked', async () => {
        const Screen = (await import('@/app/(app)/terminal/connect')).default;
        const screen = await renderTerminalRoute(Screen, credentials);
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-reject')).not.toBeNull());
        await act(async () => { screen.pressByTestId('terminal-connect-reject'); });
        expect(screen.getTextContent()).toContain('terminal.connectDeclined');
        expect(replaceMock).not.toHaveBeenCalled();
        await act(async () => { screen.pressByTestId('terminal-connect-go-home'); });
        expect(backMock).not.toHaveBeenCalled();
        expect(replaceMock).toHaveBeenCalledWith('/');
        expect(approvals).toHaveLength(0);
    });
});
