import type { OwnServerDeploymentImageReference } from '@/deployments/targets/ownServer/releaseRetention';
import { normalizeNativeComposePlatform } from '@/daemon/local/services/launch/nativeComposeImageIdentity';

export const storageDockerImageKey = (image: Readonly<{ configDigest: string; platform: string }>) =>
    JSON.stringify([image.configDigest, normalizeNativeComposePlatform(image.platform)]);

/** One ownership decision for the read projection and the native prune owner.
 * Native container use and identity are supplied by their observation owners. */
export function createStorageDockerImageCustody(projection: Readonly<{
    protectedImages: readonly OwnServerDeploymentImageReference[];
    expiredImages: readonly OwnServerDeploymentImageReference[];
}>) {
    const protectedKeys = new Set(projection.protectedImages.map(row => storageDockerImageKey(row.image)));
    const eligibleKeys = new Set(projection.expiredImages.map(row => storageDockerImageKey(row.image)));
    const proofByReference = new Map(projection.expiredImages.flatMap(row =>
        [[row.ownedTag, row], [row.activationRef, row]] as const));
    return { protectedKeys, proofByReference,
        permits(image: Readonly<{ nativeId: string; variants: readonly Readonly<{ configDigest: string; platform: string }>[];
            repoTags: readonly string[]; repoDigests: readonly string[] }>): boolean {
            const keys = image.variants.map(storageDockerImageKey);
            if (!image.repoTags.length || !keys.length || keys.some(key => protectedKeys.has(key) || !eligibleKeys.has(key))) return false;
            const derivedDigests = new Set<string>();
            for (const tag of image.repoTags) {
                const proof = proofByReference.get(tag);
                if (!proof) return false;
                // Docker's containerd store projects repo@manifest for each
                // tag. Actual digest aliases also appear in RepoTags and fail
                // the exact receipt-tag check above.
                if (image.nativeId === proof.image.manifestDigest) {
                    derivedDigests.add(`${tag.slice(0, tag.lastIndexOf(':'))}@${image.nativeId}`);
                }
            }
            return image.repoDigests.every(digest => derivedDigests.has(digest));
        },
    };
}
