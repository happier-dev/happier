import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { renderIndexedBundledDeclaration } from '../../src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { createTempDirSync, removeTempDirSync } from '../../src/testkit/fs/tempDir';
import { readGeneratedPluginUiArtifactsManifest } from '../../src/plugins/install/ui/generatedArtifacts';
import { publishBundledPluginArtifactsAfterWorkspaceBuild } from '../buildSharedDeps.mjs';
import { prepareSourceCliPluginUiArtifacts } from '../prepareSourcePluginUiArtifacts.mjs';
import { bundledPluginManifestAssetRelativePath } from '../build-owned/bundledPlugins/manifestAssetPath.mjs';
import { writeBundledPluginSourceInputs, FIXTURE_PNPM_WORKSPACE_YAML } from './testkit/packageLayoutSandbox';
import { manifest as socialManifest } from '@happier-dev/plugins-social/manifest';
import { PLUGIN_MANIFEST as claudeManifest } from '@happier-dev/plugins-claude/manifest';
import { PLUGIN_MANIFEST as codexManifest } from '@happier-dev/plugins-codex/manifest';
import { buildUniversalPluginUiArtifacts } from '../../../../packages/plugin-sdk/src/ui/build/buildUniversalUiArtifacts';
import { sourcePluginUiBuildOptions } from '../../../../scripts/workspaces/sourcePluginUiBuildOptions.mjs';

