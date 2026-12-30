import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { clearRecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { openAdmittedSessionOwnerMetadataEnvelopeV1, sessionKeyAgreesWithOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { StoredSessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { isTokenOnlyAuthCredentials, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import type { Encryption } from './encryption';

export type OwnerMetadataEncryption = Partial<Pick<Encryption,
    'copyCurrentAccountContentRoot' | 'createAccountContentHistoryReader'>>;

export type ServedOwnerMetadataInput = Readonly<{
    envelope: unknown;
    credentials: AuthCredentials | null | undefined;
    encryption: OwnerMetadataEncryption | null;
    signal?: AbortSignal;
}>;

/** Return the opened record only when it names this Session and its served key. */
export async function openBoundSessionOwnerMetadata(
    input: ServedOwnerMetadataInput & Readonly<{
        sessionId: string;
        key: Readonly<{ sessionDataKey: Uint8Array; authoredBy?: 'account'; metadataLayoutVersion?: unknown }>;
    }>,
) {
    const owner = await openOwnSessionOwnerMetadata(input);
    return owner?.sessionId === input.sessionId && Boolean(owner.sessionKeyDigest)
        && sessionKeyAgreesWithOwnerMetadataV1(owner, input.sessionId, input.key.sessionDataKey, input.key) ? owner : null;
}

export async function servedSessionKeyMatchesOwnRecord(input: Parameters<typeof openBoundSessionOwnerMetadata>[0]): Promise<boolean> {
    return await openBoundSessionOwnerMetadata(input) !== null;
}

/** Opens the owner record with the Account's current and predecessor material. */
export async function openOwnSessionOwnerMetadata({ envelope, credentials, encryption, signal }: ServedOwnerMetadataInput) {
    const parsed = StoredSessionOwnerMetadataEnvelopeV1Schema.safeParse(envelope);
    if (!parsed.success || parsed.data.t !== 'encrypted' || !credentials) return null;
    const contentRoot = await encryption?.copyCurrentAccountContentRoot?.();
    try {
        signal?.throwIfAborted();
        const material = !parsed.data.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)
            // A token alone, as in an Embed, opens nothing. A device with only the current key goes on to the kept earlier keys.
            ? isTokenOnlyAuthCredentials(credentials) ? null : resolveAccountScopedCryptoMaterialFromCredentials(credentials, true, true)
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
