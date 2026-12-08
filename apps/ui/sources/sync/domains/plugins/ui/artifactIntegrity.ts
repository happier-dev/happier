import {
    computePluginUiArtifactSha256DigestV1 as computeBytesDigest,
    computePluginUiArtifactFileSetSha256DigestV1 as computeFileSetDigest,
    type PluginUiArtifactDigestV1,
    type PluginUiArtifactFileSetEntryV1,
} from '@happier-dev/protocol/plugins/ui';
import { digest, hasPlatformDigest } from '@/platform/digest';

const sha256Bytes = (bytes: Uint8Array) => digest('SHA-256', bytes);

export async function computePluginUiArtifactSha256Digest(bytes: Uint8Array): Promise<PluginUiArtifactDigestV1> {
    return hasPlatformDigest() ? computeBytesDigest(bytes, sha256Bytes) : computeBytesDigest(bytes);
}

export async function computePluginUiArtifactFileSetSha256Digest(files: readonly PluginUiArtifactFileSetEntryV1[]): Promise<PluginUiArtifactDigestV1> {
    return hasPlatformDigest() ? computeFileSetDigest(files, sha256Bytes) : computeFileSetDigest(files);
}
