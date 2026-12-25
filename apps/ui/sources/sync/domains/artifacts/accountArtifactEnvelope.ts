import {
    decodePlainArtifactBody, decodePlainArtifactHeaderRaw, decodePlainArtifactProvenance, projectArtifactRevisionProvenance,
} from './normalizePlainArtifactRow';
import { artifactDataKeyOpeningPurposesV1, isArtifactAuthoredByOwnKeyCopyV1, PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1, type ArtifactDataKeyPurposeV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ArtifactBodyEnvelopeV1Schema, ArtifactPrivateRevisionMetadataV1Schema, type ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, isPlainArtifactDataKeyMarker } from '@happier-dev/protocol/storage/artifactStoredContent';

import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { createResourceDataKey, openResourceDataKey, type ResourceDataKeySealer } from '@/sync/encryption/resourceDataKey';

import type { ArtifactBody, ArtifactHeader } from './artifactTypes';

export type AccountArtifactStorageMode = 'plain' | 'e2ee';

/**
 * The established generic Artifact transport representation. Consumers own
 * their logical payload schema; this owner supplies only plain/E2EE wrapping.
 */
export type AccountArtifactStoredEnvelope = Readonly<{
    header: string;
    body: string;
    dataEncryptionKey: string;
    provenance?: string | null;
    provenanceDataEncryptionKey?: string | null;
}>;

/** Private metadata has its own random key; content/public-link keys never open it. */
export async function sealArtifactPrivateRevisionMetadata(input: Readonly<{
    mode: AccountArtifactStorageMode; artifactId: string; bodyVersion: number;
    provenance: ArtifactRevisionProvenanceV1; dataKey?: Uint8Array | null;
}>): Promise<string> {
    const metadata = ArtifactPrivateRevisionMetadataV1Schema.parse({ v: 1, artifactId: input.artifactId,
        bodyVersion: input.bodyVersion, provenance: input.provenance });
    if (input.mode === 'plain') return encodePlainArtifactStoredContent(metadata);
    if (!input.dataKey) throw new Error('Artifact private metadata key is unavailable');
    return new ArtifactEncryption(input.dataKey).encryptHeader(metadata);
}

export async function openArtifactPrivateRevisionMetadata(input: Readonly<{
    mode: AccountArtifactStorageMode; artifactId: string; bodyVersion: number;
    provenance?: string | null; dataKey?: Uint8Array | null;
}>): Promise<ArtifactRevisionProvenanceV1 | undefined> {
    if (input.mode === 'plain') return decodePlainArtifactProvenance(input);
    if (input.provenance === null || input.provenance === undefined) return undefined;
    if (!input.dataKey) throw new Error('Artifact private metadata key is unavailable');
    const opened = await new ArtifactEncryption(input.dataKey).decryptHeaderRaw(input.provenance);
    return projectArtifactRevisionProvenance({ ...input, opened });
}

export type AccountArtifactEnvelopeKeySealer = ResourceDataKeySealer;
export type AccountArtifactEnvelopeKeyOpener = (encryptedDataKey: string, purpose: ArtifactDataKeyPurposeV1) => Promise<Uint8Array | null>;

/**
 * Produces exactly the existing generic Artifact create envelope. It adds no
 * plugin-specific encryption, persisted key, or transition participant.
 */
export async function createAccountArtifactStoredEnvelope(input: Readonly<{
    mode: AccountArtifactStorageMode;
    header: ArtifactHeader;
    body: ArtifactBody;
    encryptDataEncryptionKey?: AccountArtifactEnvelopeKeySealer;
}>): Promise<AccountArtifactStoredEnvelope | null> {
    try {
        const body = ArtifactBodyEnvelopeV1Schema.parse(input.body);
        if (input.mode === 'plain') {
            return Object.freeze({
                header: encodePlainArtifactStoredContent(input.header),
                body: encodePlainArtifactStoredContent(body),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            });
        }
        const key = await createResourceDataKey(input);
        if (key?.mode !== 'e2ee') return null;
        const artifactEncryption = new ArtifactEncryption(key.dataKey);
        return Object.freeze({
            header: await artifactEncryption.encryptHeader(input.header),
            body: await artifactEncryption.encryptBody(body),
            dataEncryptionKey: key.dataEncryptionKey,
        });
    } catch {
        return null;
    }
}

/**
 * Opens exactly the current generic Artifact representation for the Account's
 * already-authoritative persisted mode. A marker/mode mismatch is unavailable,
 * never silently reinterpreted as the other representation.
 */
export async function openAccountArtifactStoredEnvelope(input: Readonly<{
    mode: AccountArtifactStorageMode;
    envelope: AccountArtifactStoredEnvelope;
    decryptDataEncryptionKey?: AccountArtifactEnvelopeKeyOpener;
}>): Promise<Readonly<{ header: ArtifactHeader; body: ArtifactBody; authoredBy?: 'account' }> | null> {
    try {
        const isPlain = isPlainArtifactDataKeyMarker(input.envelope.dataEncryptionKey);
        if (input.mode === 'plain') {
            if (!isPlain) return null;
            const header = decodePlainArtifactHeaderRaw(input.envelope.header) as ArtifactHeader;
            const body = decodePlainArtifactBody(input.envelope.body);
            return Object.freeze({ header, body });
        }
        if (isPlain) return null;
        const { decryptDataEncryptionKey } = input;
        if (!decryptDataEncryptionKey) return null;
        // Every caller opens a plugin archive; both archive kinds are sealed for the same purpose.
        for (const purpose of artifactDataKeyOpeningPurposesV1(PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1)) {
            const key = await openResourceDataKey({ mode: input.mode, dataEncryptionKey: input.envelope.dataEncryptionKey,
                decryptDataEncryptionKey: envelope => decryptDataEncryptionKey(envelope, purpose) });
            if (key?.mode !== 'e2ee') continue;
            const artifactEncryption = new ArtifactEncryption(key.dataKey);
            const [header, body] = await Promise.all([
                artifactEncryption.decryptHeader(input.envelope.header),
                artifactEncryption.decryptBody(input.envelope.body),
            ]);
            return header && body ? Object.freeze({ header, body,
                ...(key.authoredBy && isArtifactAuthoredByOwnKeyCopyV1(purpose, header) ? { authoredBy: key.authoredBy } : {}) }) : null;
        }
        return null;
    } catch {
        return null;
    }
}
