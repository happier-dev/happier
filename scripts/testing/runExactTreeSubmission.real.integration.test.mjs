import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('./runExactTree.mjs', import.meta.url));
const real = process.platform === 'linux' && process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS === '1';

function run(command, args, options) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'happier-exact-os-'));
  const cwd = join(home, 'lane with spaces');
  const bin = join(home, 'bin');
  mkdirSync(bin);
  mkdirSync(join(cwd, 'apps/stack/bin'), { recursive: true });
  const gatePath = join(home, 'worker.sock');
  const gate = createServer();
  const peers = new Set();
  const units = new Set();
  gate.on('connection', socket => {
    peers.add(socket);
    socket.once('close', () => peers.delete(socket));
  });
  t.after(() => {
    for (const unit of units) spawnSync('systemctl', ['--user', 'stop', unit]);
    for (const socket of peers) socket.destroy();
    gate.close();
    rmSync(home, { force: true, recursive: true });
  });
  writeFileSync(join(cwd, 'apps/stack/bin/hstack-exec'), `#!/bin/sh
    case "$1" in
      --execution-workers-with-resource-floors=*) printf '%s\\0' nl1 fixture-host /dev/null fixture-cli '' 0 0 ;;
      --select-git-worker) printf 'nl1\\n' ;;
      *) exit 71 ;;
    esac
  `, { mode: 0o700 });
  writeFileSync(join(bin, 'ssh'), `#!${process.execPath}
    const { spawnSync } = require('node:child_process');
    const { createConnection } = require('node:net');
    const { createInterface } = require('node:readline');
    const command = process.argv.at(-1);
    if (!command.includes('HAPPIER_EXACT_WAIT=1')) {
      process.exitCode = spawnSync('/bin/sh', ['-c', command], { cwd: process.env.HOME, stdio: 'inherit' }).status ?? 1;
    } else {
      const input = createInterface({ input: process.stdin });
      input.once('line', line => {
        input.close();
        process.stdin.pause();
        const request = JSON.parse(line);
        const arrival = command.match(/HAPPIER_COMMIT_GATE_ARRIVED_AT=[^0-9\\n]*([0-9]+)/u)?.[1];
        const peer = createConnection(${JSON.stringify(gatePath)});
        peer.once('connect', () => peer.write(JSON.stringify({ pid: process.pid, arrival, command: request.command }) + '\\n'));
        peer.once('data', () => {
          const status = spawnSync(request.command[0], request.command.slice(1), { stdio: 'inherit' }).status ?? 1;
          peer.end(() => process.exit(status));
        });
      });
    }
  `, { mode: 0o700 });
  const env = {
    HOME: home, TMPDIR: home, PATH: [bin, process.env.PATH].join(delimiter),
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
    CODEX_TOOL_CALL_ID: 'exact-agent-lifetime-fixture', INVOCATION_ID: 'a'.repeat(32),
    HAPPIER_COMMIT_GATE_ARRIVED_AT: String(Date.now() - 60_000),
    HAPPIER_COMMIT_TYPECHECK_DIR: join(home, 'exact-lifetime-fixture'),
  };
  run('git', ['init', '-q'], { cwd, env });
  run('git', ['-c', 'user.name=Exact Tree Test', '-c', 'user.email=exact-tree@example.invalid',
    'commit', '--allow-empty', '-qm', 'Fixture'], { cwd, env });
  const toolingObjects = run('git', ['rev-parse', '--path-format=absolute', '--git-path', 'objects'],
    { cwd: dirname(runner), env }).trim();
  const toolingCommit = run('git', ['rev-parse', 'HEAD'], { cwd: dirname(runner), env }).trim();
  writeFileSync(join(cwd, '.git/objects/info/alternates'), toolingObjects + '\n');
  // The fake SSH host starts with the same tooling objects as a warm worker.
  const remote = join(home, '.happier-stack/cache/commit-typecheck-worker/exact-lifetime-fixture/repo.git');
  run('git', ['init', '-q', '--bare', remote], { env });
  writeFileSync(join(remote, 'objects/info/alternates'), toolingObjects + '\n');
  run('git', ['--git-dir', remote, 'update-ref', 'refs/heads/rolling', toolingCommit], { env });
  return { cwd, env, gate, gatePath, units };
}

function stop(unit) {
  return run('systemctl', ['--user', 'stop', unit]);
}

async function waitForLine(t, stream, match) {
  const lines = createInterface({ input: stream });
  const abort = () => lines.close();
  t.signal.addEventListener('abort', abort, { once: true });
  try {
    for await (const line of lines) {
      const found = match.exec(line);
      if (found) return found[1];
    }
  } finally {
    lines.close();
    t.signal.removeEventListener('abort', abort);
  }
  assert.fail(`stream closed before ${match}`);
}

