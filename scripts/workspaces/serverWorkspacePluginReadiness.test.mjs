import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ensureWorkspacePackagesBuiltForComponent } from './ensureWorkspacePackagesBuilt.mjs';

test('server prerequisites report a broken optional plugin and still publish healthy siblings', async t => {
  const root = await mkdtemp(join(tmpdir(), 'happier-server-plugin-readiness-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { packageManager } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  await writeFile(join(root, 'package.json'), JSON.stringify({ private: true, packageManager }));
  await writeFile(join(root, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n  - 'packages/plugins/*'\n");
  await writeFile(join(root, 'pnpm-lock.yaml'), '# fixture\n');
  for (const app of ['cli', 'ui', 'server']) {
    const dir = join(root, 'apps', app);
    await mkdir(dir, { recursive: true });
    const dependencies = app === 'server' ? {
      '@happier-dev/plugins-broken': 'workspace:*',
      '@happier-dev/plugins-healthy': 'workspace:*',
    } : {};
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: `@happier-dev/${app}`, dependencies }));
  }
  for (const plugin of ['broken', 'healthy']) {
    const dir = join(root, 'packages', 'plugins', plugin);
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'src', 'index.ts'), 'export const ready = true;\n');
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: `@happier-dev/plugins-${plugin}`,
      exports: { '.': './dist/index.js' },
      scripts: { build: 'fixture-compiler' },
    }));
  }

  const warnings = [];
  const result = await ensureWorkspacePackagesBuiltForComponent(join(root, 'apps', 'server'), {
    failFast: true,
    quiet: true,
    maxConcurrentBuilds: 1,
    logger: { warn: message => warnings.push(message) },
    workspaceBuildBoundary: {
      prepareEnv: async (_dir, env) => ({ ...env }),
      runPackageBuild: async (dir, { env }) => {
        const { name } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
        if (name === '@happier-dev/plugins-broken') throw new Error('plugin compiler refused fixture source');
        await writeFile(join(env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR, 'index.js'), 'export const ready = true;\n');
      },
    },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.built, ['@happier-dev/plugins-healthy']);
  assert.deepEqual(result.pluginFailures, [{
    packageName: '@happier-dev/plugins-broken',
    pluginId: 'happier.broken',
    diagnostic: { code: 'plugin_package_build_failed', message: 'plugin compiler refused fixture source' },
  }]);
  assert.match(warnings.join('\n'), /plugins-broken.*plugin_package_build_failed/u);
  assert.match(await readFile(join(root, 'packages/plugins/healthy/dist/index.js'), 'utf8'), /export const ready/u);
});
