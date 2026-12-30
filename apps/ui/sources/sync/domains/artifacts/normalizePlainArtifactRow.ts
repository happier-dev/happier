import { ArtifactBodyEnvelopeV1StoredSchema, readArtifactBodySavedByV1, ArtifactPrivateRevisionMetadataV1StoredSchema, type ArtifactBodyEnvelopeV1, type ArtifactBodyV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { ArtifactPublicAudienceV1ReadSchema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { artifactKindRequiresTextBodyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { HappyError } from '@/utils/errors/errors';
import { projectArtifactOwnerFacts, readArtifactOwnerKey } from './artifactOwnerAccess';
import type { Artifact, ArtifactHeader, DecryptedArtifact } from './artifactTypes';
import { projectArtifactHeaderForDisplay } from './projectArtifactHeaderForDisplay';

export function decodePlainArtifactHeaderRaw(value: string): Readonly<Record<string, unknown>> {
    const decoded = decodePlainArtifactStoredContent(value);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
        throw new Error('Invalid plaintext artifact header');
    }
    return decoded as Readonly<Record<string, unknown>>;
}

export function decodePlainArtifactHeader(value: string): ArtifactHeader {
    return projectArtifactHeaderForDisplay(decodePlainArtifactHeaderRaw(value));
}

export function decodePlainArtifactBody(value: string): ArtifactBodyEnvelopeV1 {
    const decoded = decodePlainArtifactStoredContent(value);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
        throw new Error('Invalid plaintext artifact body');
    }
    return ArtifactBodyEnvelopeV1StoredSchema.parse(decoded);
}

export function requireArtifactBodyKind(header: Readonly<Record<string, unknown>>, body: ArtifactBodyV1 | null): void {
    if (body !== null && typeof body !== 'string' && artifactKindRequiresTextBodyV1(header.kind)) {
        throw new HappyError('This Artifact kind requires text content', false, { code: 'artifact_invalid_body' });
    }
}

export function artifactStorageIdentity(artifact: Pick<Artifact, 'dataEncryptionKey' | 'provenanceDataEncryptionKey' | 'header'>) {
    return { contentKeyEnvelope: artifact.dataEncryptionKey,
        provenanceKeyEnvelope: artifact.provenanceDataEncryptionKey ?? null, header: artifact.header };
}

export function artifactAccessProjection(artifact: Pick<Artifact, 'dataEncryptionKey' | 'provenanceDataEncryptionKey' | 'header'>
    & Partial<Pick<Artifact, 'kind' | 'kindHint' | 'access' | 'owner' | 'ownerAccountId' | 'canManageGrants' | 'canDelete' | 'storedSizeBytes' | 'ownerDisplayName' | 'sharedTeamIds' | 'publicAudience' | 'sharedWithOthers' | 'hasOpenDesignPreviewLink' | 'hasOpenLinkedPublication' | 'bodyWrittenBy'>>, previous?: DecryptedArtifact) {
    const identity = previous?.storageIdentity;
    return { kind: artifact.kind, ...(Object.hasOwn(artifact, 'kindHint') ? { kindHint: artifact.kindHint } : {}),
        access: artifact.access, ...projectArtifactOwnerFacts(artifact),
        ...(artifact.storedSizeBytes === undefined ? {} : { storedSizeBytes: artifact.storedSizeBytes }),
        ...(artifact.ownerDisplayName === undefined ? {} : { ownerDisplayName: artifact.ownerDisplayName }),
        ...(artifact.sharedTeamIds === undefined ? {} : { sharedTeamIds: artifact.sharedTeamIds }),
        ...(artifact.bodyWrittenBy === undefined ? {} : { bodyWrittenBy: artifact.bodyWrittenBy }),
        publicAudience: ArtifactPublicAudienceV1ReadSchema.parse(artifact.publicAudience),
        sharedWithOthers: artifact.sharedWithOthers,
        hasOpenDesignPreviewLink: artifact.hasOpenDesignPreviewLink,
        hasOpenLinkedPublication: artifact.hasOpenLinkedPublication,
        storageIdentity: identity?.contentKeyEnvelope === artifact.dataEncryptionKey
            && identity.provenanceKeyEnvelope === (artifact.provenanceDataEncryptionKey ?? null)
            && identity.header === artifact.header ? identity : artifactStorageIdentity(artifact) };
}

type ArtifactRow = Pick<Artifact, 'id' | 'header' | 'headerVersion' | 'body' | 'bodyVersion' | 'dataEncryptionKey'
    | 'provenance' | 'provenanceDataEncryptionKey' | 'seq' | 'createdAt' | 'updatedAt'>;

export function projectArtifactRevisionProvenance(params: Readonly<{
    artifactId: string;
    bodyVersion: number;
    opened: unknown;
}>) {
    const metadata = ArtifactPrivateRevisionMetadataV1StoredSchema.parse(params.opened);
    if (metadata.artifactId !== params.artifactId || metadata.bodyVersion !== params.bodyVersion) {
        throw new Error('Artifact private metadata identity mismatch');
    }
    return metadata.provenance;
}

export function decodePlainArtifactProvenance(params: Readonly<{
    artifactId: string;
    bodyVersion?: number;
    provenance?: string | null;
}>) {
    if (params.provenance == null) return undefined;
    if (params.bodyVersion == null) throw new Error('Artifact private metadata revision is unavailable');
    return projectArtifactRevisionProvenance({
        artifactId: params.artifactId,
        bodyVersion: params.bodyVersion,
        opened: decodePlainArtifactStoredContent(params.provenance),
    });
}

/** Opens an admitted plain row. Callers retain their inventory/list and locked-view policy. */
export function normalizePlainArtifactRow(artifact: ArtifactRow & Partial<Artifact>, options: Readonly<{
    includeBody?: boolean;
    includeProvenance?: boolean;
    previous?: DecryptedArtifact;
    retainedHeader?: Readonly<{ rawHeader: Readonly<Record<string, unknown>>; header: ArtifactHeader }> | null;
}> = {}): DecryptedArtifact {
    const rawHeader = options.retainedHeader?.rawHeader ?? decodePlainArtifactHeaderRaw(artifact.header);
    const header = options.retainedHeader?.header ?? projectArtifactHeaderForDisplay(rawHeader);
    const envelope = options.includeBody !== false && artifact.body ? decodePlainArtifactBody(artifact.body) : undefined;
    const body = envelope ? envelope.body : options.includeBody === true ? null : undefined;
    const bodySavedBy = readArtifactBodySavedByV1(envelope, artifact.owner);
    if (options.includeBody !== false) requireArtifactBodyKind(rawHeader, body ?? null);
    const provenance = options.includeProvenance === false ? {} : {
        provenance: decodePlainArtifactProvenance({
            artifactId: artifact.id, bodyVersion: artifact.bodyVersion, provenance: artifact.provenance,
        }),
    };
    return {
        id: artifact.id,
        header,
        rawHeader,
        title: header.title,
        sessions: options.previous?.header === header ? options.previous.sessions : header.sessions,
        draft: header.draft,
        body,
        ...(bodySavedBy ? { bodySavedBy } : {}),
        ...provenance,
        headerVersion: artifact.headerVersion,
        bodyVersion: artifact.bodyVersion,
        seq: artifact.seq,
        createdAt: artifact.createdAt,
        updatedAt: artifact.updatedAt,
        isDecrypted: true,
        storageMode: 'plain',
        ...(readArtifactOwnerKey(artifact) !== undefined && artifact.access !== undefined
            ? artifactAccessProjection(artifact, options.previous)
            : { storageIdentity: artifactStorageIdentity(artifact) }),
    };
}
