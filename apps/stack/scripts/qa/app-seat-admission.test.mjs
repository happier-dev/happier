// @happier-test-preparation source
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';

const onLinux = { skip: process.platform !== 'linux' };
const repo = fileURLToPath(new URL('../../../../', import.meta.url));

async function startWorker(t, payload, { stdin = 'ignore' } = {}) {
  const { root } = await createTempFixture(t, { parentDir: '/tmp', prefix: 'hstack-seat-test-' });
  const entry = await readFile(new URL('./app-seat-admission.mjs', import.meta.url), 'utf8');
  const child = spawn(process.execPath, ['--input-type=module', '-e', entry, '--',
    repo, '0', payload, root, 'lane', 'app', 'test-seat', 'current'], {
    stdio: [stdin, 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await closed;
  });
  return { child, closed, stderr: () => stderr };
}

async function disconnect(worker) {
  // sshd releases its end of the session's output channel on disconnect.
  // Leave stderr attached in the fixture so we can assert the typed result.
  worker.child.stdout.destroy();
  const exit = await Promise.race([
    worker.closed,
    once(AbortSignal.timeout(5000), 'abort').then(() => null),
  ]);
  assert.ok(exit, 'App seat worker survived loss of the SSH output channel');
  assert.deepEqual(exit, [130, null], worker.stderr());
  assert.match(worker.stderr(), /HSTACK_SEAT_CONTROLLER_DISCONNECTED/u);
}

test('App seat starts with immediate stdin EOF while the SSH channel is open', onLinux, async t => {
  const worker = await startWorker(t, 'cat; printf "started\\n"');
  const [line] = await once(createInterface({ input: worker.child.stdout }), 'line', {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(line, 'started');
  assert.deepEqual(await worker.closed, [0, null], worker.stderr());
});

test('App seat passes the complete binary bundle to the payload through stdin EOF', onLinux, async t => {
  const bundle = Buffer.alloc(512 * 1024, Buffer.from([0, 10, 128, 255, 0, 13]));
  const worker = await startWorker(t, 'cat', { stdin: 'pipe' });
  worker.child.stdin.end(bundle);
  const chunks = [];
  for await (const chunk of worker.child.stdout) chunks.push(chunk);
  assert.deepEqual(await worker.closed, [0, null], worker.stderr());
  assert.deepEqual(Buffer.concat(chunks), bundle);
});

test('App seat passes the Home-cut reply after the payload asks for it', onLinux, async t => {
  const cut = '0123456789abcdef0123456789abcdef01234567';
  const worker = await startWorker(t,
    'printf "HSTACK_SEAT_HOME_CUT\\n"; IFS= read -r revision; printf "SOURCE %s\\n" "$revision"', { stdin: 'pipe' });
  const reply = createInterface({ input: worker.child.stdout });
  const [request] = await once(reply, 'line', { signal: AbortSignal.timeout(5000) });
  assert.equal(request, 'HSTACK_SEAT_HOME_CUT');
  const source = once(reply, 'line', { signal: AbortSignal.timeout(5000) });
  worker.child.stdin.end(cut + '\n');
  assert.deepEqual(await source, [`SOURCE ${cut}`]);
  assert.deepEqual(await worker.closed, [0, null], worker.stderr());
});

test('App seat SSH disconnect stops the owned task group', onLinux, async t => {
  const worker = await startWorker(t,
    'sleep 300 & pid=$!; trap \'wait "$pid"; exit 143\' TERM; printf "READY:%s\\n" "$pid"; wait', { stdin: 'pipe' });
  let pid;
  const signal = AbortSignal.timeout(5000);
  for await (const line of createInterface({ input: worker.child.stdout, signal })) {
    if (line.startsWith('READY:')) {
      pid = Number(line.slice('READY:'.length));
      break;
    }
  }
  assert.ok(Number.isInteger(pid) && pid > 0, worker.stderr());
  worker.child.stdin.end();
  process.kill(pid, 0);
  await disconnect(worker);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
