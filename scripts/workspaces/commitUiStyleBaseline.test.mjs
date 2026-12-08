import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../../apps/stack/scripts/testkit/core/temp_fixture.mjs';
import { runCommitGate } from './commitGate.mjs';

test('commit gate refuses increasing a UI literal baseline but permits shrinking it', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-ui-style-baseline-' });
  const git = (...args) => execFileSync('git', args, { cwd: fixture.root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  const path = 'scripts/testing/lib/rawUiStyleBaseline.json';
  await mkdir(join(fixture.root, 'scripts/testing/lib'), { recursive: true });
  const file = 'apps/ui/sources/example.tsx';
  await writeFile(join(fixture.root, path), JSON.stringify({ [file]: { padding: 2 } }));
  git('add', path); git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  for (const [count, expected] of [[3, 'refused'], [1, 'pass']]) {
    await writeFile(join(fixture.root, path), JSON.stringify({ [file]: { padding: count } }));
    git('add', path);
    const tree = git('write-tree');
    const result = await runCommitGate({ phase: 'post-commit', repo: fixture.root, base, tree, cacheDir: fixture.path('cache') });
    assert.equal(result.verdict, expected, JSON.stringify(result));
    if (expected === 'refused') assert.equal(result.check, 'UI style literal baseline');
  }
});
