// @happier-test-preparation source
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { BOARD_PATH } from '../board/postBoardEntry.mjs';
import { CONTROLLER_DISK_FLOOR_BYTES as floor } from './commitGateDiskFloor.mjs';
import { postCommitGateDiskAdvisory } from './commitGateDiskAdvisory.mjs';

test('rolling disk advisory publishes ranked producer usage before the refusal floor', { skip: process.platform !== 'linux' }, async t => {
  const repo = await mkdtemp(join(tmpdir(), 'disk-advisory-test-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const board = join(repo, BOARD_PATH);
  await mkdir(dirname(board), { recursive: true });
  await writeFile(board, '');
  const scans = [];
  let availableBytes = floor * 2;
  const options = {
    repo,
    home: repo,
    now: new Date('2026-12-06T17:00:00Z'),
    observe: () => ({ device: 'fixture', availableBytes }),
    measure: async (name, path) => {
      scans.push(path);
      if (name === 'source-bundles') throw new Error('test disk scan timeout');
      return name === 'commit-typecheck' ? 100 : 10;
    },
  };
  await postCommitGateDiskAdvisory(options);
  assert.deepEqual(scans, []);
  availableBytes -= 1;
  await postCommitGateDiskAdvisory(options);
  const post = await readFile(board, 'utf8');
  assert.match(post, /Controller commit disk headroom is low/u);
  assert.match(post, /commit-typecheck: 100 bytes/u);
  assert.match(post, /source-bundles: unavailable/u);
  assert.ok(post.indexOf('commit-typecheck: 100') < post.indexOf('workspace-package-output: 10'));
  const scanned = scans.length;
  await postCommitGateDiskAdvisory(options);
  assert.equal(scans.length, scanned);
  assert.equal(await readFile(board, 'utf8'), post);
});
