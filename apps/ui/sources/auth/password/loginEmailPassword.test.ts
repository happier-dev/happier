import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loginEmailPassword, type EmailPasswordLoginTarget } from './loginEmailPassword';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1, createPasswordEnvelopeAadV1, encodePasswordCredentialFieldV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { deriveKey } from '@/encryption/deriveKey';
import { sealAes256GcmBytes } from '@/encryption/aes256GcmBytes';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    deriveAccountMachineKeyFromRecoverySecret,
    deriveAutomationTriggerEvidenceEqualityKeyV1,
    deriveDeploymentEnvironmentCreateCommitmentV1,
    derivePluginCollectionIdentityTagV1,
    deriveReviewCommentMutationCommitmentV1,
    deriveReviewCommentPublicationIdentityV1,
    type AccountScopedCryptoMaterial,
} from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealRotatedPasswordEnvelope } from './passwordEnvelope';
import { derivePasswordAuthenticationKey } from './preparePasswordCredential';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';

const runtimeFetch = vi.hoisted(() => vi.fn());
// The network is the boundary; request transport and protocol parsing stay real.
vi.mock('@/utils/system/runtimeFetch', () => {
    // Named first so the getter's `this` is this object, not vi.mock's Partial<unknown> factory type.
    const mocked = { runtimeFetch ,
    get runtimeFetchManualResponse() { return this.runtimeFetch; },
};
    return mocked;
});

