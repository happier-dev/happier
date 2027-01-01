import { afterEach, describe, expect, it, vi } from 'vitest';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
import { upsertServerProfileOnly } from '@/sync/domains/server/serverRuntime';
import { captureLazyActionAccountContext } from './actionAccountContext';

// Credential storage, HTTP and native styling are the substituted system boundaries.
const runtimeFetch = vi.hoisted(() => vi.fn());
vi.mock('@/utils/system/runtimeFetch', () => ({
    runtimeFetch: (...args: unknown[]) => runtimeFetch(...args),
    runtimeFetchManualResponse: (...args: unknown[]) => runtimeFetch(...args),
}));
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
const json = (value: unknown) => new Response(JSON.stringify(value), {
    headers: { 'Content-Type': 'application/json' },
});
afterEach(() => { runtimeFetch.mockReset(); vi.restoreAllMocks(); });

describe('captured Account admission', () => {
    it('refuses capture for a different expected Account instead of acquiring the later Account', async () => {
        const home = await upsertServerProfileOnly({ serverUrl: 'https://expected-account-capture.test' });
        const token = (accountId: string) => `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: accountId })), 'base64url')}.signature`;
        const credentials = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token: token('account-a') });
        runtimeFetch.mockImplementation(async () => json({ features: {}, capabilities: {} }));
        const first = await captureLazyActionAccountContext(home.id);
        const expectedScope = first.accountLifetime.scope;
        first.dispose();
        credentials.mockResolvedValue({ token: token('account-b') });

        await expect(captureLazyActionAccountContext(home.id, undefined, undefined, expectedScope))
            .rejects.toMatchObject({ code: 'action_account_scope_changed' });
        await expect(captureLazyActionAccountContext(home.id, undefined, undefined, null))
            .rejects.toMatchObject({ code: 'action_account_scope_changed' });
        const current = await captureLazyActionAccountContext(home.id);
        try {
            expect(current.accountId).toBe('account-b');
            const matching = await captureLazyActionAccountContext(home.id, undefined, undefined, current.accountLifetime.scope);
            try { expect(matching.accountId).toBe('account-b'); } finally { matching.dispose(); }
        } finally { current.dispose(); }
    });

    it.each([
        { written: 'the same Account renewed', accountId: 'account-a', admitted: true },
        { written: 'another Account', accountId: 'account-b', admitted: false },
    ])('reads the sign-in while $written is written (admitted: $admitted)', async ({ accountId, admitted }) => {
        const serverUrl = `https://renewed-${accountId}.test`;
        const home = await upsertServerProfileOnly({ serverUrl });
        const signIn = (sub: string, jti: string) => ({ secret: 'secret-' + sub,
            token: `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub, sid: 'sign-in-' + sub, jti, tokenEpoch: 0,
                provenance: { v: 1, kind: 'account', authority: 'present_user' } })), 'base64url')}.signature` });
        const before = signIn('account-a', 'first');
        const written = signIn(accountId, 'second');
        runtimeFetch.mockImplementation(async () => json({ features: {}, capabilities: {} }));
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: home.id }, before);
        const read = TokenStorage.getCredentialsForServerUrl.bind(TokenStorage);
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementationOnce(async (...args) => {
            const stored = await read(...args);
            await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: home.id }, written);
            return stored;
        });

        const capture = captureLazyActionAccountContext(home.id);
        if (!admitted) return await expect(capture).rejects.toMatchObject({ code: 'action_account_scope_changed' });
        const context = await capture;
        try {
            expect(context.accountId).toBe('account-a');
            expect(context.credentials.token).toBe(written.token);
        } finally { context.dispose(); }
    });
});
