import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { commitGateLockPath, withCommitLock } from './commitWriterLock.mjs';
test('an older ticket caught mid-rewrite (empty writer file) is waited on, not fatal', { timeout: 10_000 }, async t => {
  const repo = await mkdtemp(join(tmpdir(), 'happier-writer-torn-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-qb', 'main'); git('config', 'user.name', 'F'); git('config', 'user.email', 'f@example.invalid');
  git('commit', '--allow-empty', '-qm', 'base');
  const tree = git('rev-parse', 'HEAD^{tree}');
  const torn = join(commitGateLockPath(repo) + '.writers', '0000000000000001-torn');
  await mkdir(torn, { recursive: true });
  await writeFile(join(torn, 'writer'), '');
  const holder = spawn('flock', ['-x', join(torn, 'writer'), 'sleep', '0.4']);
  await new Promise(r => setTimeout(r, 100));
  const started = Date.now();
  const result = await withCommitLock({ repo, arrival: 2, plan: async () => ({ head: git('rev-parse', 'HEAD') }) },
    (publish, { head }) => { publish({ commit: git('commit-tree', tree, '-p', head, '-m', 'writer 2'), head, reason: 'f' }); return 2; });
  assert.equal(result, 2);
  assert.ok(Date.now() - started >= 200, 'waited for the live torn ticket');
  assert.equal(git('log', '-1', '--format=%s'), 'writer 2');
  holder.kill();
});
