import {
    PluginUiArtifactDigestV1Schema,
    verifyPluginUiArtifactFileSetIntegrityV1,
} from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { sha256Bytes } from '@/utils/crypto/sha256Bytes';
import type { StartHostedWebStaticAssetServerInput } from './server';

export const verifyHostedWebStaticAssetArtifact: StartHostedWebStaticAssetServerInput['verifyArtifact'] = async (input) => {
    const digest = PluginUiArtifactDigestV1Schema.safeParse(input.digest);
    if (!digest.success) {
        return { ok: false, reasonCode: 'digest_invalid' };
    }
    const result = await verifyPluginUiArtifactFileSetIntegrityV1({
        files: input.files,
        integrity: {
            digest: digest.data,
            pluginId: 'hosted-web-static-assets',
            contributionId: 'static-asset-file-set',
            artifactKind: 'hostedWebAsset',
        },
    }, sha256Bytes);
    return result.ok ? { ok: true } : { ok: false, reasonCode: result.reasonCode };
};
