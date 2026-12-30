import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const fsCounts = vi.hoisted(() => ({
  lstat: 0,
  realpath: 0,
  stat: 0,
  readdir: 0,
  mkdir: 0,
  declaredFiles: new Set<string>(),
  declaredReadsInFlight: 0,
  peakDeclaredReadsInFlight: 0,
  reset() {
    this.lstat = 0;
    this.realpath = 0;
    this.stat = 0;
    this.readdir = 0;
    this.mkdir = 0;
    this.declaredFiles.clear();
    this.declaredReadsInFlight = 0;
    this.peakDeclaredReadsInFlight = 0;
  },
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      fsCounts.lstat += 1;
      const [path] = args;
      if (typeof path !== 'string' || !fsCounts.declaredFiles.has(path)) {
        return actual.lstat(...args);
      }
      fsCounts.declaredReadsInFlight += 1;
      fsCounts.peakDeclaredReadsInFlight = Math.max(fsCounts.peakDeclaredReadsInFlight, fsCounts.declaredReadsInFlight);
      try {
        return await actual.lstat(...args);
      } finally {
        fsCounts.declaredReadsInFlight -= 1;
      }
    },
    realpath: (...args: Parameters<typeof actual.realpath>) => {
      fsCounts.realpath += 1;
      return actual.realpath(...args);
    },
    stat: (...args: Parameters<typeof actual.stat>) => {
      fsCounts.stat += 1;
      return actual.stat(...args);
    },
    readdir: (...args: Parameters<typeof actual.readdir>) => {
      fsCounts.readdir += 1;
      return actual.readdir(...args);
    },
    mkdir: (...args: Parameters<typeof actual.mkdir>) => {
      fsCounts.mkdir += 1;
      return actual.mkdir(...args);
    },
  };
});

import { hasLocalConnectedServiceResumeState } from '@/daemon/connectedServices/stateSharing/connectedServiceStateSharingManifest';
import { resolvePluginAuthorTypeScriptConfigBoundary } from './authoring/typescriptConfigBoundary';
import { publishAccountPluginArtifactFiles } from './runtime/publishAccountPluginArtifactFiles';
import { createDaemonPluginDevelopmentRootsOwner } from './daemon/developmentRoots';
import { PLUGIN_MANIFEST_RELATIVE_PATH, resolvePluginStorePaths } from './store/paths';
import { seedCurrentLocalPathPluginFixture } from './store/registry/currentState.testkit';
import { inspectCurrentCommittedPluginGenerations } from './store/registry/generationStore';
import { diagnoseInstalledPluginGenerations } from './store/registry/installedGenerationDiagnosis';

