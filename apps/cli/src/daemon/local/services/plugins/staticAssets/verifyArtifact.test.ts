import { describe, expect, it } from 'vitest';
import { computePluginUiArtifactFileSetSha256DigestV1 } from '@happier-dev/protocol/plugins/ui/artifactIntegrity';
import { verifyHostedWebStaticAssetArtifact } from './verifyArtifact';

describe('verifyHostedWebStaticAssetArtifact', () => {
    const files = [{ relativePath: 'index.js', bytes: new Uint8Array(4 * 1024 * 1024).fill(97) }];
    const digest = computePluginUiArtifactFileSetSha256DigestV1(files);

    it('accepts the declared files and refuses changed files or a malformed digest', async () => {
        const changed = [{ relativePath: 'index.js', bytes: new Uint8Array(4 * 1024 * 1024).fill(98) }];
        expect(await verifyHostedWebStaticAssetArtifact({ files, digest })).toEqual({ ok: true });
        expect(await verifyHostedWebStaticAssetArtifact({ files: changed, digest }))
            .toEqual({ ok: false, reasonCode: 'digest_mismatch' });
        expect(await verifyHostedWebStaticAssetArtifact({ files, digest: 'sha256:short' }))
            .toEqual({ ok: false, reasonCode: 'digest_invalid' });
    });

    it('lets other work of the service run while large files are checked', async () => {
        const otherWork = new Promise((resolve) => setImmediate(() => resolve('other work')));
        const first = await Promise.race([verifyHostedWebStaticAssetArtifact({ files, digest }), otherWork]);
        expect(first).toBe('other work');
    });
});
