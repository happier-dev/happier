import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

import { readCanonicalPluginManifest } from '@/plugins/manifest/normalize';
import { readBundledPluginPackageNames } from '../../../scripts/build-owned/bundledPluginMembership';
import { discoverExecutablePluginUiArtifacts } from '../../../../../packages/plugin-sdk/src/ui/build/manifestArtifactDiscovery';
import { compileUniversalPluginUiCommonJs } from '../../../../../packages/plugin-sdk/src/ui/build/universalCommonJsCompiler';
import { sourcePluginUiBuildOptions } from '../../../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs';

const repo = new URL('../../../../../', import.meta.url);

const members = [
    { dir: 'seo', id: 'happier.seo', nativeRenderers: ['seo-environment-search', 'seo-growth-column', 'seo-site-page'],
        load: () => import('../../../../../packages/plugins/seo/src/manifest') },
    { dir: 'social', id: 'happier.social', nativeRenderers: ['social-posts', 'social-settings'],
        load: () => import('../../../../../packages/plugins/social/src/manifest') },
    { dir: 'seo-dataforseo', id: 'happier.seo.dataforseo', nativeRenderers: [],
        load: () => import('../../../../../packages/plugins/seo-dataforseo/src/manifest') },
];

it.each(members)('discovers $id and admits its cold manifest', async ({ dir, id, nativeRenderers, load }) => {
    const packageNames = readBundledPluginPackageNames(fileURLToPath(repo));
    expect(packageNames).toContain(`@happier-dev/plugins-${dir}`);
    const { PLUGIN_MANIFEST } = await load();
    const manifest = readCanonicalPluginManifest(PLUGIN_MANIFEST);
    expect(manifest?.id).toBe(id);
    expect(manifest?.contributes.ui.renderers
        .filter(renderer => renderer.kind === 'reactNative')
        .map(renderer => renderer.id).sort()).toEqual(nativeRenderers);
});

it.each(members)('compiles declared executable UI exports for $id', async ({ dir, id, load }) => {
    const authored = await load();
    const manifest = readCanonicalPluginManifest(authored.PLUGIN_MANIFEST);
    if (!manifest) throw new Error(`Cold manifest refused for ${id}`);

    const renderers = manifest.contributes.ui.renderers.filter(renderer => renderer.kind === 'reactNative');
    const projectRoot = fileURLToPath(new URL(`packages/plugins/${dir}/`, repo));
    const buildOptions = await sourcePluginUiBuildOptions({ repoRoot: fileURLToPath(repo) });
    const home = await mkdtemp(join(tmpdir(), 'happier-growth-cold-'));
    try {
        const manifestPath = join(home, 'plugin.json');
        await writeFile(manifestPath, JSON.stringify(authored.PLUGIN_MANIFEST));
        const discovered = await discoverExecutablePluginUiArtifacts(projectRoot, manifestPath, buildOptions.exportConditions);
        const artifacts = new Map(discovered.map(artifact => [artifact.artifactId, artifact]));
        await Promise.all(renderers.map(async ({ artifact }) => {
            const declaration = artifacts.get(artifact);
            if (!declaration) throw new Error(`Missing native artifact ${id}/${artifact}`);
            const binary = await compileUniversalPluginUiCommonJs({ ...declaration, ...buildOptions, projectRoot });
            expect(binary.exports).toContain('renderSurface');
        }));

        if (dir === 'seo-dataforseo') {
            const audit = manifest.contributes.actions.find(action => action.surfaces.includes('plugin'));
            expect(audit?.execution?.target).toBe('account');
            if (audit?.execution?.target !== 'account') throw new Error('DataForSEO Account execution is missing');
            const { artifactId, exportName } = audit.execution.account;
            const declaration = artifacts.get(artifactId);
            if (!declaration) throw new Error(`Missing Account artifact ${id}/${artifactId}`);
            const binary = await compileUniversalPluginUiCommonJs({ ...declaration, ...buildOptions, projectRoot });
            expect(binary.exports).toContain(exportName);
            expect(authored).toHaveProperty(exportName, expect.any(Function));
        }
    } finally {
        await rm(home, { recursive: true, force: true });
    }
}, 60_000);
