import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { createTestNpmTarball } from '@/plugins/distribution/testkit/npmTarball';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { createPluginStateStore } from '@/plugins/store/state.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { inspectPluginSource } from './source';

const removeCandidate = vi.hoisted(() => ({ fail: false }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    rm: async (...args: Parameters<typeof fs.rm>) => {
      if (removeCandidate.fail && typeof args[0] === 'string' && basename(args[0]).startsWith('.candidate-')) {
        throw Object.assign(new Error('Cannot remove the extracted candidate'), { code: 'EACCES' });
      }
      return fs.rm(...args);
    },
  };
});

async function materializeInstallCandidate(
  pluginId: string,
  parentDir = tmpdir(),
  prefix = 'happier-plugin-install-source-',
): Promise<string> {
  const pluginRoot = await mkdtemp(join(parentDir, prefix));
  await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
  await writeFile(join(pluginRoot, 'daemon.mjs'), 'export async function activate() {}\n', 'utf8');
  await writeFile(
    join(pluginRoot, '.happier-plugin', 'plugin.json'),
    JSON.stringify(createPluginManifestV2Fixture({
      schemaVersion: 2,
      id: pluginId,
      version: '1.0.0',
      displayName: 'Install transaction fixture',
      description: 'Staged review must precede immutable publication',
      engines: { happier: '^0.3.0' }, runtime: { apiVersion: 1 },
      entrypoints: { daemon: './daemon.mjs' },
      hostAccess: { required: [], optional: [] },
      contributes: {},
    })),
    'utf8',
  );
  return pluginRoot;
}

describe('inspectPluginSource', () => {
  it('inspects local bytes without publishing or trusting them', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-plugin-install-home-'));
    const pluginId = 'acme.review-required';
    const pluginRoot = await materializeInstallCandidate(pluginId);

    try {
      const inspected = await inspectPluginSource({
        happyHomeDir,
        locator: pluginRoot,
      });

      expect(inspected).toMatchObject({
        ok: true,
        pluginId,
        installedPath: null,
        source: { trustPolicy: 'prompt' },
      });
      expect(inspected).not.toHaveProperty('manifestDigest');
      if (inspected.ok) {
        expect(inspected.source).not.toHaveProperty('resolvedDigest');
      }

      const state = await createPluginRegistryStateStore({ happyHomeDir }).read();
      expect(state.plugins[pluginId]).toBeUndefined();
    } finally {
      await rm(pluginRoot, { recursive: true, force: true });
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('keeps a dev plugin under a workspace when its path begins with two dots', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-plugin-install-dot-home-'));
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-install-dot-workspace-'));
    const pluginRoot = await materializeInstallCandidate(
      'acme.dot-prefixed-source',
      workspaceRoot,
      '..build-',
    );

    try {
      const inspected = await inspectPluginSource({
        happyHomeDir,
        locator: pluginRoot,
        dev: true,
        workspaceRoot,
      });

      expect(inspected).toMatchObject({
        ok: true,
        source: {
          trustPolicy: 'prompt',
          installPolicy: 'link',
          devWatch: true,
        },
      });
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it.each(['valid', 'manifest rejection', 'extraction rejection'] as const)(
    'preserves an archive inspection result (%s) and still removes its preview when candidate removal fails',
    async (archiveKind) => {
      const happyHomeDir = await createTempDir('happier-archive-inspection-cleanup-');
      const archivePath = join(happyHomeDir, 'plugin.tgz');
      try {
        const archive = archiveKind === 'extraction rejection' ? Buffer.from('not a gzip archive')
          : await createTestNpmTarball([
            { name: 'package/package.json', body: JSON.stringify({
              name: '@acme/archive', version: '1.0.0', keywords: ['happier-plugin'],
              happier: { manifest: '.happier-plugin/plugin.json' }, files: ['.happier-plugin', 'daemon.mjs'],
            }) },
            { name: 'package/.happier-plugin/plugin.json', body: JSON.stringify(createPluginManifestV2Fixture({
              id: 'acme.archive', version: archiveKind === 'valid' ? '1.0.0' : '2.0.0',
            })) },
            { name: 'package/daemon.mjs', body: 'export default {};' },
          ]);
        await writeFile(archivePath, archive);
        const inspect = () => inspectPluginSource({ happyHomeDir, locator: archivePath });
        if (archiveKind === 'valid') {
          const expected = { ok: true, pluginId: 'acme.archive', manifestVersion: '1.0.0' };
          const cleanInspection = await inspect();
          expect(cleanInspection, cleanInspection.ok ? undefined : cleanInspection.errorMessage).toMatchObject(expected);
          removeCandidate.fail = true;
          const dirtyInspection = await inspect();
          expect(dirtyInspection, dirtyInspection.ok ? undefined : dirtyInspection.errorMessage).toMatchObject(expected);
        } else {
          const rejection = await inspect();
          expect(rejection).toMatchObject({ ok: false, errorCode: 'plugin_install_failed' });
          removeCandidate.fail = true;
          expect(await inspect()).toEqual(rejection);
        }
        const cacheDir = createPluginRegistryStateStore({ happyHomeDir }).paths.cacheDir;
        const entries = await readdir(cacheDir);
        expect(entries.some(entry => entry.startsWith('.candidate-'))).toBe(true);
        expect(entries.some(entry => entry.startsWith('plugin-archive-preview-'))).toBe(false);
      } finally {
        removeCandidate.fail = false;
        await removeTempDir(happyHomeDir);
      }
    },
  );

  it('cleans up archive staging directories when extraction fails', async () => {
    const home = await createTempDir('happier-plugin-install-');
    const envScope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'PATH']);
    envScope.patch({ HAPPIER_HOME_DIR: home, PATH: process.env.PATH ?? '' });
    reloadConfiguration();

    const corruptArchivePath = join(home, 'corrupt-plugin.tar.gz');
    await writeFile(corruptArchivePath, 'not a real archive', 'utf8');

    try {
      const result = await inspectPluginSource({
        happyHomeDir: home,
        locator: corruptArchivePath,
        sourceKind: 'archive',
        skipIfInstalled: true,
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.errorCode).toBe('plugin_install_failed');

      const store = createPluginStateStore({ happyHomeDir: home });
      const cacheEntries = await readdir(store.paths.cacheDir);
      expect(cacheEntries.filter((entry) => entry.startsWith('plugin-install-'))).toHaveLength(0);
    } finally {
      envScope.restore();
      reloadConfiguration();
      await removeTempDir(home);
    }
  });
});
