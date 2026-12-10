import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import {
  createWorkspaceSourceResolver, readCliSourceEntries, readWorkspacePackages, runtimePackageExports,
  SOURCE_RUNTIME_COMMONJS_BANNER, SOURCE_RUNTIME_COMMONJS_DEFINE, SOURCE_RUNTIME_OUTPUT_OPTIONS,
} from '../../../../packages/cli-common/sourceRuntimeEntries.mjs';

const repoDir = resolve(import.meta.dirname, '../../../..');
const requireFromProject = createRequire(join(repoDir, 'apps/cli/package.json'));
const { build, transform } = requireFromProject('esbuild');
const packageName = '@happier-dev/plugins-claude';
const forkSource = join(repoDir, 'packages/plugins/claude/src/agent/runtime/remote/sdk/forkAtMessage.js');
const layouts = [
  { name: 'retained daemon', host: 'apps/cli/src', plugin: 'packages/plugins/claude' },
  { name: 'native guest', host: 'package-dist', plugin: `node_modules/${packageName}` },
];

for (const { name, host, plugin } of layouts) {
  test(`Claude's native fork returns the provider refusal from a ${name} shared chunk`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier Claude fork #%-'));
    try {
      const { entries, pluginMetadata, privatePluginEntryResolver } = await readCliSourceEntries({
        repoDir, manifest: {}, transform, pluginPrefix: () => plugin,
        readText: path => path.endsWith('generatedBundledPluginManifests.ts')
          ? `export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS = ${JSON.stringify([
            { sourceSpec: { locator: packageName }, manifest: { runtime: {} } },
          ])}`
          : readFile(path, 'utf8'),
      });
      delete entries['apps/cli/src/index'];
      delete entries[`${plugin}/dist/index`];
      // Separate entry points put shared dependencies in a host chunk.
      const forkImport = relative(root, forkSource).split(sep).join('/');
      const specifier = forkImport.startsWith('.') ? forkImport : './' + forkImport;
      for (const entry of ['caller', 'second-caller']) {
        const path = join(root, `${entry}.mjs`);
        await writeFile(path, `export { forkClaudeSdkSessionAtMessage } from ${JSON.stringify(specifier)};`);
        entries[`${host}/${entry}`] = path;
      }
      const { package: manifest } = pluginMetadata[0];
      for (const [directory, metadata] of [
        [dirname(join(root, host)), { type: 'module' }],
        [join(root, plugin), { ...manifest, exports: runtimePackageExports(manifest.exports), imports: runtimePackageExports(manifest.imports) }],
      ]) {
        await mkdir(directory, { recursive: true });
        await writeFile(join(directory, 'package.json'), JSON.stringify(metadata));
      }
      await build({
        absWorkingDir: repoDir, entryPoints: entries, outdir: root,
        chunkNames: `${host}/chunks/[name]-[hash]`, bundle: true, splitting: true,
        platform: 'node', format: 'esm', logLevel: 'silent',
        ...SOURCE_RUNTIME_OUTPUT_OPTIONS,
        banner: { js: SOURCE_RUNTIME_COMMONJS_BANNER },
        define: SOURCE_RUNTIME_COMMONJS_DEFINE,
        plugins: [privatePluginEntryResolver, createWorkspaceSourceResolver({
          workspacePackages: await readWorkspacePackages(repoDir), requireFromProject,
          externalPackages: [],
        })],
      });
      const { forkClaudeSdkSessionAtMessage } = await import(pathToFileURL(join(root, host, 'caller.js')).href);
      await assert.rejects(() => forkClaudeSdkSessionAtMessage({
        directory: root,
        providerSessionId: randomUUID(),
        checkpoint: randomUUID(),
        launchEnv: { CLAUDE_CONFIG_DIR: join(root, 'empty-profile') },
        signal: new AbortController().signal,
      }), { code: 'agent_session_fork_unavailable' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
