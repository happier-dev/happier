import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

import { buildUniversalPluginUiArtifacts } from '../../../../plugin-sdk/src/ui/build/buildUniversalUiArtifacts';
import { manifest } from '../../src/manifest';

test('ships the presentation viewer with its own engines and no Word engines', async () => {
    const scratch = await mkdtemp(join(tmpdir(), 'presentation-artifact-'));
    try {
        const manifestPath = join(scratch, 'plugin.json');
        await writeFile(manifestPath, JSON.stringify(manifest));
        const { manifest: artifactIndex } = await buildUniversalPluginUiArtifacts(
            fileURLToPath(new URL('../..', import.meta.url)), manifestPath,
            { outputDir: join(scratch, 'artifacts'), exportConditions: ['happier-source'] },
        );
        const assets = (artifactId: string) => artifactIndex.entries.find(entry => entry.artifactId === artifactId)
            ?.files.map(file => file.relativePath) ?? [];
        const wordEngine = /\/docx_(?:edit|parse)_bg[^/]*\.wasm$/u;
        expect(assets('office-docx')).toContainEqual(expect.stringMatching(wordEngine));
        const presentation = assets('office-pptx');
        expect(presentation).toContainEqual(expect.stringMatching(/\/pptx_wasm[^/]*\.wasm$/u));
        expect(presentation.filter(path => wordEngine.test(path))).toEqual([]);
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
}, 60_000);
