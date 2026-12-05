import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { COMMIT_GATE_EXIT } from './commitGateStatus.mjs';

const gate = fileURLToPath(new URL('./commitGate.mjs', import.meta.url));
const hasFlock = process.platform !== 'win32' && spawnSync('flock', ['--version']).status === 0;

for (const dependencySucceeds of [false, true]) {
  test(
    `a source packet publishes while a dependency packet prepares (${dependencySucceeds ? 'rechecks moved HEAD' : 'isolates failure'})`,
    { skip: !hasFlock }, async t => {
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

    await mkdir(join(repo, 'apps/stack/bin'), { recursive: true });
    await write('apps/stack/bin/hstack-exec', '#!/bin/sh\n'
      + '[ "$1" = --heavyweight-admission ] && [ "$2" = --class=gate-entry-loads ] || exit 91\n'
      + 'while [ "$1" != -- ]; do shift; done; shift\n'
      + 'git -C "$TEST_REPO" rev-parse HEAD >> "$TEST_REPO/$TEST_WRITER-admissions"\n'
      + ': > "$TEST_REPO/$TEST_WRITER-grant"\n'
      + `trap 'rm -f -- "$TEST_REPO/$TEST_WRITER-grant"' EXIT\n`
      + '"$@"\n', { mode: 0o755 });
    await mkdir(join(repo, 'bin'));
    await write('bin/pnpm', '#!/bin/sh\n'
      + 'git -C "$TEST_REPO" show HEAD:notes.txt >> "$TEST_PNPM_CALLS"\n'
      + 'cat apps/server/package.json pnpm-lock.yaml >> "$TEST_PNPM_CALLS"\n'
      + ': > "$TEST_REPO/pnpm-ready"\n'
      + 'while [ ! -e "$TEST_REPO/pnpm-release" ]; do sleep 0.02; done\n'
      + (dependencySucceeds ? 'exit 0\n' : 'echo "ERR_PNPM_NO_OFFLINE_META fixture package" >&2\nexit 1\n'), { mode: 0o755 });
    const calls = join(repo, 'pnpm-calls');
    const start = (label, candidate, arrival) => {
      const child = spawn(process.execPath, [gate, '--candidate=' + candidate, '--ref=' + ref,
        '--packet=' + join(repo, label + '.patch'), '--message=' + join(repo, label + '.message')], {
        cwd: repo, env: { ...process.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival),
          PATH: join(repo, 'bin') + ':' + process.env.PATH, TEST_REPO: repo, TEST_WRITER: label, TEST_PNPM_CALLS: calls },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
      t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
      return once(child, 'close').then(([status]) => ({ status, output }));
    };
    const dependent = start('dependency', dependency, 1);
    const expires = performance.now() + 15_000;
    while (!await access(join(repo, 'pnpm-ready')).then(() => true, () => false)) {
      assert.ok(performance.now() < expires, 'the dependency writer should enter pnpm');
      await delay(20);
    }
    const sourceAt = performance.now();
    const source = start('source', clean, 2);
    let cleanResult;
    try {
      cleanResult = await Promise.race([source, delay(4_000, undefined, { ref: false })]);
      assert.ok(cleanResult, 'source publication should finish while an older ticket is still in preparation');
      t.diagnostic(`source ticket published in ${Math.round(performance.now() - sourceAt)} ms with the older dependency grant held`);
      assert.equal(cleanResult.status, 0, cleanResult.output);
      assert.match(cleanResult.output, /the packet changes no dependency input/u);
      assert.equal(git(['rev-parse', 'HEAD']), clean);
      await access(join(repo, 'dependency-grant'));
      await assert.rejects(access(join(repo, 'source-grant')), { code: 'ENOENT' });
      assert.equal((await readFile(join(repo, 'source-admissions'), 'utf8')).trim(), base);
    } finally {
      await write('pnpm-release', '');
      await Promise.all([source, dependent]);
    }

    const dependencyResult = await dependent;
    assert.equal((await readFile(join(repo, 'dependency-admissions'), 'utf8')).trim(), base + '\n' + clean);
    const capturedDependencyInputs = '{"name":"server","dependencies":{"@fixture/exact":"1.0.0"}}\nlockfileVersion: "9.0"\n';
    const inputTrace = await readFile(calls, 'utf8');
    assert.equal(inputTrace, 'base\n' + capturedDependencyInputs + 'selected\n' + capturedDependencyInputs);
    if (dependencySucceeds) {
      assert.equal(dependencyResult.status, 0, dependencyResult.output);
      assert.equal(git(['rev-parse', 'HEAD^']), clean);
      assert.equal(git(['show', 'HEAD:apps/server/package.json']), capturedDependencyInputs.split('\n')[0]);
    } else {
      assert.equal(dependencyResult.status, COMMIT_GATE_EXIT.unavailable, dependencyResult.output);
      assert.match(dependencyResult.output, /ERR_PNPM_NO_OFFLINE_META/u);
      assert.equal(git(['rev-parse', 'HEAD']), clean);
    }
    assert.match(await readFile(join(repo, 'apps/server/package.json'), 'utf8'), /@fixture\/foreign/u);
    assert.equal(await readFile(join(repo, 'pnpm-lock.yaml'), 'utf8'), '# foreign lockfile\n');
  });
}
