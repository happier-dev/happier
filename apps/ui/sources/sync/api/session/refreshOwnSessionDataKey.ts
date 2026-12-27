import tweetnacl from 'tweetnacl';
import { ENCRYPTED_DATA_KEY_V1_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { clearRecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { openAdmittedSessionOwnerMetadataEnvelopeV1, sessionKeyAgreesWithOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { isOpenedSessionMetadataV1, StoredSessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { refreshOwnResourceKeyCopyV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { readAccountResourceSealRecipient } from '@/sync/api/account/readAccountResourceSealRecipient';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { readOpenedSessionKeyAuthorship, readTransferableSessionKey, type ServedSessionKeyRow, type TransferableSessionKey } from '@/sync/encryption/readTransferableSessionDataKey';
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

type OwnerMetadataEncryption = Pick<NonNullable<ServerAccountRequestAuthority['context']['encryption']>, 'copyCurrentAccountContentRoot'>
    & Partial<Pick<NonNullable<ServerAccountRequestAuthority['context']['encryption']>, 'createAccountContentHistoryReader'>>;

type ServedOwnerMetadataInput = Readonly<{
    envelope: unknown;
    credentials: AuthCredentials | null | undefined;
    encryption: OwnerMetadataEncryption | null;
    signal?: AbortSignal;
}>;

/** Opens the owner record with the Account's current and predecessor material before a transfer. */
export async function openOwnSessionOwnerMetadata({ envelope, credentials, encryption, signal }: ServedOwnerMetadataInput) {
    const parsed = StoredSessionOwnerMetadataEnvelopeV1Schema.safeParse(envelope);
    if (!parsed.success || parsed.data.t !== 'encrypted' || !credentials) return null;
    const contentRoot = await encryption?.copyCurrentAccountContentRoot();
    try {
        signal?.throwIfAborted();
        const material = !parsed.data.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)
            ? resolveAccountScopedCryptoMaterialFromCredentials(credentials)
            : contentRoot ? { type: 'contentRoot' as const, contentRoot } : null;
        const input = { accountMode: 'e2ee' as const, envelope: parsed.data, material };
        const opened = openAdmittedSessionOwnerMetadataEnvelopeV1(input);
        if (opened.ok) return opened.ownerMetadata;
        const history = await encryption?.createAccountContentHistoryReader?.(signal)?.();
        try {
            signal?.throwIfAborted();
            if (!history || !contentRoot) return null;
            const retained = openAdmittedSessionOwnerMetadataEnvelopeV1({ ...input,
                material: { type: 'contentRoot', contentRoot }, predecessorHistory: history, currentAlreadyTried: true });
            return retained.ok ? retained.ownerMetadata : null;
        } finally {
            clearRecoverySelectedResealHistory(history);
        }
    } finally {
        contentRoot?.fill(0);
    }
}

type ServedSessionKeyProvenance = Readonly<{ authoredBy?: 'account'; metadataLayoutVersion?: unknown }>;

export async function sessionDataKeyAgreesWithServedOwnerMetadata(params: ServedOwnerMetadataInput & ServedSessionKeyProvenance & Readonly<{
    sessionId: string;
    dataKey: Uint8Array;
}>): Promise<boolean> {
    return sessionKeyAgreesWithOwnerMetadataV1(await openOwnSessionOwnerMetadata(params), params.sessionId, params.dataKey, params);
}

/** The Session key the caller may hand on, refreshing the owner's own copy first when only recovery history opens it. */
export async function readOwnTransferableSessionKey(params: Omit<OwnSessionKeyParams, 'session'> & Readonly<{
    session: ServedSessionKeyRow | null;
}>): Promise<(TransferableSessionKey & Readonly<{ ownerMetadata: Awaited<ReturnType<typeof openOwnSessionOwnerMetadata>> }>) | null> {
    const { session, ...request } = params;
    const { encryption, credentials } = params.authority.context;
    if (!session) return null;
    let key = await readTransferableSessionKey({ session, encryption });
    if (!key) {
        const copy = await resolveOwnCurrentSessionCopy({ ...request, session });
        key = copy ? await readTransferableSessionKey({ session: { ...session, dataEncryptionKey: copy }, encryption }) : null;
    }
    if (!key) return null;
    const ownerMetadata = await openOwnSessionOwnerMetadata({ credentials, encryption, envelope: session.ownerMetadata, signal: params.signal });
    if (sessionKeyAgreesWithOwnerMetadataV1(ownerMetadata, params.sessionId, key.dataKey, {
        metadataLayoutVersion: session.metadataLayoutVersion, authoredBy: readOpenedSessionKeyAuthorship(key.envelope),
    })) return { ...key, ownerMetadata };
    key.dataKey.fill(0);
    return null;
}
