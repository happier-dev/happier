import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { buildUniversalPluginUiArtifacts } from '../../../plugin-sdk/src/ui/build/buildUniversalUiArtifacts.js';
import { sourcePluginUiBuildOptions } from '../../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs';
import { readIndexedBundledDeclarationManifest } from '../../../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';

test('builds the SEO Plugin UI with its Account runtime', async () => {
    const projectRoot = resolve(import.meta.dirname, '..');
    const repoRoot = resolve(projectRoot, '../../..');
    const output = await mkdtemp(join(tmpdir(), 'seo-account-artifact-'));
    try {
        const declaration = await readIndexedBundledDeclarationManifest(
            join(repoRoot, 'apps/cli/assets/bundled-plugin-manifests/seo.json'),
        );
        const manifestPath = join(output, 'plugin.json');
        await writeFile(manifestPath, JSON.stringify(declaration));
        const options = { ...await sourcePluginUiBuildOptions({ repoRoot }), outputDir: join(output, 'artifacts') };
        await expect(buildUniversalPluginUiArtifacts(projectRoot, manifestPath, options)).resolves.toMatchObject({
            manifest: { entries: expect.arrayContaining([expect.objectContaining({
                artifactId: 'account-runtime',
                tier: 'reactNative',
                executable: expect.objectContaining({ exports: ['activateAccount'] }),
            })]) },
        });
    } finally {
        await rm(output, { recursive: true, force: true });
    }
}, 90_000);
