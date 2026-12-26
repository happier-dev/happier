import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { verifyRemoteAssistantConsentProofV2 } from '@happier-dev/protocol/crypto/remoteAssistantConsentProof';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { act, renderHook } from '@/dev/testkit';
import {
    createAccountTokenForTests,
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveWebServerEntrySignInRoute } from '@/sync/domains/server/url/bootstrapActiveServerFromWebLocation';

import { MCP_OAUTH_AUTHORIZE_PATH } from '@happier-dev/protocol/mcp/mcpOAuthWebConsentV1';
import { useMcpOAuthConsent } from './useMcpOAuthConsent';

installTokenStorageWebPlatformMocks();
await initializeRealAppRuntimeForTests();

const homeUrl = 'https://consent-home.example.test';
const otherHomeUrl = 'https://other-home.example.test';
const accountId = 'consent-account';
const proofSecret = new Uint8Array(32).fill(61);
const serverIdentityId = 'srv_consent_proof_fixture';
const credentials = { token: createAccountTokenForTests(accountId) };
const loopback = 'http://127.0.0.1:48231/mcp/callback';
const appUrl = 'https://app.example.test';

function entry(home = homeUrl, pathname = '/', redirectUri = loopback): string {
    const authorize = new URL(MCP_OAUTH_AUTHORIZE_PATH, home);
    authorize.searchParams.set('redirect_uri', redirectUri);
    return `${appUrl}${pathname}?${new URLSearchParams({ server: home, returnTo: authorize.href })}`;
}

function installBrowser(url: string, framed = false) {
    stubBrowserEventWindowForTests(url);
    vi.stubGlobal('document', {});
    const replace = vi.fn<(target: string) => void>();
    Object.assign(window.location, { replace });
    Object.defineProperties(window, {
        self: { value: window },
        top: { value: framed ? {} : window },
    });
    return replace;
}

const response = {
    consentToken: 'issued-by-home',
    clientName: 'Test assistant',
    nameOrigin: 'app',
    returnsTo: { host: '127.0.0.1:48231', loopback: true },
    resource: `${homeUrl}/mcp`,
    scope: 'mcp:tools',
    expiresAt: '2035-02-01T10:00:00.000Z',
    tokenLifetimeDays: 30,
};

const homes = createHomeGovernanceHarness();
let localStorage: ReturnType<typeof installLocalStorageMock>;
let serverId: string;

beforeEach(() => {
    localStorage = installLocalStorageMock();
    installHomeGovernanceBoundaries(homes);
});

async function setupHome(mode: 'plain' | 'e2ee' = 'plain') {
    const accountCredentials = mode === 'e2ee'
        ? { ...credentials, secret: encodeBase64(proofSecret, 'base64url') }
        : credentials;
    serverId = await homes.addHome({
        name: 'Consent Home', serverUrl: homeUrl, serverIdentityId, accountId,
        credentials: accountCredentials, accountEncryptionMode: mode, active: false,
    });
    if (mode === 'e2ee') {
        homes.answer(serverId, '/v1/account/encryption/currentness', {
            body: createLegacyAccountEncryptionCurrentnessFixture({ secret: proofSecret }),
        });
    }
    await setActiveServerId(serverId, { scope: 'device' });
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer(accountCredentials);
    homes.answer(serverId, `GET ${MCP_OAUTH_AUTHORIZE_PATH}`, { body: response });
}

afterEach(async () => {
    await homes.reset();
    vi.unstubAllGlobals();
    localStorage.restore();
});

async function ready() {
    const hook = await renderHook(() => useMcpOAuthConsent({ enabled: true, accountId, home: getActiveServerSnapshot() }));
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent().kind).toBe('review'));
    } catch (error) {
        await hook.unmount();
        throw error;
    }
    return hook;
}

