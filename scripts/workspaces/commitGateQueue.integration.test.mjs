import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';

const gate = fileURLToPath(new URL('./commitGate.mjs', import.meta.url));
const hasFlock = process.platform !== 'win32' && spawnSync('flock', ['--version']).status === 0;

test('a queued source-only packet publishes before a dependency packet can invoke pnpm', { skip: !hasFlock }, async t => {
  const repo = await mkdtemp(join(tmpdir(), 'happier-exact-commit-gate-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (args, env = process.env) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  const write = (name, content, options) => writeFile(join(repo, name), content, options);
  git(['init', '--quiet']);
  git(['config', 'user.name', 'Commit Gate Fixture']);
  git(['config', 'user.email', 'commit-gate@example.invalid']);
  await mkdir(join(repo, 'apps/server'), { recursive: true });
  await write('notes.txt', 'base\n');
  await write('package.json', '{"name":"fixture","private":true}\n');
  await write('apps/server/package.json', '{"name":"server"}\n');
  await write('pnpm-lock.yaml', 'lockfileVersion: "9.0"\n');
  git(['add', '.']);
  git(['commit', '-qm', 'fixture: base']);
  const base = git(['rev-parse', 'HEAD']);
  const ref = git(['symbolic-ref', 'HEAD']);

  const packet = async (label, file, contents) => {
    const env = { ...process.env, GIT_INDEX_FILE: join(repo, '.git', label + '.index') };
    await write(file, contents);
    git(['read-tree', base], env);
    git(['add', '--', file], env);
    const tree = git(['write-tree'], env);
    const message = 'test: ' + label;
    const commit = git(['commit-tree', tree, '-p', base, '-m', message], env);
    await write(label + '.message', message + '\n');
    return commit;
  };
  const clean = await packet('source', 'notes.txt', 'selected\n');
  const dependency = await packet('dependency', 'apps/server/package.json',
    '{"name":"server","dependencies":{"@fixture/exact":"1.0.0"}}\n');
  await write('apps/server/package.json', '{"name":"server","dependencies":{"@fixture/foreign":"2.0.0"}}\n');
  await write('pnpm-lock.yaml', '# foreign lockfile\n');

  await mkdir(join(repo, 'bin'));
  await write('bin/pnpm', '#!/bin/sh\n'
    + 'git -C "$TEST_REPO" show HEAD:notes.txt >> "$TEST_PNPM_CALLS"\n'
    + 'cat apps/server/package.json pnpm-lock.yaml >> "$TEST_PNPM_CALLS"\n'
    + 'echo "ERR_PNPM_NO_OFFLINE_META fixture package" >&2\nexit 1\n', { mode: 0o755 });
  const calls = join(repo, 'pnpm-calls');
  const queue = join(repo, '.git', 'p03-commit-partial.lock.writers');
  const predecessor = join(queue, '0000000000000000-blocker');
  await mkdir(predecessor, { recursive: true });
  const ticket = join(predecessor, 'writer');
  await write('.git/p03-commit-partial.lock.writers/0000000000000000-blocker/writer', '{}');
  const blocker = spawn('flock', ['-x', ticket, 'sh', '-c', 'echo ready; cat >/dev/null'],
    { stdio: ['pipe', 'pipe', 'inherit'] });
  const blockerClosed = once(blocker, 'close');
  t.after(() => blocker.stdin.end());
  await once(blocker.stdout, 'data');

  const start = (label, candidate, arrival) => {
    const child = spawn(process.execPath, [gate, '--candidate=' + candidate, '--ref=' + ref,
      '--packet=' + join(repo, label + '.patch'), '--message=' + join(repo, label + '.message')], {
      cwd: repo, env: { ...process.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival),
        PATH: join(repo, 'bin') + ':' + process.env.PATH, TEST_REPO: repo, TEST_PNPM_CALLS: calls },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
    return once(child, 'close').then(([status]) => ({ status, output }));
  };
  const source = start('source', clean, 1);
  const dependent = start('dependency', dependency, 2);
  const expires = performance.now() + 15_000;
  while ((await readdir(queue)).filter(name => /^\d{16}-/u.test(name)).length !== 3) {
    assert.ok(performance.now() < expires, 'both packets should reach the real writer queue');
    await delay(20);
  }
  blocker.stdin.end();
  await blockerClosed;

  const [cleanResult, dependencyResult] = await Promise.all([source, dependent]);
  assert.equal(cleanResult.status, 0, cleanResult.output);
  assert.match(cleanResult.output, /the packet changes no dependency input/u);
  assert.equal(dependencyResult.status, COMMIT_GATE_EXIT.unavailable, dependencyResult.output);
  assert.match(dependencyResult.output, /ERR_PNPM_NO_OFFLINE_META/u);
  assert.equal(git(['rev-parse', 'HEAD']), clean);
  assert.equal(await readFile(calls, 'utf8'),
    'selected\n{"name":"server","dependencies":{"@fixture/exact":"1.0.0"}}\nlockfileVersion: "9.0"\n');
  assert.match(await readFile(join(repo, 'apps/server/package.json'), 'utf8'), /@fixture\/foreign/u);
  assert.equal(await readFile(join(repo, 'pnpm-lock.yaml'), 'utf8'), '# foreign lockfile\n');
});
