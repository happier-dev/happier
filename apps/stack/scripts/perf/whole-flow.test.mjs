import test from 'node:test';
import { fileURLToPath } from 'node:url';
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
    completion('daemon', 5), completion('cli', 130, 50), completion('ui', 12),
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
  const result = await runNodeCapture([fileURLToPath(new URL('./perf.mjs', import.meta.url)), 'run', '--suite', 'requests',
    '--flow', 'coldEmpty', '--observations', input, '--home-log', log, '--daemon-log', daemon, '--out', out],
  { cwd: process.cwd(), env: { ...process.env, TZ: 'UTC' } });
  assert.equal(result.code, 0, result.stderr || result.stdout);
  const bytes = await readFile(out, 'utf8');
  assert.doesNotMatch(bytes, /never-export-this|private-target|secret-operation/u);
  const row = JSON.parse(bytes).flows.coldEmpty;
  assert.equal(row.requests, 5);
  assert.deepEqual(row.requestDetails.map(request => request.process), ['daemon', 'ui', 'cli', 'daemon', 'session-host', 'cli']);
  assert.equal(row.requestDetails[0].sqlStatements, 0);
  assert.equal(row.requestDetails[3].responseBytes, 23);
  assert.equal(row.daemonTimeline.spans[0].durationMs, 198);
  assert.equal(row.daemonTimeline.spans[0].phase, 'spawn_preparation');
});

test('one request capture retains the exact caller and target links across Home and daemon', async t => {
  const temp = await createTempFixture(t, { prefix: 'perf-flow-correlation-' });
  const input = temp.path('input.json');
  const home = temp.path('server.log');
  const daemon = temp.path('2026-12-06-00-00-00-pid-100-daemon.log');
  const out = temp.path('report.json');
  const startMs = Date.parse('2026-12-06T00:00:00Z');
  const callerId = '12345678-1234-4123-8123-123456789abc';
  const targetId = 'rpc_12345678-1234-4123-8123-123456789abd';
  const method = 'private-machine-id:other';
  await writeFile(input, JSON.stringify({ fixture: 'join-fixture', flows: { coldEmpty: {
    startMs, endMs: startMs + 125,
    requests: [{ method: 'GET', url: '/v2/changes', process: 'ui', timestamp: startMs + 2, requestId: 'req-1' }],
    frames: [{ direction: 'sent', timestamp: startMs + 20, payload: '421' + JSON.stringify(['rpc-call', { method, traceId: callerId }]) }],
  } } }));
  await writeFile(home, [
    { time: startMs + 14, msg: 'request completed', reqId: 'req-1', responseTime: 9,
      res: { method: 'GET', route: '/v2/changes', requestOrigin: { process: 'ui', owner: 'sync', purpose: 'read' } } },
    { time: startMs + 104, module: 'websocket-rpc', event: 'machine-rpc-relay-completed', method,
      requestId: callerId, targetRequestId: targetId, durationMs: 80, admissionMs: 4, relayMs: 76 },
    { time: startMs + 103, module: 'websocket-rpc', event: 'rpc-call-completed', method,
      requestId: 'private-opaque-caller-id', durationMs: 70 },
  ].map(row => JSON.stringify(row)).join('\n'));
  await writeFile(daemon, [
    '[00:00:00.095] [RPC] Request completed ' + JSON.stringify({ method: 'other', requestId: targetId, durationMs: 65 }),
    '[00:00:00.090] [DAEMON RUN] Spawn preparation phase ' + JSON.stringify({ phase: 'runner_webhook',
      requestId: targetId.slice(4), sessionId: 'private-session-id', durationMs: 50 }),
  ].join('\n'));
  const result = await runNodeCapture([fileURLToPath(new URL('./perf.mjs', import.meta.url)), 'run', '--suite', 'requests',
    '--flow', 'coldEmpty', '--observations', input, '--home-log', home, '--daemon-log', daemon, '--out', out],
  { cwd: process.cwd(), env: { ...process.env, TZ: 'UTC' } });
  assert.equal(result.code, 0, result.stderr || result.stdout);
  const bytes = await readFile(out, 'utf8');
  assert.doesNotMatch(bytes, /private-(?:machine|session|opaque)/u);
  const row = JSON.parse(bytes).flows.coldEmpty;
  assert.equal(row.requests, 1, 'Home completion is evidence for the UI request');
  assert.deepEqual(row.requestDetails.map(request => request.requestId), ['req-1', callerId]);
  assert.deepEqual(row.serverTimeline.http.map(({ requestId, durationMs }) => [requestId, durationMs]), [['req-1', 9]]);
  assert.deepEqual(row.serverTimeline.rpc.filter(rpc => rpc.requestId).map(({ requestId, targetRequestId, relayMs }) =>
    [requestId, targetRequestId, relayMs]), [[callerId, targetId, 76]]);
  assert.deepEqual(row.daemonTimeline.spans.map(({ phase, requestId, durationMs }) => [phase, requestId, durationMs]),
    [['rpc.other', targetId.slice(4), 65], ['runner_webhook', targetId.slice(4), 50]]);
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
  const result = await runNodeCapture([fileURLToPath(new URL('./perf.mjs', import.meta.url)), 'run', '--suite', 'requests',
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
  const result = await runNodeCapture([fileURLToPath(new URL('./perf.mjs', import.meta.url)), 'run', '--suite', 'requests',
    '--flow', 'cliStartup', '--observations', input, '--out', out], { cwd: process.cwd() });
  assert.equal(result.code, 0, result.stderr);
  const bytes = await readFile(out, 'utf8');
  assert.deepEqual(JSON.parse(bytes).flows.cliStartup.routes, { 'GET /v1/kv/:id': 2 });
  for (const id of ids) assert.ok(!bytes.includes(id));
});
