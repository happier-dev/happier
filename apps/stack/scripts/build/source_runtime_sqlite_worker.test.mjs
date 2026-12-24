import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

import {
  createWorkspaceSourceResolver, readCliSourceEntries, readWorkspacePackages, runtimePackageExports,
  SOURCE_RUNTIME_COMMONJS_BANNER, SOURCE_RUNTIME_COMMONJS_DEFINE, SOURCE_RUNTIME_OUTPUT_OPTIONS,
} from '../../../../packages/cli-common/sourceRuntimeEntries.mjs';

const repoDir = resolve(import.meta.dirname, '../../../..');
const requireFromProject = createRequire(join(repoDir, 'apps/cli/package.json'));
const { build, transform } = requireFromProject('esbuild');
const { imports: cliImports } = requireFromProject('./package.json');
const packageName = '@happier-dev/plugins-database-workbench';
const connectionSource = join(repoDir, 'packages/plugins/database-workbench/src/connection.ts');
const layouts = [
  { name: 'retained daemon', host: 'apps/cli/src', plugin: 'packages/plugins/database-workbench' },
  { name: 'native guest', host: 'package-dist', plugin: `node_modules/${packageName}` },
];

for (const { name, host, plugin } of layouts) {
  test(`opens SQLite from the ${name} split layout`, async () => {
    // Exercise URL encoding in both the worker's own path and the selected file.
    const root = await mkdtemp(join(tmpdir(), 'happier worker #%-'));
    try {
      const { entries, pluginMetadata, privatePluginEntryResolver } = await readCliSourceEntries({
        repoDir, manifest: {}, transform, pluginPrefix: () => plugin,
        // Limit the real entry projection to Workbench. The daemon entry is irrelevant
        // to this probe, which calls the actual connection owner from a CLI chunk.
        readText: path => path.endsWith('generatedBundledPluginManifests.ts')
          ? `export const BUNDLED_FIRST_PARTY_PLUGIN_LOCATORS = ${JSON.stringify([
            { sourceSpec: { locator: packageName }, manifest: { runtime: {} } },
          ])}`
          : readFile(path, 'utf8'),
      });
      delete entries['apps/cli/src/index'];
      delete entries[`${plugin}/dist/index`];
      for (const entry of ['caller', 'second-caller']) {
        const path = join(root, `${entry}.mjs`);
        await writeFile(path, `export { openDatabaseConnection } from ${JSON.stringify(connectionSource)};`);
        entries[`${host}/${entry}`] = path;
      }
      const { package: manifest } = pluginMetadata[0];
      for (const [directory, metadata] of [
        [dirname(join(root, host)), { type: 'module', imports: cliImports }],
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
      const file = join(root, 'selected #%.sqlite');
      const db = process.versions.bun
        ? new (await import('bun:sqlite')).Database(file)
        : new (await import('node:sqlite')).DatabaseSync(file);
      db.exec('CREATE TABLE sentinel (value TEXT); INSERT INTO sentinel VALUES (\'split-worker\');');
      db.close();
      const { openDatabaseConnection } = await import(pathToFileURL(join(root, host, 'caller.js')).href);
      const connectionString = `sqlite:${pathToFileURL(file).href.slice('file:'.length)}`;
      const connection = await openDatabaseConnection({ connectionString, access: 'read',
        databaseEngines: { list: () => [], mayUseComputerFiles: async () => true } });
      try {
        const result = await connection.execute({
          operation: 'statement.run', mode: 'read',
          target: {
            kind: 'worktree', accountId: 'account', installationId: 'installation', projectKey: 'project',
            workspace: { serverId: 'server', workspaceId: 'workspace', machineId: 'machine', rootPath: root },
            source: { kind: 'sqlite_file', path: 'selected #%.sqlite' },
          },
          statement: { sql: 'SELECT value FROM sentinel', parameters: [] },
        });
        assert.equal(result.ok, true);
        assert.match(JSON.stringify(result), /split-worker/);
      } finally {
        await connection.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
