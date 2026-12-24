import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  createWorkspaceSourceResolver, readCliSourceEntries, readWorkspacePackages, runtimePackageExports,
  SOURCE_RUNTIME_COMMONJS_BANNER, SOURCE_RUNTIME_COMMONJS_DEFINE, SOURCE_RUNTIME_OUTPUT_OPTIONS,
} from '../../../../packages/cli-common/sourceRuntimeEntries.mjs';

const repoDir = resolve(import.meta.dirname, '../../../..');
const requireFromProject = createRequire(join(repoDir, 'apps/cli/package.json'));
const { build, transform } = requireFromProject('esbuild');
const { imports: cliImports } = requireFromProject('./package.json');

/** The two places a built CLI keeps a plugin: beside a daemon run from source, and in the installed package. */
export const PLUGIN_WORKER_LAYOUTS = ['retained daemon', 'native guest'];

/**
 * Builds one plugin and a CLI chunk that shares `source`, as the real CLI build does, and hands that chunk's exports to `run`.
 * A plugin module that starts a worker must work from there.
 */
export async function runFromSplitCliLayout({ layout, plugin, source, exportName }, run) {
  const packageName = `@happier-dev/plugins-${plugin}`;
  const [host, pluginDir] = layout === 'native guest'
    ? ['package-dist', `node_modules/${packageName}`] : ['apps/cli/src', `packages/plugins/${plugin}`];
  // Exercise URL encoding in the worker's own path too.
  const root = await mkdtemp(join(tmpdir(), 'happier worker #%-'));
  try {
    const { entries, pluginMetadata, privatePluginEntryResolver } = await readCliSourceEntries({
      repoDir, manifest: {}, transform, pluginPrefix: () => pluginDir,
      // Limit the real entry projection to this plugin. The daemon entry is irrelevant
      // to this probe, which calls the actual owner from a CLI chunk.
      readText: path => path.endsWith('generatedBundledPluginManifests.ts')
        ? `export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS = ${JSON.stringify([
          { sourceSpec: { locator: packageName }, manifest: { runtime: {} } },
        ])}`
        : readFile(path, 'utf8'),
    });
    delete entries['apps/cli/src/index'];
    delete entries[`${pluginDir}/dist/index`];
    for (const entry of ['caller', 'second-caller']) {
      const path = join(root, `${entry}.mjs`);
      // Relative, as the plugin's own modules name it.
      const specifier = relative(root, join(repoDir, 'packages/plugins', plugin, source)).replaceAll('\\', '/');
      await writeFile(path, `export { ${exportName} } from ${JSON.stringify(specifier)};`);
      entries[`${host}/${entry}`] = path;
    }
    const { package: manifest } = pluginMetadata[0];
    for (const [directory, metadata] of [
      [dirname(join(root, host)), { type: 'module', imports: cliImports }],
      [join(root, pluginDir), { ...manifest, exports: runtimePackageExports(manifest.exports), imports: runtimePackageExports(manifest.imports) }],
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
    await run(await import(pathToFileURL(join(root, host, 'caller.js')).href), root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
