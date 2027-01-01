import { describe, expect, it, vi } from "vitest";
import { base64url, decodeProtectedHeader } from 'jose';
import {
    createPersistentToken,
    createReleasedPersistentTokenVerifier,
    resolveLegacyBunStandardBase64PersistentTokenPublicKey,
    resolveReleasedPersistentTokenPublicKey,
} from "./persistent";
import { createReleasedTokenGenerator } from './releasedToken.testkit';

describe('Persistent token', () => {
    it('labels and expires a signed token while allowing verified renewal of that expired token', async () => {
        const now = new Date('2026-01-01T00:00:00.000Z');
        vi.useFakeTimers();
        try {
            vi.setSystemTime(now);
            const tokens = await createPersistentToken({ service: 'test', seed: 'signing-key', keyId: 'active' });
            const token = await tokens.new({ user: 'account-1', expiresInSeconds: 30 });
            expect(decodeProtectedHeader(token)).toEqual({ alg: 'HS256', kid: 'active' });
            expect((await tokens.verify(token))?.expiresAt).toBe(Math.floor(now.getTime() / 1000) + 30);

            vi.setSystemTime(new Date(now.getTime() + 31_000));
            await expect(tokens.verify(token)).resolves.toBeNull();
            await expect(tokens.verify(token, { allowExpired: true })).resolves.toMatchObject({
                user: 'account-1', keyId: 'active', expiresAt: Math.floor(now.getTime() / 1000) + 30,
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('returns the user and the extras of its own token', async () => {
        const tokens = await createPersistentToken({ service: 'test', seed: 'test' });
        const extras = { role: 'admin', permissions: ['read', 'write'] };
        await expect(tokens.verify(await tokens.new({ user: 'some-user-id', extras }))).resolves.toMatchObject({
            user: 'some-user-id', uuid: expect.any(String), extras,
        });
        await expect(tokens.verify(await tokens.new({ extras: { sessionId: 'abc123' } }))).resolves.toMatchObject({
            user: null, extras: { sessionId: 'abc123' },
        });
    });

    it('refuses another service, another seed and text that is no token', async () => {
        const tokens = await createPersistentToken({ service: 'test', seed: 'test' });
        for (const other of [{ service: 'test2', seed: 'test' }, { service: 'test', seed: 'another-seed' }]) {
            await expect(tokens.verify(await (await createPersistentToken(other)).new({ user: 'user' }))).resolves.toBeNull();
        }
        await expect(tokens.verify('invalid-token-string')).resolves.toBeNull();
        await expect(tokens.verify('invalid-token-string', { allowExpired: true })).resolves.toBeNull();
    });

    it('checks each token form with its own algorithm only', async () => {
        const signer = { service: 'handy', seed: 'one-seed' };
        const tokens = await createPersistentToken(signer);
        const releasedTokens = await createReleasedTokenGenerator(signer);
        const released = await createReleasedPersistentTokenVerifier({
            service: signer.service, publicKey: await resolveReleasedPersistentTokenPublicKey(signer),
        });
        const token = await tokens.new({ user: 'user' });
        const releasedToken = await releasedTokens.new({ user: 'user' });

        await expect(tokens.verify(token)).resolves.toMatchObject({ user: 'user' });
        await expect(released.verify(releasedToken)).resolves.toMatchObject({ user: 'user' });
        await expect(tokens.verify(releasedToken)).resolves.toBeNull();
        await expect(released.verify(token)).resolves.toBeNull();

        const [, claims, signature] = token.split('.');
        const relabelled = base64url.encode(JSON.stringify({ alg: 'HS512' }));
        await expect(tokens.verify(`${relabelled}.${claims}.${signature}`)).resolves.toBeNull();
    });

    it('resolves the first public key accepted by the legacy Bun standard-Base64 private JWK import', async () => {
        const incompatibleSeed = 'legacy-rule-Persistent-0';
        const compatibleSeed = 'legacy-rule-Persistent-21';

        const resolved = await resolveLegacyBunStandardBase64PersistentTokenPublicKey({
            service: 'handy',
            seedCandidates: [incompatibleSeed, compatibleSeed],
        });

        expect(resolved?.candidateIndex).toBe(1);
        expect(resolved?.publicKey).toEqual(await resolveReleasedPersistentTokenPublicKey({ service: 'handy', seed: compatibleSeed }));
    });

    it('returns null when no seed matches the legacy Bun standard-Base64 private JWK import', async () => {
        const resolved = await resolveLegacyBunStandardBase64PersistentTokenPublicKey({
            service: 'handy',
            seedCandidates: ['legacy-rule-Persistent-0'],
        });

        expect(resolved).toBeNull();
    });
});