const target: EmailPasswordLoginTarget = {
    endpointUrl: 'https://password-home.example.test',
    canonicalServerUrl: 'https://password-home.example.test',
    addressAnchorUrl: 'https://password-home.example.test',
    serverId: 'password-home',
    serverIdentityId: 'srv_password_home',
};
const password = '  exact e\u0301 password \ud83d\udd11  ';
function json(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

afterEach(() => { runtimeFetch.mockReset(); vi.unstubAllGlobals(); });

beforeEach(installPasswordKdfWorkerBoundary);

describe('native password login', () => {
    it.each(['incumbent', 'incumbent at the public address', 'incumbent with key sign-in off', 'rotated', 'rotated with a mismatched capsule'] as const)(
        'unlocks a %s recovery key at the exact Home without disclosing the password', async (scenario) => {
        const reportedCanonicalAddress = scenario === 'incumbent at the public address' ? 'http://127.0.0.1:4310' : target.endpointUrl;
        const rotated = scenario === 'rotated' || scenario === 'rotated with a mismatched capsule';
        const mismatchedCapsule = scenario === 'rotated with a mismatched capsule';
        const accountId = 'encrypted-account';
        const homeId = 'srv_password_home';
        const incumbentSecret = new Uint8Array(32).fill(3);
        const locator = deriveAccountSigningPublicKey(incumbentSecret);
        const legacyContentKey = deriveAccountMachineKeyFromRecoverySecret(incumbentSecret);
        const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
        const root = new Uint8Array(32).fill(9);
        const secret = new Uint8Array(32).fill(4);
        const wrapKey = await deriveKey(root, 'Happier Password Envelope', ['v1', 'wrap']);
        const authKey = await deriveKey(root, 'Happier Password Envelope', ['v1', 'auth']);
        const kdf = {
            algorithm: 'argon2id13', salt: encodePasswordCredentialFieldV1(new Uint8Array(16)),
            opsLimit: 3, memLimitBytes: 64 * 1024 * 1024, outputBytes: 32,
        } as const;
        const header = {
            v: 1, accountSigningPublicKey: encodePasswordCredentialFieldV1(deriveAccountSigningPublicKey(secret)), kdf,
            cipher: { algorithm: 'aes256gcm', nonce: encodePasswordCredentialFieldV1(new Uint8Array(12)) },
        } as const;
        const ciphertext = await sealAes256GcmBytes({ key: wrapKey, nonce: new Uint8Array(12), aad: createPasswordEnvelopeAadV1(header), plaintext: secret });
        const currentRoot = deriveAccountContentRootV2(secret);
        const signingSeed = deriveAccountSigningSeedV2(secret);
        const mlDsa65Pk = encodePasswordCredentialFieldV1(await deriveAccountMlDsa65PublicKey(signingSeed));
        const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(currentRoot));
        const history = sealAccountRecoveryHistoryV1({
            scope: { homeId, accountId, locator },
            recoverySecret: secret,
            legacyContentKey,
            legacySecretboxKey: incumbentSecret,
            predecessorContentRoots: [deriveAccountContentRootV2(incumbentSecret)],
            randomBytes,
        });
        const binding = {
            v: 2 as const, homeId, accountId, ed25519Pk: encodePasswordCredentialFieldV1(locator), mlDsa65Pk,
            xWingDraft11Pk: encodePasswordCredentialFieldV1(recipient.publicKey),
            previousBindingDigest: encodePasswordCredentialFieldV1(new Uint8Array(32).fill(8)),
            historyDigest: computeAccountRecoveryHistoryDigestV1(history),
            expectedPasswordRevision: 1, passwordEnvelopeDigest: encodePasswordCredentialFieldV1(new Uint8Array(32).fill(9)),
        };
        const possessionSignature = encodePasswordCredentialFieldV1(await signAccountMlDsa65(
            createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, randomBytes,
        ));
        const envelope = rotated ? await sealRotatedPasswordEnvelope({
            homeId, accountId, locator, mlDsa65Pk, secret, wrapKey, kdf, nonce: new Uint8Array(12),
        }) : { ...header, cipher: { ...header.cipher, ciphertext: encodePasswordCredentialFieldV1(ciphertext) } };
        if (mismatchedCapsule) history[history.length - 1] = (history.at(-1) ?? 0) ^ 1;
        const issuedChallenge = {
            challengeId: 'password-login-challenge', nonce: 'password-login-nonce',
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience: { origin: target.canonicalServerUrl, serverIdentityId: target.serverIdentityId },
        } as const;
        // The worker is a browser boundary; local key separation, AES and Key Challenge stay real.
        vi.stubGlobal('Worker', class {
            onmessage: ((event: { data: unknown }) => void) | null = null;
            onerror = null;
            onmessageerror = null;
            postMessage(input: { password: Uint8Array }) {
                expect(input.password).toEqual(new TextEncoder().encode(password));
                queueMicrotask(() => this.onmessage?.({ data: { ok: true, key: root.slice() } }));
            }
            terminate() {}
        });
        runtimeFetch.mockImplementation(async (url: string, init: RequestInit) => {
            const body = init.body ? JSON.parse(String(init.body)) : null;
            if (body) expect(body).not.toHaveProperty('password');
            if (url.endsWith(ACCOUNT_RECOVERY_HISTORY_PATH_V1)) {
                expect(rotated).toBe(true);
                expect(new Headers(init.headers).get('Authorization')).toBe('Bearer encrypted-token');
                expect(body).toEqual({ homeId, accountId, locator: binding.ed25519Pk });
                return json({ binding, possessionSignature, historyCapsule: encodePasswordCredentialFieldV1(history) });
            }
            expect(new Headers(init.headers).has('Authorization')).toBe(false);
            if (url.endsWith('/prelogin')) return json({ v: 1, kind: 'e2ee_password_unlock', kdf });
            const requestUrl = new URL(url);
            if (requestUrl.pathname.endsWith('/unlock')) {
                const expectedOrigin = reportedCanonicalAddress === target.endpointUrl ? null : target.endpointUrl;
                expect(requestUrl.searchParams.get('audienceOrigin')).toBe(expectedOrigin);
                expect(body).toEqual({ v: 1, email: 'person@example.test', authKey: encodePasswordCredentialFieldV1(authKey) });
                return json({ envelope, expectedAccountId: accountId, challenge: issuedChallenge,
                    ...(rotated ? { proofSuite: 'ml-dsa-65' } : {}) });
            }
            if (url.endsWith('/v1/features')) return json(createRootLayoutFeaturesResponse({
                ...(scenario === 'incumbent with key sign-in off'
                    ? { features: { auth: { login: { keyChallenge: { enabled: false } } } } }
                    : {}),
                capabilities: {
                    serverIdentity: { serverIdentityId: target.serverIdentityId },
                    server: { canonicalServerUrl: reportedCanonicalAddress },
                    auth: { keyChallenge: { v2: true } },
                    accountStoredContentCompatibility: {
                        v: 1,
                        minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                        currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                        declarationTransport: 'http-header-and-socket-auth-v1',
                    },
                },
            }));
            expect(url).toBe(`${target.endpointUrl}/v1/auth`);
            expect(body).toMatchObject({ expectedAccountId: 'encrypted-account', challengeId: 'password-login-challenge' });
            return json({ token: 'encrypted-token' });
        });
        const signIn = loginEmailPassword({ target, email: 'person@example.test', password });
        if (mismatchedCapsule) {
            await expect(signIn).rejects.toMatchObject({ name: 'HappyError' });
            return;
        }
        const credentials = await signIn;
        expect(credentials).toEqual({
            token: 'encrypted-token', secret: encodePasswordCredentialFieldV1(secret),
            ...(rotated ? { recoveryLocator: binding.ed25519Pk, legacyContentKey: encodePasswordCredentialFieldV1(legacyContentKey) } : {}),
        });
        if (rotated) {
            const admitted = resolveAccountScopedCryptoMaterialFromCredentials(credentials, true);
            const identifiers = (material: AccountScopedCryptoMaterial) => {
                const input = { accountId, material, mode: 'e2ee' as const, components: ['owner', 'é'] };
                return [
                    deriveReviewCommentPublicationIdentityV1({ ...input, purpose: 'target' }),
                    deriveReviewCommentMutationCommitmentV1({ ...input, purpose: 'effect' }),
                    deriveDeploymentEnvironmentCreateCommitmentV1({ ...input, intent: { name: 'replay' } }),
                    deriveAutomationTriggerEvidenceEqualityKeyV1(input),
                    derivePluginCollectionIdentityTagV1({ accountEncryptionMode: 'e2ee', material,
                        pluginId: 'owner', collectionId: 'items', field: 'name', components: input.components }),
                ];
            };
            expect(identifiers(admitted)).toEqual(identifiers({ type: 'legacy', secret: incumbentSecret }));
            expect(identifiers(admitted)).not.toEqual(identifiers({ type: 'legacy', secret }));
        }
    }, 120_000);

    it('preserves exact password text and returns keyless credentials from the captured Home', async () => {
        runtimeFetch.mockImplementation(async (url: string, init: RequestInit) => {
            expect(url.startsWith(target.endpointUrl)).toBe(true);
            expect(new Headers(init.headers).has('Authorization')).toBe(false);
            if (url.endsWith('/prelogin')) {
                expect(JSON.parse(String(init.body))).toEqual({ v: 1, email: 'person@example.test' });
                return json({ v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } });
            }
            expect(url).toBe(`${target.endpointUrl}/v1/auth/email/login`);
            expect(JSON.parse(String(init.body))).toEqual({ v: 1, email: 'person@example.test', authKey: expect.any(String) });
            return json({ token: 'plain-token' });
        });
        await expect(loginEmailPassword({ target, email: 'person@example.test', password })).resolves.toEqual({ token: 'plain-token' });
    });

    it('asks the password route for an Account Directory credential when signing in to an account service', async () => {
        runtimeFetch.mockImplementation(async (url: string, init: RequestInit) => {
            if (url.endsWith('/prelogin')) return json({ v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } });
            expect(url).toBe(`${target.endpointUrl}/v1/auth/email/login`);
            expect(JSON.parse(String(init.body))).toEqual({
                v: 1, email: 'person@example.test', authKey: expect.any(String), credentialTarget: 'account_directory',
            });
            return json({ token: 'directory-token' });
        });
        await expect(loginEmailPassword({
            target, email: 'person@example.test', password, credentialTarget: 'account_directory',
        })).resolves.toEqual({ token: 'directory-token' });
    });

    it('redeems an unlocked E2EE key at the Account Directory Key Challenge for the exact unlocked Account', async () => {
        const root = new Uint8Array(32).fill(9);
        const secret = new Uint8Array(32).fill(4);
        const wrapKey = await deriveKey(root, 'Happier Password Envelope', ['v1', 'wrap']);
        const kdf = {
            algorithm: 'argon2id13', salt: encodePasswordCredentialFieldV1(new Uint8Array(16)),
            opsLimit: 3, memLimitBytes: 64 * 1024 * 1024, outputBytes: 32,
        } as const;
        const header = {
            v: 1, accountSigningPublicKey: encodePasswordCredentialFieldV1(deriveAccountSigningPublicKey(secret)), kdf,
            cipher: { algorithm: 'aes256gcm', nonce: encodePasswordCredentialFieldV1(new Uint8Array(12)) },
        } as const;
        const ciphertext = await sealAes256GcmBytes({ key: wrapKey, nonce: new Uint8Array(12), aad: createPasswordEnvelopeAadV1(header), plaintext: secret });
        const envelope = { ...header, cipher: { ...header.cipher, ciphertext: encodePasswordCredentialFieldV1(ciphertext) } };
        const challenge = (challengeId: string) => ({
            challengeId, nonce: `${challengeId}-nonce`,
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience: { origin: target.canonicalServerUrl, serverIdentityId: target.serverIdentityId },
        });
        vi.stubGlobal('Worker', class {
            onmessage: ((event: { data: unknown }) => void) | null = null;
            onerror = null;
            onmessageerror = null;
            postMessage() { queueMicrotask(() => this.onmessage?.({ data: { ok: true, key: root.slice() } })); }
            terminate() {}
        });
        const redeemed: string[] = [];
        runtimeFetch.mockImplementation(async (url: string, init: RequestInit) => {
            const body = init.body ? JSON.parse(String(init.body)) : null;
            if (url.endsWith('/prelogin')) return json({ v: 1, kind: 'e2ee_password_unlock', kdf });
            if (url.endsWith('/unlock')) {
                expect(body).toMatchObject({ credentialTarget: 'account_directory' });
                return json({ envelope, expectedAccountId: 'encrypted-account', challenge: challenge('home-purpose-challenge'),
                    directoryChallenge: challenge('directory-challenge') });
            }
            if (url.endsWith('/v1/features')) return json(createRootLayoutFeaturesResponse({
                // The service has switched recovery-key sign-in off; the password still signs in.
                features: { auth: { login: { keyChallenge: { enabled: false } } } },
                capabilities: {
                    serverIdentity: { serverIdentityId: target.serverIdentityId },
                    auth: { keyChallenge: { v2: true } },
                    accountStoredContentCompatibility: {
                        v: 1,
                        minimumProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                        currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
                        declarationTransport: 'http-header-and-socket-auth-v1',
                    },
                },
            }));
            redeemed.push(url);
            expect(url).toBe(`${target.endpointUrl}/v1/auth/account-directory`);
            expect(body).toMatchObject({
                expectedAccountId: 'encrypted-account', challengeId: 'directory-challenge', requireExistingAccount: true,
            });
            return json({ success: true, token: 'directory-token' });
        });
        await expect(loginEmailPassword({
            target, email: 'person@example.test', password, credentialTarget: 'account_directory',
        })).resolves.toEqual({ token: 'directory-token', secret: encodePasswordCredentialFieldV1(secret) });
        expect(redeemed).toEqual([`${target.endpointUrl}/v1/auth/account-directory`]);
    });

    it('does not send a password after its captured form becomes stale during prelogin', async () => {
        let current = true;
        runtimeFetch.mockImplementation(async () => {
            current = false;
            return json({ v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } });
        });
        await expect(loginEmailPassword({ target, email: 'person@example.test', password, isCurrent: () => current }))
            .rejects.toMatchObject({ name: 'AbortError' });
        expect(runtimeFetch.mock.calls).toHaveLength(1);
    });

    const preloginKdf = { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: 'AAAAAAAAAAAAAAAAAAAAAA' };
    const plainPrelogin = { v: 1, kind: 'password_sign_in', kdf: preloginKdf };

    it('uses the ordinary login route when prelogin includes an extra answer field', async () => {
        runtimeFetch.mockResolvedValueOnce(json({ ...plainPrelogin, expectedAccountId: 'other-account' }))
            .mockResolvedValueOnce(json({ token: 'plain-token' }));

        await expect(loginEmailPassword({ target, email: 'person@example.test', password }))
            .resolves.toEqual({ token: 'plain-token' });
        expect(runtimeFetch).toHaveBeenCalledTimes(2);
        const [url, init] = runtimeFetch.mock.calls[1];
        expect(url).toBe(`${target.endpointUrl}/v1/auth/email/login`);
        expect(JSON.parse(String(init.body))).toEqual({
            v: 1, email: 'person@example.test', authKey: await derivePasswordAuthenticationKey(password, preloginKdf),
        });
    });

    it.each([
        ['unknown kind', { ...plainPrelogin, kind: 'future_kind' }],
        ['unknown version', { ...plainPrelogin, v: 2 }],
        ['extra KDF field in password sign-in', { ...plainPrelogin, kdf: { ...preloginKdf, futureParameter: 1 } }],
        ['extra KDF field in E2EE unlock', { ...plainPrelogin, kind: 'e2ee_password_unlock', kdf: { ...preloginKdf, futureParameter: 1 } }],
    ])('refuses prelogin with %s before starting another request', async (_label, prelogin) => {
        runtimeFetch.mockResolvedValueOnce(json(prelogin)).mockResolvedValueOnce(json({ token: 'plain-token' }));

        await expect(loginEmailPassword({ target, email: 'person@example.test', password }))
            .rejects.toMatchObject({ issues: expect.any(Array) });
        expect(runtimeFetch).toHaveBeenCalledTimes(1);
    });

    it('keeps typed post-factor account disablement without returning credentials', async () => {
        runtimeFetch.mockResolvedValueOnce(json({ v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } }))
            .mockResolvedValueOnce(json({ error: 'account-disabled' }, 403));
        await expect(loginEmailPassword({ target, email: 'person@example.test', password }))
            .rejects.toMatchObject({ code: 'account-disabled', status: 403 });
    });
});