describe('source CLI Plugin UI preparation with the real compiler', () => {
  it.each([
    ['claude', claudeManifest],
    ['codex', codexManifest],
  ] as const)('publishes the %s Connected Account authentication artifact', async (directory, manifest) => {
    const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
    const outputDir = createTempDirSync('happier connected account UI-');
    try {
      const manifestPath = join(outputDir, 'plugin.json');
      writeFileSync(manifestPath, JSON.stringify(manifest));
      const result = await buildUniversalPluginUiArtifacts(
        join(repoRoot, 'packages/plugins', directory), manifestPath,
        { ...await sourcePluginUiBuildOptions({ repoRoot }), outputDir: join(outputDir, 'out') },
      );
      expect(result.manifest.entries).toContainEqual(expect.objectContaining({
        artifactId: 'connected-account-authentication', tier: 'reactNative',
        executable: expect.objectContaining({ exports: expect.arrayContaining(['activate']) }),
      }));
    } finally { removeTempDirSync(outputDir); }
  });

  it('prepares the bundled social Account Collection migration Artifact', async () => {
    const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
    const tempDir = createTempDirSync('happier social migration UI-');
    try {
      const manifestPath = join(tempDir, 'plugin.json');
      writeFileSync(manifestPath, JSON.stringify(socialManifest));
      const result = await buildUniversalPluginUiArtifacts(
        join(repoRoot, 'packages/plugins/social'), manifestPath,
        { outputDir: join(tempDir, 'out'), exportConditions: ['happier-source'] },
      );
      expect(result.manifest.entries).toContainEqual(expect.objectContaining({
        artifactId: 'social-posts-migrations', tier: 'reactNative',
        executable: expect.objectContaining({ exports: expect.arrayContaining(['collectionMigrations']) }),
      }));
    } finally { removeTempDirSync(tempDir); }
  });

  it.each(['deployment-supabase', 'deployment-railway'])('prepares the bundled %s Account entry', async directory => {
    const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
    const result = await prepareSourceCliPluginUiArtifacts({
      repoRoot, workspaceNames: [`plugins-${directory}`],
    });
    expect(result).toMatchObject({ pluginFailures: [] });
    const manifest = await readGeneratedPluginUiArtifactsManifest(join(repoRoot, 'packages/plugins', directory));
    expect(manifest?.entries).toContainEqual(expect.objectContaining({
      artifactId: 'account-runtime', tier: 'reactNative',
      executable: expect.objectContaining({ exports: expect.arrayContaining(['activateAccount']) }),
    }));
  });

  it('publishes executable graphs from CLI declarations on a cold checkout without packaged manifests', async () => {
    const repoRoot = createTempDirSync('happier source CLI plugin UI-');
    try {
      const packageRoot = writeBundledPluginSourceInputs({ repoRoot, pluginId: 'fixture' });
      mkdirSync(join(repoRoot, 'apps/cli'), { recursive: true });
      mkdirSync(join(repoRoot, 'apps/ui'), { recursive: true });
      writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
      writeFileSync(join(repoRoot, 'pnpm-workspace.yaml'), FIXTURE_PNPM_WORKSPACE_YAML);
      writeFileSync(join(repoRoot, 'apps/cli/package.json'), JSON.stringify({
        name: '@happier-dev/cli', bundledDependencies: ['@happier-dev/plugins-fixture'],
      }));
      writeFileSync(join(repoRoot, 'apps/ui/package.json'), JSON.stringify({
        dependencies: { '@happier-dev/plugins-fixture': '0.0.0' },
      }));
      writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({
        name: '@happier-dev/plugins-fixture', version: '0.0.0', type: 'module', exports: {
          './happier-plugin-ui/card': { 'happier-source': './src/card.ts', default: './dist/card.js' },
        },
      }));
      writeFileSync(join(packageRoot, 'src/card.ts'), 'export function renderSurface() { return null; }\n');
      writeFileSync(join(packageRoot, 'tsconfig.json'), '{}\n');
      const graphPath = join(packageRoot, 'dist/happier-plugin-ui/ui-artifacts.json');
      expect(existsSync(graphPath)).toBe(false);
      const prepare = (pluginWorkspaceNames?: string[]) => publishBundledPluginArtifactsAfterWorkspaceBuild({
        repoRoot, workspaceNames: ['plugins-fixture'], env: {},
        ...(pluginWorkspaceNames === undefined ? {} : { pluginWorkspaceNames }),
        // The semantic publisher is a child-process boundary. Its normalized
        // declaration is input to the real compiler, inventory and CLI reader.
        publishBundledPluginArtifactsImpl: async () => {
          const declaration = join(repoRoot, 'apps', 'cli', bundledPluginManifestAssetRelativePath('fixture'));
          mkdirSync(dirname(declaration), { recursive: true });
          const manifest = {
            schemaVersion: 2, id: 'happier.fixture', version: '0.0.0', displayName: 'Fixture', runtime: { apiVersion: 1 },
            contributes: { ui: { renderers: [{ id: 'card', kind: 'reactNative', artifact: 'card' }],
              views: [{ id: 'card', container: 'appPage', target: { kind: 'app' }, renderer: 'card', title: 'Fixture' }] } },
          };
          writeFileSync(declaration, renderIndexedBundledDeclaration({
            summary: {
              v: 1, declarationDigest: manifest.id, canonicalDeclarationDigest: manifest.id,
              manifest, inputHintsByActionId: {},
            },
            inputSchema: { valuesByActionId: {} },
            resultSchema: { valuesByActionId: {} },
          }));
          return true;
        },
      });
      writeFileSync(join(packageRoot, 'src/card.ts'), 'export function renderSurface( {\n');
      expect(existsSync(join(packageRoot, '.happier-plugin', 'plugin.json'))).toBe(false);
      await expect(prepare()).rejects.toMatchObject({ code: 'plugin_ui_artifact_invalid' });
      expect(existsSync(graphPath)).toBe(false);
      writeFileSync(join(packageRoot, 'src/card.ts'), 'export function renderSurface() { return null; }\n');
      // TypeScript output can already be current after the UI compiler fails.
      // Retry the selected UI even when no semantic package needs rebuilding.
      expect(await prepare([])).toEqual({ publishedPackageNames: [], failures: [] });
      const graph = await readGeneratedPluginUiArtifactsManifest(packageRoot);
      expect(graph?.entries.map(entry => entry.artifactId)).toEqual(['card']);
      for (const entry of graph!.entries) {
        expect(existsSync(join(packageRoot, 'dist/happier-plugin-ui', entry.entry))).toBe(true);
      }
      const first = readFileSync(graphPath, 'utf8');
      await prepare();
      expect(readFileSync(graphPath, 'utf8')).toBe(first);
      expect(existsSync(join(repoRoot, 'apps/ui/sources/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts.js'))).toBe(false);
    } finally { removeTempDirSync(repoRoot); }
  });
});
