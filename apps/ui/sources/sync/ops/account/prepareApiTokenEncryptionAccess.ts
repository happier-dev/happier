import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { clearRecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { createApiTokenEmbedSessionRecipientV1, issuesApiTokenContentRoot, wrapApiTokenEncryptionAccessV1, wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { deriveLimitedApiTokenSecretV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveApiTokenPermissionKeyHashV1, isSameApiTokenGrantV1, signEmbedSessionRecipientBindingV2, verifyEmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrantSchemaV1';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { AccountApiTokenEncryptionAccess } from '@happier-dev/protocol/auth/accountApiTokens';
import { projectAccountEncryptionIdentity } from '@happier-dev/sync-client';
import tweetnacl from 'tweetnacl';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveScopedAccountEncryption } from '@/sync/encryption/scopedAccountEncryption';
import { readOwnApiTokenComputers } from './readOwnApiTokenComputers';

const isSameApiTokenExpiry = (left: string | null, right: string | null) =>
    left === right || (left !== null && right !== null && Date.parse(left) === Date.parse(right));

export async function prepareApiTokenEncryptionAccess(params: Readonly<{
    credentials: AuthCredentials;
    currentness: AccountEncryptionCurrentnessResponse;
    serverId: string;
    serverUrl: string;
    serverIdentityId: string;
    accountId: string;
    tokenId: string;
    /** Everything a new limited token or Embed may do, and the Home read that lists the person's computers. Without it, the token has full access. */
    limited?: Readonly<{ grant: ApiTokenGrantV1; expiresAt: string | null; request: Parameters<typeof readOwnApiTokenComputers>[0]['request'];
        /** The token this one takes over from. Its signed statement must say the same rules and end. */
        replaces?: Readonly<{ tokenId: string; binding?: string | undefined }> }>;
    signal?: AbortSignal;
}>): Promise<Readonly<{ encryptionAccess: AccountApiTokenEncryptionAccess; wrappingSecret: Uint8Array; permissionKeyHash?: string }>> {
    if (params.currentness.mode !== 'e2ee'
        // A Home that predates the readiness projection omits the field entirely.
        // Absent readiness is "not ready", never an excuse to dereference it.
        || params.currentness.recipientEnvelopeReadiness?.status !== 'available'
        || !params.currentness.contentKeyFingerprint) {
        throw new Error('api_token_encryption_not_ready');
    }
    const { limited } = params;
    const writeV2 = !limited && issuesApiTokenContentRoot(params);
    const rotatedFingerprint = writeV2 || limited ? params.currentness.rotatedContentKeyFingerprint : undefined;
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

    let wrappingSecret: Uint8Array | undefined;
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
        let permissionKeyHash: string | undefined;
        if (limited) {
            // Without the content root nobody could prove this key later, so none is made here.
            contentRoot = await encryption.copyCurrentAccountContentRoot();
            if (!contentRoot) throw new Error('api_token_encryption_not_ready');
            // An Embed's website or a limited token's script holds this credential, so it carries no Account key. The
            // person's computers derive its secret again to check its calls.
            wrappingSecret = deriveLimitedApiTokenSecretV1(contentRoot, { homeId: params.serverIdentityId, accountId: params.accountId, tokenId: params.tokenId });
            const recipient = await createApiTokenEmbedSessionRecipientV1(wrappingSecret);
            try {
                const recipientPublicKey = encodeBase64(recipient.publicKey, 'base64url');
                const { serverIdentityId: homeId, accountId, tokenId } = params;
                const { grant, expiresAt, request, replaces } = limited;
                if (replaces) {
                    const stated = await verifyEmbedSessionRecipientBindingV2({ binding: replaces.binding, contentRoot,
                        expected: { homeId, accountId, tokenId: replaces.tokenId } });
                    if (!stated || !isSameApiTokenGrantV1(stated.grant, grant) || !isSameApiTokenExpiry(stated.expiresAt, expiresAt)) {
                        throw new Error('api_token_encryption_stale');
                    }
                }
                const computers = await readOwnApiTokenComputers({ request, homeId, accountId, contentRoot, signal: params.signal });
                permissionKeyHash = await deriveApiTokenPermissionKeyHashV1(contentRoot);
                const embedSessionRecipientBinding = await signEmbedSessionRecipientBindingV2({ contentRoot, randomBytes: getRandomBytes,
                    payload: { v: 2, homeId, accountId, tokenId, recipientPublicKey, grant, expiresAt, computers } });
                encryptionAccess = { v: 3, serverIdentityId: context.serverIdentityId, contentPublicKey: context.contentPublicKey,
                    embedSessionRecipientPublicKey: recipientPublicKey, embedSessionRecipientBinding };
            } finally { recipient.secretKey.fill(0); }
        } else if (writeV2) {
            contentRoot = await encryption.copyCurrentAccountContentRoot();
            const recipient = await encryption.readOwnAccountXWingPublicKey();
            if (!contentRoot || !recipient) throw new Error('api_token_encryption_not_ready');
            params.signal?.throwIfAborted();
            wrappingSecret = getRandomBytes(32);
            const v2Context = { ...context, accountXWingPublicKey: encodeBase64(recipient, 'base64url') };
            encryptionAccess = await wrapApiTokenEncryptionAccessV2({
                context: v2Context, wrappingSecret, contentPrivateKey, contentRoot, randomBytes: getRandomBytes,
            }).catch(() => { throw new Error('api_token_encryption_stale'); });
        } else {
            wrappingSecret = getRandomBytes(32);
            encryptionAccess = wrapApiTokenEncryptionAccessV1({ context, wrappingSecret, contentPrivateKey, randomBytes: getRandomBytes });
        }
        params.signal?.throwIfAborted();
        transferred = true;
        return { encryptionAccess, wrappingSecret, ...(permissionKeyHash ? { permissionKeyHash } : {}) };
    } finally {
        if (!transferred) wrappingSecret?.fill(0);
        contentRoot?.fill(0);
        clearRecoverySelectedResealHistory(history);
        if (!rotatedFingerprint) encryption.retireAccountMaterial();
    }
}
