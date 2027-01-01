import { openArtifactManagerRevisionPartV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { openArtifactSealedHeaderV1, sealArtifactHeaderForV1, type ArtifactSealedForV1 } from '@happier-dev/protocol/artifacts/artifactSealedForV1';

import type { OpenedArtifactForSealingV1 } from '@happier-dev/protocol/artifacts/artifactRecipientKeyPreparationV1';

import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';

/** Opens an encrypted Artifact header as this item's own. Null when it can't be opened or belongs to another item. */
export async function openSealedArtifactHeader(codec: Pick<ArtifactEncryption, 'decryptHeaderRaw'>, artifactId: string, ciphertext: string) {
    return openArtifactSealedHeaderV1(await codec.decryptHeaderRaw(ciphertext), artifactId);
}

/** What the item says about itself, opened with exactly the keys that a delivery would seal. */
export async function openArtifactForSealing(dataKey: Uint8Array, provenanceDataKey: Uint8Array | null | undefined,
    stored: Readonly<{ id: string; header: string; provenance?: string | null; bodyVersion?: number }>): Promise<OpenedArtifactForSealingV1 | null> {
    const opened = await openSealedArtifactHeader(new ArtifactEncryption(dataKey), stored.id, stored.header);
    if (!opened) return null;
    const managers = provenanceDataKey ? new ArtifactEncryption(provenanceDataKey) : undefined;
    const privateDetails = managers && stored.bodyVersion !== undefined
        ? await openArtifactManagerRevisionPartV1({ mode: 'e2ee', artifactId: stored.id, bodyVersion: stored.bodyVersion,
            provenance: stored.provenance, openManagers: value => managers.decryptHeaderRaw(value) }) : null;
    return { ...opened, privateDetails };
}

/** `kept` is what the stored header said, so a save carries on whose item it is and which Team it was created for. */
export function sealArtifactHeader(codec: Pick<ArtifactEncryption, 'encryptHeader'>, artifactId: string,
    header: Readonly<Record<string, unknown>>, kept?: Partial<ArtifactSealedForV1> | null): Promise<string> {
    return codec.encryptHeader(sealArtifactHeaderForV1(header, { ...kept, artifactId }));
}
