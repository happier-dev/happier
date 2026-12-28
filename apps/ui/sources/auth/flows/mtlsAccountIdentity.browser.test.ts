import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openAuthSessionAsync } from 'expo-web-browser';

import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { Modal } from '@/modal';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountRequestOptions, ServerAccountResponseRequest } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

import { beginMtlsIdentityConnection } from './mtlsAccountIdentity';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-web-browser', () => ({ openAuthSessionAsync: vi.fn(), dismissAuthSession: vi.fn() }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const app = 'https://app.example.test';
const gateway = 'https://certificate-home.example.test:8443/happier';
const callback = `${app}/mtls?accountIdentity=1`;
const preparedPath = '/v1/auth/mtls/start?handoffReference=syntheticReference';
const browserStart = `${gateway}${preparedPath}`;
const pending = 'pendingBoundBrowserCode';
const verifiedName = 'Home-verified certificate name';
const accountId = 'account-browser-review';

afterEach(() => {
    vi.mocked(openAuthSessionAsync).mockReset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('cross-origin certificate Account review', () => {
    it.each(['connect', 'replace'] as const)('returns the verified %s identity to the originating Account before any claim', async intent => {
        vi.stubGlobal('location', new URL(`${app}/settings/account`));
        const storage = installLocalStorageMock();
        const locks = installWebLockManagerMock();
        try {
            const profile = await adoptHomeProfile({
                descriptor: { serverUrl: gateway, canonicalServerUrl: gateway, homeServerIdentityId: 'srv_browser_review' },
                source: 'url',
                descriptorAuthority: 'current_connection_observation',
            });
            const purpose = `account_identity_${intent}`;
            const calls: string[] = [];
            let proofHash: string | undefined;
            let startUrl = `https://unrelated.example.test:8443/happier${preparedPath}`;
            vi.mocked(openAuthSessionAsync).mockResolvedValueOnce({ type: 'success', url: `${callback}&error=mtls-required` });
            vi.mocked(openAuthSessionAsync).mockResolvedValueOnce({ type: 'dismiss' as never });
            vi.mocked(openAuthSessionAsync).mockResolvedValueOnce({ type: 'success', url: `${callback}&error=invalid-code` });
            vi.mocked(openAuthSessionAsync).mockResolvedValueOnce({ type: 'success', url: `${callback}&error=method-off` });
            vi.mocked(openAuthSessionAsync).mockRejectedValueOnce(Object.assign(new Error('blocked'), { code: 'ERR_WEB_BROWSER_BLOCKED' }));
            vi.mocked(openAuthSessionAsync).mockImplementationOnce(async (url, returnTo) => {
                expect(url).toBe(browserStart);
                expect(returnTo).toBe(callback);
                calls.push('browser return');
                return { type: 'success', url: `${callback}&code=${pending}` };
            });
            const askAgain = vi.spyOn(Modal, 'confirm').mockImplementation(async (_title, _message, options) => {
                await options?.beforeConfirm?.();
                return true;
            });

            function respond(path: string, init?: RequestInit): Response {
                const body = JSON.parse(String(init?.body));
                if (path === '/v1/auth/mtls/start') {
                    expect(body).toEqual({ purpose, proofHash: expect.stringMatching(/^[0-9a-f]{64}$/), returnTo: callback });
                    proofHash = body.proofHash;
                    calls.push('prepare browser');
                    return Response.json({ startUrl });
                }
                expect(body).toEqual({ purpose, code: pending, proof: expect.any(String) });
                expect(createHash('sha256').update(body.proof).digest('hex')).toBe(proofHash);
                if (path === '/v1/auth/mtls') {
                    calls.push('verified preview');
                    return Response.json({ success: true, pending, intent, identity: { displayName: verifiedName } });
                }
                expect(path).toBe('/v1/auth/mtls/claim');
                calls.push('claim');
                return Response.json({ success: true, connected: true });
            }
            function request(path: string, init?: RequestInit, options?: ServerAccountRequestOptions): Promise<Response>;
            function request<T>(path: string, init: RequestInit | undefined, options: ServerAccountRequestOptions | undefined,
                consume: (response: Response) => Promise<T>): Promise<T>;
            async function request<T>(path: string, init?: RequestInit, _options?: ServerAccountRequestOptions,
                consume?: (response: Response) => Promise<T>): Promise<T | Response> {
                const response = respond(path, init);
                return consume ? await consume(response) : response;
            }
            const input = {
                scope: { serverId: profile.id, accountId },
                credentials: { token: createAccountTokenForTests(accountId) },
                request: request satisfies ServerAccountResponseRequest,
                assertCurrent() {},
                intent,
            };
            await expect(beginMtlsIdentityConnection(input)).resolves.toEqual({ kind: 'failed', reason: 'destination_unavailable' });
            expect(openAuthSessionAsync).not.toHaveBeenCalled();
            expect(calls.splice(0)).toEqual(['prepare browser']);
            startUrl = intent === 'connect' ? preparedPath : browserStart;

            // The browser came back without a certificate: the person hears that, and nothing was read or claimed.
            await expect(beginMtlsIdentityConnection(input)).resolves.toEqual({ kind: 'failed', reason: 'certificate_required' });
            expect(calls.splice(0)).toEqual(['prepare browser']);
            // Closing the window, an expired check and certificates turned off are three different answers.
            for (const reason of ['window_closed', 'check_expired', 'destination_unavailable']) {
                await expect(beginMtlsIdentityConnection(input)).resolves.toEqual({ kind: 'failed', reason });
                expect(calls.splice(0)).toEqual(['prepare browser']);
            }

            // The press on Connect opened every window so far. Only a blocked window needs a press of its own.
            expect(askAgain).not.toHaveBeenCalled();

            const outcome = await beginMtlsIdentityConnection(input);
            expect(outcome).toMatchObject({ kind: 'confirm', intent, displayName: verifiedName });
            expect(calls).toEqual(['prepare browser', 'browser return', 'verified preview']);
            expect(askAgain).toHaveBeenCalledOnce();
            if (outcome.kind !== 'confirm') return;

            if (intent === 'replace') {
                outcome.cancel();
                expect(calls).toEqual(['prepare browser', 'browser return', 'verified preview']);
                return;
            }
            await expect(outcome.confirm()).resolves.toEqual({ kind: 'connected' });
            expect(calls).toEqual(['prepare browser', 'browser return', 'verified preview', 'claim']);
        } finally {
            locks.restore();
            storage.restore();
        }
    });
});
