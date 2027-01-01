import { describe, expect, it } from 'vitest';
import { computeAccountEncryptionMigrateKeyFingerprintV1} from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { createApiTokenEmbedSessionRecipientV1, openApiTokenEncryptionAccessV1, openApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { verifyEmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { deriveAccountContentRootV2, deriveLimitedApiTokenSecretV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { encodeBase64 } from '@/encryption/base64';
import { createOwnMachineReadResponseFixture, createOwnMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { prepareApiTokenEncryptionAccess } from './prepareApiTokenEncryptionAccess';

const credentials = { token: 'interactive-token', secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
const context = { serverIdentityId: 'srv_token-test', accountId: 'account-a', tokenId: '11111111-1111-4111-8111-111111111111' };
const issuanceScope = { ...context, serverId: 'home', serverUrl: 'https://home.invalid' };

describe('trusted API token encryption preparation', () => {
    it('wraps the current root for full-access tokens after switch-on', async () => {
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const root = deriveAccountContentRootV2(new Uint8Array(32).fill(7));
        const accountXWingPublicKey = encodeBase64((await encryption.readOwnAccountXWingPublicKey())!, 'base64url');
        const currentness = {
            mode: 'e2ee' as const, version: 1, updatedAt: 1, signingKeyFingerprint: 'signing',
            accountScopedWriteV2At: 1,
            contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(encryption.contentDataKey),
            recipientEnvelopeReadiness: { status: 'available' as const },
        };
        const device = { token: credentials.token, encryption: {
            type: 'dataKey' as const, publicKey: encodeBase64(encryption.contentDataKey),
            machineKey: encodeBase64(encryption.getContentPrivateKey()), contentRoot: encodeBase64(root),
        } };
        for (const trustedDevice of [credentials, device]) {
            const prepared = await prepareApiTokenEncryptionAccess({ credentials: trustedDevice, currentness, ...issuanceScope });
            expect(prepared.encryptionAccess.v).toBe(2);
            expect(await openApiTokenEncryptionAccessV2({
                context: { ...context, accountXWingPublicKey, contentPublicKey: prepared.encryptionAccess.contentPublicKey },
                wrappingSecret: prepared.wrappingSecret, encryptionAccess: prepared.encryptionAccess,
            })).toEqual({ contentPrivateKey: encryption.getContentPrivateKey(), contentRoot: root });
        }
    });

    it('prepares standalone SDK access for an enrolled Account before switch-on', async () => {
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const recoverySecret = new Uint8Array(32).fill(7);
        const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
            homeId: context.serverIdentityId, accountId: context.accountId, recoverySecret, randomBytes: getRandomBytes,
        });
        const currentness = {
            mode: 'e2ee' as const, version: 1, updatedAt: 1, signingKeyFingerprint: 'signing',
            accountScopedWriteV2At: null, signedXWingRecipient, recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk,
            contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(encryption.contentDataKey),
            recipientEnvelopeReadiness: { status: 'available' as const },
        };
        const full = await prepareApiTokenEncryptionAccess({ credentials, currentness, ...issuanceScope });
        try {
            expect(full.encryptionAccess).toMatchObject({ v: 2, accountXWingPublicKey: signedXWingRecipient.binding.xWingDraft11Pk });
        } finally { full.wrappingSecret.fill(0); }
    });

    it("signs what a limited token may do and the person's own computers", async () => {
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const contentRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(7));
        const { serverIdentityId: homeId, accountId, tokenId } = context;
        const own = (machineId: string, fill: number, root = contentRoot) => createOwnMachineRowFixture({ homeId, accountId, contentRoot: root, machineId, fill });
        const laptop = await own('laptop', 21);
        const rows = [laptop, { ...await own('lost', 22), revokedAt: 1 }, { ...await own('old', 23), replacedByMachineId: 'laptop' },
            // The Home alone can't add a computer.
            await own('unconfirmed', 24, new Uint8Array(32).fill(8)), { ...laptop, id: 'without-keys', installationXWingPublicKey: undefined, installationKeySelfBindingV1: undefined }];
        const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['session.spawn_new'] },
            targets: { sessions: ['chosen'], machines: [] }, permissionModes: ['default' as const] };
        const prepared = await prepareApiTokenEncryptionAccess({ credentials, ...issuanceScope, currentness: {
            mode: 'e2ee' as const, version: 1, updatedAt: 1, signingKeyFingerprint: 'signing', accountScopedWriteV2At: 1,
            contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(encryption.contentDataKey),
            recipientEnvelopeReadiness: { status: 'available' as const },
        }, limited: { grant, expiresAt: '2027-01-01T00:00:00.000Z', request: async (path, init) => createOwnMachineReadResponseFixture(rows, path, init)! } });
        const access = prepared.encryptionAccess;
        if (access.v !== 3 || !prepared.permissionKeyHash) throw new Error('Expected a limited token key');
        // The person's computers derive the same secret again, so they can check the token's calls.
        expect(prepared.wrappingSecret).toEqual(deriveLimitedApiTokenSecretV1(contentRoot, { homeId, accountId, tokenId }));
        expect(await verifyEmbedSessionRecipientBindingV2({ binding: access.embedSessionRecipientBinding, permissionKeyHash: prepared.permissionKeyHash,
            expected: { homeId, accountId, tokenId } })).toEqual({ v: 2, homeId, accountId, tokenId, grant, expiresAt: '2027-01-01T00:00:00.000Z',
            recipientPublicKey: encodeBase64((await createApiTokenEmbedSessionRecipientV1(prepared.wrappingSecret)).publicKey, 'base64url'),
            computers: [{ machineId: 'laptop', installationId: laptop.installationId, installationXWingPublicKey: laptop.installationXWingPublicKey }] });
        expect(JSON.stringify(access)).not.toContain(encodeBase64(prepared.wrappingSecret, 'base64url'));

        // A replacement keeps exactly what the person signed for the old token, not what the Home shows for it.
        const wider = { ...grant, permissionModes: null };
        const old = { tokenId, binding: access.embedSessionRecipientBinding };
        const replace = (limited: { grant: typeof wider | typeof grant; expiresAt: string | null }, replaces: { tokenId: string; binding?: string }) =>
            prepareApiTokenEncryptionAccess({ credentials, ...issuanceScope, tokenId: '22222222-2222-4222-8222-222222222222', currentness: {
                mode: 'e2ee' as const, version: 1, updatedAt: 1, signingKeyFingerprint: 'signing', accountScopedWriteV2At: 1,
                contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(encryption.contentDataKey),
                recipientEnvelopeReadiness: { status: 'available' as const },
            }, limited: { ...limited, replaces, request: async (path, init) => createOwnMachineReadResponseFixture(rows, path, init)! } });
        const signed = { grant, expiresAt: '2027-01-01T00:00:00.000Z' };
        expect((await replace(signed, old)).encryptionAccess.v).toBe(3);
        await expect(replace({ ...signed, grant: wider }, old)).rejects.toThrow('api_token_encryption_stale');
        await expect(replace({ ...signed, expiresAt: null }, old)).rejects.toThrow('api_token_encryption_stale');
        await expect(replace(signed, { tokenId })).rejects.toThrow('api_token_encryption_stale');
    });

    it('exports the same narrow content key from recovery-secret and data-key devices', async () => {
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const currentness = {
            mode: 'e2ee' as const, version: 1, updatedAt: 1, signingKeyFingerprint: 'signing',
            contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(encryption.contentDataKey),
            recipientEnvelopeReadiness: { status: 'available' as const },
        };
        for (const device of [credentials, { token: credentials.token, encryption: {
            type: 'dataKey' as const,
            publicKey: encodeBase64(encryption.contentDataKey),
            machineKey: encodeBase64(encryption.getContentPrivateKey()),
        } }]) {
            const prepared = await prepareApiTokenEncryptionAccess({ credentials: device, currentness, ...issuanceScope });
            expect(openApiTokenEncryptionAccessV1({
                context: { ...context, contentPublicKey: prepared.encryptionAccess.contentPublicKey },
                wrappingSecret: prepared.wrappingSecret,
                encryptionAccess: prepared.encryptionAccess,
            })).toEqual(encryption.getContentPrivateKey());
            expect(prepared.encryptionAccess).not.toHaveProperty('wrappingSecret');
            expect(prepared.encryptionAccess).not.toHaveProperty('secret');
        }
    });

    it('rejects plain, absent and stale binding material without generating replacement keys', async () => {
        const currentness = {
            mode: 'e2ee' as const, version: 1, updatedAt: 1, signingKeyFingerprint: 'signing',
            contentKeyFingerprint: 'wrong-key', recipientEnvelopeReadiness: { status: 'available' as const },
        };
        await expect(prepareApiTokenEncryptionAccess({ credentials, currentness, ...issuanceScope }))
            .rejects.toThrow('api_token_encryption_stale');
        await expect(prepareApiTokenEncryptionAccess({ credentials, currentness: { ...currentness, mode: 'plain' }, ...issuanceScope }))
            .rejects.toThrow('api_token_encryption_not_ready');
        await expect(prepareApiTokenEncryptionAccess({ credentials: { token: 'keyless' }, currentness, ...issuanceScope }))
            .rejects.toThrow('api_token_encryption_not_ready');
    });

    it('fails closed when a released Home answers without recipient envelope readiness', async () => {
        // A Home that predates the readiness projection omits the field entirely. That is
        // "not ready", not a reason to dereference it and crash the whole token flow.
        const { recipientEnvelopeReadiness: _omitted, ...currentness } = {
            mode: 'e2ee' as const, version: 1, updatedAt: 1, signingKeyFingerprint: 'signing',
            contentKeyFingerprint: 'any-key', recipientEnvelopeReadiness: { status: 'available' as const },
        };
        await expect(prepareApiTokenEncryptionAccess({ credentials, currentness, ...issuanceScope }))
            .rejects.toThrow('api_token_encryption_not_ready');
    });
});
