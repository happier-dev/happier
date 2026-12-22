import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BUNDLED_FIRST_PARTY_PLUGIN_COMMAND_METADATA } from '@/plugins/projection/registry/sources/generatedBundledPluginManifests';
import { resolvePluginStorePathLayout } from '@/plugins/store/pathLayout';
import { stateRevisionPath } from '@/plugins/store/registry/installationStateRevisionFile';

const hoisted = vi.hoisted(() => ({
  admittedModuleLoadedSpy: vi.fn(),
  admittedLoadCallSpy: vi.fn(),
}));

vi.mock('@/plugins/discovery/load/admitted', async (importOriginal) => {
  hoisted.admittedModuleLoadedSpy();
  const actual = await importOriginal<typeof import('@/plugins/discovery/load/admitted')>();
  return {
    ...actual,
    loadAdmittedInstalledPluginDeclarations: async (...args: Parameters<typeof actual.loadAdmittedInstalledPluginDeclarations>) => {
      hoisted.admittedLoadCallSpy(...args);
      return await actual.loadAdmittedInstalledPluginDeclarations(...args);
    },
  };
});

const temporaryDirectories: string[] = [];

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'happier-root-help-fastpath-'));
  temporaryDirectories.push(directory);
  return directory;
}

async function writeEmptyInitializedRegistry(happyHomeDir: string): Promise<ReturnType<typeof resolvePluginStorePathLayout>> {
  const paths = resolvePluginStorePathLayout(happyHomeDir);
  const revisionFile = stateRevisionPath(paths, 'state-0');
  await mkdir(paths.stateDir, { recursive: true });
  await mkdir(dirname(revisionFile), { recursive: true });
  await writeFile(paths.registryCurrentFilePath, JSON.stringify({
    t: 'happier_plugin_registry_commit_v1',
    schemaVersion: 1,
    revision: 0,
    transactionId: 'tx-init-0',
    baseRevision: null,
    installationState: { revisionId: 'state-0' },
    pluginOccurrenceIds: {},
    createdAtMs: 1_700_000_000_000,
    creator: { pid: 1234, instanceId: 'inst-0' },
  }));
  await writeFile(revisionFile, JSON.stringify({
    t: 'happier_plugin_installations_v1',
    schemaVersion: 1,
    revisionId: 'state-0',
    createdAtMs: 1_700_000_000_000,
    plugins: {},
    rollbackRetention: [],
    runtimeCatalog: {
      t: 'happier_plugin_state_v1',
      schemaVersion: 1,
      plugins: {},
    },
  }));
  return paths;
}

afterEach(async () => {
  hoisted.admittedLoadCallSpy.mockClear();
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe('root help empty-registry fast path', () => {
  it('never loads admitted.ts when plugin-registry-current.v1.json has empty pluginOccurrenceIds and empty revision', async () => {
    const happyHomeDir = await temporaryDirectory();
    await writeEmptyInitializedRegistry(happyHomeDir);

    const { projectBundledRootHelpEntries, resolveRootHelpEntries } = await import('./rootHelp');
    const { renderRootHelpText } = await import('./rootHelpText');

    const entries = await resolveRootHelpEntries(happyHomeDir);

    expect(hoisted.admittedModuleLoadedSpy).not.toHaveBeenCalled();
    expect(hoisted.admittedLoadCallSpy).not.toHaveBeenCalled();
    expect(renderRootHelpText(entries)).toBe(
      renderRootHelpText(projectBundledRootHelpEntries(BUNDLED_FIRST_PARTY_PLUGIN_COMMAND_METADATA)),
    );
  });

  it('serves Design family help from the current bundled declaration', async () => {
    const happyHomeDir = await temporaryDirectory();
    await writeEmptyInitializedRegistry(happyHomeDir);
    const { loadCurrentBundledPluginLocatorResult } = await import('@/plugins/projection/registry/builtIn/locators');
    const { resolveReadOnlyPluginCommandHelp } = await import('./pluginCommandHelp');
    const bundled = loadCurrentBundledPluginLocatorResult().loadedPlugins.find(plugin => plugin.pluginId === 'happier.design');
    const commands = bundled?.manifest.contributes.actions.filter(action => action.cli?.path[0] === 'design'
      && action.surfaces.includes('cli') && (action.cli.visibility ?? 'default') === 'default');
    expect(commands?.length).toBeGreaterThan(0);
    const help = await resolveReadOnlyPluginCommandHelp(['design', '--help'], happyHomeDir);
    expect(help?.split('\n').filter(line => line.startsWith('  ')).sort()).toEqual(commands?.map(action =>
      `  ${action.cli!.path.slice(1).join(' ')}  ${action.description ?? action.title}`).sort());
    expect(hoisted.admittedLoadCallSpy).not.toHaveBeenCalled();
  });

  it('falls back to admitted.ts on malformed registry JSON and preserves canonical failure', async () => {
    const happyHomeDir = await temporaryDirectory();
    const paths = resolvePluginStorePathLayout(happyHomeDir);
    await mkdir(paths.stateDir, { recursive: true });
    await writeFile(paths.registryCurrentFilePath, '{"schemaVersion":999}');

    const { resolveRootHelpEntries } = await import('./rootHelp');

    await expect(resolveRootHelpEntries(happyHomeDir)).rejects.toMatchObject({
      name: 'PluginRegistryCommitRecordInvalidError',
    });
    expect(hoisted.admittedLoadCallSpy).toHaveBeenCalledTimes(1);
  }, 60_000);

  it('falls back to admitted.ts on malformed state revision', async () => {
    const happyHomeDir = await temporaryDirectory();
    const paths = await writeEmptyInitializedRegistry(happyHomeDir);
    await writeFile(stateRevisionPath(paths, 'state-0'), '{invalid');

    const { resolveRootHelpEntries } = await import('./rootHelp');

    await expect(resolveRootHelpEntries(happyHomeDir)).rejects.toThrow('Invalid installation state revision');
    expect(hoisted.admittedLoadCallSpy).toHaveBeenCalledTimes(1);
  });

  it('falls back to admitted.ts on non-empty pluginOccurrenceIds', async () => {
    const happyHomeDir = await temporaryDirectory();
    const paths = await writeEmptyInitializedRegistry(happyHomeDir);
    await writeFile(paths.registryCurrentFilePath, JSON.stringify({
      t: 'happier_plugin_registry_commit_v1',
      schemaVersion: 1,
      revision: 1,
      transactionId: 'tx-install-1',
      baseRevision: 0,
      installationState: { revisionId: 'state-0' },
      pluginOccurrenceIds: { 'acme.demo': { immutableGenerationId: 'gen-1' } },
      createdAtMs: 1_700_000_000_000,
      creator: { pid: 1234, instanceId: 'inst-0' },
    }));

    const { resolveRootHelpEntries } = await import('./rootHelp');
    await resolveRootHelpEntries(happyHomeDir);
    expect(hoisted.admittedLoadCallSpy).toHaveBeenCalledTimes(1);
  });
});
