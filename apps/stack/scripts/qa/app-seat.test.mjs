// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const launcher = new URL('./app-seat.sh', import.meta.url).pathname;

test('App seat placement prefers a roomy worker and preserves explicit targeting', t => {
  const root = mkdtempSync(join(tmpdir(), 'app-seat-placement-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet', root]);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  for (const [command, body] of Object.entries({
    ssh: `for arg; do case "$arg" in nl1|nl3|nl4|extra) host=$arg;; esac; done
if [ "\${TEST_FALLBACK:-}" = yes ] && [ "$host" != nl4 ]; then exit 1; fi
case "$host" in
  nl1) printf 'linux\n134217728\n83886080\nnl1.test\n'; jobs=103079215104; load=.3;;
  nl3) printf 'linux\n268435456\n125829120\nnl3.test\n'; jobs=206158430208; load=.2;;
  nl4) printf 'linux\n524288000\n314572800\nnl4.test\n'; jobs=429496729600; load=1.2;;
  extra) [ "\${TEST_OTHER:-}" = yes ] || exit 1
    printf 'linux\n201326592\n167772160\nextra.test\n'; jobs=137438953472; load=.1;;
  *) exit 2;;
esac
case "\${TEST_SEAT_PRESSURE:-none}:$host" in
  nl3:nl3) echo 45097156608;;
  all:nl1) echo 24696061952;;
  all:nl3) echo 50465865728;;
  *) echo 8589934592;;
esac
printf 'MemoryHigh=%s\nMemoryMax=infinity\n%s-worker.test\n%s\n' "$jobs" "$host" "$load"`,
  })) writeFileSync(join(bin, command), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  const config = join(root, 'dev-targets.json');
  writeFileSync(config, JSON.stringify({ version: 3, targets: ['nl1', 'nl3', 'nl4', 'extra'].map(name => ({
    name, platform: 'posix', ssh: name, repoDir: '/mirror', cliHomeDir: '/worker/' + name,
  })) }));
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, HAPPIER_EXEC_CONFIG_PATH: config };
  const flow = (...args) => spawnSync('bash', [launcher, 'placement', ...args], { cwd: root, env, encoding: 'utf8' });
  assert.equal(flow().stdout.trim(), 'nl3');
  assert.equal(flow('--target=nl1').stdout.trim(), 'nl1');
  env.TEST_SEAT_PRESSURE = 'nl3';
  assert.equal(flow().stdout.trim(), 'nl1');
  env.TEST_SEAT_PRESSURE = 'all';
  assert.equal(flow().stdout.trim(), 'nl4');
  assert.match(flow('--target=nl3').stderr, /insufficient QA seat headroom/);
  delete env.TEST_SEAT_PRESSURE;
  env.TEST_FALLBACK = 'yes';
  assert.equal(flow().stdout.trim(), 'nl4');
  assert.notEqual(flow('--target=nl1').status, 0);
  delete env.TEST_FALLBACK;
  env.TEST_OTHER = 'yes';
  assert.equal(flow().stdout.trim(), 'extra');
});