describe('writing encrypted-content consent', () => {
    it('asks the person to try again when a named approval profile cannot be opened here', async () => {
        await setupHome('e2ee');
        installBrowser(entry());
        homes.answer(serverId, `POST ${MCP_OAUTH_AUTHORIZE_PATH}`, { body: { redirectUrl: `${loopback}?code=accepted` } });
        const hook = await ready();
        try {
            const review = hook.getCurrent();
            if (review.kind !== 'review') throw new Error('Consent did not open');
            await act(() => review.submit({ decision: 'approve', grant: {
                v: 1, actions: { families: [], ids: ['session.message.send'] },
                targets: null, models: null, permissionModes: null, origins: [], approve: false, create: null,
                approvalProfile: { profileId: 'missing-profile', profileRevision: { headerVersion: 1, bodyVersion: 1 } },
            } }));
            expect(homes.requestsFor(MCP_OAUTH_AUTHORIZE_PATH).filter(request => request.method === 'POST')).toEqual([]);
            expect(hook.getCurrent()).toMatchObject({ kind: 'review', submitting: false, refusal: { reason: 'encrypted_content_unavailable' } });
        } finally {
            await hook.unmount();
        }
    });

    it.each([['e2ee', true], ['e2ee', false], ['plain', false]] as const)(
        'proves the connection for %s mode with encrypted content %s', async (mode, content) => {
        const encrypted = mode === 'e2ee';
        await setupHome(mode);
        const replace = installBrowser(entry());
        homes.answer(serverId, `POST ${MCP_OAUTH_AUTHORIZE_PATH}`, { body: { redirectUrl: `${loopback}?code=accepted` } });
        const hook = await ready();
        try {
            const review = hook.getCurrent();
            if (review.kind !== 'review') throw new Error('Consent did not open');
            const chosen = { v: 1, actions: null, targets: null, models: null, permissionModes: null, origins: [], approve: false, create: null } as const;
            await act(() => review.submit({
                decision: 'approve',
                grant: { ...chosen, origins: [] },
                ...(content ? { encryptedContent: true as const } : {}),
            }));
            expect(replace).toHaveBeenCalledWith(`${loopback}?code=accepted`);
            const posts = homes.requestsFor(MCP_OAUTH_AUTHORIZE_PATH).filter(request => request.method === 'POST');
            expect(posts).toHaveLength(1);
            const body = posts[0]?.input as { encrypted_content?: string; encrypted_content_proof?: string; token_id?: string };
            if (encrypted) {
                expect(body.encrypted_content).toBe(content ? 'via_home' : undefined);
                expect(typeof body.token_id).toBe('string');
                const accountContentRoot = deriveAccountContentRootV2(proofSecret);
                const grant = { ...chosen, origins: [], oauth: { resource: response.resource, scope: response.scope,
                    ...(content ? { encryptedContent: 'via_home' as const } : {}) } };
                expect(verifyRemoteAssistantConsentProofV2({
                    accountContentRoot, serverIdentityId, grant, accountId, tokenId: body.token_id!, proof: body.encrypted_content_proof,
                })).toBe(true);
                expect(verifyRemoteAssistantConsentProofV2({
                    accountContentRoot, serverIdentityId, grant, accountId: 'other-account', tokenId: body.token_id!, proof: body.encrypted_content_proof,
                })).toBe(false);
            } else {
                expect(body).not.toHaveProperty('encrypted_content');
                expect(body).not.toHaveProperty('encrypted_content_proof');
                expect(body).not.toHaveProperty('token_id');
            }
        } finally {
            await hook.unmount();
        }
    });

});

