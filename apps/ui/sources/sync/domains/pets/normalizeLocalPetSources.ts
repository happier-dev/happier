import type {
    DiscoveredPetPackageV1,
    ImportedLocalPetPackageV1,
} from '@happier-dev/protocol/pets/daemonRpc';

import type { LocalPetDaemonTarget, LocalPetSourceMetadata } from './localPetSourceTypes';

type LocalPetSourceCandidate = DiscoveredPetPackageV1 | ImportedLocalPetPackageV1;

function isLocalPetSourceCandidate(
    pet: LocalPetSourceCandidate,
): pet is LocalPetSourceCandidate & { kind: LocalPetSourceMetadata['kind'] } {
    return pet.kind === 'detectedCodexHome' || pet.kind === 'happierManagedLocal';
}

export function normalizeLocalPetSourceMetadata(
    pets: readonly LocalPetSourceCandidate[],
    daemonTarget: LocalPetDaemonTarget,
): LocalPetSourceMetadata[] {
    return pets
        .filter(isLocalPetSourceCandidate)
        .map((pet) => ({
            sourceKey: pet.sourceKey,
            kind: pet.kind,
            displayName: pet.displayName,
            petId: pet.petId,
            mediaType: pet.mediaType,
            spriteVersionNumber: pet.manifest.spriteVersionNumber,
            digest: pet.digest ?? null,
            sizeBytes: pet.sizeBytes ?? null,
            daemonTarget,
        }));
}

type LocalPetAddress = Pick<LocalPetSourceMetadata, 'daemonTarget' | 'sourceKey'>;

export function makeLocalPetCatalogKey({ daemonTarget, sourceKey }: LocalPetAddress): string {
    return JSON.stringify([daemonTarget.serverId, daemonTarget.machineId, sourceKey]);
}

export function resolveLocalPetCatalogKey(
    sources: Readonly<Record<string, LocalPetSourceMetadata>>,
    source: LocalPetAddress,
): string {
    const key = makeLocalPetCatalogKey(source);
    // Keep an installed version's unqualified selection tied to its recorded Machine.
    const retainedSource = sources[source.sourceKey];
    return retainedSource && makeLocalPetCatalogKey(retainedSource) === key ? source.sourceKey : key;
}
