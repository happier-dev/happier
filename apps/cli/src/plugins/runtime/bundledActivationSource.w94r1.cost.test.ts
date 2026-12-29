import * as fileSystem from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as protocolIngestion from '@happier-dev/protocol/plugins/manifest/ingest';

import * as manifestIngest from '@/plugins/manifest/ingest';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { renderBundledDeclarationAsset } from '@/plugins/projection/registry/builtIn/declarationAssets';
import * as manifestFile from '@/plugins/projection/registry/builtIn/manifestFile';
import { BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS, BUNDLED_FIRST_PARTY_PLUGIN_METADATA } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import type { AuthoritativePackagedRuntimeCustody } from '@/packagedRuntime/resolvePackagedRuntimeEntrypoint';

import {
  createRuntimeBundledActivationSourceResolver,
  resolvePackagedBundledActivationPaths,
} from './bundledActivationSource';

const cliRoot = resolve(__dirname, '../../..');
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  tempDirs.length = 0;
});

async function stageRealBundledManifests(runtimeRoot: string, pluginIds: readonly string[]) {
  const stagedMetadata: Array<typeof BUNDLED_FIRST_PARTY_PLUGIN_METADATA[number]> = [];
  const stagedLocators: Array<typeof BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS[number]> = [];
  const stagedTargets: Array<Readonly<{
    pluginId: string;
    daemonEntryPath: string;
    sourceSpec: Readonly<{ kind: string; locator: string }>;
  }>> = [];
  for (const pluginId of pluginIds) {
    const metadata = BUNDLED_FIRST_PARTY_PLUGIN_METADATA.find((entry) => entry.pluginId === pluginId);
    const locator = BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS.find((entry) => entry.pluginId === pluginId);
    if (!metadata || !locator || !('manifestRelativePath' in locator)) {
      throw new Error(`Missing built-in bundled fixture for '${pluginId}'`);
    }
    const sourceManifestPath = join(cliRoot, locator.manifestRelativePath);
    const destManifestPath = join(runtimeRoot, locator.manifestRelativePath);
    await mkdir(dirname(destManifestPath), { recursive: true });
    await copyFile(sourceManifestPath, destManifestPath);
    stagedMetadata.push(metadata);
    stagedLocators.push(locator);
    stagedTargets.push({
      pluginId,
      daemonEntryPath: metadata.packageName,
      sourceSpec: { kind: 'bundled', locator: metadata.packageName },
    });
  }
  return { stagedMetadata, stagedLocators, stagedTargets };
}

