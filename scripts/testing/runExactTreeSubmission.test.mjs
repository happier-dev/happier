import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('./runExactTree.mjs', import.meta.url));
const linuxTest = process.platform === 'linux' ? test : test.skip;

linuxTest('service payload floods stay private across SSH recovery transport and preserve phase summaries', t => {
  const { cwd } = fixture(t);
  const frame = join(cwd, 'frame');
  const wait = fileURLToPath(new URL('./lib/exactTreeWait.sh', import.meta.url));
  const sink = fileURLToPath(new URL('./lib/exactTreeOutput.mjs', import.meta.url));
  writeFileSync(join(cwd, 'ssh'), `#!/bin/bash
read -r request
printf 'payload %s\\n' {1..30000}
echo 'test stderr' >&2
echo '[exact-tree] GREEN exit=0 tests=1s'
`, { mode: 0o700 });
  for (const service of ['1', '0']) {
    writeFileSync(frame, '{}\n');
    const child = spawnSync('/bin/bash', [wait, frame, 'host', '0'], {
      env: { ...process.env, PATH: cwd + delimiter + process.env.PATH, TMPDIR: cwd,
        HAPPIER_EXACT_TREE_SERVICE: service, HAPPIER_EXACT_OUTPUT_SCRIPT: sink, HAPPIER_EXACT_NODE: process.execPath },
      encoding: 'utf8',
    });
    assert.equal(child.status, 0, child.stderr);
    const journal = child.stdout + child.stderr;
    assert.match(journal, /GREEN exit=0 tests=1s/);
    if (service === '0') { assert.match(journal, /payload 30000/); continue; }
    assert.equal(journal.includes('payload '), false);
    const path = journal.match(/unitLog=(.+)/)[1];
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const body = readFileSync(path, 'utf8');
    assert.equal(body.match(/^payload /gm).length, 30000);
    assert.match(body, /test stderr/);
  }
});

linuxTest('scoped service observes split counts and settles even when the unit log cannot be opened', t => {
  const { cwd } = fixture(t);
  const module = new URL('./lib/exactTreeSubmit.mjs', import.meta.url);
  const program = `import { observePhaseResult, reportExactResult } from ${JSON.stringify(module.href)};
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    if (process.env.FAIL_WRITE) {
      const write = fs.writeFileSync;
      fs.writeFileSync = (fd, ...args) => {
        if (typeof fd === 'number' && fd > 2) throw Object.assign(Error('disk full'), { code: 'ENOSPC' });
        return write(fd, ...args);
      };
      syncBuiltinESMExports();
    }
    await reportExactResult({ id: 'my-unit', submittedAt: Date.now(), request: { resourceClass: 'focused-validation' } }, async () => {
      let n;
      const receive = observePhaseResult('GREEN', result => n = result.count);
      for (const data of ['noisy\\n'.repeat(30000), '[exact-', 'tree] phase-result GREEN=42\\n[exact-tree] GREEN exit=0 tests=1s\\n'])
        await receive({ stream: 'stdout', data: Buffer.from(data) });
      if (n !== 42) throw Error('missing count');
      return { status: 0 };
    }, new AbortController().signal);`;
  for (const failed of ['', 'ENOENT', 'ENOSPC']) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', program], {
      env: { ...process.env, HAPPIER_EXACT_TREE_SERVICE: '1', FAIL_WRITE: failed === 'ENOSPC' ? '1' : '',
        TMPDIR: failed === 'ENOENT' ? join(cwd, 'missing') : cwd }, encoding: 'utf8',
    });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout.includes('noisy'), false);
    assert.match(child.stdout, /result=0 settledAt=/);
    if (failed) {
      assert.match(child.stderr, new RegExp('exact-tree-output-unavailable.*' + failed));
      assert.match(child.stdout, /GREEN exit=0 tests=1s.*outputError=exact-tree-output-unavailable/);
    } else {
      const path = (child.stdout + child.stderr).match(/unitLog=(.+)/)[1];
      assert.equal(readFileSync(path, 'utf8').match(/^noisy$/gm).length, 30000);
    }
  }
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'happier-exact-launch-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const cwd = join(root, 'lane with spaces');
  mkdirSync(cwd);
  // Substitute only the systemd command boundary. The exact entry point
  // still decides whether to launch and passes its actual service arguments.
  writeFileSync(join(root, 'systemd-run'), `#!${process.execPath}
    const args = process.argv.slice(2);
    const settings = Object.fromEntries(args.slice(0, args.indexOf('--'))
      .filter(argument => argument.startsWith('--setenv='))
      .map(argument => {
        const [name, ...value] = argument.slice('--setenv='.length).split('=');
        return [name, value.length ? value.join('=') : process.env[name]];
      }));
    console.log(JSON.stringify({ args, settings }));
    process.exitCode = Number(process.env.EXACT_TEST_LAUNCH_EXIT) || 0;
  `, { mode: 0o700 });
  const env = {
    HOME: root,
    PATH: [root, process.env.PATH].join(delimiter),
    INVOCATION_ID: 'a'.repeat(32),
    HAPPIER_SESSION_ID: 'interactive-terminal-session',
    EXACT_TEST_SECRET: 'session-local-secret',
  };
  const launch = (args, markers = {}, { alreadyDetached = false } = {}) => {
    const command = [process.execPath, runner, ...args];
    return alreadyDetached
      ? spawnSync('/bin/sh', ['-c', 'export SYSTEMD_EXEC_PID=$$; exec "$@"', '--', ...command],
        { cwd, env: { ...env, ...markers }, encoding: 'utf8' })
      : spawnSync(command[0], command.slice(1), { cwd, env: { ...env, ...markers }, encoding: 'utf8' });
  };
  return { launch, cwd, env };
}

