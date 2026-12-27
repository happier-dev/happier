import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { ENCRYPTED_DATA_KEY_V1_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { readSessionKeyBoundSharedMetadataV1, type SessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { decodeBase64 } from '@/encryption/base64';
import type { ScopedRpcSessionEncryptionContext } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import { AES256Encryption } from './encryptor';

export type TransferableSessionKey = Readonly<{
    envelope: string;
    dataKey: Uint8Array;
    sharedMetadata: SessionSharedMetadataV1;
}>;

export type ServedSessionKeyRow = Readonly<{
    dataEncryptionKey?: unknown;
    metadata?: unknown;
    metadataLayoutVersion?: unknown;
    effectiveAccess?: unknown;
    share?: unknown;
    /** Only the Session's owner is served this. */
    ownerMetadata?: unknown;
}>;

/**
 * The served Session's strict layout-1 shared metadata, or null when the opened key isn't its key. The Home names the key, so this is what proves it is this Session's rather
 * than another resource's (Saved Secret, Workflow, Machine). Every app path that reseals a
 * Home-served Session key to someone else asks this first.
 */
export async function openSessionKeyBoundSharedMetadata(params: Readonly<{
    key: Uint8Array;
    /** The served Session's encrypted shared metadata and its layout. */
    metadata: unknown;
    metadataLayoutVersion: unknown;
}>): Promise<SessionSharedMetadataV1 | null> {
    if (typeof params.metadata !== 'string') return null;
    let decryptedMetadata: unknown;
    try {
        [decryptedMetadata] = await new AES256Encryption(params.key).decrypt([decodeBase64(params.metadata, 'base64')]);
    } catch {
        return null;
    }
    return readSessionKeyBoundSharedMetadataV1({
        metadataLayoutVersion: params.metadataLayoutVersion,
        decryptedMetadata,
    });
}

/**
 * Opens only the caller's standalone Session envelope, and only when the key is bound to the
 * served Session's metadata. Account fallback material is never transferable to another Account
 * or a public link. The metadata that proves the key also carries the Session's share statement.
 */
export async function readTransferableSessionKey(params: Readonly<{
    /** The served Session row: the caller's key envelope, encrypted shared metadata and layout. */
    session: ServedSessionKeyRow | null;
    encryption: Pick<ScopedRpcSessionEncryptionContext, 'decryptEncryptionKey'> | null;
}>): Promise<TransferableSessionKey | null> {
    const envelope = params.session?.dataEncryptionKey;
    const metadata = params.session?.metadata;
    if (typeof envelope !== 'string' || !envelope || typeof metadata !== 'string' || !params.encryption) return null;
    const key = await params.encryption.decryptEncryptionKey(envelope, { dataKeyPurpose: 'session', workClass: 'interactive', currentDataKeyOnly: true });
    if (key?.byteLength !== ENCRYPTED_DATA_KEY_V1_BYTES) return null;
    const sharedMetadata = await openSessionKeyBoundSharedMetadata({
        key,
        metadata,
        metadataLayoutVersion: params.session?.metadataLayoutVersion,
    });
    return sharedMetadata ? { envelope, dataKey: key, sharedMetadata } : null;
}

export async function readTransferableSessionDataKey(params: Parameters<typeof readTransferableSessionKey>[0]): Promise<Uint8Array | null> {
    return (await readTransferableSessionKey(params))?.dataKey ?? null;
}

/** Provenance of an envelope that has opened successfully. */
export function readOpenedSessionKeyAuthorship(envelope: unknown): 'account' | undefined {
    return typeof envelope === 'string' && readEncryptedDataKeyEnvelopeV1Base64Tag(envelope) === ENCRYPTED_DATA_KEY_SELF_TAG
        ? 'account' : undefined;
}