describe('W94-R1 bundled manifest header-only parse & immutable packaged root cache', () => {
  it('reads each immutable packaged runtime manifest header once across N lookups with 0 full manifest parses or ingestions', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-w94r1-immutable-'));
    tempDirs.push(root);
    const runtimeRootA = join(root, 'versions', 'cli-v0.3.0-a');
    const runtimeRootB = join(root, 'versions', 'cli-v0.3.0-b');
    const pluginIds = ['happier.scm.forge.github', 'happier.scm.backend.git'] as const;

    const stagedA = await stageRealBundledManifests(runtimeRootA, pluginIds);
    const stagedB = await stageRealBundledManifests(runtimeRootB, pluginIds);

    const custodyA: AuthoritativePackagedRuntimeCustody = {
      root: runtimeRootA,
      packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-v0.3.0-a' },
      provenance: 'packaged-module',
    };
    const custodyB: AuthoritativePackagedRuntimeCustody = {
      root: runtimeRootB,
      packagedRuntime: { kind: 'pinned_runner_snapshot', snapshotId: 'snap-w94-r1-b' },
      provenance: 'packaged-snapshot',
    };

    const opens = vi.spyOn(fileSystem, 'openSync');
    const realpaths = vi.spyOn(fileSystem, 'realpathSync');
    const fullReads = vi.spyOn(manifestFile, 'readBundledPluginManifest');
    const fullIngests = vi.spyOn(manifestIngest, 'ingestCanonicalPluginManifest');
    const protocolParses = vi.spyOn(protocolIngestion, 'ingestPluginManifestV2');
    try {
      const lookups = 5;
      for (let i = 0; i < lookups; i += 1) {
        const resolver = createRuntimeBundledActivationSourceResolver({
          activationTargets: stagedA.stagedTargets,
          packagedRuntime: custodyA,
        });
        for (const target of stagedA.stagedTargets) {
          const source = resolver(target);
          expect(source?.processEntry?.rootPath).toBe(
            join(runtimeRootA, 'node_modules', target.daemonEntryPath),
          );
          expect(source?.processEntry?.entryPath.startsWith(
            join(runtimeRootA, 'node_modules', target.daemonEntryPath),
          )).toBe(true);
        }
      }

      const manifestPathsA = new Set(
        stagedA.stagedLocators.map((locator) =>
          join(runtimeRootA, (locator as Readonly<{ manifestRelativePath: string }>).manifestRelativePath),
        ),
      );
      const opensForA = opens.mock.calls.filter(([filePath]) =>
        String(filePath).startsWith(runtimeRootA),
      );
      const manifestRealpathsForA = realpaths.mock.calls.filter(([filePath]) =>
        manifestPathsA.has(String(filePath)),
      );
      // N=5 lookups x 2 plugins -> exactly 1 disk read per plugin (2 total, not 10),
      // while manifest disk containment runs on EVERY lookup (5 x 2 = 10).
      expect(opensForA).toHaveLength(pluginIds.length);
      expect(manifestRealpathsForA).toHaveLength(lookups * pluginIds.length);
      expect(fullReads).toHaveBeenCalledTimes(0);
      expect(fullIngests).toHaveBeenCalledTimes(0);
      expect(protocolParses).toHaveBeenCalledTimes(0);

      // A second distinct immutable packaged root has its own cache entry and never collides.
      const pathsB1 = resolvePackagedBundledActivationPaths({
        runtimeRoot: runtimeRootB,
        packagedRuntime: custodyB,
        activationTargets: stagedB.stagedTargets,
        metadata: stagedB.stagedMetadata,
        locators: stagedB.stagedLocators,
      });
      const pathsB2 = resolvePackagedBundledActivationPaths({
        runtimeRoot: runtimeRootB,
        packagedRuntime: custodyB,
        activationTargets: stagedB.stagedTargets,
        metadata: stagedB.stagedMetadata,
        locators: stagedB.stagedLocators,
      });
      expect(pathsB1.entryPathsByPackageName.get(stagedB.stagedMetadata[0]!.packageName)).toContain(runtimeRootB);
      expect(pathsB2.entryPathsByPackageName.get(stagedB.stagedMetadata[0]!.packageName)).toBe(
        pathsB1.entryPathsByPackageName.get(stagedB.stagedMetadata[0]!.packageName),
      );
      const opensForB = opens.mock.calls.filter(([filePath]) =>
        String(filePath).startsWith(runtimeRootB),
      );
      expect(opensForB).toHaveLength(pluginIds.length);
      expect(fullReads).toHaveBeenCalledTimes(0);
      expect(fullIngests).toHaveBeenCalledTimes(0);
      expect(protocolParses).toHaveBeenCalledTimes(0);
    } finally {
      opens.mockRestore();
      realpaths.mockRestore();
      fullReads.mockRestore();
      fullIngests.mockRestore();
      protocolParses.mockRestore();
    }
  });

  it('uses the exact admitted summary for packaged activation without opening it twice', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-w94r1-admitted-'));
    tempDirs.push(root);
    const { stagedLocators, stagedTargets, stagedMetadata } = await stageRealBundledManifests(root, ['happier.scm.backend.git']);
    const locator = stagedLocators[0]!;
    if (!('manifestRelativePath' in locator)) throw new Error('Expected a file-backed locator');
    const raw = manifestFile.readBundledPluginManifest(locator, root);
    const admission = manifestFile.ingestBundledPluginManifest(locator, raw);
    if (!admission.ok) throw new Error('Fixture admission failed');
    const bundledDeclarations = [{
      ...locator, pluginRootPath: join(root, 'node_modules', stagedMetadata[0]!.packageName),
      devDaemonEntryPath: null, manifest: admission.manifest,
    }];
    const opens = vi.spyOn(fileSystem, 'openSync');
    try {
      const options = {
        runtimeRoot: root, locators: stagedLocators, activationTargets: stagedTargets, metadata: stagedMetadata,
        packagedRuntime: { root, provenance: 'packaged-module',
          packagedRuntime: { kind: 'cli_version_root', versionRootId: 'admitted-fixture' } },
        bundledDeclarations,
      } as const;
      const paths = resolvePackagedBundledActivationPaths(options);
      expect(paths.entryPathsByPackageName.get(stagedMetadata[0]!.packageName)).toBe(
        resolve(bundledDeclarations[0]!.pluginRootPath, admission.manifest.entrypoints!.daemon!),
      );
      expect(opens.mock.calls.filter(([path]) => path === join(root, locator.manifestRelativePath))).toHaveLength(0);
    } finally {
      opens.mockRestore();
    }
  });

  it('re-reads source/dev and unattested roots from disk on every call (N -> N) and observes live manifest edits', async () => {
    const devRoot = await mkdtemp(join(tmpdir(), 'happier-w94r1-dev-root-'));
    tempDirs.push(devRoot);
    const pluginId = 'happier.w94r1.dev.fixture';
    const packageName = '@happier-dev/plugins-w94r1-dev-fixture';
    const manifestRelativePath = 'assets/bundled-plugin-manifests/w94r1-dev-fixture.json';
    const manifestPath = join(devRoot, manifestRelativePath);
    await mkdir(dirname(manifestPath), { recursive: true });

    const writeEntrypointManifest = async (daemonEntry: string) => {
      const manifest = normalizePluginManifestV2(createPluginManifestV2Fixture({
        id: pluginId,
        entrypoints: { daemon: daemonEntry },
      }));
      await writeFile(manifestPath, renderBundledDeclarationAsset(JSON.stringify(manifest)), 'utf8');
    };

    const opens = vi.spyOn(fileSystem, 'openSync');
    const fullReads = vi.spyOn(manifestFile, 'readBundledPluginManifest');
    const fullIngests = vi.spyOn(manifestIngest, 'ingestCanonicalPluginManifest');
    try {
      await writeEntrypointManifest('./.happier-plugin/daemon-v1.mjs');
      const first = resolvePackagedBundledActivationPaths({
        runtimeRoot: devRoot,
        activationTargets: [{ pluginId, daemonEntryPath: packageName, sourceSpec: { kind: 'bundled' } }],
        metadata: [{ pluginId, packageName }],
        locators: [{ pluginId, manifestRelativePath }],
      });
      expect(first.entryPathsByPackageName.get(packageName)).toBe(
        join(devRoot, 'node_modules', packageName, '.happier-plugin', 'daemon-v1.mjs'),
      );

      // Mutate the on-disk manifest between calls; unattested/dev roots must observe the edit immediately.
      await writeEntrypointManifest('./.happier-plugin/daemon-v2.mjs');
      const second = resolvePackagedBundledActivationPaths({
        runtimeRoot: devRoot,
        activationTargets: [{ pluginId, daemonEntryPath: packageName, sourceSpec: { kind: 'bundled' } }],
        metadata: [{ pluginId, packageName }],
        locators: [{ pluginId, manifestRelativePath }],
      });
      expect(second.entryPathsByPackageName.get(packageName)).toBe(
        join(devRoot, 'node_modules', packageName, '.happier-plugin', 'daemon-v2.mjs'),
      );

      // Even a non-immutable source_declaration custody must NEVER enable caching.
      await writeEntrypointManifest('./.happier-plugin/daemon-v3.mjs');
      const third = resolvePackagedBundledActivationPaths({
        runtimeRoot: devRoot,
        packagedRuntime: {
          root: devRoot,
          packagedRuntime: { kind: 'source_declaration', packageName },
          provenance: 'packaged-module',
        },
        activationTargets: [{ pluginId, daemonEntryPath: packageName, sourceSpec: { kind: 'bundled' } }],
        metadata: [{ pluginId, packageName }],
        locators: [{ pluginId, manifestRelativePath }],
      });
      expect(third.entryPathsByPackageName.get(packageName)).toBe(
        join(devRoot, 'node_modules', packageName, '.happier-plugin', 'daemon-v3.mjs'),
      );

      const devOpens = opens.mock.calls.filter(([filePath]) => String(filePath) === manifestPath);
      expect(devOpens).toHaveLength(3);
      expect(fullReads).toHaveBeenCalledTimes(0);
      expect(fullIngests).toHaveBeenCalledTimes(0);
    } finally {
      opens.mockRestore();
      fullReads.mockRestore();
      fullIngests.mockRestore();
    }
  });

  it('enforces disk containment, path traversal refusal, symlink escape refusal, and strict header validation', async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'happier-w94r1-containment-'));
    tempDirs.push(tempRoot);
    const runtimeRoot = join(tempRoot, 'packaged-runtime');
    const outsideRoot = join(tempRoot, 'outside');
    await mkdir(runtimeRoot, { recursive: true });
    await mkdir(outsideRoot, { recursive: true });

    const custody: AuthoritativePackagedRuntimeCustody = {
      root: runtimeRoot,
      packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-w94r1-containment' },
      provenance: 'packaged-module',
    };
    const pluginId = 'happier.w94r1.containment';
    const packageName = '@happier-dev/plugins-w94r1-containment';

    // 1) `..` traversal in entrypoints.daemon fails closed.
    const traversalManifestRel = 'assets/bundled-plugin-manifests/traversal.json';
    const traversalManifestPath = join(runtimeRoot, traversalManifestRel);
    await mkdir(dirname(traversalManifestPath), { recursive: true });
    const traversalManifest = normalizePluginManifestV2(createPluginManifestV2Fixture({
      id: pluginId,
      entrypoints: { daemon: './../../escape.mjs' },
    }));
    await writeFile(traversalManifestPath, renderBundledDeclarationAsset(JSON.stringify(traversalManifest)), 'utf8');
    expect(() => resolvePackagedBundledActivationPaths({
      runtimeRoot,
      packagedRuntime: custody,
      activationTargets: [{ pluginId, daemonEntryPath: packageName, sourceSpec: { kind: 'bundled' } }],
      metadata: [{ pluginId, packageName }],
      locators: [{ pluginId, manifestRelativePath: traversalManifestRel }],
    })).toThrow(/not a contained relative path/u);

    // 2) `..` traversal in manifestRelativePath fails closed.
    const outsideManifestPath = join(outsideRoot, 'outside-manifest.json');
    const validManifest = normalizePluginManifestV2(createPluginManifestV2Fixture({
      id: pluginId,
      entrypoints: { daemon: './.happier-plugin/daemon.mjs' },
    }));
    await writeFile(outsideManifestPath, renderBundledDeclarationAsset(JSON.stringify(validManifest)), 'utf8');
    expect(() => resolvePackagedBundledActivationPaths({
      runtimeRoot,
      packagedRuntime: custody,
      activationTargets: [{ pluginId, daemonEntryPath: packageName, sourceSpec: { kind: 'bundled' } }],
      metadata: [{ pluginId, packageName }],
      locators: [{ pluginId, manifestRelativePath: '../outside/outside-manifest.json' }],
    })).toThrow(/escapes the CLI runtime root/u);

    // 3) Symlinked manifest pointing outside runtimeRoot fails closed.
    const symlinkManifestRel = 'assets/bundled-plugin-manifests/symlink-escape.json';
    const symlinkManifestPath = join(runtimeRoot, symlinkManifestRel);
    await symlink(outsideManifestPath, symlinkManifestPath);
    expect(() => resolvePackagedBundledActivationPaths({
      runtimeRoot,
      packagedRuntime: custody,
      activationTargets: [{ pluginId, daemonEntryPath: packageName, sourceSpec: { kind: 'bundled' } }],
      metadata: [{ pluginId, packageName }],
      locators: [{ pluginId, manifestRelativePath: symlinkManifestRel }],
    })).toThrow(/escapes the CLI runtime root/u);

    // 4) Symlinked daemon entrypoint pointing outside packageRoot fails closed even on warm header cache.
    const validManifestRel = 'assets/bundled-plugin-manifests/valid.json';
    const validManifestPath = join(runtimeRoot, validManifestRel);
    await writeFile(validManifestPath, renderBundledDeclarationAsset(JSON.stringify(validManifest)), 'utf8');
    const entryDir = join(runtimeRoot, 'node_modules', packageName, '.happier-plugin');
    const entryPath = join(entryDir, 'daemon.mjs');
    await mkdir(entryDir, { recursive: true });
    await writeFile(entryPath, 'export async function activate() {}\n', 'utf8');

    // Warm the immutable packaged root cache with a legitimate real file first.
    const warm = resolvePackagedBundledActivationPaths({
      runtimeRoot,
      packagedRuntime: custody,
      activationTargets: [{ pluginId, daemonEntryPath: packageName, sourceSpec: { kind: 'bundled' } }],
      metadata: [{ pluginId, packageName }],
      locators: [{ pluginId, manifestRelativePath: validManifestRel }],
    });
    expect(warm.entryPathsByPackageName.get(packageName)).toBe(entryPath);

    // Replace daemon.mjs with a symlink escaping outside runtimeRoot; containment check still refuses.
    const outsideEntryPath = join(outsideRoot, 'evil.mjs');
    await writeFile(outsideEntryPath, 'export async function activate() {}\n', 'utf8');
    await rm(entryPath);
    await symlink(outsideEntryPath, entryPath);
    expect(() => resolvePackagedBundledActivationPaths({
      runtimeRoot,
      packagedRuntime: custody,
      activationTargets: [{ pluginId, daemonEntryPath: packageName, sourceSpec: { kind: 'bundled' } }],
      metadata: [{ pluginId, packageName }],
      locators: [{ pluginId, manifestRelativePath: validManifestRel }],
    })).toThrow(/escapes the CLI runtime root/u);

    // 5) Malformed header fields (e.g. non-string entrypoints.daemon) fail closed.
    const malformedRel = 'assets/bundled-plugin-manifests/malformed.json';
    const malformedPath = join(runtimeRoot, malformedRel);
    const malformedRaw = { ...validManifest, entrypoints: { daemon: 123 } };
    await writeFile(malformedPath, renderBundledDeclarationAsset(JSON.stringify(malformedRaw)), 'utf8');
    expect(() => resolvePackagedBundledActivationPaths({
      runtimeRoot,
      packagedRuntime: custody,
      activationTargets: [{ pluginId, daemonEntryPath: packageName, sourceSpec: { kind: 'bundled' } }],
      metadata: [{ pluginId, packageName }],
      locators: [{ pluginId, manifestRelativePath: malformedRel }],
    })).toThrow(/Bundled plugin packaged activation metadata is invalid/u);
  });

  it('refuses a manifest replaced with an escaping symlink even on a warm immutable packaged root cache hit', async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), 'happier-w94r1-warm-manifest-escape-'));
    tempDirs.push(tempRoot);
    const runtimeRoot = join(tempRoot, 'packaged-runtime');
    const outsideRoot = join(tempRoot, 'outside');
    await mkdir(runtimeRoot, { recursive: true });
    await mkdir(outsideRoot, { recursive: true });

    const pluginId = 'happier.w94r1.warm.manifest';
    const packageName = '@happier-dev/plugins-w94r1-warm-manifest';
    const manifestRel = 'assets/bundled-plugin-manifests/warm-manifest.json';
    const manifestPath = join(runtimeRoot, manifestRel);
    const outsideManifestPath = join(outsideRoot, 'escaped-manifest.json');
    const entryDir = join(runtimeRoot, 'node_modules', packageName, '.happier-plugin');
    const entryPath = join(entryDir, 'daemon.mjs');

    const validManifest = normalizePluginManifestV2(createPluginManifestV2Fixture({
      id: pluginId,
      entrypoints: { daemon: './.happier-plugin/daemon.mjs' },
    }));
    const assetBytes = renderBundledDeclarationAsset(JSON.stringify(validManifest));
    await mkdir(dirname(manifestPath), { recursive: true });
    await mkdir(entryDir, { recursive: true });
    await writeFile(manifestPath, assetBytes, 'utf8');
    await writeFile(outsideManifestPath, assetBytes, 'utf8');
    await writeFile(entryPath, 'export async function activate() {}\n', 'utf8');

    const custody: AuthoritativePackagedRuntimeCustody = {
      root: runtimeRoot,
      packagedRuntime: { kind: 'cli_version_root', versionRootId: 'cli-w94r1-warm-manifest' },
      provenance: 'packaged-module',
    };

    const opens = vi.spyOn(fileSystem, 'openSync');
    try {
      // Lookup #1: populates the immutable packaged root header cache.
      const first = resolvePackagedBundledActivationPaths({
        runtimeRoot,
        packagedRuntime: custody,
        activationTargets: [{ pluginId, daemonEntryPath: packageName, sourceSpec: { kind: 'bundled' } }],
        metadata: [{ pluginId, packageName }],
        locators: [{ pluginId, manifestRelativePath: manifestRel }],
      });
      expect(first.entryPathsByPackageName.get(packageName)).toBe(entryPath);
      expect(opens.mock.calls.filter(([filePath]) => String(filePath) === manifestPath)).toHaveLength(1);

      // Replace the on-disk manifest with a symlink escaping runtimeRoot before lookup #2.
      await rm(manifestPath);
      await symlink(outsideManifestPath, manifestPath);

      // Lookup #2: warm header cache MUST still run manifest disk containment and reject.
      expect(() => resolvePackagedBundledActivationPaths({
        runtimeRoot,
        packagedRuntime: custody,
        activationTargets: [{ pluginId, daemonEntryPath: packageName, sourceSpec: { kind: 'bundled' } }],
        metadata: [{ pluginId, packageName }],
        locators: [{ pluginId, manifestRelativePath: manifestRel }],
      })).toThrow(/escapes the CLI runtime root/u);

      // Still zero extra disk opens on the warm hit.
      expect(opens.mock.calls.filter(([filePath]) => String(filePath) === manifestPath)).toHaveLength(1);
    } finally {
      opens.mockRestore();
    }
  });
});