linuxTest('an inline submitter starts the runner once instead of replaying the submitting program', t => {
  const { cwd, env } = fixture(t);
  const service = new URL('./lib/exactTreeService.mjs', import.meta.url);
  // The 9bf04815 caller submitted directly from node -e. Capture systemd's
  // command and execute one generation only, even if it submits again.
  const program = `import { submitExactTreeService } from ${JSON.stringify(service.href)};
    await submitExactTreeService(${JSON.stringify(runner)}, process.argv.slice(1));`;
  const agent = { CODEX_TOOL_CALL_ID: 'agent-tool', CLAUDECODE: '1' };
  const parent = spawnSync(process.execPath, ['--input-type=module', '-e', program, '--', '--component', '.'],
    { cwd, env: { ...env, ...agent }, encoding: 'utf8' });
  assert.equal(parent.status, 0, parent.stderr);
  const { args, settings } = JSON.parse(parent.stdout.split('\n').find(line => line.startsWith('{')));
  const [command, ...argv] = args.slice(args.indexOf('--') + 1);
  const child = spawnSync(command, argv, { cwd, env: { ...env, ...agent, ...settings }, encoding: 'utf8' });
  assert.doesNotMatch(child.stdout, /submitting unit=/);
  assert.equal(child.status, 1, child.stderr);
  assert.match(child.stderr, /Provide --base/);
  assert.match(child.stdout, /invocation=/);
  assert.equal(settings.HAPPIER_EXACT_TREE_SERVICE, '1');
});

linuxTest('a marked service never requeues when the first argument is an ordinary option', t => {
  const { launch } = fixture(t);
  const result = launch(['--component', '.'], { HAPPIER_EXACT_TREE_SERVICE: '1', CLAUDECODE: '1' });
  assert.doesNotMatch(result.stdout, /submitting unit=/);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Provide --base/);
});

linuxTest('agent-owned exact submission preserves the admission age, lane directory and literal command', t => {
  const { launch, cwd } = fixture(t);
  const arrivedAt = String(Date.now() - 60_000);
  const argv = ['--base', 'unused', '--component', '.', '--patch', './patch with spaces.patch', '--',
    'env', 'FIXTURE_VALUE=${literal} %n', 'node', '-e', 'console.log(process.env.FIXTURE_VALUE)', '--', '--foreground'];
  for (const owner of [{ CODEX_TOOL_CALL_ID: 'agent-tool' }, { CLAUDECODE: '1' }]) {
    const result = launch(argv, { ...owner, HAPPIER_COMMIT_GATE_ARRIVED_AT: arrivedAt,
      HAPPIER_COMMIT_TYPECHECK_WORKERS: 'linux-worker' });
    assert.equal(result.status, 0, result.stderr);
    const { args, settings } = JSON.parse(result.stdout.split('\n').find(line => line.startsWith('{')));
    const separator = args.indexOf('--');
    assert.deepEqual(args.slice(-argv.length), argv);
    assert.equal(args[separator + 1], process.execPath);
    assert.equal(args[separator + 2], runner);
    assert.ok(args.includes('--user'));
    assert.ok(args.includes('--expand-environment=no'));
    assert.ok(args.includes(`--working-directory=${cwd}`));
    const unit = args.find(arg => arg.startsWith('--unit=')).slice('--unit='.length);
    assert.match(unit, /^[-a-z0-9]+\.service$/u);
    assert.ok(result.stdout.includes(unit), result.stdout);
    assert.equal(settings.HAPPIER_COMMIT_GATE_ARRIVED_AT, arrivedAt);
    assert.equal(settings.HAPPIER_COMMIT_TYPECHECK_WORKERS, 'linux-worker');
    for (const name of ['INVOCATION_ID', 'HAPPIER_SESSION_ID', 'EXACT_TEST_SECRET']) {
      assert.equal(Object.hasOwn(settings, name), false);
    }
  }
});

