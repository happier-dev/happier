import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createDaemonPluginChangeService } from '@/plugins/daemon/changeService';
import { createTestNpmTarball } from '@/plugins/distribution/testkit/npmTarball';
import { createDaemonPathPluginChangePreparer } from '@/plugins/daemon/pathChangePreparer';
import { successfulManagedPluginPnpmBoundary } from '@/plugins/testkit/managedPnpmBoundary';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';

import { executePluginDevLoopAction } from './actions';
import { buildPluginInstallApprovalPreview } from './installApprovalPreview';
import { createPluginInstallationReviewFixture } from '@happier-dev/protocol/testing/pluginInstallationReviewFixture';
import * as tar from 'tar';
import { PluginManifestV2Schema } from '@happier-dev/protocol';

const daemonBoundary = vi.hoisted(() => ({
  ensureRunning: vi.fn(async () => undefined),
  requestChange: vi.fn(),
  previewInstall: vi.fn(),
  decideChange: vi.fn(),
  development: vi.fn(),
}));

vi.mock('@/daemon/ensureDaemon', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/ensureDaemon')>(),
  ensureDaemonRunningForSessionCommand: daemonBoundary.ensureRunning,
}));

vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestDaemonPluginChange: daemonBoundary.requestChange,
  previewDaemonPluginInstall: daemonBoundary.previewInstall,
  decideDaemonPluginChange: daemonBoundary.decideChange,
  controlDaemonPluginDevelopment: daemonBoundary.development,
}));

/**
 * The Agent-facing authoring journey against the bytes `plugins.scaffold`
 * actually produces: a code-defined author root with no `.happier-plugin`
 * descriptor. Nothing here writes a synthetic legacy manifest, so the approval
 * preview and the install Action must both reach the daemon-owned install path
 * through the canonical author-source resolver rather than a manifest-only one.
 *
 * The only substituted boundary is the daemon transport itself.
 */
