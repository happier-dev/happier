import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { planBundledManifestCheck } from './commitTreeEntryLoads.mjs';

test('shared source only selects plugins whose imports reach it, including removed targets', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-plugin-selection-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const write = (path, contents) => {
    const file = join(repo, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };
  git('init', '-q');
  const used = 'packages/shared/src/used.ts';
  const unused = 'packages/shared/src/unused.ts';
  const global = 'packages/shared/src/generator.ts';
  const launcher = 'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts';
  const sharedSpecifier = '@happier-dev/shared';
  write('packages/shared/package.json', JSON.stringify({
    name: sharedSpecifier,
    exports: {
      './used': { 'happier-source': './src/used.ts' },
      './generator': { 'happier-source': './src/generator.ts' },
      './unused': { 'happier-source': './src/unused.ts' },
    },
  }));
  write('apps/cli/package.json', JSON.stringify({ name: '@happier-dev/cli', dependencies: { [sharedSpecifier]: 'workspace:*' } }));
  write(launcher, "importCanonicalWorkspaceModule('@happier-dev/shared', 'generator');");
  write(used, 'export const value = true;');
  write(unused, 'export type UnusedAtRuntime = boolean;');
  write(global, 'export const value = true;');
  for (const id of ['one', 'two']) {
    write(`packages/plugins/${id}/package.json`, JSON.stringify({
      name: `@happier-dev/plugins-${id}`, dependencies: { [sharedSpecifier]: 'workspace:*' },
    }));
    write(`packages/plugins/${id}/src/manifest.ts`, id === 'one'
      ? "export { value } from '@happier-dev/shared/used';" : "import type { UnusedAtRuntime } from '@happier-dev/shared/unused'; export const value: UnusedAtRuntime = false;");
  }
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const base = git('rev-parse', 'HEAD');
  const selected = async (tree, path) => [
    ...(await planBundledManifestCheck({ repo, base, tree, paths: [path] }))?.selected ?? [],
  ].sort();
  assert.deepEqual(await selected(base, used), ['plugins-one']);
  assert.deepEqual(await selected(base, unused), []);
  assert.deepEqual(await selected(base, global), ['plugins-one', 'plugins-two']);
  git('rm', '-q', used);
  git('commit', '-qm', 'remove shared source');
  assert.deepEqual(await selected(git('rev-parse', 'HEAD'), used), ['plugins-one']);
});
