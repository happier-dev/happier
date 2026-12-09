import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { buildUniversalPluginUiArtifacts } from '../../../plugin-sdk/src/ui/build/buildUniversalUiArtifacts.js';
import { sourcePluginUiBuildOptions } from '../../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs';
import { PLUGIN_MANIFEST } from './manifest.js';

test('builds the SEO Plugin UI with its Account runtime', async () => {
    const projectRoot = resolve(import.meta.dirname, '..');
    const repoRoot = resolve(projectRoot, '../../..');
    const output = await mkdtemp(join(tmpdir(), 'seo-account-artifact-'));
    try {
        const manifestPath = join(output, 'plugin.json');
        await writeFile(manifestPath, JSON.stringify(PLUGIN_MANIFEST));
        const build = await buildUniversalPluginUiArtifacts(projectRoot, manifestPath,
            { ...await sourcePluginUiBuildOptions({ repoRoot }), outputDir: join(output, 'artifacts') });
        expect(build.manifest.entries).toContainEqual(expect.objectContaining({
            artifactId: 'account-runtime',
            executable: expect.objectContaining({ exports: ['activateAccount'] }),
        }));
    } finally {
        await rm(output, { recursive: true, force: true });
    }
}, 90_000);
