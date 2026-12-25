import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { isTerminalBuildFailure } from './buildInputConvergence.mjs';
import { resolveWorkspaceBundlePublicationMode } from './workspaceBundlePublication.mjs';

test('workspace bundle publication defaults to live resolver-safe retention', () => {
  assert.equal(resolveWorkspaceBundlePublicationMode({ argv: [], env: {} }), 'live');
});

test('workspace bundle publication uses exact artifact output for npm prepack', () => {
  assert.equal(
    resolveWorkspaceBundlePublicationMode({ argv: [], env: { npm_lifecycle_event: 'prepack' } }),
    'artifact',
  );
});

test('workspace bundle publication accepts the explicit artifact flag', () => {
  assert.equal(resolveWorkspaceBundlePublicationMode({ argv: ['--artifact'], env: {} }), 'artifact');
});

test('workspace bundle publication rejects unknown explicit modes', () => {
  assert.throws(
    () => resolveWorkspaceBundlePublicationMode({ mode: 'partial', argv: [], env: {} }),
    /Unknown workspace bundle publication mode/,
  );
});

test('default CLI preparation reports required compiler failures and isolates optional plugins', async (t) => {
  for (const [pluginId, exportName, builtFile, required] of [
    ['design', 'render-actions', 'actions/designRenderActions.js', true],
    ['scm-github', 'managed-repository-webhook', 'githubManagedRepositoryWebhook.js', true],
    ['inspector', 'fixture-entry', 'index.js', false],
  ]) {
    await t.test(pluginId, async (t) => {
      const repoRoot = await mkdtemp(join(tmpdir(), 'happier-cli-plugin-build-'));
      t.after(() => rm(repoRoot, { recursive: true, force: true }));
      const packageName = `@happier-dev/plugins-${pluginId}`;
      const diagnostic = `TS2322: fixture ${pluginId} compiler diagnostic`;
      await writeFile(join(repoRoot, 'package.json'), '{"private":true}\n');
      await writeFile(join(repoRoot, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n  - packages/*\n  - packages/plugins/*\n');
      await writeFile(join(repoRoot, 'pnpm-lock.yaml'), '# fixture\n');
      for (const app of ['ui', 'server', 'cli']) {
        const appDir = join(repoRoot, 'apps', app);
        await mkdir(appDir, { recursive: true });
        await writeFile(join(appDir, 'package.json'), JSON.stringify({
          name: `@happier-dev/${app}`,
          ...(app === 'cli' ? { bundledDependencies: [packageName] } : {}),
        }));
      }
      await mkdir(join(repoRoot, 'apps', 'cli', 'src'), { recursive: true });
      await writeFile(join(repoRoot, 'apps', 'cli', 'src', 'start.ts'),
        required ? `import '${packageName}/${exportName}';\n` : `export const later = () => import('${packageName}/${exportName}');\n`);
      const protocolDist = join(repoRoot, 'packages', 'protocol', 'dist');
      await mkdir(protocolDist, { recursive: true });
      await writeFile(join(protocolDist, 'index.js'), 'export {};\n');
      const pluginDir = join(repoRoot, 'packages', 'plugins', pluginId);
      await mkdir(join(pluginDir, 'src'), { recursive: true });
      await writeFile(join(pluginDir, 'src', 'manifest.ts'), `export const PLUGIN_MANIFEST = { id: 'happier.${pluginId}' };\n`);
      await writeFile(join(pluginDir, 'tsconfig.json'), '{}\n');
      await writeFile(join(pluginDir, 'package.json'), JSON.stringify({
        name: packageName,
        exports: { [`./${exportName}`]: `./dist/${builtFile}` },
        scripts: { build: 'fixture-compiler' },
      }));
      const pnpm = join(repoRoot, 'fixture-pnpm.mjs');
      const attempts = join(repoRoot, 'compiler-attempts');
      await writeFile(pnpm, [
        "import { appendFileSync, readFileSync } from 'node:fs';",
        `appendFileSync(${JSON.stringify(attempts)}, JSON.parse(readFileSync('package.json', 'utf8')).name + '\\n');`,
        `process.stderr.write(${JSON.stringify(`${diagnostic}\n`)});`,
        'process.exitCode = 17;',
      ].join('\n'));
      const cliScripts = join(repoRoot, 'apps', 'cli', 'scripts');
      await mkdir(join(cliScripts, 'build-owned'), { recursive: true });
      await writeFile(join(cliScripts, 'build-owned', 'generateBundledPluginEntries.ts'), 'export {};\n');
      const publisherInput = join(repoRoot, 'publisher-input.json');
      await writeFile(join(cliScripts, 'withNodeHeapLimit.mjs'), [
        "import { readFileSync, writeFileSync } from 'node:fs';",
        `writeFileSync(${JSON.stringify(publisherInput)}, readFileSync(0));`,
      ].join('\n'));

      const { main: buildCliSharedDeps } = await import('../../apps/cli/scripts/buildSharedDeps.mjs');
      const result = await buildCliSharedDeps({
        repoRoot,
        quiet: true,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, CI: '1', npm_execpath: pnpm },
        resolveCliCommonWorkspacesHelpersAfterBuildImpl: async () => ({}),
        syncBundledWorkspaceDistImpl: () => undefined,
        syncBundledWorkspaceRuntimeDependenciesImpl: () => undefined,
        syncCliRuntimeDependenciesImpl: () => undefined,
        publishSourceDevReadinessFromRuntimeClosureImpl: () => ({ stamped: false }),
      }).then(() => null, (error) => error);
      assert.equal(await readFile(attempts, 'utf8'), `${packageName}\n`);
      if (required) {
        assert.ok(result instanceof Error, 'a required compiler failure must fail preparation');
        assert.equal(isTerminalBuildFailure(result), true);
        assert.ok(result.message.includes(`Bundled plugin '${packageName}' is required by host code`));
        assert.ok(result.message.includes(diagnostic));
      } else {
        assert.equal(result, null);
        const [failure] = JSON.parse(await readFile(publisherInput, 'utf8'));
        assert.equal(failure.packageName, packageName);
        assert.equal(failure.diagnostic.code, 'plugin_package_build_failed');
        assert.ok(failure.diagnostic.message.includes(diagnostic));
      }
    });
  }
});
