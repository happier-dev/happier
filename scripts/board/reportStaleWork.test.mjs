import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { postStaleWorkReport, readStaleWork } from './reportStaleWork.mjs';

test('reports only old unclaimed dirty work and publishes once per UTC day', async (t) => {
  const repo = await fs.mkdtemp(path.join(tmpdir(), 'stale-work-'));
  t.after(() => fs.rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo });
  const put = async (name, value, when) => {
    await fs.mkdir(path.dirname(path.join(repo, name)), { recursive: true });
    await fs.writeFile(path.join(repo, name), value);
    if (when) await fs.utimes(path.join(repo, name), when, when);
  };
  const now = new Date('2026-12-03T22:00Z');
  const old = new Date('2026-12-02T21:59Z');
  const recent = new Date('2026-12-02T22:01Z');
  git('init', '-q');
  await put('src/changed.ts', 'original');
  await put('src/clean.ts', 'old clean', old);
  await put('tracked-cache.ts', 'original');
  await put('.gitignore', '/ignored.log\n/.project/tmp/stale-work/\n');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  await put('src/changed.ts', 'changed', old);
  await put('apps/ui/src/old.tsx', 'old UI source', old);
  await put('apps/ui/public/screenshot.webp', 'website asset', old);
  await put('tracked-cache.ts', 'changed but now ignored', old);
  await put('.gitignore', '/ignored.log\n/tracked-cache.ts\n/.project/tmp/stale-work/\n', recent);
  await put('.happier-stack/cache/p03-commit-gate/item.json', 'tool cache', old);
  await put('src/changed.tsx', 'claimed', old);
  await put('old file.txt', 'untracked', old);
  await put('recent.ts', 'recent', recent);
  await put('ignored.log', 'ignored', old);
  await put('.project/tmp/p03-perf-areas/lanes/OWNER.md', '## In progress\nOwning `src/changed.tsx`.\n', recent);
  const board = path.join(repo, 'BOARD.md');
  await put('BOARD.md', '# Board\n', recent);
  assert.deepEqual(await readStaleWork(repo, now), [
    { path: 'apps/ui/public/screenshot.webp', modifiedAt: old.toISOString() },
    { path: 'apps/ui/src/old.tsx', modifiedAt: old.toISOString() },
    { path: 'old file.txt', modifiedAt: old.toISOString() },
    { path: 'src/changed.ts', modifiedAt: old.toISOString() },
  ]);
  await Promise.all([postStaleWorkReport({ repo, board, now }), postStaleWorkReport({ repo, board, now })]);
  let content = await fs.readFile(board, 'utf8');
  assert.equal((content.match(/FYI — Unclaimed work older than 24 hours/g) ?? []).length, 1);
  assert.doesNotMatch(content, /\(act\)/);
  assert.match(content, /apps\/ui.*2 paths.*oldest 24h/u);
  assert.match(content, /apps\/ui\/src\/old\.tsx/u);
  assert.doesNotMatch(content, /screenshot\.webp|tracked-cache|p03-commit-gate/u);
  assert.equal(await fs.readFile(path.join(repo, 'src/changed.ts'), 'utf8'), 'changed');
  assert.equal((await fs.stat(path.join(repo, 'src/changed.ts'))).mtime.toISOString(), old.toISOString());

  await postStaleWorkReport({ repo, board, now: new Date('2026-12-04T00:01Z') });
  content = await fs.readFile(board, 'utf8');
  assert.equal((content.match(/FYI — Unclaimed work older than 24 hours/g) ?? []).length, 2);
});