describe('W88 P6 Filesystem syscall & parallel I/O cost contracts (W5, W10, W11, W12)', () => {
  it('W5: hasLocalConnectedServiceResumeState short-circuits via withFileTypes without lstat-ing every file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w88-w5-resume-'));
    const symHome = await mkdtemp(join(tmpdir(), 'w88-w5-sym-'));
    try {
      const sessionsDir = join(root, 'sessions');
      await mkdir(sessionsDir, { recursive: true });
      for (let d = 0; d < 8; d += 1) {
        const sub = join(sessionsDir, `sub-${d}`);
        await mkdir(sub, { recursive: true });
        for (let f = 0; f < 25; f += 1) {
          await writeFile(join(sub, `rollout-${f}.jsonl`), '{}');
        }
      }
      await writeFile(join(sessionsDir, 'top.jsonl'), '{}');

      fsCounts.reset();
      expect(await hasLocalConnectedServiceResumeState(root)).toBe(true);
      // Previously 210+ lstat calls across all 200+ files; with withFileTypes + short-circuit, <= 12 lstat calls!
      expect(fsCounts.lstat).toBeLessThanOrEqual(12);

      // Symlink-only home must still return false
      await symlink(sessionsDir, join(symHome, 'sessions'), 'dir');
      expect(await hasLocalConnectedServiceResumeState(symHome)).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(symHome, { recursive: true, force: true });
    }
  });

  it('W10: resolvePluginAuthorTypeScriptConfigBoundary walks alias trees with withFileTypes (<= 10 lstat/realpath on 120 files) and blocks escapes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w88-w10-tsconfig-'));
    const outside = await mkdtemp(join(tmpdir(), 'w88-w10-outside-'));
    try {
      await writeFile(
        join(root, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            baseUrl: '.',
            paths: { '@/*': ['./src/*'], '~/*': ['./src/*'] },
          },
        }),
      );
      await mkdir(join(root, 'src'), { recursive: true });
      await writeFile(join(root, 'src', 'index.ts'), 'export const x = 1;\n');
      for (let d = 0; d < 10; d += 1) {
        const sub = join(root, 'src', `mod-${d}`);
        await mkdir(sub, { recursive: true });
        for (let f = 0; f < 12; f += 1) {
          await writeFile(join(sub, `f-${f}.ts`), `export const v = ${f};\n`);
        }
      }

      fsCounts.reset();
      const boundary = await resolvePluginAuthorTypeScriptConfigBoundary({
        packageRootPath: root,
        entryPath: join(root, 'src', 'index.ts'),
      });
      expect(Object.keys(boundary.aliases).sort()).toEqual(['@/', '~/']);
      // Previously ~260+ lstat AND ~260+ realpath calls (doubled across two aliases = 520+!)
      expect(fsCounts.lstat).toBeLessThanOrEqual(10);
      expect(fsCounts.realpath).toBeLessThanOrEqual(10);

      // Symlink escape must still fail closed
      await writeFile(join(outside, 'secret.ts'), 'export const s = 1;\n');
      await symlink(join(outside, 'secret.ts'), join(root, 'src', 'mod-5', 'escape.ts'));
      await expect(
        resolvePluginAuthorTypeScriptConfigBoundary({
          packageRootPath: root,
          entryPath: join(root, 'src', 'index.ts'),
        }),
      ).rejects.toThrow(/resolves outside the physical package root/);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  }, 60_000);

  it('W11: publishAccountPluginArtifactFiles deduplicates parent mkdir calls and publishes concurrently', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w88-w11-pub-'));
    try {
      const files = new Map<string, Uint8Array>();
      for (let i = 0; i < 40; i += 1) {
        files.set(`dist/chunks/chunk-${i}.js`, new TextEncoder().encode(`export const c = ${i};\n`));
      }
      fsCounts.reset();
      await publishAccountPluginArtifactFiles(root, files);
      // Previously 40 sequential mkdir calls for the exact same directory!
      expect(fsCounts.mkdir).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('W12a: diagnoseInstalledPluginGenerations checks declared files concurrently while preserving deterministic diagnostic order', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w88-w12-installed-'));
    const happyHomeDir = join(root, 'home');
    const pluginRoot = join(root, 'source');
    const pluginId = 'acme.p1';
    const manifestVersion = '1.0.0';
    const files = Array.from({ length: 16 }, (_, i) => `dist/file-${String(i).padStart(2, '0')}.js`);
    const missing = ['dist/file-02.js', 'dist/file-09.js'];
    try {
      const manifestPath = join(pluginRoot, PLUGIN_MANIFEST_RELATIVE_PATH);
      await mkdir(dirname(manifestPath), { recursive: true });
      await mkdir(join(pluginRoot, 'dist'), { recursive: true });
      await writeFile(manifestPath, JSON.stringify({
        schemaVersion: 2,
        id: pluginId,
        version: manifestVersion,
        displayName: 'Acme',
        engines: { happier: '^0.3.0' },
        runtime: { apiVersion: 1 },
        contributes: {},
      }));
      await Promise.all(files.map(file => writeFile(join(pluginRoot, file), '// fixture')));
      await seedCurrentLocalPathPluginFixture({ happyHomeDir, pluginRoot, pluginId, manifestVersion });
      const paths = resolvePluginStorePaths({ happyHomeDir });
      const current = await inspectCurrentCommittedPluginGenerations(paths);
      const generation = current?.generations.get(pluginId);
      if (!generation) throw new Error('Installed plugin fixture did not publish a generation');
      await Promise.all(missing.map(file => unlink(join(generation.rootPath, file))));

      fsCounts.reset();
      fsCounts.declaredFiles = new Set(files.map(file => join(generation.rootPath, file)));
      const result = await diagnoseInstalledPluginGenerations({ paths });
      expect(fsCounts.peakDeclaredReadsInFlight).toBeGreaterThanOrEqual(4);
      const fileDiags = result.plugins[0]!.diagnostics.filter((d) => d.code === 'plugin_installed_generation_file_missing');
      expect(fileDiags.map((d) => d.relativePath)).toEqual(missing);
    } finally {
      fsCounts.reset();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('W12b: developmentRoots skips redundant realpath/stat syscalls for non-symlink collection entries', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'w88-w12-devroots-'));
    try {
      const pluginsDevDir = join(happyHomeDir, 'plugins');
      await mkdir(pluginsDevDir, { recursive: true });
      for (let i = 0; i < 40; i += 1) {
        await writeFile(join(pluginsDevDir, `notes-${i}.txt`), 'not a plugin');
      }
      for (let i = 0; i < 10; i += 1) {
        await mkdir(join(pluginsDevDir, `empty-dir-${i}`), { recursive: true });
      }
      const owner = createDaemonPluginDevelopmentRootsOwner({
        happyHomeDir,
        submitObservation: async () => ({ kind: 'adopted' }),
        startCollectionObserver: async () => ({ stop: () => undefined }),
        startSourceObserver: async () => ({
          stop: async () => undefined,
          invalidate: async () => undefined,
          readStatus: () => ({ phase: 'watching', observedRevision: 0 }) as any,
        } as any),
      });
      fsCounts.reset();
      await owner.initialize();
      await owner.stop();
      // Previously 50 realpath + 50 stat calls for 50 non-symlink entries in plugins-dev!
      // With dirent fast path, <= 10 realpath and <= 10 stat calls total across initialize!
      expect(fsCounts.realpath).toBeLessThanOrEqual(10);
      expect(fsCounts.stat).toBeLessThanOrEqual(10);
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });
});
