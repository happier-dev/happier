import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';

const owner = join(import.meta.dirname, 'controller_coalescing.mjs');
const real = process.platform === 'linux' && process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS === '1';

test('stopping the first transient caller releases its own dispatch and leaves its sibling running', {
  timeout: 15000, skip: !real,
}, async t => {
  const fixture = await createTempFixture(t, { prefix: 'coalesce-service-' });
  const unit = `hstack-test-${randomUUID()}.service`;
  const gate = createServer();
  const sockets = new Set();
  gate.on('connection', socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
  });
  gate.listen(fixture.path('gate'));
  await once(gate, 'listening');
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    gate.close();
  });
  await writeFile(fixture.path('payload.cjs'), `
    const socket = require('node:net').createConnection('gate');
    process.stdin.resume();
    process.stdin.on('end', () => socket.end());
    socket.on('data', () => { console.log('sibling completed'); process.exit(0); });
    socket.on('close', () => process.exit(0));
  `);
  const client = name => [owner, fixture.root, fixture.root, '0', '', `node payload.cjs ${name}`];
  const status = () => JSON.parse(spawnSync(process.execPath, [owner, '--status', fixture.root], { encoding: 'utf8' }).stdout);
  const firstConnected = once(gate, 'connection', { signal: t.signal });
  const started = spawnSync('systemd-run', ['--user', '--quiet', '--collect', '--expand-environment=no',
    '--setenv=PATH', `--working-directory=${fixture.root}`, `--unit=${unit}`, '--', process.execPath, ...client('first')],
  { encoding: 'utf8' });
  assert.equal(started.status, 0, started.stderr);
  const stop = () => spawnSync('systemctl', ['--user', 'stop', unit], { encoding: 'utf8' });
  let stopped = false;
  t.after(() => { if (!stopped) stop(); });
  const [first] = await firstConnected;
  const firstClosed = once(first, 'close', { signal: t.signal });
  const secondConnected = once(gate, 'connection', { signal: t.signal });
  const sibling = spawn(process.execPath, client('second'), { cwd: fixture.root, stdio: ['ignore', 'pipe', 'pipe'] });
  const result = once(sibling, 'close');
  let output = '';
  sibling.stdout.on('data', chunk => { output += chunk; });
  t.after(() => { if (sibling.exitCode === null && sibling.signalCode === null) sibling.kill('SIGTERM'); });
  const [second] = await secondConnected;
  const before = status();
  assert.equal(before.runningDispatches, 2);
  t.diagnostic(`controller ${before.pid} ${(await readFile(`/proc/${before.pid}/cgroup`, 'utf8')).trim()} caller ${unit}`);
  const stoppedUnit = stop();
  stopped = stoppedUnit.status === 0;
  assert.ok(stopped, stoppedUnit.stderr);
  await firstClosed;
  const after = status();
  assert.equal(after.pid, before.pid, 'the first caller took down the shared controller');
  assert.equal(after.attachedCallers, 1);
  second.write('release');
  assert.deepEqual(await result, [0, null]);
  assert.equal(output.trim(), 'sibling completed');
});
