import tweetnacl from 'tweetnacl';
import { ENCRYPTED_DATA_KEY_V1_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { isOpenedSessionMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { refreshOwnResourceKeyCopyV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { readAccountResourceSealRecipient } from '@/sync/api/account/readAccountResourceSealRecipient';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { readTransferableSessionKey, type ServedSessionKeyRow } from '@/sync/encryption/readTransferableSessionDataKey';
import { readSessionAccessRole } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import type { ServerAccountRequestAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readServedSessionKeyRow } from './servedSessionKeyRow';
import { SessionAccessApiError } from './sessionAccessHttpFailure';
import { createEnvelopeTransport, runWithSessionEnvelopeAuthority } from './sessionDataKeyEnvelopeTransport';

type OwnSessionKeyParams = Readonly<{
    authority: ServerAccountRequestAuthority;
    sessionId: string;
    /** The served row, when the caller already read it. */
    session?: ServedSessionKeyRow | null;
    check: () => void;
    signal?: AbortSignal;
    expectedDataKey?: Uint8Array;
}>;

/** The owner's copy that opens with their current recovery key. */
async function resolveOwnCurrentSessionCopy(params: OwnSessionKeyParams): Promise<string | null> {
    const { authority, sessionId, check, expectedDataKey } = params;
    const encryption = authority.context.encryption;
    if (!encryption) return null;
    const row = params.session ?? await readServedSessionKeyRow({ authority, sessionId, check });
    const envelope = row?.dataEncryptionKey;
    if (!row || typeof envelope !== 'string' || !envelope || readSessionAccessRole(row, { allowLegacy: true }) !== 'owner') return null;
    const scope = { serverId: authority.scope.serverId, dataKeyPurpose: 'session', workClass: 'interactive', signal: params.signal } as const;
    const isExpected = (key: Uint8Array | null): key is Uint8Array => key?.byteLength === ENCRYPTED_DATA_KEY_V1_BYTES
        && (!expectedDataKey || tweetnacl.verify(key, expectedDataKey));
    const opensNow = async (copy: string, previousKey?: Uint8Array) => {
        const key = await encryption.decryptEncryptionKey(copy, { ...scope, currentDataKeyOnly: true });
        const matches = isExpected(key) && (!previousKey || tweetnacl.verify(key, previousKey));
        key?.fill(0);
        check();
        return matches;
    };
    if (await opensNow(envelope)) return envelope;
    const dataKey = await encryption.decryptEncryptionKey(envelope, scope);
    try {
        check();
        if (!isExpected(dataKey)) return null;
        const ownRecipient = await readAccountResourceSealRecipient({
            request: authority.request,
            homeId: resolvePortableServerIdentityForRoutingId(authority.scope.serverId),
            accountId: authority.scope.accountId,
            readLocalXWingPublicKey: async () => await encryption.readOwnAccountXWingPublicKey?.(),
            signal: params.signal,
            assertCurrent: check,
        });
        const { patchPage } = createEnvelopeTransport({ authority, guard: { check, signal: params.signal }, sessionId });
        const authorship = readEncryptedDataKeyEnvelopeV1Base64Tag(envelope) === ENCRYPTED_DATA_KEY_SELF_TAG
            ? { authoredBy: 'account' as const, sealOwnDataKey: async (key: Uint8Array) =>
                encodeBase64(await encryption.sealOwnResourceDataKey(key, { custody: 'content-root', purpose: 'session' }), 'base64') }
            : {};
        const copy = await refreshOwnResourceKeyCopyV1({
            purpose: 'session', dataKey, openedDataEncryptionKey: envelope, ownRecipient, ...authorship, randomBytes: getRandomBytes, signal: params.signal,
            opensContent: async key => {
                const [decryptedMetadata] = typeof row.metadata === 'string'
                    ? await new AES256Encryption(key).decrypt([decodeBase64(row.metadata, 'base64')]).catch(() => []) : [];
                return isOpenedSessionMetadataV1({ metadataLayoutVersion: row.metadataLayoutVersion, decryptedMetadata });
            },
            commit: async ({ expectedDataEncryptionKey, recipientKeyEnvelopes }) => {
                const { appliedCount } = await patchPage({ entries: recipientKeyEnvelopes, expectedOwnerDataEncryptionKey: expectedDataEncryptionKey });
                return { appliedRecipientAccountIds: appliedCount === 1 ? recipientKeyEnvelopes.map(entry => entry.recipientAccountId) : [],
                    skippedRecipientAccountIds: [] };
            },
        });
        return copy;
    } catch (error) {
        if (!(error instanceof SessionAccessApiError) || error.code !== 'recipient_changed') throw error;
        // Another of the owner's devices refreshed it first: use that copy when it opens.
        const current = (await readServedSessionKeyRow({ authority, sessionId, check }))?.dataEncryptionKey;
        if (!dataKey || typeof current !== 'string' || !await opensNow(current, dataKey)) throw error;
        return current;
    } finally {
        dataKey?.fill(0);
    }
}

/** The same step for the Account's encryption owner, which only asks whether the copy is current now. */
export async function ensureOwnSessionDataKeyCurrent(params: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    isCurrent?: () => boolean;
    expectedDataKey: Uint8Array;
}>): Promise<boolean> {
    return await runWithSessionEnvelopeAuthority(params, async ({ authority, guard }) =>
        await resolveOwnCurrentSessionCopy({ authority, sessionId: params.sessionId, expectedDataKey: params.expectedDataKey,
            check: guard.check, signal: guard.signal }) !== null);
}

/** The Session key the caller may hand on, refreshing the owner's own copy first when only recovery history opens it. */
export async function readOwnTransferableSessionKey(params: Omit<OwnSessionKeyParams, 'session'> & Readonly<{
    session: ServedSessionKeyRow | null;
}>): ReturnType<typeof readTransferableSessionKey> {
    const { session, ...request } = params;
    const { encryption } = params.authority.context;
    const key = await readTransferableSessionKey({ session, encryption });
    if (key || !session) return key;
    const copy = await resolveOwnCurrentSessionCopy({ ...request, session });
    return copy ? await readTransferableSessionKey({ session: { ...session, dataEncryptionKey: copy }, encryption }) : null;
}
