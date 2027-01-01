import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { PENDING_ACCOUNT_DIRECTORY_AUTH_STORAGE_KEY, TokenStorage } from '@/auth/storage/tokenStorage';
import * as deviceStorage from '@/auth/storage/deviceLocalStorage';
import { setAccountServiceEndpoint } from '@/sync/domains/server/serverProfiles';
import { AccountDirectorySession } from '@/sync/domains/accountDirectory/accountDirectorySession';
import { completeAccountServicePostAuth, type AccountPostAuthResult } from '@/sync/ops/accountDirectory/completeAccountServicePostAuth';
import { cancelPendingDirectoryHomeEnrollment, getPendingDirectoryHomeEnrollment } from '@/sync/ops/accountDirectory/enrollDirectoryHome';
import { ENROLLMENT_POLL_IDLE_DELAY_MS } from '@/auth/enrollment/enrollmentPollingBackoff';
import { StepMark } from '@/components/onboarding/unauthShell/StepMark';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { t } from '@/text';

installTokenStorageWebPlatformMocks();
const boundary = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/sync/http/client', () => ({
    createServerFetchAtEndpoint: (options: { endpointUrl: string }) => (path: string, init?: RequestInit) => boundary.request(options.endpointUrl, path, init),
    serverFetch: (path: string, init?: RequestInit) => boundary.request('ambient', path, init),
}));
const navigation = vi.hoisted(() => ({ params: {} as Record<string, string>, replace: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ params: () => navigation.params, router: { replace: navigation.replace } }).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

import { AuthProvider } from '@/auth/context/AuthContext';
import OAuthReturn from '@/app/(app)/oauth/[provider]';

describe('Account Directory callback route contraction', () => {
    let fixture: ReturnType<typeof createDirectoryHttpFixture>;
    let restore: () => void;
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    beforeEach(async () => {
        restore = (await installBrowserRuntimeForTests({ url: 'https://app.example.test/oauth/github' })).restore;
        fixture = createDirectoryHttpFixture();
        boundary.request.mockImplementation(fixture.request);
        navigation.replace.mockClear();
        navigation.params = { provider: 'github', flow: 'auth', purpose: 'account_directory', credentialTarget: 'account_directory',
            endpointUrl: fixture.service.endpointUrl, endpointServerIdentityId: fixture.service.serverIdentityId,
            canonicalServerUrl: fixture.service.canonicalServerUrl, pending: 'server-pending', mode: 'keyless' };
        await TokenStorage.setPendingAccountDirectoryAuth({
            endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId,
            canonicalServerUrl: fixture.service.canonicalServerUrl, purpose: 'account_directory', credentialTarget: 'account_directory',
            provider: 'github', mode: 'keyless', proof: 'bound-proof', createdAt: Date.now(), expiresAt: Date.now() + 60_000,
            entryIntent: { kind: 'enter', target: { kind: 'automatic' } }, returnTo: '/setup/wizard',
        });
    });
    afterEach(async () => { await screen?.unmount(); screen = undefined; retirePresentationNotice(); restore(); });

    it('returns to recorded invocation after restricted commit without running Home continuation', async () => {
        screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthReturn /></AuthProvider>);
        await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(expect.objectContaining({
            pathname: '/setup/wizard', params: expect.objectContaining({ accountServiceReturn: '1' }),
        })));
        expect(fixture.state.calls.map(({ path }) => path)).toEqual(['/v1/features', '/v1/auth/external/github/finalize-keyless']);
        expect(await TokenStorage.accountDirectoryAuthCredentials.get({ endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId })).toEqual({ token: fixture.directoryToken });
        expect(getPendingDirectoryHomeEnrollment()).toBeNull();
    });

    it.each(['finish', 'cancel'] as const)('can %s keyed signup after a username conflict', async (action) => {
        const { endpointUrl, serverIdentityId, canonicalServerUrl } = fixture.service;
        const target = { endpoint: endpointUrl, serverIdentityId };
        const attempt = (await TokenStorage.getPendingAccountDirectoryAuth(target))!;
        expect(await TokenStorage.setPendingAccountDirectoryAuth({
            ...attempt, proof: undefined, mode: 'keyed', secret: Buffer.alloc(32, 7).toString('base64url'),
        })).toBe(true);
        navigation.params = { ...navigation.params, status: 'username_required', login: 'taken-name', reason: 'login_taken', mode: 'keyed' };
        const submitted: Array<{ pending: string; username?: string }> = [];
        boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
            if (path === '/v1/auth/challenge') {
                return Response.json({
                    challengeId: `challenge-${submitted.length}`, nonce: 'nonce',
                    audience: { origin: canonicalServerUrl, serverIdentityId },
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                });
            }
            if (path.endsWith('/github/finalize')) {
                const body = JSON.parse(String(init?.body));
                submitted.push(body);
                if (!body.username) return Response.json({ error: 'username-required' }, { status: 400 });
                if (body.username === 'also-taken') return Response.json({ error: 'username-taken' }, { status: 409 });
                return Response.json({ token: fixture.directoryToken });
            }
            return fixture.request(endpoint, path, init);
        });
        screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthReturn /></AuthProvider>);
        await vi.waitFor(() => expect(screen!.findByTestId('oauth-username-input')?.props.value).toBe('taken-name'));
        await act(async () => screen!.findByTestId('oauth-username-input')!.props.onChangeText('also-taken'));
        await screen.pressByTestIdAsync('oauth-username-save');
        await vi.waitFor(() => expect(submitted).toMatchObject([{ pending: 'server-pending', username: 'also-taken' }]));
        await vi.waitFor(() => expect(screen!.getTextContent()).toContain(t('friends.username.taken')));
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toMatchObject({ createdAt: attempt.createdAt, mode: 'keyed' });
        if (action === 'cancel') {
            await screen.pressByTestIdAsync('oauth-username-cancel');
            await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/setup/wizard'));
            expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
            expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).toBeNull();
            return;
        }
        await act(async () => screen!.findByTestId('oauth-username-input')!.props.onChangeText('available-name'));
        await screen.pressByTestIdAsync('oauth-username-save');
        await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/setup/wizard' })));
        expect(submitted).toMatchObject([
            { pending: 'server-pending', username: 'also-taken' },
            { pending: 'server-pending', username: 'available-name' },
        ]);
        expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).toEqual({ token: fixture.directoryToken });
    });

    it('selects exact callback custody when the same provider has another pending service journey', async () => {
        await TokenStorage.setPendingAccountDirectoryAuth({
            endpoint: 'https://accounts-other.example.test', serverIdentityId: 'srv_accounts_other',
            canonicalServerUrl: 'https://accounts-other.example.test', purpose: 'account_directory', credentialTarget: 'account_directory',
            provider: 'github', mode: 'keyless', proof: 'other-proof', createdAt: Date.now(), expiresAt: Date.now() + 60_000,
            entryIntent: { kind: 'refresh' }, returnTo: '/settings/account',
        });

        screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthReturn /></AuthProvider>);

        await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(expect.objectContaining({
            pathname: '/setup/wizard', params: expect.objectContaining({ accountServiceReturn: '1' }),
        })));
        expect(fixture.state.calls.map(({ path }) => path)).toEqual(['/v1/features', '/v1/auth/external/github/finalize-keyless']);
    });

    it('keeps the advertised SSO mark on an Account Service failure after a cold return', async () => {
        const target = { endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId };
        await TokenStorage.clearPendingAccountDirectoryAuth(target);
        navigation.params = { ...navigation.params, provider: 'acme-sso', error: 'service-unavailable' };
        expect(await TokenStorage.setPendingAccountDirectoryAuth({
            ...target, canonicalServerUrl: fixture.service.canonicalServerUrl,
            purpose: 'account_directory', credentialTarget: 'account_directory',
            provider: 'acme-sso', mode: 'keyless', proof: 'bound-proof', createdAt: Date.now(), expiresAt: Date.now() + 60_000,
            entryIntent: { kind: 'enter', target: { kind: 'automatic' } }, returnTo: '/setup/wizard',
            presentation: { displayName: 'Acme SSO', iconHint: 'shield-check', providerKind: 'oidc' },
        })).toBe(true);

        screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthReturn /></AuthProvider>);

        await vi.waitFor(() => expect(screen!.findByTestId('oauth-account-directory-failure')).toBeTruthy());
        expect(screen.findByTestId('oauth-account-directory-failure')?.findAllByType(StepMark)
            .map((mark) => mark.props.iconName)).toContain('shield-check');
        await screen.pressByTestIdAsync('unauth-shell-back-chevron');
        expect(navigation.replace).toHaveBeenCalledWith('/setup/wizard');
    });

    it.each([
        { status: 403, code: 'account-disabled', copy: 'accountDisabled', action: 'common.done' },
        { status: 410, code: 'request-expired', copy: 'expired', action: 'settingsAccount.accountServiceOAuth.actions.startAgain' },
        { status: 503, code: 'service-unavailable', copy: 'unavailable', action: 'common.retry' },
    ] as const)('renders $code with its own recovery and Back', async ({ status, code, copy, action }) => {
        fixture.state.exchangeStatus = status;
        fixture.state.exchangeError = code;

        screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthReturn /></AuthProvider>);

        await vi.waitFor(() => expect(screen!.findByTestId('oauth-account-directory-failure')).toBeTruthy());
        expect(screen.getTextContent()).toContain(t(`settingsAccount.accountServiceOAuth.errors.${copy}.title`));
        expect(screen.getTextContent()).toContain(t(`settingsAccount.accountServiceOAuth.errors.${copy}.body`));
        expect(screen.getTextContent()).toContain(t(action));
        expect(screen.getTextContent()).not.toContain('Operation failed');
        expect(screen.findByTestId('oauth-account-directory-failure')?.findAllByType(StepMark)
            .some((mark) => mark.props.iconName === 'github-logo')).toBe(true);
        expect(navigation.replace).not.toHaveBeenCalled();
        expect(screen.findByTestId('unauth-shell-back-chevron')).toBeTruthy();
        await screen.pressByTestIdAsync(code === 'account-disabled' ? 'oauth-account-directory-recover' : 'unauth-shell-back-chevron');
        expect(navigation.replace).toHaveBeenCalledWith('/setup/wizard');
        expect(fixture.state.calls.filter(({ path }) => path.includes('/finalize-keyless'))).toHaveLength(1);
    });

    it('returns from a provider that cancelled or refused with a quiet notice true for both and its mark', async () => {
        navigation.params.error = 'access_denied';
        screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthReturn /></AuthProvider>);

        await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/setup/wizard'));
        expect(screen.findByTestId('oauth-account-directory-failure')).toBeNull();
        expect(readPresentationNotice()).toMatchObject({
            severity: 'info',
            message: t('settingsAccount.accountServiceOAuth.cancelledOrRefused'),
            leading: expect.objectContaining({ props: expect.objectContaining({ name: 'github-logo' }) }),
        });
        expect(fixture.state.calls).toEqual([]);
    });

    it.each(['exact', 'provider'] as const)('shows the storage error when the pending record of the %s return cannot be read', async (address) => {
        if (address === 'provider') {
            delete navigation.params.endpointUrl;
            delete navigation.params.endpointServerIdentityId;
        }
        const read = deviceStorage.readDeviceLocalStorageString;
        const refused = vi.spyOn(deviceStorage, 'readDeviceLocalStorageString').mockImplementation(async (key) => {
            if (key.includes(PENDING_ACCOUNT_DIRECTORY_AUTH_STORAGE_KEY)) throw new Error('device storage refused');
            return await read(key);
        });
        try {
            screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthReturn /></AuthProvider>);

            await vi.waitFor(() => expect(screen!.findByTestId('oauth-account-directory-failure')).toBeTruthy());
            expect(screen.getTextContent()).toContain(t('settingsAccount.accountServiceOAuth.errors.storage.title'));
            expect(fixture.state.calls).toEqual([]);
        } finally { refused.mockRestore(); }
    });

    it('rejects callback identity tampering without issuing a restricted credential', async () => {
        navigation.params.endpointServerIdentityId = 'srv_attacker';
        screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthReturn /></AuthProvider>);
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
        expect(fixture.state.calls).toEqual([]);
        expect(await TokenStorage.accountDirectoryAuthCredentials.get({ endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId })).toBeNull();
        expect(navigation.replace).not.toHaveBeenCalled();
    });
});
