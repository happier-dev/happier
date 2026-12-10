import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { runNodeCapture } from '../testkit/core/run_node_capture.mjs';
import { joinWholeFlow } from './whole-flow.mjs';

test('suite joins Home completions and daemon phases inside the observed flow window', async t => {
  const temp = await createTempFixture(t, { prefix: 'perf-whole-flow-' });
  const input = temp.path('input.json');
  const log = temp.path('server.log');
  const daemon = temp.path('2026-12-06-00-00-00-pid-100-daemon.log');
  const out = temp.path('report.json');
  const startMs = Date.parse('2026-12-06T00:00:00Z');
  const completion = (process, offset, responseTime = 5) => ({
    time: startMs + offset, msg: 'request completed', responseTime,
    res: { method: 'POST', route: '/v1/sessions', statusCode: 200, requestBytes: 4, responseBodyWireBytes: 42, sqlStatements: 0,
      requestOrigin: { process, owner: 'session', purpose: 'create', callSite: 'session/create.ts#create' } },
    body: 'never-export-this',
  });
  const pretty = record => `[00:00:00.015] INFO: INFO request completed | [${record.time}] ${JSON.stringify({ res: record.res, responseTime: record.responseTime })}`;
  await writeFile(log, [
    completion('daemon', 5), completion('runner', 130, 50), completion('ui', 12),
    pretty(completion('cli', 15)),
    { time: startMs + 50, module: 'websocket-rpc', event: 'rpc-call-completed', method: 'private-target:other',
      durationMs: 20, requestBytes: 18, responseBytes: 23, requestOrigin: completion('daemon', 5).res.requestOrigin },
    completion('session-host', 45), completion('cli', 160, 1),
  ].map(row => typeof row === 'string' ? row : JSON.stringify(row)).join('\n'));
  await writeFile(daemon, '[00:00:00.200] [Session launch] Phase timing {"phase":"spawn_preparation","startedAtMs":' +
    (startMs + 2) + ',"durationMs":198,"operationId":"secret-operation"}\n');
  await writeFile(input, JSON.stringify({ fixture: 'join-fixture', flows: { coldEmpty: {
    startMs, endMs: startMs + 125, requests: [{ method: 'POST', url: '/v1/sessions', process: 'ui', timestamp: startMs + 2 }],
    frames: [],
  } } }));
  const result = await runNodeCapture(['apps/stack/scripts/perf/perf.mjs', 'run', '--suite', 'requests',
    '--flow', 'coldEmpty', '--observations', input, '--home-log', log, '--daemon-log', daemon, '--out', out],
  { cwd: process.cwd(), env: { ...process.env, TZ: 'UTC' } });
  assert.equal(result.code, 0, result.stderr || result.stdout);
  const bytes = await readFile(out, 'utf8');
  assert.doesNotMatch(bytes, /never-export-this|private-target|secret-operation/u);
  const row = JSON.parse(bytes).flows.coldEmpty;
  assert.equal(row.requests, 5);
  assert.deepEqual(row.requestDetails.map(request => request.process), ['daemon', 'ui', 'cli', 'daemon', 'session-host', 'runner']);
  assert.equal(row.requestDetails[0].sqlStatements, 0);
  assert.equal(row.requestDetails[3].responseBytes, 23);
  assert.equal(row.daemonTimeline.spans[0].durationMs, 198);
  assert.equal(row.daemonTimeline.spans[0].phase, 'spawn_preparation');
});

test('suite reports incomplete coverage when Home completed a request without the census fields', async t => {
  const temp = await createTempFixture(t, { prefix: 'perf-legacy-home-' });
  const input = temp.path('input.json');
  const log = temp.path('server.log');
  const out = temp.path('report.json');
  const startMs = Date.parse('2026-12-06T00:00:00Z');
  await writeFile(input, JSON.stringify({ fixture: 'small', flows: { cliStartup: {
    startMs, endMs: startMs + 125, requests: [], frames: [],
  } } }));
  await writeFile(log, JSON.stringify({ time: startMs + 15, msg: 'request completed', responseTime: 10,
    res: { statusCode: 200 }, reqId: 'private-identifier' }));
  const result = await runNodeCapture(['apps/stack/scripts/perf/perf.mjs', 'run', '--suite', 'requests',
    '--flow', 'cliStartup', '--observations', input, '--home-log', log, '--out', out], { cwd: process.cwd() });
  assert.equal(result.code, 2, result.stderr);
  const bytes = await readFile(out, 'utf8');
  assert.doesNotMatch(bytes, /private-identifier/u);
  const row = JSON.parse(bytes).flows.cliStartup;
  assert.equal(row.wholeFlow.status, 'incomplete');
  assert.equal(row.wholeFlow.unmeasuredHomeRequests, 1);
});

test('workflow runner phases join the flow window alongside unclassified process log lines', () => {
  const timeline = joinWholeFlow([
    { role: 'cli', atMs: 180, module: 'workflow-run', phase: 'claim', startedAtMs: 115, durationMs: 65 },
    { role: 'cli', atMs: 185 },
  ], { startMs: 100, endMs: 200 }).daemonTimeline;
  assert.deepEqual(timeline.cliSpans, [{ phase: 'claim', startMs: 115, endMs: 180, durationMs: 65 }]);
  assert.deepEqual(timeline.spans, []);
});

test('namespaced external action IDs collapse into their registered route', async t => {
  const temp = await createTempFixture(t, { prefix: 'perf-namespaced-route-' });
  const input = temp.path('input.json');
  const out = temp.path('report.json');
  const ids = ['cmweu2epy00cwmcxjcw8lo5g3', 'cmweu3epy00cwmcxjcw8lo5g4'];
  await writeFile(input, JSON.stringify({ fixture: 'small', flows: { cliStartup: {
    requests: ids.map(id => ({ method: 'GET', url: '/v1/kv/external-session-identity-backfill%3Av2%3a' + id })),
    frames: [],
  } } }));
  const result = await runNodeCapture(['apps/stack/scripts/perf/perf.mjs', 'run', '--suite', 'requests',
    '--flow', 'cliStartup', '--observations', input, '--out', out], { cwd: process.cwd() });
  assert.equal(result.code, 0, result.stderr);
  const bytes = await readFile(out, 'utf8');
  assert.deepEqual(JSON.parse(bytes).flows.cliStartup.routes, { 'GET /v1/kv/:id': 2 });
  for (const id of ids) assert.ok(!bytes.includes(id));
});