describe('web MCP consent', () => {
    beforeEach(() => setupHome());

    it.each([
        'javascript:void(0)',
        'https://different.example.test/mcp/callback',
        'http://127.0.0.1:48231/other-path',
    ])('refuses an unsafe or different callback URL returned by the Home', async (redirectUrl) => {
        const replace = installBrowser(entry());
        homes.answer(serverId, `POST ${MCP_OAUTH_AUTHORIZE_PATH}`, { body: { redirectUrl } });
        const hook = await ready();
        try {
            const review = hook.getCurrent();
            if (review.kind !== 'review') throw new Error('Consent did not open');
            await act(() => review.submit({ decision: 'deny' }));
            expect(hook.getCurrent()).toMatchObject({ kind: 'problem', cause: { kind: 'invalid_redirect' } });
            expect(replace).not.toHaveBeenCalled();
        } finally {
            await hook.unmount();
        }
    });

    it.each([loopback, 'https://assistant.example.test/mcp/callback'])('replaces browser history only for the callback bound to the request', async (uri) => {
        const replace = installBrowser(entry(homeUrl, '/', uri));
        const redirectUrl = `${uri}?error=access_denied`;
        homes.answer(serverId, `POST ${MCP_OAUTH_AUTHORIZE_PATH}`, { body: { redirectUrl } });
        const hook = await ready();
        try {
            const review = hook.getCurrent();
            if (review.kind !== 'review') throw new Error('Consent did not open');
            await act(() => review.submit({ decision: 'deny' }));
            expect(replace).toHaveBeenCalledWith(redirectUrl);
        } finally {
            await hook.unmount();
        }
    });

    it('keeps the signed-in Account on an expired decision and resumes from the original request', async () => {
        installBrowser(entry());
        homes.answer(serverId, `POST ${MCP_OAUTH_AUTHORIZE_PATH}`, {
            status: 400, body: { error: 'invalid_request', reason: 'consent_expired' },
        });
        const hook = await ready();
        try {
            const review = hook.getCurrent();
            if (review.kind !== 'review') throw new Error('Consent did not open');
            await act(() => review.submit({ decision: 'deny' }));
            const problem = hook.getCurrent();
            expect(problem).toMatchObject({ kind: 'problem', cause: { kind: 'oauth', reason: 'consent_expired' } });
            expect(await TokenStorage.getCredentialsForServerUrl(homeUrl, { serverId })).toEqual(credentials);
            expect(homes.requestsFor('/v1/auth/refresh-credential')).toEqual([]);

            homes.answer(serverId, `GET ${MCP_OAUTH_AUTHORIZE_PATH}`, { body: { ...response, clientName: 'Resumed assistant', consentToken: 'fresh-token' } });
            if (problem.kind !== 'problem') throw new Error('Consent did not report expiry');
            await act(() => problem.retry());
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent()).toMatchObject({ kind: 'review', info: { clientName: 'Resumed assistant' } });
            });
        } finally {
            await hook.unmount();
        }
    });

    it.each([
        { url: entry(otherHomeUrl), framed: false, signedIn: true, kind: 'other_home' },
        { url: entry(otherHomeUrl), framed: false, signedIn: false, kind: 'other_home' },
        { url: entry(), framed: true, signedIn: true, kind: 'framed' },
    ])('reports $kind without sending a Home request when signedIn=$signedIn', async ({ url, framed, signedIn, kind }) => {
        installBrowser(url, framed);
        const hook = await renderHook(() => useMcpOAuthConsent({
            enabled: true, accountId: signedIn ? accountId : null, home: getActiveServerSnapshot(),
        }));
        try {
            expect(hook.getCurrent()).toMatchObject({ kind: 'problem', cause: { kind } });
            expect(homes.requestsFor(MCP_OAUTH_AUTHORIZE_PATH)).toEqual([]);
        } finally {
            await hook.unmount();
        }
    });

    it('reports an active Home that this browser cannot reach', async () => {
        installBrowser(entry());
        homes.answer(serverId, `GET ${MCP_OAUTH_AUTHORIZE_PATH}`, { dispatchThenFail: true });
        const hook = await renderHook(() => useMcpOAuthConsent({ enabled: true, accountId, home: getActiveServerSnapshot() }));
        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent()).toMatchObject({ kind: 'problem', cause: { kind: 'home_unreachable' } });
            });
        } finally {
            await hook.unmount();
        }
    });

    it('preserves the original request across sign-in at a bundled web entry', () => {
        const original = new URL(entry(homeUrl, '/ui/'));
        installBrowser(original.href);
        const internalRoute = new URL(resolveWebServerEntrySignInRoute(), appUrl);
        expect(internalRoute.searchParams.get('server')).toBe(homeUrl);
        expect(internalRoute.searchParams.get('returnTo')).toBe(original.searchParams.get('returnTo'));
    });
});
