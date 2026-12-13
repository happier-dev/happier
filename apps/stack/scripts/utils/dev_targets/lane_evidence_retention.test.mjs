import assert from 'node:assert/strict';
import childProcess, { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import {
  lstat,
  mkdir,
  open,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { reclaimLaneEvidence } from './lane_evidence_retention.mjs';

// nl3 and linux1 maintenance failed daily with `cwd/fd census incomplete`
// (2026-12-11..13): linux1 has no passwordless sudo for other users' processes,
// and nl3's privileged output exceeded the default spawn buffer. Holders come
// from the canonical same-UID census; only the procfs and sudo boundaries are modelled.
test(
  'lane evidence holders use the same-UID census, so unreadable foreign processes do not stall retention',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const { root, path } = await createTempFixture(t, {
      prefix: 'hstack-lane-evidence-census-',
    });
    const git = (...args) =>
      assert.equal(
        spawnSync('git', args, { cwd: root, encoding: 'utf8' }).status,
        0,
      );
    git('init', '--quiet', '--initial-branch=v0.3');
    const board = path('.project/plans/2026-10-26-implementation/BOARD.md');
    await mkdir(dirname(board), { recursive: true });
    await writeFile(
      board,
      `### ${new Date().toISOString().slice(0, 10)} 00:00 UTC — other → Ops (info) — CLAIM — Unrelated\n`,
    );
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    for (const name of ['closed', 'held']) {
      const file = path('.project/tmp', name, 'screenshot.png');
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, 'capture');
      await utimes(file, old, old);
      await utimes(dirname(file), old, old);
    }
    const held = await open(path('.project/tmp/held/screenshot.png'), 'r');
    t.after(() => held.close());

    const proc = path('proc');
    const uid = process.getuid();
    for (const [pid, owner, cwd, fd] of [
      ['42', uid, root, path('.project/tmp/held/screenshot.png')],
      ['7', 0, '/', '/'],
    ]) {
      await mkdir(join(proc, pid, 'fd'), { recursive: true });
      await writeFile(
        join(proc, pid, 'status'),
        `State:\tS\nUid:\t${Array(4).fill(owner).join('\t')}\n`,
      );
      await writeFile(join(proc, pid, 'cmdline'), 'node\0');
      await writeFile(join(proc, pid, 'maps'), '');
      await symlink(cwd, join(proc, pid, 'cwd'));
      await symlink(fd, join(proc, pid, 'fd', '3'));
    }
    const redirect = (value) =>
      /^\/proc(?:\/|$)/.test(String(value))
        ? proc + String(value).slice(5)
        : value;
    for (const method of [
      'readdirSync',
      'readFileSync',
      'statSync',
      'existsSync',
    ]) {
      const original = fs[method];
      t.mock.method(fs, method, (target, ...args) =>
        original(redirect(target), ...args),
      );
    }
    const readlinkSync = fs.readlinkSync;
    t.mock.method(fs, 'readlinkSync', (target, ...args) => {
      // A root-owned process: its links are unreadable to the maintenance user.
      if (String(target).startsWith('/proc/7/'))
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return readlinkSync(redirect(target), ...args);
    });
    const spawn = childProcess.spawnSync;
    t.mock.method(childProcess, 'spawnSync', (command, args, options) =>
      command === 'sudo'
        ? {
            status: 1,
            stdout: '',
            stderr: 'sudo: interactive authentication is required\n',
          }
        : spawn(command, args, options),
    );
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });

    const result = await reclaimLaneEvidence({ repo: root, apply: true });
    assert.equal(result.processObservation.unavailable, null);
    await assert.rejects(lstat(path('.project/tmp/closed/screenshot.png')), {
      code: 'ENOENT',
    });
    assert.ok((await lstat(path('.project/tmp/held/screenshot.png'))).isFile());
  },
);