describe('scaffold → install authoring journey', () => {
  beforeEach(() => { daemonBoundary.ensureRunning.mockClear(); });
  it('shares a theme batch through scaffold and pack without installing or publishing it', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'happier-theme-share-'));
    daemonBoundary.requestChange.mockReset();
    daemonBoundary.development.mockReset();
    try {
      const targetDir = join(workspaceRoot, 'themes');
      const theme = { schemaVersion: 1, id: 'shared', name: 'Shared theme', createdAt: '2026-11-16', updatedAt: '2026-11-16',
        base: { light: 'light', dark: 'dark' }, overrides: { light: {}, dark: {} }, css: '[data-surface="session"] { color: red; }' };
      const scaffold = await executePluginDevLoopAction({ actionId: 'plugins.scaffold',
        input: { template: 'themes', themes: [theme], targetDir, id: 'acme.shared-themes', name: 'Shared themes' }, workspaceRoot });
      expect(scaffold).toMatchObject({ ok: true, createdPaths: { targetDir } });
      const outPath = join(workspaceRoot, 'shared.tgz');
      const packed = await executePluginDevLoopAction({ actionId: 'plugins.pack', input: { locator: targetDir, outPath }, workspaceRoot });
      expect(packed, JSON.stringify(packed)).toMatchObject({ ok: true, package: { archivePath: outPath, archiveDigest: expect.any(String) } });
      const contents: string[] = [];
      await tar.t({ file: outPath, onEntry: entry => { contents.push(entry.path); } });
      expect(contents).toContain('package/.happier-plugin/plugin.json');
      const extracted = join(workspaceRoot, 'extracted');
      await mkdir(extracted);
      await tar.x({ file: outPath, cwd: extracted });
      expect(PluginManifestV2Schema.parse(JSON.parse(await readFile(join(extracted, 'package/.happier-plugin/plugin.json'), 'utf8')))
        .contributes.themes).toEqual([{ id: 'theme-1', theme }]);
      expect(daemonBoundary.requestChange).not.toHaveBeenCalled();
      expect(daemonBoundary.development).not.toHaveBeenCalled();
    } finally { await rm(workspaceRoot, { recursive: true, force: true }); }
  });
  it('previews and registers a pristine code-defined scaffold through the daemon development-root owner', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-scaffold-install-'));
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-plugin-scaffold-home-'));
    const targetDir = join(workspaceRoot, 'fresh-plugin');
    daemonBoundary.requestChange.mockReset();
    daemonBoundary.development.mockReset();
    daemonBoundary.requestChange.mockResolvedValue({
      kind: 'committed', pluginId: 'acme.fresh-scaffold', desiredGeneration: 'generation-1',
      appliedGeneration: 'generation-1', pendingSurfaces: [],
    });

    try {
      await expect(executePluginDevLoopAction({
        actionId: 'plugins.scaffold',
        input: { targetDir, id: 'acme.fresh-scaffold', name: 'Fresh Scaffold' },
        workspaceRoot,
        happyHomeDir,
      })).resolves.toMatchObject({
        ok: true,
        kind: 'plugins_scaffold',
        plugin: { pluginId: 'acme.fresh-scaffold' },
      });
      await expect(readFile(join(targetDir, '.happier-plugin', 'plugin.json'), 'utf8')).rejects.toMatchObject({
        code: 'ENOENT',
      });

      const preview = await buildPluginInstallApprovalPreview({
        input: { path: targetDir, dev: true },
        defaultPreview: { actionId: 'plugins.install' },
        workspaceRoot,
        daemonEvaluation: {
          kind: 'reviewRequired', reviewKind: 'installation', pendingChangeId: 'pending-code-install',
          reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
          review: createPluginInstallationReviewFixture({
            pluginId: 'acme.fresh-scaffold', source: { kind: 'path', locator: targetDir },
            updateChannel: { kind: 'path', locator: targetDir, development: true },
          }),
        },
      });
      expect(preview).toMatchObject({
        actionId: 'plugins.install',
        pluginInstall: {
          ok: true,
          source: { kind: 'path', dev: true },
          permissionsDisclosure: 'daemonEvaluated',
          pendingReview: expect.objectContaining({ pendingChangeId: 'pending-code-install' }),
        },
      });
      expect(preview).not.toHaveProperty('pluginInstall.diagnostics');
      expect(preview).not.toHaveProperty('pluginInstall.permissions');

      await expect(executePluginDevLoopAction({
        actionId: 'plugins.install',
        input: { path: targetDir, dev: true },
        workspaceRoot,
        happyHomeDir,
      })).resolves.toMatchObject({
        ok: true,
        kind: 'plugins_install',
        outcome: 'applied',
        change: { kind: 'committed', pluginId: 'acme.fresh-scaffold' },
      });
      expect(daemonBoundary.requestChange).toHaveBeenCalledWith({
        kind: 'development', sourceRootPath: targetDir,
      });
      expect(daemonBoundary.development).not.toHaveBeenCalled();

    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it.each(['folder', 'archive'] as const)('previews the supplied %s over an older installed plugin', async (kind) => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'happier-preview-source-'));
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-preview-home-'));
    const pluginId = 'acme.preview-upgrade';
    const folder = join(workspaceRoot, 'plugin');
    const manifestPath = '.happier-plugin/plugin.json';
    const service = createDaemonPluginChangeService({ prepare: createDaemonPathPluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: { prepare: async () => ({ abort: async () => undefined, adopt: async () => undefined }) },
    }) });
    daemonBoundary.requestChange.mockClear();
    try {
      await mkdir(join(folder, '.happier-plugin'), { recursive: true });
      const installed = createPluginManifestV2Fixture({ id: pluginId, version: '1.0.0', entrypoints: {} });
      await writeFile(join(folder, manifestPath), JSON.stringify(installed));
      const review = await service.requestPluginChange({ kind: 'installPath', locator: folder });
      if (review.kind !== 'reviewRequired') throw new Error(JSON.stringify(review));
      await expect(service.decidePluginChange({ pendingChangeId: review.pendingChangeId, decision: 'installAndTrust' }))
        .resolves.toMatchObject({ kind: 'committed', pluginId });
      const store = createPluginRegistryStateStore({ happyHomeDir });
      const before = await store.readSnapshot();
      const candidate = { ...installed, version: '2.0.0' };
      const path = kind === 'folder' ? folder : join(workspaceRoot, 'plugin.tgz');
      if (kind === 'folder') {
        await writeFile(join(folder, manifestPath), JSON.stringify(candidate));
      } else {
        const archive = await createTestNpmTarball([
          { name: 'package/package.json', body: JSON.stringify({ name: 'preview-upgrade', version: candidate.version,
            keywords: ['happier-plugin'], files: ['.happier-plugin'],
            happier: { manifest: manifestPath } }) },
          { name: `package/${manifestPath}`, body: JSON.stringify(candidate) },
        ]);
        await writeFile(path, archive);
      }
      const result = await executePluginDevLoopAction({
        actionId: 'plugins.install', input: { path, dryRun: true, ...(kind === 'archive' ? { kind } : {}) },
        workspaceRoot, happyHomeDir,
      });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, dryRun: true, plugin: { pluginId, version: '2.0.0' } });
      expect(await store.readSnapshot()).toEqual(before);
      expect(daemonBoundary.requestChange).not.toHaveBeenCalled();
    } finally {
      await service.shutdown();
      await rm(workspaceRoot, { recursive: true, force: true });
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('previews a plugin written in code through the running daemon and leaves nothing behind', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-scaffold-dryrun-'));
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-plugin-scaffold-dryrun-home-'));
    const targetDir = join(workspaceRoot, 'fresh-plugin');
    daemonBoundary.requestChange.mockReset();
    const service = createDaemonPluginChangeService({ prepare: createDaemonPathPluginChangePreparer({
      happyHomeDir,
      runtimeLifecycle: { prepare: async () => { throw new Error('A preview must not activate the plugin'); } },
      runManagedPluginPnpm: successfulManagedPluginPnpmBoundary,
      runPluginUiArtifactBuild: async ({ projectRoot }) => ({ ok: true, projectRoot, built: false }),
    }) });
    const preview = async (authority: 'present_user' | undefined, dev = true) => await executePluginDevLoopAction({
      actionId: 'plugins.install', input: { path: targetDir, dev, dryRun: true, sdkRegistryOrigin: 'http://127.0.0.1:4873' }, workspaceRoot, happyHomeDir,
      ...(authority ? { context: { authority } } : {}),
    });

    try {
      await mkdir(join(targetDir, 'src'), { recursive: true });
      await writeFile(join(targetDir, 'package.json'), '{"name":"fresh-plugin","type":"module"}');
      const manifest = createPluginManifestV2Fixture({ id: 'acme.fresh-dryrun', displayName: 'Fresh Dry Run', contributes: {
        agents: [{ id: 'fresh', title: 'Fresh', runtime: { kind: 'custom' }, primary: 'sessions', connectedAccounts: [{ purpose: 'upstream', service: { pluginId: 'acme.accounts', localId: 'account' } }],
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
        managedDependencies: [
        { id: 'engine', title: 'Notes engine', executable: 'notes', sources: [{ kind: 'managedJavaScriptPackage', installId: 'dep.notes', packageName: 'notes-engine', version: '1.0.0' }] },
        { id: 'git', title: 'Git', executable: 'git', sources: [{ kind: 'system', executableNames: ['git'] }] },
      ] } });
      await writeFile(join(targetDir, 'src/index.ts'), `export const manifest = ${JSON.stringify(manifest)};\nexport function activate() {}\n`);
      daemonBoundary.previewInstall.mockImplementation(async (request) => await service.previewPluginInstall(request));

      // A Home that has run its daemon already holds an empty registry.
      await createPluginRegistryStateStore({ happyHomeDir }).initialize();
      const before = (await readdir(happyHomeDir, { recursive: true })).sort();

      const shown = await preview('present_user');
      expect(shown, JSON.stringify(shown)).toMatchObject({
        ok: true, kind: 'plugins_install', dryRun: true, alreadyInstalled: false,
        plugin: { pluginId: 'acme.fresh-dryrun', title: 'Fresh Dry Run' },
        preview: { pluginId: 'acme.fresh-dryrun', source: { kind: 'path' } },
        summary: { contributions: expect.arrayContaining([{ family: 'managedDependencies', count: 2 }]), managedDependencies: ['Notes engine'],
          requiredHostAccess: [expect.objectContaining({ capability: 'connectedAccounts', reason: expect.stringContaining('account') })] },
      });
      expect(daemonBoundary.previewInstall).toHaveBeenCalledWith({
        kind: 'development', sourceRootPath: targetDir, sdkRegistryOrigin: 'http://127.0.0.1:4873',
      });
      // Without --dev the install itself has no manifest to read, so its preview says what to type instead.
      await expect(preview('present_user', false)).resolves.toMatchObject({
        ok: false, diagnostics: [{ code: 'plugin_manifest_missing', message: expect.stringContaining('--dev') }],
      });
      expect(await service.listPendingPluginChanges()).toEqual({ changes: [] });
      expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins).toEqual({});
      expect((await readdir(happyHomeDir, { recursive: true })).sort()).toEqual(before);

      // Evaluating code is the person's choice; anyone else goes through the reviewed install.
      daemonBoundary.previewInstall.mockClear();
      await expect(preview(undefined)).resolves.toMatchObject({ ok: false, diagnostics: [{ code: 'plugin_source_kind_unsupported' }] });
      expect(daemonBoundary.previewInstall).not.toHaveBeenCalled();

      daemonBoundary.previewInstall.mockResolvedValue({ kind: 'daemonNotRunning' });
      await expect(preview('present_user')).resolves.toMatchObject({
        ok: false, diagnostics: [{ message: expect.stringContaining('happier daemon start') }],
      });
      expect(daemonBoundary.requestChange).not.toHaveBeenCalled();
      expect(daemonBoundary.ensureRunning).not.toHaveBeenCalled();
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });
});
