import test from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { runNodeCapture } from '../testkit/core/run_node_capture.mjs';
import { spawnTestProcess } from '../testkit/core/spawn_test_process.mjs';

test('request-only stack captures join Home records without a disposable bed or daemon', async t => {
  const fixture = await createTempFixture(t, { prefix: 'perf-suite-stack-requests-' });
  const stack = 'agent-qa-providers-fixture';
  const root = fixture.path(stack);
  const log = fixture.path(stack, 'logs', 'server.log');
  const input = fixture.path('input.json');
  const out = fixture.path('report.json');
  const env = { ...process.env, HAPPIER_STACK_STORAGE_DIR: fixture.path('.'),
    HAPPIER_STACK_STACK: stack, HAPPIER_STACK_ENV_FILE: fixture.path(stack, 'env') };
  await mkdir(fixture.path(stack, 'logs'), { recursive: true });
  const home = spawnTestProcess(process.execPath, ['-e', 'process.send("ready"); setInterval(() => {}, 1000)'],
    { env: { ...env, HAPPIER_STACK_PROCESS_KIND: 'server' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  t.after(async () => {
    if (home.exitCode === null && home.signalCode === null) {
      const closed = once(home, 'close');
      home.kill('SIGTERM');
      await closed;
    }
  });
  await once(home, 'message');
  const identity = 'fixture-source';
  await writeFile(root + '/stack.runtime.json', JSON.stringify({
    processes: { serverPid: home.pid },
    sourceRuntimeIdentities: { server: { selected: identity, loaded: identity } },
  }));
  const startMs = Date.now();
  const completed = (process, offset) => JSON.stringify({
    time: startMs + offset, msg: 'request completed', responseTime: 5,
    res: { method: 'POST', route: '/v1/sessions', statusCode: 200, requestBytes: 4, responseBodyWireBytes: 42, sqlStatements: 0,
      requestOrigin: { process, owner: 'session', purpose: 'create', callSite: 'session/create.ts#create' } },
    body: 'private-test-body',
  });
  await writeFile(log, [completed('ui', 12), completed('daemon', 15), completed('cli', 55), completed('cli', 180)].join('\n'));
  const completedAt = new Date(startMs + 180);
  await utimes(log, completedAt, completedAt);
  await writeFile(input, JSON.stringify({ fixture: 'small', flows: { coldEmpty: {
    startMs, endMs: startMs + 125, requests: [{ method: 'POST', url: '/v1/sessions', process: 'ui', timestamp: startMs + 2 }],
    frames: [],
  } } }));
  const args = [fileURLToPath(new URL('./perf.mjs', import.meta.url)), 'run', '--suite', 'requests',
    '--flow', 'coldEmpty', '--revision', 'a'.repeat(40), '--stack', stack];
  const result = await runNodeCapture([...args, '--observations', input, '--out', out], { cwd: process.cwd(), env });
  assert.equal(result.code, 0, result.stderr || result.stdout);
  const bytes = await readFile(out, 'utf8');
  assert.doesNotMatch(bytes, /private-test-body/u);
  const row = JSON.parse(bytes).flows.coldEmpty;
  assert.equal(row.wholeFlow.status, 'captured');
  assert.equal(row.wholeFlow.source, 'stack');
  assert.deepEqual(row.requestDetails.map(request => request.process), ['ui', 'daemon', 'cli']);

  const profile = await runNodeCapture([...args, '--backend-profile=server,daemon',
    '--cdp', 'http://127.0.0.1:1', '--ui', 'http://127.0.0.1:1', '--server', 'http://127.0.0.1:1'], { cwd: process.cwd(), env });
  assert.equal(profile.code, 1, profile.stderr);
  assert.match(profile.stderr, /Perf observer requires a named disposable QA bed/u);
});
