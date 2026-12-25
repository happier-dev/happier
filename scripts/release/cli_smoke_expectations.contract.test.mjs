import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// The smoke test reads the installed CLI after a build of about an hour. The same expectations hold for the source.
test('what the CLI smoke test expects of an installed CLI is what the bundled plugins bring', () => {
  const read = `
    import { existsSync, readdirSync, readFileSync } from 'node:fs';
    import { pathToFileURL } from 'node:url';
    import { createPluginTestkit } from './packages/plugin-sdk/src/testing/index.ts';
    import * as smoke from './scripts/pipeline/smoke/cli-smoke-expectations.mjs';
    const load = path => import(pathToFileURL(path));
    const listed = new Set(smoke.EXPECTED_PROVIDER_PACKAGES.map(({ packageName }) => packageName));
    for (const folder of readdirSync('packages/plugins')) {
      const manifest = 'packages/plugins/' + folder + '/src/manifest.ts';
      if (!existsSync(manifest) || !/\\bproviders\\b/u.test(readFileSync(manifest, 'utf8'))) continue;
      const { name } = JSON.parse(readFileSync('packages/plugins/' + folder + '/package.json', 'utf8'));
      const { PLUGIN_MANIFEST } = await load(manifest);
      const expected = smoke.EXPECTED_PROVIDER_PACKAGES.find(({ packageName }) => packageName === name);
      if (expected) { smoke.assertProviderManifest(PLUGIN_MANIFEST, expected); listed.delete(name); }
      else smoke.assertSmoke(!PLUGIN_MANIFEST.contributes?.providers?.length, name + ' brings providers the smoke test does not list');
    }
    smoke.assertSmoke(listed.size === 0, 'no such plugin: ' + [...listed].join(', '));
    for (const expected of smoke.EXPECTED_PROVIDER_MATERIALIZERS) {
      const plugin = await load('packages/plugins/' + expected.agentId + '/src/index.ts');
      await smoke.assertProviderMaterializer({ createPluginTestkit, plugin, expected });
    }
    console.log('checked');`;
  const out = execFileSync(process.execPath, ['--conditions=happier-source',
    '--import', resolve(repoRoot, 'packages/cli-common/registerSourceRuntime.mjs'), '--input-type=module', '--eval', read],
  { cwd: repoRoot, encoding: 'utf8' });
  assert.match(out, /checked/u);
});
