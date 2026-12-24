import { describe, expect, it } from 'vitest';

import sodium from '@/encryption/libsodium.lib';

import {
    authChallengeProofV3,
    deriveAccountSigningPublicKey,
    signAccountPayload,
} from './challenge';
import {
    createKeyChallengeProofSigningInputV3,
} from '@happier-dev/protocol/auth/keyChallenge';
import {
    HOME_ADDRESS_MISMATCH_AUTH_CODE,
    HOME_IDENTITY_MISMATCH_AUTH_CODE,
} from './authenticationFailure';
import { HappyError } from '@/utils/errors/errors';

describe('Account signing', () => {
    it('signs caller-provided bytes with the canonical Account key', () => {
        const secret = new Uint8Array(32).fill(7);
        const payload = new TextEncoder().encode(
            'request-bound account migration',
        );

        const signature = signAccountPayload(secret, payload);
        const publicKey = deriveAccountSigningPublicKey(secret);

        expect(signature).toHaveLength(64);
        expect(publicKey).toHaveLength(32);
        expect(
            sodium.crypto_sign_verify_detached(
                signature,
                payload,
                publicKey,
            ),
        ).toBe(true);
    });

    it.each([
        { name: 'an Account directory sign-in', purpose: 'account_directory', continuation: undefined },
        ...([
            'external_oauth_finalize', 'native_email_provision', 'account_encryption_migration', 'account_recovery_rotation', 'mtls_account_enrollment',
        ] as const).map(kind => ({
            name: kind, purpose: kind, continuation: { operation: { kind, digest: 'A'.repeat(43) }, credentialKind: 'account' as const },
        })),
    ])('never signs $name for a Home without an address', async ({ purpose, continuation }) => {
        await expect(authChallengeProofV3(new Uint8Array(32).fill(8), {
            challenge: {
                challengeId: 'challenge-123', nonce: 'nonce-abc',
                issuedAt: '2026-08-22T12:00:00.000Z', expiresAt: '2026-08-22T12:05:00.000Z',
                audience: { origin: null, serverIdentityId: 'srv_selected' },
            },
            expectedAudience: { origin: 'https://selected.example.test', serverIdentityId: 'srv_selected' },
            proofSuite: 'ed25519', purpose, credentialKind: 'account', continuation,
        })).rejects.toThrow();
    });

    it('refuses an issued v2 address the caller has not accepted', async () => {
        const secret = new Uint8Array(32).fill(9);
        const challenge = {
            challengeId: 'challenge-123',
            nonce: 'nonce-abc',
            issuedAt: '2026-08-22T12:00:00.000Z',
            expiresAt: '2026-08-22T12:05:00.000Z',
            audience: {
                origin: 'https://selected.example.test',
                serverIdentityId: 'srv_selected',
            },
        };

        let thrown: unknown;
        try {
            await authChallengeProofV3(secret, {
                challenge, proofSuite: 'ed25519', purpose: 'account', credentialKind: 'account',
                expectedAudience: {
                    origin: 'http://192.168.1.5:3005',
                    serverIdentityId: 'srv_selected',
                },
            });
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeInstanceOf(HappyError);
        expect(thrown).toMatchObject({
            kind: 'auth',
            code: HOME_ADDRESS_MISMATCH_AUTH_CODE,
        });
    });

    it('signs the issued v2 audience when the same Home is reached through another accepted origin', async () => {
        const secret = new Uint8Array(32).fill(9);
        const challenge = {
            challengeId: 'challenge-123',
            nonce: 'nonce-abc',
            issuedAt: '2026-08-22T12:00:00.000Z',
            expiresAt: '2026-08-22T12:05:00.000Z',
            audience: {
                origin: 'https://selected.example.test',
                serverIdentityId: 'srv_selected',
            },
        };

        const result = await authChallengeProofV3(secret, {
            challenge, proofSuite: 'ed25519', purpose: 'account', credentialKind: 'account',
            // Same Home, reached over the LAN instead of its canonical origin.
            expectedAudience: {
                origin: 'http://192.168.1.5:3005',
                serverIdentityId: 'srv_selected',
            },
            acceptAlternateOrigin: true,
        });

        expect(
            sodium.crypto_sign_verify_detached(
                result.signature,
                createKeyChallengeProofSigningInputV3({
                    proofSuite: 'ed25519', purpose: 'account', credentialKind: 'account', locator: result.publicKey, challenge,
                }),
                result.publicKey,
            ),
        ).toBe(true);
    });

    it('refuses a v2 challenge issued by a different Home identity', async () => {
        const secret = new Uint8Array(32).fill(9);
        const challenge = {
            challengeId: 'challenge-123',
            nonce: 'nonce-abc',
            issuedAt: '2026-08-22T12:00:00.000Z',
            expiresAt: '2026-08-22T12:05:00.000Z',
            audience: {
                origin: 'https://selected.example.test',
                serverIdentityId: 'srv_selected',
            },
        };

        let thrown: unknown;
        try {
            await authChallengeProofV3(secret, {
                challenge, proofSuite: 'ed25519', purpose: 'account', credentialKind: 'account',
                expectedAudience: {
                    // Identical origin, different Home: a relayed challenge.
                    origin: 'https://selected.example.test',
                    serverIdentityId: 'srv_other_home',
                },
                acceptAlternateOrigin: true,
            });
        } catch (error) {
            thrown = error;
        }

        expect(thrown).toBeInstanceOf(HappyError);
        expect(thrown).toMatchObject({
            kind: 'auth',
            code: HOME_IDENTITY_MISMATCH_AUTH_CODE,
        });
    });
});