function journalLine(t, selector, match) {
  const journal = spawn('journalctl', [selector, '--no-pager', '--lines=all', '--output=cat', '--follow'],
    { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { if (journal.exitCode === null) journal.kill(); });
  return waitForLine(t, journal.stdout, match);
}

function serviceInvocation(t, unit) {
  return journalLine(t, `--user-unit=${unit}`, /\[exact-tree\] invocation=([a-f0-9]{32})/u);
}

function serviceTerminal(t, invocation) {
  return journalLine(t, `_SYSTEMD_INVOCATION_ID=${invocation}`, /^(\[exact-tree\] terminal .+)$/u);
}

function submit({ cwd, env, units }, argv) {
  const output = run(process.execPath, [runner, ...argv], { cwd, env });
  const unit = /\[exact-tree\] submitted unit=(happier-exact-tree-[a-f0-9-]+\.service)/u.exec(output)?.[1];
  assert.ok(unit, output);
  units.add(unit);
  return unit;
}

test('a submitted exact job survives the agent cgroup and settles once in its own journal', { skip: !real, timeout: 15_000 }, async t => {
  const { cwd, env, gate, gatePath, units } = fixture(t);
  gate.listen(gatePath);
  await once(gate, 'listening', { signal: t.signal });
  const arrived = once(gate, 'connection', { signal: t.signal });
  const scope = `happier-exact-caller-${randomUUID()}.scope`;
  units.add(scope);
  const argv = ['--base', 'HEAD', '--component', '.', '--class=compilation', '--', 'env', 'EXACT_LITERAL=${literal} %n',
    process.execPath, '-e', 'process.stdout.write("worker line\\n".repeat(30000)); console.log("fixture completed " + process.env.EXACT_LITERAL)', '--', '--foreground'];
  const caller = spawn('systemd-run', [
    '--user', '--scope', '--quiet', '--expand-environment=no', `--unit=${scope}`, '--',
    '/bin/sh', '-c', '"$@"; exec sleep infinity', 'exact-agent-fixture', process.execPath, runner, ...argv,
  ], { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] });
  const submitted = waitForLine(t, caller.stdout, /\[exact-tree\] submitted unit=(happier-exact-tree-[a-f0-9-]+\.service)/u)
    .then(unit => { units.add(unit); return unit; })
    .catch(error => error);
  const [peer] = await arrived;
  const [value] = await once(peer, 'data', { signal: t.signal });
  const request = JSON.parse(value);
  assert.equal(request.arrival, env.HAPPIER_COMMIT_GATE_ARRIVED_AT);
  assert.deepEqual(request.command, argv.slice(argv.indexOf('--') + 1));
  const unit = run('systemctl', ['--user', 'whoami', String(request.pid)]).trim();
  const callerExit = once(caller, 'exit', { signal: t.signal });
  stop(scope);
  await callerExit;
  units.delete(scope);
  assert.notEqual(unit, scope, 'stopping the submitting scope killed the wait at admission');
  assert.equal(await submitted, unit);
  assert.equal(run('systemctl', ['--user', 'is-active', unit]).trim(), 'active');
  const invocation = await serviceInvocation(t, unit);
  assert.notEqual(invocation, env.INVOCATION_ID);
  const selector = `_SYSTEMD_INVOCATION_ID=${invocation}`;
  const settled = serviceTerminal(t, invocation);
  const leftAdmission = once(peer, 'end', { signal: t.signal });
  peer.write('grant');
  await leftAdmission;
  const terminal = await settled;
  assert.equal(terminal, '[exact-tree] terminal result=success code=exited status=0');
  units.delete(unit);
  const output = run('journalctl', [selector, '--no-pager', '--output=cat']);
  const lines = output.split('\n');
  assert.equal(lines.some(line => line.startsWith('worker line') || line.startsWith('fixture completed')), false);
  const log = readFileSync(output.match(/unitLog=(.+)/)[1], 'utf8');
  assert.equal(log.match(/^worker line$/gm).length, 30000);
  assert.match(log, /^fixture completed \$\{literal\} %n$/m);
  assert.deepEqual(lines.filter(line => line.startsWith('[exact-tree] terminal')), [terminal]);
  t.diagnostic(`unit=${unit} invocation=${invocation} original-arrival=${request.arrival}`);
});

test('a fast exact input failure is available by invocation after service collection', { skip: !real, timeout: 15_000 }, async t => {
  const fixtureState = fixture(t);
  const unit = submit(fixtureState, []);
  const invocation = await serviceInvocation(t, unit);
  assert.equal(await serviceTerminal(t, invocation), '[exact-tree] terminal result=exit-code code=exited status=1');
  const output = run('journalctl', [`_SYSTEMD_INVOCATION_ID=${invocation}`, '--no-pager', '--output=cat']);
  assert.match(output, /Provide --base/);
  fixtureState.units.delete(unit);
  t.diagnostic(`unit=${unit} invocation=${invocation}`);
});

test('an explicit stop cancels the named exact service before its payload runs', { skip: !real, timeout: 15_000 }, async t => {
  const fixtureState = fixture(t);
  const { gate, gatePath, units } = fixtureState;
  gate.listen(gatePath);
  await once(gate, 'listening', { signal: t.signal });
  const arrived = once(gate, 'connection', { signal: t.signal });
  const unit = submit(fixtureState, ['--base', 'HEAD', '--component', '.', '--class=compilation', '--',
    process.execPath, '-e', 'console.log("unexpected payload")']);
  const [peer] = await arrived;
  const [value] = await once(peer, 'data', { signal: t.signal });
  assert.equal(JSON.parse(value).arrival, fixtureState.env.HAPPIER_COMMIT_GATE_ARRIVED_AT);
  const ended = once(peer, 'end', { signal: t.signal });
  const invocation = await serviceInvocation(t, unit);
  const terminal = serviceTerminal(t, invocation);
  stop(unit);
  await ended;
  assert.match(await terminal, /code=exited status=130$|code=killed status=TERM$/u);
  const output = run('journalctl', [`_SYSTEMD_INVOCATION_ID=${invocation}`, '--no-pager', '--output=cat']);
  assert.doesNotMatch(output, /unexpected payload/);
  units.delete(unit);
  t.diagnostic(`unit=${unit} invocation=${invocation}`);
});
