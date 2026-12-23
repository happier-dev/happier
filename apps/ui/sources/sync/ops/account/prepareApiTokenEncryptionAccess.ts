import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { clearRecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createApiTokenEmbedSessionRecipientV1, openApiTokenEncryptionAccessV1, openApiTokenEncryptionAccessV2, wrapApiTokenEncryptionAccessV1, wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { sealEmbedSessionRecipientBindingV1, type EmbedSessionTargetsV1 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV1';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { AccountApiTokenEncryptionAccess } from '@happier-dev/protocol/auth/accountApiTokens';
import { projectAccountEncryptionIdentity } from '@happier-dev/sync-client';
import tweetnacl from 'tweetnacl';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';

/** Whether a full-access token issued now also receives the Account's current content root (v2), not only its original content key (v1). */
export function issuesApiTokenContentRoot(params: Readonly<{
    currentness: AccountEncryptionCurrentnessResponse;
}>): boolean {
    return params.currentness.signedXWingRecipient !== undefined || admitAccountWritePolicy({
        mode: 'e2ee',
        accountScopedWriteV2At: params.currentness.accountScopedWriteV2At ?? null,
    }).writeRule === 'current';
}

export async function prepareApiTokenEncryptionAccess(params: Readonly<{
    credentials: AuthCredentials;
    currentness: AccountEncryptionCurrentnessResponse;
    serverId: string;
    serverUrl: string;
    serverIdentityId: string;
    accountId: string;
    tokenId: string;
    /** A new Embed's targets; its key is made and proven for exactly these. Without it, the token has full access. */
    embed?: Readonly<{ targets: EmbedSessionTargetsV1 }>;
    signal?: AbortSignal;
}>): Promise<Readonly<{ encryptionAccess: AccountApiTokenEncryptionAccess; wrappingSecret: Uint8Array }>> {
    if (params.currentness.mode !== 'e2ee'
        // A Home that predates the readiness projection omits the field entirely.
        // Absent readiness is "not ready", never an excuse to dereference it.
        || params.currentness.recipientEnvelopeReadiness?.status !== 'available'
        || !params.currentness.contentKeyFingerprint) {
        throw new Error('api_token_encryption_not_ready');
    }
    const writeV2 = !params.embed && issuesApiTokenContentRoot(params);
    const rotatedFingerprint = writeV2 || params.embed ? params.currentness.rotatedContentKeyFingerprint : undefined;
    const encryption = await (rotatedFingerprint
        ? resolveScopedAccountEncryption({
            serverId: params.serverId,
            serverUrl: params.serverUrl,
            credentials: params.credentials,
            observedIdentity: projectAccountEncryptionIdentity(params.currentness),
        })
        : createEncryptionFromAuthCredentials(params.credentials))
        .catch(() => { throw new Error('api_token_encryption_not_ready'); });
    if (!encryption) throw new Error('api_token_encryption_not_ready');

    const wrappingSecret = getRandomBytes(32);
    let history: Awaited<ReturnType<typeof encryption.readAdmittedAccountResealHistory>> | undefined;
    let contentRoot: Uint8Array | undefined;
    let transferred = false;
    try {
        if (rotatedFingerprint) {
            history = await encryption.readAdmittedAccountResealHistory(rotatedFingerprint, params.signal);
            if (!history) throw new Error('api_token_encryption_not_ready');
        }
        const contentPublicKey = history ? tweetnacl.box.keyPair.fromSecretKey(history.legacyContentKey).publicKey : encryption.contentDataKey;
        if (computeAccountEncryptionMigrateKeyFingerprintV1(contentPublicKey) !== params.currentness.contentKeyFingerprint) {
            throw new Error('api_token_encryption_stale');
        }
        const contentPrivateKey = history?.legacyContentKey ?? encryption.getContentPrivateKey();
        const context = {
            serverIdentityId: params.serverIdentityId,
            accountId: params.accountId,
            tokenId: params.tokenId,
            contentPublicKey: encodeBase64(contentPublicKey),
        };
        let encryptionAccess: AccountApiTokenEncryptionAccess;
        if (params.embed) {
            // The website's backend holds this credential, so it carries no Account key.
            const recipient = await createApiTokenEmbedSessionRecipientV1(wrappingSecret);
            try {
                // Without the content root nobody could prove this key later, so no Embed is made here.
                contentRoot = await encryption.copyCurrentAccountContentRoot();
                if (!contentRoot) throw new Error('api_token_encryption_not_ready');
                const recipientPublicKey = encodeBase64(recipient.publicKey, 'base64url');
                encryptionAccess = { v: 3, serverIdentityId: context.serverIdentityId, contentPublicKey: context.contentPublicKey,
                    embedSessionRecipientPublicKey: recipientPublicKey,
                    embedSessionRecipientBinding: sealEmbedSessionRecipientBindingV1({ contentRoot, randomBytes: getRandomBytes,
                        target: { homeId: params.serverIdentityId, accountId: params.accountId, embedTokenId: params.tokenId,
                            recipientPublicKey, targets: params.embed.targets } }) };
            } finally { recipient.secretKey.fill(0); }
        } else if (writeV2) {
            contentRoot = await encryption.copyCurrentAccountContentRoot();
            const recipient = await encryption.readOwnAccountXWingPublicKey();
            if (!contentRoot || !recipient) throw new Error('api_token_encryption_not_ready');
            params.signal?.throwIfAborted();
            const v2Context = { ...context, accountXWingPublicKey: encodeBase64(recipient, 'base64url') };
            encryptionAccess = await wrapApiTokenEncryptionAccessV2({
                context: v2Context, wrappingSecret, contentPrivateKey, contentRoot, randomBytes: getRandomBytes,
            }).catch(() => { throw new Error('api_token_encryption_stale'); });
            const opened = await openApiTokenEncryptionAccessV2({ context: v2Context, wrappingSecret, encryptionAccess });
            try {
                if (!opened || !tweetnacl.verify(opened.contentPrivateKey, contentPrivateKey) || !tweetnacl.verify(opened.contentRoot, contentRoot)) {
                    throw new Error('api_token_encryption_not_ready');
                }
            } finally {
                opened?.contentPrivateKey.fill(0);
                opened?.contentRoot.fill(0);
            }
        } else {
            encryptionAccess = wrapApiTokenEncryptionAccessV1({ context, wrappingSecret, contentPrivateKey, randomBytes: getRandomBytes });
            const opened = openApiTokenEncryptionAccessV1({ context, wrappingSecret, encryptionAccess });
            try {
                if (!opened || !tweetnacl.verify(opened, contentPrivateKey)) throw new Error('api_token_encryption_not_ready');
            } finally { opened?.fill(0); }
        }
        params.signal?.throwIfAborted();
        transferred = true;
        return { encryptionAccess, wrappingSecret };
    } finally {
        if (!transferred) wrappingSecret.fill(0);
        contentRoot?.fill(0);
        clearRecoverySelectedResealHistory(history);
        if (!rotatedFingerprint) encryption.retireAccountMaterial();
    }
}
