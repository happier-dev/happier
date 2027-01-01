import { decodePlainArtifactBody, decodePlainArtifactHeaderRaw } from './normalizePlainArtifactRow';
import { artifactDataKeyOpeningPurposesV1, isArtifactAuthoredByOwnKeyCopyV1, PLUGIN_UI_ARTIFACT_ARCHIVE_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ArtifactBodyEnvelopeV1Schema, type ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { openArtifactPrivateRevisionMetadata as openDetails, openArtifactReadDetailsV1, openArtifactRevisionFrameV1 as openFrame,
    sealArtifactPrivateRevisionMetadata as sealDetails, sealArtifactRevisionFrameV1 as sealFrame, type PlainArtifactRevisionFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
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

type ArtifactDetailsKeys = Readonly<{
    mode: AccountArtifactStorageMode;
    artifactId: string;
    bodyVersion: number;
    dataKey?: Uint8Array | null;
    contentDataKey?: Uint8Array | null;
}>;

function detailsSealing({ mode, dataKey, contentDataKey }: Pick<ArtifactDetailsKeys, 'mode' | 'dataKey' | 'contentDataKey'>) {
    const managers = dataKey ? new ArtifactEncryption(dataKey) : undefined;
    const readers = contentDataKey ? new ArtifactEncryption(contentDataKey) : undefined;
    return { mode, sealManagers: managers && ((value: Readonly<Record<string, unknown>>) => managers.encryptHeader(value)),
        sealReaders: readers && ((value: Readonly<Record<string, unknown>>) => readers.encryptHeader(value)) };
}

function detailsOpening({ mode, artifactId, bodyVersion, dataKey, contentDataKey }: ArtifactDetailsKeys) {
    const managers = dataKey ? new ArtifactEncryption(dataKey) : undefined;
    const readers = contentDataKey ? new ArtifactEncryption(contentDataKey) : undefined;
    return { mode, artifactId, bodyVersion, openManagers: managers && ((value: string) => managers.decryptHeaderRaw(value)),
        openReaders: readers && ((value: string) => readers.decryptHeaderRaw(value)) };
}

export async function sealArtifactPrivateRevisionMetadata(input: ArtifactDetailsKeys & Readonly<{
    provenance: ArtifactRevisionProvenanceV1;
    writeManagers?: boolean;
}>): Promise<string | null> {
    return sealDetails({ ...input, ...detailsSealing(input) });
}

export async function openArtifactPrivateRevisionMetadata(input: ArtifactDetailsKeys & Readonly<{
    provenance?: string | null;
}>): Promise<ArtifactRevisionProvenanceV1 | undefined> {
    return openDetails({ provenance: input.provenance, ...detailsOpening(input) });
}

/** The details for their reader, and whether all of them came and opened. */
export async function openArtifactReadDetails(input: ArtifactDetailsKeys & Pick<Parameters<typeof openArtifactReadDetailsV1>[0], 'provenance' | 'reader'>) {
    return openArtifactReadDetailsV1({ provenance: input.provenance, reader: input.reader, ...detailsOpening(input) });
}

/** The parts exactly as stored, for a change of the Account's encryption. */
export async function openArtifactRevisionFrame(input: ArtifactDetailsKeys & Readonly<{ provenance?: string | null }>) {
    return openFrame({ provenance: input.provenance, ...detailsOpening(input) });
}

export async function sealArtifactRevisionFrame(input: Omit<ArtifactDetailsKeys, 'artifactId' | 'bodyVersion'> & Readonly<{ frame: PlainArtifactRevisionFrameV1 | undefined }>) {
    return input.frame ? sealFrame({ frame: input.frame, ...detailsSealing(input) }) : null;
}

export type AccountArtifactEnvelopeKeySealer = ResourceDataKeySealer;
export type AccountArtifactEnvelopeKeyOpener = (encryptedDataKey: string, purpose: 'plugin-archive' | 'artifact') => Promise<Uint8Array | null>;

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
