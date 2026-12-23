import { describe, expect, it } from 'vitest';
import { computeAccountEncryptionMigrateKeyFingerprintV1} from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { openApiTokenEncryptionAccessV1, openApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { verifyEmbedSessionRecipientBindingV1 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV1';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { encodeBase64 } from '@/encryption/base64';
import { prepareApiTokenEncryptionAccess } from './prepareApiTokenEncryptionAccess';

const credentials = { token: 'interactive-token', secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
const context = { serverIdentityId: 'srv_token-test', accountId: 'account-a', tokenId: '11111111-1111-4111-8111-111111111111' };
const issuanceScope = { ...context, serverId: 'home', serverUrl: 'https://home.invalid' };

describe('trusted API token encryption preparation', () => {
    it('wraps the current root for unrestricted tokens after switch-on and keeps limited tokens on v1', async () => {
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
        const limited = await prepareApiTokenEncryptionAccess({ credentials, currentness, ...issuanceScope, restricted: true });
        expect(limited.encryptionAccess.v).toBe(1);
    });

    it('prepares exact Embed custody and standalone SDK access for an enrolled Account before switch-on', async () => {
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const recoverySecret = new Uint8Array(32).fill(7);
        const targets = { sessions: ['chosen'], machines: [] };
        const signedXWingRecipient = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
            homeId: context.serverIdentityId, accountId: context.accountId, recoverySecret, randomBytes: getRandomBytes,
        });
        const currentness = {
            mode: 'e2ee' as const, version: 1, updatedAt: 1, signingKeyFingerprint: 'signing',
            accountScopedWriteV2At: null, signedXWingRecipient, recipientEd25519Pk: signedXWingRecipient.binding.ed25519Pk,
            contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(encryption.contentDataKey),
            recipientEnvelopeReadiness: { status: 'available' as const },
        };
        const prepared = await prepareApiTokenEncryptionAccess({ credentials, currentness, ...issuanceScope, restricted: true, embed: { targets } });
        try {
            const access = prepared.encryptionAccess;
            if (access.v !== 1 || !access.embedSessionRecipientPublicKey) throw new Error('Expected an Embed key');
            expect(verifyEmbedSessionRecipientBindingV1({ binding: access.embedSessionRecipientBinding,
                contentRoot: deriveAccountContentRootV2(recoverySecret), expected: { homeId: issuanceScope.serverIdentityId, accountId: issuanceScope.accountId,
                    embedTokenId: issuanceScope.tokenId, recipientPublicKey: access.embedSessionRecipientPublicKey, targets } })).toBe(true);
            const full = await prepareApiTokenEncryptionAccess({ credentials, currentness, ...issuanceScope });
            try {
                expect(full.encryptionAccess).toMatchObject({ v: 2, accountXWingPublicKey: signedXWingRecipient.binding.xWingDraft11Pk });
            } finally { full.wrappingSecret.fill(0); }
        } finally { prepared.wrappingSecret.fill(0); }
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
