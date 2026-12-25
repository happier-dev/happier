import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createWorkspaceSourceResolver,
  readCliSourceEntries,
  readWorkspacePackages,
  SOURCE_CONDITION,
  SOURCE_RUNTIME_OUTPUT_OPTIONS,
} from '@happier-dev/cli-common/sourceRuntimeEntries';
import { expect, it } from 'vitest';

import { projectPath } from '@/projectPath';

/**
 * The CLI's own on-demand modules reach the whole CLI (5,800 modules), whose links the full build proves.
 * This test is about the watcher's link to the GitHub plugin, so those modules stay empty here.
 */
const emptyOnDemandCliModules: import('esbuild').Plugin = {
  name: 'empty-on-demand-cli-modules',
  setup(builder) {
    const namespace = 'empty-on-demand-cli-module';
    builder.onResolve({ filter: /^(?:@\/|\.)/ }, ({ kind, importer, path }) => (
      kind === 'dynamic-import' && importer.startsWith(join(projectPath(), 'src')) ? { path, namespace } : undefined));
    builder.onLoad({ filter: /.*/, namespace }, () => ({ contents: 'module.exports = {};', loader: 'js' }));
  },
};

it('keeps the GitHub watcher brokers inside the guest CLI dist closure', async () => {
  const cliRoot = projectPath();
  const repoDir = join(cliRoot, '../..');
  const requireFromProject = createRequire(join(cliRoot, 'package.json'));
  const esbuild = requireFromProject('esbuild') as typeof import('esbuild');
  const cliDistBuildManifest: typeof import('@happier-dev/cli-common/cliDistBuildManifest') =
    requireFromProject('@happier-dev/cli-common/cliDistBuildManifest');
  const manifest = JSON.parse(await readFile(join(cliRoot, 'package.json'), 'utf8'));
  const { entries } = await readCliSourceEntries({
    repoDir, manifest, transform: esbuild.transform,
    mainOutput: 'package-dist/index', publicPrefix: 'package-dist',
    pluginPrefix: (name) => `node_modules/${name}`,
  });
  const daemonOutput = 'node_modules/@happier-dev/plugins-scm-github/.happier-plugin-build/daemon';
  const daemonEntry = entries[daemonOutput];
  expect(daemonEntry).toBeDefined();
  const payload = await mkdtemp(join(tmpdir(), 'happier-github-watcher-bundle-'));
  try {
    // The native guest builder emits the plugin as a separate entry outside
    // package-dist. The closure may link to it only as a declared workspace package.
    await esbuild.build({
      absWorkingDir: repoDir,
      entryPoints: {
        [daemonOutput]: daemonEntry!,
        'package-dist/watcher': join(cliRoot, 'src/providers/broker/teamCredentialWatcherClient.ts'),
        'package-dist/custodian': join(cliRoot, 'src/providers/broker/teamCredentialBrokerWatcherRead.ts'),
      },
      outdir: payload,
      chunkNames: 'package-dist/chunks/[name]-[hash]',
      bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node20',
      ...SOURCE_RUNTIME_OUTPUT_OPTIONS,
      conditions: [SOURCE_CONDITION],
      logLevel: 'silent',
      plugins: [emptyOnDemandCliModules, createWorkspaceSourceResolver({ workspacePackages: await readWorkspacePackages(repoDir), requireFromProject })],
    });
    const entrypoint = join(payload, 'package-dist/watcher.js');
    cliDistBuildManifest.writeCliDistBuildManifest(entrypoint, {
      workspaceRuntimeIdentity: 'a'.repeat(64),
      workspaceRuntimePackages: ['@happier-dev/plugins-scm-github'],
    });
    expect(cliDistBuildManifest.readCliDistBuildManifest(entrypoint).ok).toBe(true);
  } finally {
    await rm(payload, { recursive: true, force: true });
  }
}, 120_000);