linuxTest('foreground exact calls, pre-detached services and private worker roles keep their own result', t => {
  const { launch } = fixture(t);
  const agent = { CODEX_TOOL_CALL_ID: 'agent-tool' };
  for (const result of [launch([]), launch(['--foreground'], agent), launch([], agent, { alreadyDetached: true })]) {
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /Provide --base/);
    assert.equal(result.stdout, '');
  }
  for (const role of ['--worker', '--admitted']) {
    const result = launch([role], agent);
    assert.equal(result.status, 1, result.stdout);
    assert.equal(result.stdout, '');
  }
});

linuxTest('a refused service start is a failure with its own cancellation and journal handle', t => {
  const { launch } = fixture(t);
  const before = Date.now();
  const result = launch([], { CODEX_TOOL_CALL_ID: 'agent-tool', EXACT_TEST_LAUNCH_EXIT: '42' });
  assert.equal(result.status, 1);
  const { args, settings } = JSON.parse(result.stdout.split('\n').find(line => line.startsWith('{')));
  const unit = args.find(arg => arg.startsWith('--unit=')).slice('--unit='.length);
  assert.match(result.stderr, /status 42/u);
  assert.ok(result.stderr.includes(unit), result.stderr);
  const arrivedAt = Number(settings.HAPPIER_COMMIT_GATE_ARRIVED_AT);
  assert.ok(arrivedAt >= before && arrivedAt <= Date.now(), 'capture a fresh arrival before starting the service');
});

linuxTest('managed submission registers its unit before acknowledgement and passes the correlation to terminal reporting', async t => {
  const { cwd, env } = fixture(t);
  const socketPath = join(env.HOME, 'held.sock');
  const heldIds = [];
  const terminal = [];
  const server = createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/register') {
      heldIds.push(request.headers['x-happier-child-job-id']);
      response.writeHead(204).end();
      return;
    }
    if (request.method === 'POST' && request.url === '/terminal') {
      terminal.push(request.headers);
      response.writeHead(204).end();
      return;
    }
    response.writeHead(404).end();
  });
  t.after(() => server.close());
  server.listen(socketPath);
  await once(server, 'listening');
  const { stdout } = await promisify(execFile)(process.execPath, [runner, '--component', '.'], {
    cwd,
    env: { ...env, CODEX_TOOL_CALL_ID: 'managed-tool-call', HAPPIER_RUN_CHILD_JOB_SOCKET: socketPath },
  });
  const { args, settings } = JSON.parse(stdout.split('\n').find(line => line.startsWith('{')));
  const unit = args.find(arg => arg.startsWith('--unit=')).slice('--unit='.length);
  assert.deepEqual(heldIds, [unit]);
  assert.equal(settings.HAPPIER_RUN_CHILD_JOB_SOCKET, socketPath);
  assert.equal(settings.HAPPIER_RUN_CHILD_JOB_ID, unit);
  assert.ok(stdout.includes(`submitted unit=${unit}`));
  const stop = args.find(arg => arg.startsWith('--property=ExecStopPost='));
  const [node, notifier] = Array.from(stop.matchAll(/"([^"]+)"/gu), match => match[1]);
  const { stdout: journal } = await promisify(execFile)(node, [notifier], {
    cwd,
    env: { ...env, ...settings, SERVICE_RESULT: 'exit-code', EXIT_CODE: 'exited', EXIT_STATUS: '130' },
  });
  assert.match(journal, /\[exact-tree\] terminal result=exit-code code=exited status=130/u);
  assert.equal(terminal.length, 1);
  assert.equal(terminal[0]['x-happier-child-job-status'], 'cancelled');
  assert.equal(terminal[0]['x-happier-child-job-id'], unit);
  assert.equal(terminal[0]['x-happier-child-job-log'], `journalctl --user-unit=${unit}`);
});
