// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  SOURCE_RUNTIME_COMMONJS_BANNER,
  SOURCE_RUNTIME_COMMONJS_DEFINE,
  createWorkspaceSourceResolver,
  readWorkspacePackages,
} from '../../../../packages/cli-common/sourceRuntimeEntries.mjs';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';

test('the retained daemon can project bundled and external plugin Workflows without workspace dist', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'happier-workflow-projection-' });
  const repoDir = fileURLToPath(new URL('../../../../', import.meta.url));
  const cliDir = join(repoDir, 'apps/cli');
  const requireFromProject = createRequire(join(cliDir, 'package.json'));
  const { build } = requireFromProject('esbuild');
  const entrypoint = fixture.path('daemon.mjs');
  // The retained daemon resolves this legacy CommonJS dependency from its install.
  await mkdir(fixture.path('node_modules'));
  await symlink(dirname(requireFromProject.resolve('qrcode-terminal/package.json')), fixture.path('node_modules/qrcode-terminal'),
    process.platform === 'win32' ? 'junction' : 'dir');
  await build({
    stdin: {
      resolveDir: cliDir,
      loader: 'ts',
      contents: `
        import { normalizePluginManifestV2 } from './src/plugins/manifest/normalize';
        import { buildPluginContributionRegistry } from './src/plugins/projection/registry/normalize/package';

        const pluginId = 'com.acme.workflow-projection';
        const manifest = normalizePluginManifestV2({
          schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Workflow projection',
          runtime: { apiVersion: 1 },
          contributes: {
            workflows: [{ id: 'check', title: 'Check', definition: {
              version: 1, blocks: [{ kind: 'action', id: 'publish', actionId: 'publish', input: {} }],
            } }],
          },
        });
        const project = (kind) => buildPluginContributionRegistry({ loadedPlugins: [{
          pluginId, manifest, pluginRootPath: '/fixture', manifestPath: '/fixture/plugin.json',
          daemonEntryPath: null, devDaemonEntryPath: null,
          sourceSpec: { kind, locator: '/fixture', trustPolicy: 'local_trusted', installPolicy: 'link' },
        }] }).workflows[0].definition.definition.blocks[0].actionId;
        console.log(JSON.stringify([project('bundled'), project('path')]));
      `,
    },
    outfile: entrypoint,
    tsconfig: join(cliDir, 'tsconfig.json'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    conditions: ['happier-source'],
    banner: { js: SOURCE_RUNTIME_COMMONJS_BANNER },
    define: SOURCE_RUNTIME_COMMONJS_DEFINE,
    plugins: [createWorkspaceSourceResolver({
      workspacePackages: await readWorkspacePackages(repoDir),
      requireFromProject,
      externalPackages: ['qrcode-terminal'],
    })],
  });
  // The actual retained daemon gets its internal workspaces from the bundle.
  // Run outside the checkout with no preload that could supply a missing dependency.
  const { stdout } = await promisify(execFile)(process.execPath, [entrypoint], {
    cwd: fixture.root,
    env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '' },
  });
  assert.deepEqual(JSON.parse(stdout), [
    'com.acme.workflow-projection/actions/publish',
    'com.acme.workflow-projection/actions/publish',
  ]);
});
