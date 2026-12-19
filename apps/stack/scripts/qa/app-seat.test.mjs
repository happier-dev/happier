// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const launcher = new URL('./app-seat.sh', import.meta.url).pathname;

test('App seat placement prefers a roomy worker and preserves explicit targeting', t => {
  const root = mkdtempSync(join(tmpdir(), 'app-seat-placement-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  for (const [command, body] of Object.entries({
    ssh: `for arg; do case "$arg" in nl1|nl3|nl4) host=$arg;; esac; done
if [ "\${TEST_FALLBACK:-}" = yes ] && [ "$host" != nl4 ]; then exit 1; fi
case "$host" in
  nl1) printf 'linux\\n100000000\\n80000000\\nnl1.test\\n';;
  nl3) printf 'linux\\n200000000\\n120000000\\nnl3.test\\n';;
  nl4) printf 'linux\\n400000000\\n300000000\\nnl4.test\\n';;
  *) exit 2;;
esac`,
  })) writeFileSync(join(bin, command), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  const config = join(root, 'dev-targets.json');
  writeFileSync(config, JSON.stringify({ version: 3, targets: ['nl1', 'nl3', 'nl4'].map(name => ({
    name, platform: 'posix', ssh: name, repoDir: '/mirror', cliHomeDir: '/worker/' + name,
  })) }));
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, HAPPIER_EXEC_CONFIG_PATH: config };
  const flow = (...args) => spawnSync('bash', [launcher, 'placement', ...args], { env, encoding: 'utf8' });
  assert.equal(flow().stdout.trim(), 'nl3');
  assert.equal(flow('--target=nl1').stdout.trim(), 'nl1');
  env.TEST_FALLBACK = 'yes';
  assert.equal(flow().stdout.trim(), 'nl4');
  assert.notEqual(flow('--target=nl1').status, 0);
});

test('seat list and stop are scoped to the recorded owner and exact unit', t => {
  const root = mkdtempSync(join(tmpdir(), 'app-seat-lifecycle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const state = join(root, 'app-seats');
  mkdirSync(bin);
  mkdirSync(join(state, 'mine'), { recursive: true });
  mkdirSync(join(state, 'theirs'), { recursive: true });
  writeFileSync(join(state, 'mine', 'owner'), 'lane-a\napp\n');
  writeFileSync(join(state, 'theirs', 'owner'), 'lane-b\nhome\n');
  writeFileSync(join(bin, 'systemctl'), '#!/bin/sh\ncase "$2" in is-active) case "$*" in *-install.service) exit 3;; *--quiet*) exit 0;; *) echo active;; esac;; stop) printf "%s\\n" "$3" >> "$TEST_STOPS";; esac\n', { mode: 0o755 });
  writeFileSync(join(bin, 'journalctl'), '#!/bin/sh\nprintf "%s.000000 fixture\\n" "$(($(date +%s) - 30))"\n', { mode: 0o755 });
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, TEST_STOPS: join(root, 'stops') };
  const run = (...args) => spawnSync('bash', [new URL('./app-seat-worker.sh', import.meta.url).pathname, ...args], {
    env, encoding: 'utf8',
  });
  const listing = run('list', root, 'lane-a');
  assert.equal(listing.status, 0, listing.stderr);
  assert.match(listing.stdout, /^mine\s+app\s+active\s+\d+s/m);
  assert.doesNotMatch(listing.stdout, /theirs/);
  assert.notEqual(run('stop', root, 'lane-a', 'theirs').status, 0);
  assert.equal(run('stop', root, 'lane-a', 'mine').status, 0);
  assert.match(execFileSync('cat', [join(root, 'stops')], { encoding: 'utf8' }), /^app-seat-mine-metro\.service\n$/);
});
