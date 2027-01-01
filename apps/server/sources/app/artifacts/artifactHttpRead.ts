import * as privacyKit from 'privacy-kit';
import type { ArtifactForCaller, ArtifactPublicLinkReadFacts } from './artifactAccessService';

type ArtifactHttpByteField = 'header' | 'body' | 'dataEncryptionKey' | 'provenance' | 'provenanceDataEncryptionKey';

export function projectArtifactHttpAuthority(artifact: Pick<ArtifactForCaller, 'owner' | 'access' | 'canManageGrants' | 'canDelete'>) {
    return artifact.owner.kind === 'team' ? { owner: artifact.owner, access: artifact.access,
        canManageGrants: artifact.canManageGrants, canDelete: artifact.canDelete }
        : { ownerAccountId: artifact.owner.accountId, access: artifact.access };
}

type ArtifactHttpReadInput = Omit<ArtifactForCaller, ArtifactHttpByteField>
    & Record<Exclude<ArtifactHttpByteField, 'provenance' | 'provenanceDataEncryptionKey'>, Uint8Array>
    & Record<'provenance' | 'provenanceDataEncryptionKey', Uint8Array | null>
    & ArtifactPublicLinkReadFacts & Readonly<{ sharedWithOthers?: boolean }>;

/** Reads and create acknowledgements project the same caller-authorized bytes and exposure facts. */
export function projectArtifactHttpRead(artifact: ArtifactHttpReadInput) {
    return { ...projectArtifactHttpHeaderRead(artifact), body: privacyKit.encodeBase64(artifact.body) };
}

export function projectArtifactHttpHeaderRead(artifact: Omit<ArtifactHttpReadInput, 'body'>) {
    return {
        ...(artifact.ownerDisplayName === undefined ? {} : { ownerDisplayName: artifact.ownerDisplayName }),
        id: artifact.id, kind: artifact.kind, ...(artifact.kindHint === undefined ? {} : { kindHint: artifact.kindHint }), ...projectArtifactHttpAuthority(artifact), encryptionMode: artifact.encryptionMode,
        ...(artifact.owner.kind === 'account' && artifact.encryptionMode === 'e2ee' ? { canManageGrants: artifact.canManageGrants } : {}),
        header: privacyKit.encodeBase64(artifact.header), headerVersion: artifact.headerVersion,
        bodyVersion: artifact.bodyVersion, publicAudience: artifact.publicAudience,
        ...(artifact.sharedWithOthers === undefined ? {} : { sharedWithOthers: artifact.sharedWithOthers }),
        ...(artifact.hasOpenDesignPreviewLink === undefined ? {} : { hasOpenDesignPreviewLink: artifact.hasOpenDesignPreviewLink }),
        ...(artifact.hasOpenLinkedPublication === undefined ? {} : { hasOpenLinkedPublication: artifact.hasOpenLinkedPublication }),
        ...(artifact.sharedTeamIds === undefined ? {} : { sharedTeamIds: [...artifact.sharedTeamIds] }),
        provenance: artifact.provenance ? privacyKit.encodeBase64(artifact.provenance) : null,
        provenanceDataEncryptionKey: artifact.provenanceDataEncryptionKey ? privacyKit.encodeBase64(artifact.provenanceDataEncryptionKey) : null,
        dataEncryptionKey: privacyKit.encodeBase64(artifact.dataEncryptionKey), seq: artifact.seq,
        createdAt: artifact.createdAt.getTime(), updatedAt: artifact.updatedAt.getTime(),
        ...(artifact.bodyWrittenBy === undefined ? {} : { bodyWrittenBy: artifact.bodyWrittenBy }),
    };
}