test('seat admission spends the residual host budget after both jobs slices and the controller reserve', t => {
  const root = mkdtempSync(join(tmpdir(), 'app-seat-budget-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet', root]);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  for (const [command, body] of Object.entries({
    git: 'if [ "$1" = ls-remote ]; then printf "%040d refs/heads/v0.3\\n" 1; else exec "$TEST_GIT" "$@"; fi',
    systemctl: 'printf "MemoryHigh=103079215104\\nMemoryMax=%s\\n" "$CONTROLLER_MAX"',
    ssh: [
      'for arg; do last=$arg; done',
      'case "$last" in',
      '  *" app-seat memory-current"*) printf "linux\\n524288000\\n209715200\\nnl4.test\\n%s\\nMemoryHigh=171798691840\\nMemoryMax=206158430208\\n%s\\n1.2\\n" "$SEAT_CURRENT" "$CONTROLLER_HOST";;',
      '  *" app-seat \'prepare\' "*) printf "%s\\n" "$last" > "$TEST_PREPARE";;',
      '  *" app-seat \'fetch-base\' "*) :;;',
      '  *" app-seat \'start\' "*) printf "https://nl4.test:9480\\n19480\\nnone\\n";;',
      '  *) exit 84;;',
      'esac',
    ].join('\n'),
    curl: 'exit 0',
  })) writeFileSync(join(bin, command), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  const config = join(root, 'dev-targets.json');
  writeFileSync(config, JSON.stringify({ version: 3, targets: [{
    name: 'nl4', platform: 'posix', ssh: 'nl4', repoDir: '/mirror', cliHomeDir: '/worker/nl4',
  }] }));
  const prepare = join(root, 'prepare');
  const env = {
    ...process.env, PATH: bin + ':' + process.env.PATH, HAPPIER_EXEC_CONFIG_PATH: config,
    TEST_GIT: execFileSync('which', ['git'], { encoding: 'utf8' }).trim(),
    CONTROLLER_HOST: execFileSync('hostname', { encoding: 'utf8' }).trim(),
    CONTROLLER_MAX: '137438953472', SEAT_CURRENT: '27917287424', TEST_PREPARE: prepare,
  };
  const flow = (...args) => spawnSync('bash', [launcher, ...args], { cwd: root, env, encoding: 'utf8' });
  const start = flow('start', '--only=app', '--owner=lane-a', '--home=https://home.test', 'demo');
  assert.equal(start.status, 0, start.stderr);
  assert.match(execFileSync('tail', ['-n', '1', prepare], { encoding: 'utf8' }).trimEnd(),
    /'37044092928' '49392123904'$/);
  env.SEAT_CURRENT = '33285996544';
  assert.match(flow('placement').stderr, /insufficient QA seat headroom/);
  env.SEAT_CURRENT = '27917287424';
  env.CONTROLLER_MAX = 'infinity';
  assert.match(flow('placement').stderr, /controller.*hard memory cap/);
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

test('stopping an owned pair releases both ingress routes and the Stack port while keeping its checkout', t => {
  const root = mkdtempSync(join(tmpdir(), 'app-seat-home-port-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  const seat = join(root, 'app-seats', 'mine');
  const scripts = join(seat, 'checkout', 'apps', 'stack', 'scripts');
  const stack = join(root, 'stack-state', 'app-seat-mine');
  for (const dir of [bin, scripts, join(scripts, 'utils', 'stack'), stack]) mkdirSync(dir, { recursive: true });
  const pin = join(stack, 'pin-fixture');
  const reservation = join(stack, 'reservation-fixture');
  writeFileSync(pin, '19480');
  writeFileSync(reservation, '19480 app-seat-mine');
  writeFileSync(join(seat, 'owner'), 'lane-a\nboth\n');
  writeFileSync(join(seat, 'ports'), '9480 19480\n9481 19481\n9482 19482\n');
  writeFileSync(join(bin, 'systemctl'), '#!/bin/sh\nexit 3\n', { mode: 0o755 });
  const config = JSON.stringify({ Web: Object.fromEntries([9480, 9481, 9482].map(port => [
    `nl3.test:${port}`, { Handlers: { '/': { Proxy: `http://127.0.0.1:${port === 9482 ? 39482 : port + 10000}` } } },
  ])) });
  writeFileSync(join(bin, 'sudo'), `#!/bin/sh
    case "$4" in
      status) printf '%s\\n' '${config}';;
      --bg) printf '%s %s\\n' "$5" "$6" >> "$TEST_SERVE";;
      *) exit 88;;
    esac
  `, { mode: 0o755 });
  // The retired checkout supplies the Stack CLI and its port database.
  writeFileSync(join(scripts, 'repo_local.mjs'), `
    import { unlinkSync } from 'node:fs';
    import assert from 'node:assert/strict';
    assert.deepEqual(process.argv.slice(2), ['stack', 'env', 'app-seat-mine', 'unset', 'HAPPIER_STACK_SERVER_PORT']);
    unlinkSync(process.env.TEST_PIN);
  `);
  writeFileSync(join(scripts, 'utils', 'stack', 'runtime_ports.mjs'), `
    import { unlinkSync } from 'node:fs';
    export async function releaseStackServicePortReservations({stackName}) {
      if (stackName !== 'app-seat-mine') throw new Error('wrong owner');
      unlinkSync(process.env.TEST_RESERVATION);
    }
  `);
  const result = spawnSync('bash', [new URL('./app-seat-worker.sh', import.meta.url).pathname, 'stop', root, 'lane-a', 'mine'], {
    env: { ...process.env, PATH: bin + ':' + process.env.PATH, TEST_PIN: pin, TEST_RESERVATION: reservation,
      TEST_SERVE: join(root, 'serve') },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(execFileSync('cat', [join(root, 'serve')], { encoding: 'utf8' }), '--https=9480 off\n--https=9481 off\n');
  assert.equal(existsSync(pin), false);
  assert.equal(existsSync(reservation), false);
  assert.equal(existsSync(scripts), true);
});

test('one command starts a paired bed from current origin and finds it again by lane and label', t => {
  const root = mkdtempSync(join(tmpdir(), 'app-seat-bed-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet', root]);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const commands = {
    git: [
      'case "$1" in',
      '  ls-remote) printf "%s refs/heads/v0.3\\n" "$TEST_REVISION";;',
      '  bundle|merge-base|init|update-ref) exit 99;;',
      '  *) exec "$TEST_GIT" "$@";;',
      'esac',
    ],
    ssh: [
      'for arg; do case "$arg" in nl1|nl3|nl4) host=$arg;; -n) no_stdin=yes;; esac; last=$arg; done',
      'case "$last" in *" app-seat \'list\' "*) if [ "${no_stdin:-no}" != yes ]; then cat >/dev/null; fi;; esac',
      'case "$last" in',
      '  *" app-seat memory-current"*) case "$host" in nl1) m=130000000;; *) m=80000000;; esac; printf "linux\\n200000000\\n%s\\n%s.test\\n0\\nMemoryHigh=161061273600\\nMemoryMax=infinity\\n%s-worker.test\\n.2\\n" "$m" "$host" "$host";;',
      '  *" app-seat \'prepare\' \'/worker/nl1\' \'lane-a\' \'both\' \'demo\' "*) echo public;;',
      '  *" app-seat \'fetch-base\' \'/worker/nl1\' \'$TEST_REVISION\'") :;;',
      '  *" app-seat \'start\' \'/worker/nl1\' \'lane-a\' \'both\' \'demo\' \'$TEST_REVISION\' "*) printf "%s\\n" https://nl1.test:9480 19480 none https://nl1.test:9481 19481;;',
      '  *" app-seat \'list\' "*) if [ "$host" = nl1 ]; then printf "demo\\tboth\\tactive\\t7s\\thttps://nl1.test:9480\\thttps://nl1.test:9481\\n"; fi;;',
      '  *" app-seat \'stop\' \'/worker/nl1\' \'lane-a\' \'demo\'") echo "Stopped demo";;',
      '  *) exit 84;;',
      'esac',
    ],
    curl: [
      'for arg; do case "$arg" in https://nl1.test:9480/health|https://nl1.test:9481/) echo "$arg" >> "$TEST_PROBES"; exit 0;; esac; done',
      'exit 85',
    ],
  };
  for (const [command, lines] of Object.entries(commands)) {
    writeFileSync(join(bin, command), '#!/bin/sh\n' + lines.join('\n') + '\n', { mode: 0o755 });
  }
  const config = join(root, 'dev-targets.json');
  writeFileSync(config, JSON.stringify({ version: 3, targets: ['nl1', 'nl3', 'nl4'].map(name => ({
    name, platform: 'posix', ssh: name, repoDir: '/mirror', cliHomeDir: '/worker/' + name,
  })) }));
  const revision = '1234567890'.repeat(4);
  const probes = join(root, 'probes');
  const env = {
    ...process.env, PATH: bin + ':' + process.env.PATH, HAPPIER_EXEC_CONFIG_PATH: config,
    TEST_REVISION: revision, TEST_PROBES: probes, TEST_GIT: execFileSync('which', ['git'], { encoding: 'utf8' }).trim(),
  };
  const flow = (...args) => spawnSync('bash', [launcher, ...args, '--owner=lane-a'], { cwd: root, env, encoding: 'utf8' });
  const start = flow('start', 'demo');
  assert.equal(start.status, 0, start.stderr || start.stdout);
  assert.match(start.stdout, /HOME https:\/\/nl1\.test:9480/);
  assert.match(start.stdout, /APP https:\/\/nl1\.test:9481/);
  assert.match(start.stdout, new RegExp(revision));
  assert.equal(execFileSync('cat', [probes], { encoding: 'utf8' }), 'https://nl1.test:9480/health\nhttps://nl1.test:9481/\n');
  const list = flow('list');
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /nl1\s+demo\s+both\s+active\s+7s\s+https:\/\/nl1\.test:9480\s+https:\/\/nl1\.test:9481/);
  const stop = flow('stop', 'demo');
  assert.equal(stop.status, 0, stop.stderr);
  assert.match(stop.stdout, /nl1\s+Stopped demo/);
});
