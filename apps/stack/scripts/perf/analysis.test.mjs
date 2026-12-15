import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeNetwork, summarizeProfile, summarizeLogs, compareRuns } from './analysis.mjs';
import * as analysis from './analysis.mjs';

test('duplicate candidates require the same method, full request fingerprint and overlapping lifetime', () => {
  const requests = [
    { endpoint: '/items', method: 'GET', fingerprint: 'a', startMs: 0, endMs: 20, encodedBytes: 10 },
    { endpoint: '/items', method: 'GET', fingerprint: 'a', startMs: 10, endMs: 30, encodedBytes: 20 },
    { endpoint: '/items', method: 'GET', fingerprint: 'b', startMs: 12, endMs: 25, encodedBytes: 30 },
    { endpoint: '/items', method: 'GET', fingerprint: 'a', startMs: 35, endMs: 40, encodedBytes: 40 },
    { endpoint: '/items', method: 'POST', fingerprint: 'a', startMs: 12, endMs: 18, encodedBytes: 50 },
  ];
  const result = summarizeNetwork(requests);
  assert.equal(result.requests, 5);
  assert.equal(result.duplicateCandidates, 1);
  assert.equal(result.encodedBytes, 150);
  assert.equal(result.endpoints.find(row => row.method === 'GET').count, 4);
});

test('CPU samples retain script identity and recursive frames count inclusive time once', () => {
  const frame = (scriptId, url, functionName) => ({ scriptId, url, functionName, lineNumber: 0, columnNumber: 0 });
  const profile = { startTime: 0, endTime: 6000, nodes: [
    { id: 1, callFrame: frame('0', '', '(root)'), children: [2] },
    { id: 2, callFrame: frame('1', '/a.js', 'render'), children: [3] },
    { id: 3, callFrame: frame('1', '/a.js', 'render'), children: [4] },
    { id: 4, callFrame: frame('2', '/b.js', 'render') },
  ], samples: [3, 4], timeDeltas: [2000, 4000] };
  const result = summarizeProfile(profile);
  assert.equal(result.sampledMs, 6);
  assert.equal(result.functions.find(row => row.source === '/a.js').inclusiveMs, 6);
  assert.equal(result.functions.find(row => row.source === '/b.js').selfMs, 4);
});

test('server and daemon logs are windowed, query attempts correlate by request id, payloads stay out', () => {
  const lines = [
    JSON.stringify({ time: 999, module: 'web-latency', phase: 'db.Account.findMany', elapsedMs: 7, requestId: 'r' }),
    JSON.stringify({ time: 1000, module: 'web-latency', phase: 'db.Account.findMany', elapsedMs: 4, requestId: 'r', params: 'secret' }),
    JSON.stringify({ time: 1001, module: 'web-latency', phase: 'http.GET./v1/account', elapsedMs: 9, requestId: 'r' }),
    '[00:00:01.002] [CONTROL SERVER] Request completed {"requestId":"d","route":"/rpc","durationMs":2,"body":"secret"}',
  ];
  const result = summarizeLogs(lines.join('\n'), { startMs: 1000, endMs: 1003, date: '1970-01-01' });
  assert.equal(result.db.attempts, 1);
  assert.equal(result.http[0].dbAttempts, 1);
  assert.equal(result.daemon.length, 1);
  assert.ok(!JSON.stringify(result).includes('secret'));
});

test('SQLite attempts survive request projection without guessing an unobserved count', () => {
  const records = [
    '{"time":1000,"module":"web-latency","phase":"http.GET./v1/sessions","sqliteStatementAttempts":4,"sql":"SELECT private_alias"}',
    '[00:00:01.100] DEBUG: [web-latency] | [1100]\n    phase: "http.GET./v1/account"\n    sqliteStatementAttempts: 2',
    '{"time":1200,"module":"web-latency","phase":"http.GET./v1/other","sqliteStatementAttempts":"secret"}',
  ].join('\n');
  const capture = summarizeLogs(records, { date: '1970-01-01', startMs: 1000, endMs: 1250 });
  assert.deepEqual(capture.http.map(request => request.sqliteStatementAttempts), [4, 2, undefined]);
  assert.equal(capture.db.sqliteStatementAttempts, 6);
  assert.equal(capture.db.sqliteRequestsWithObservedAttempts, 2);
  assert.equal(summarizeLogs([], { startMs: 1000, endMs: 1250 }).db.sqliteStatementAttempts, null);
  assert.doesNotMatch(JSON.stringify(capture), /private_alias|secret/);
});

test('freeze diagnostics retain only the reporting process, operation and worst delay', () => {
  const result = summarizeLogs(
    '[00:00:01.002] [WARN] [Event loop] Freeze detected {"processRole":"session-host","operation":"agent_runtime_open","maxDelayMs":355,"body":"omit"} [session private-session]',
    { startMs: 1000, endMs: 1003, date: '1970-01-01' },
  );
  assert.deepEqual(result.daemon, [{
    atMs: 1002, module: 'event-loop-freeze', processRole: 'session-host', operation: 'agent_runtime_open', maxDelayMs: 355,
  }]);
});

test('launch records distinguish two attempts on one host and retain typed terminal outcomes', () => {
  const phase = '[00:00:01.000] [Session launch] Phase timing ';
  const result = summarizeLogs([
    phase + JSON.stringify({ phase: 'runner_process_start', operationId: 'op-1', pid: 7,
      trackingKey: 'session-cold', status: 'cancelled', launchMode: 'cold_host', durationMs: 200 }),
    phase + JSON.stringify({ phase: 'runner_process_start', operationId: 'op-1', pid: 7,
      trackingKey: 'session-warm', status: 'refused', launchMode: 'warm_host', durationMs: 1 }),
  ].join('\n'), { startMs: 900, endMs: 1100, date: '1970-01-01' });
  assert.deepEqual(result.journeyPhases[0].spans.map(({ trackingKey, launchMode, status }) => ({ trackingKey, launchMode, status })), [
    { trackingKey: 'session-cold', launchMode: 'cold_host', status: 'cancelled' },
    { trackingKey: 'session-warm', launchMode: 'warm_host', status: 'refused' },
  ]);
});

test('journey captures preserve creation, send and run identity across CLI log boundaries', () => {
  const result = summarizeLogs([
    '[00:00:01.000] [Session launch] Phase timing {"phase":"spawn_requester_account_currentness_preflight","operationId":"op-1","startedAtMs":950,"durationMs":50}',
    '[00:00:01.200] [Session launch] Phase timing {"phase":"spawn_requester_session_settlement","operationId":"op-1","sessionId":"session-1","startedAtMs":1200,"durationMs":0}',
    '[00:00:01.300] [HOST] Startup phase {"phase":"startup_presentation","sessionId":"session-1","durationMs":40,"elapsedMs":75} [session session-1]',
    '[00:00:01.350] [Session launch] Phase timing {"phase":"spawn_initial_input_admission","sessionId":"session-1","localId":"send-1","startedAtMs":1320,"durationMs":30}',
    '[00:00:01.400] [NativeAgentSession] Turn phase {"phase":"send_entered","sessionId":"session-1","localId":"send-1","turnId":"turn-1","durationMs":20} [session session-1]',
    '[00:00:01.410] [NativeAgentSession] Turn phase {"phase":"send_entered","sessionId":"session-1","localId":"send-2","turnId":"turn-2"} [session session-1]',
    '[00:00:01.450] [NativeAgentSession] Turn phase {"phase":"first_assistant_text","sessionId":"session-1","localId":"send-1","turnId":"turn-1","durationMs":50,"text":"private body"} [session session-1]',
    '[00:00:01.460] [WORKFLOW] Run phase {"phase":"coordinator_dispatch","runId":"run-1"}',
    '[00:00:01.470] [WORKFLOW] Run phase {"phase":"session_spawn_start","runId":"run-2"}',
    '[00:00:01.480] [NativeAgentSession] Turn phase {"phase":"send_entered","sessionId":"session-1","localId":"send-3"}',
    '[00:00:01.485] [WORKFLOW] Run phase {"phase":"session_input_accepted","runId":"run-1","sessionId":"session-1","localId":"send-3"}',
    '[00:00:01.490] [NativeAgentSession] Turn phase {"phase":"first_assistant_text","sessionId":"session-1","localId":"send-3"}',
  ].join('\n'), { startMs: 900, endMs: 1500, date: '1970-01-01' });
  assert.deepEqual(result.journeyPhases.map(({ kind, identity, spans }) => [kind, identity, spans.map(span => span.phase)]), [
    ['session-creation', ['op-1'], [
      'spawn_requester_account_currentness_preflight', 'spawn_requester_session_settlement', 'startup_presentation',
      'spawn_initial_input_admission', 'send_entered', 'first_assistant_text',
    ]],
    ['session-turn', ['session-1', 'send-2'], ['send_entered']],
    ['workflow-run', ['run-1'], ['coordinator_dispatch', 'send_entered', 'session_input_accepted', 'first_assistant_text']],
    ['workflow-run', ['run-2'], ['session_spawn_start']],
  ]);
  assert.equal(result.journeyPhases[0].spans[0].startedAtMs, 950);
  assert.ok(!JSON.stringify(result).includes('private body'));
});

test('Session creation includes daemon preparation only when its operation is known', () => {
  const result = summarizeLogs([
    '[00:00:01.100] [DAEMON RUN] Spawn preparation phase {"phase":"account_settings","operationId":"op-1","durationMs":95,"elapsedMs":100}',
    '[00:00:01.150] [DAEMON RUN] Spawn preparation phase {"phase":"request_admission","durationMs":40}',
    '[00:00:01.200] [DAEMON RUN] Spawn preparation phase {"phase":"session_commit","operationId":"op-1","sessionId":"session-1","durationMs":100}',
    '[00:00:01.250] [HOST] Startup phase {"phase":"startup_presentation","durationMs":50} [session session-1]',
    '[00:00:01.260] [HOST] Startup phase {"phase":"unrelated_startup","durationMs":10} [session session-2]',
  ].join('\n'), { startMs: 1000, endMs: 1300, date: '1970-01-01' });

  assert.deepEqual(result.journeyPhases.map(({ kind, identity, spans }) => [
    kind, identity, spans.map(({ phase, durationMs }) => [phase, durationMs]),
  ]), [
    ['session-creation', ['op-1'], [['account_settings', 95], ['session_commit', 100], ['startup_presentation', 50]]],
  ]);
});

test('Session creation attributes Native Agent Open phases to the matching Session', () => {
  const result = summarizeLogs([
    '[00:00:01.000] [Session launch] Phase timing {"phase":"spawn_requester_session_settlement","operationId":"op-1","sessionId":"session-1"}',
    '[00:00:01.200] [NativeAgentSession] Open phase {"phase":"runtime_factory","sessionId":"session-1","durationMs":180,"elapsedMs":200} [session session-1]',
    '[00:00:01.215] [NativeAgentSession] Open phase {"phase":"external_sessions","sessionId":"session-2","durationMs":110,"elapsedMs":215} [session session-2]',
  ].join('\n'), { startMs: 1000, endMs: 1300, date: '1970-01-01' });

  assert.deepEqual(result.journeyPhases.map(({ identity, spans }) => [
    identity, spans.map(({ module, phase, durationMs }) => [module, phase, durationMs]),
  ]), [[['op-1'], [
    ['session-launch', 'spawn_requester_session_settlement', undefined],
    ['session-runtime', 'runtime_factory', 180],
  ]]]);
});

test('out-of-order CPU samples normalize before window clipping without altering raw evidence', () => {
  const profile = { startTime: 1000, endTime: 11000, nodes: [
    { id: 1, callFrame: { scriptId: '1', url: '/work.js', functionName: 'work', lineNumber: 0, columnNumber: 0 } },
  ], samples: [1, 1, 1, 1], timeDeltas: [8000, -6000, 5000, 5000] };
  const original = structuredClone(profile);
  assert.equal(summarizeProfile(profile).sampledMs, 10);
  const normalized = analysis.normalizeProfileSamples(profile);
  assert.deepEqual(normalized.timeDeltas, [2000, 5000, 1000, 2000]);
  assert.ok(normalized.timeDeltas.every(delta => delta >= 0));
  assert.deepEqual(profile, original);
  const empty = analysis.normalizeProfileSamples({ ...profile, samples: [], timeDeltas: [] });
  assert.deepEqual(empty.samples, []);
});

test('comparison isolates heavy profiling and never certifies it as production timing', () => {
  const run = profiling => ({ journey: 'J13', cache: 'warm', uiMode: 'export', status: 'CAPTURED',
    captureMode: 'timing', version: 5, durationMs: 300000,
    instrumentation: { storeTelemetry: false, fiberHook: false, profiling }, counts: { requests: 2 } });
  const rows = compareRuns(Array.from({ length: 5 }, () => run(false)), Array.from({ length: 5 }, () => run(true)));
  assert.equal(rows.length, 2);
  assert.equal(rows.find(row => row.profiling === false).beforeTiming.p50Ms, 300000);
  assert.equal(rows.find(row => row.profiling === true).afterTiming, null);
  assert.ok(rows.every(row => row.counts.requests.delta === null));
});

test('comparison keeps cold/warm separate and withholds timing percentiles below five repeats', () => {
  const run = (cache, durationMs, requests) => ({ journey: 'J1', cache, uiMode: 'export', status: 'CAPTURED', captureMode: 'timing', instrumentation: { storeTelemetry: false, fiberHook: false }, durationMs, counts: { requests } });
  const before = Array.from({ length: 5 }, (_, i) => run('cold', i + 1, 10));
  const after = [run('cold', 2, 4), ...Array.from({ length: 5 }, () => run('warm', 3, 3))];
  const result = compareRuns(before, after);
  assert.equal(result[0].counts.requests.delta, -6);
  assert.equal(result[0].beforeTiming.p95Ms, 5);
  assert.equal(result[0].afterTiming, null);
  assert.equal(result.length, 2);
  const failed = { ...run('cold', 999, 999), status: 'FAILED', eligible: false };
  const partial = compareRuns([...before, failed], [...before, failed]);
  assert.equal(partial[0].beforeRuns, 5, 'failed journeys never enter comparison means or percentiles');
  assert.equal(partial[0].counts.requests.before, 10);
  const revised = compareRuns(before.map(run => ({ ...run, version: 2 })), before.map(run => ({ ...run, version: 3 })));
  assert.equal(revised.length, 2, 'changed collector window semantics must not pool legacy and current bundles');
  assert.ok(revised.every(row => row.counts.requests.delta === null));
});

test('comparison isolates backend profiling roles and withholds unperturbed browser timing', () => {
  const run = backendProfileRoles => ({ journey: 'J13', cache: 'warm', uiMode: 'export', status: 'CAPTURED',
    captureMode: 'timing', version: 5, durationMs: 300000, backendProfileRoles,
    instrumentation: { storeTelemetry: false, fiberHook: false }, counts: { requests: 2 } });
  const rows = compareRuns(Array.from({ length: 5 }, () => run([])), Array.from({ length: 5 }, () => run(['server', 'daemon'])));
  assert.equal(rows.length, 2, 'instrumented and uninstrumented backend workloads cannot be pooled');
  assert.equal(rows.find(row => row.backendProfileRoles.length === 0).beforeTiming.p50Ms, 300000);
  assert.equal(rows.find(row => row.backendProfileRoles.length === 2).afterTiming, null);
  const sameRoles = compareRuns([run(['server', 'daemon'])], [run(['daemon', 'server'])]);
  assert.equal(sameRoles.length, 1, 'role order does not change the workload');
  assert.equal(sameRoles[0].counts.requests.delta, 0);
});

test('decoded HTTP totals include only completed in-window responses and preserve unavailable legacy data', () => {
  const request = (endMs, decodedBytes) => ({ endpoint: 'https://qa.test/data', method: 'GET', startMs: 1, endMs, decodedBytes });
  const result = summarizeNetwork([request(2, 5632), request(20, 9999)], { startMs: 0, endMs: 10 });
  assert.equal(result.decodedBytes, 5632);
  assert.equal(summarizeNetwork([request(2, undefined)]).decodedBytes, null);
  assert.equal(summarizeNetwork([]).decodedBytes, 0);
});

test('transfer comparisons expose route demand, body availability and per-type delivery frame sizes', () => {
  const requests = [
    { endpoint: '/v2/sessions/query', method: 'POST', startMs: 1, endMs: 2,
      requestBodyBytes: 12, decodedBytes: 400, encodedBodyBytes: 40, encodedBytes: 90 },
    { endpoint: '/v2/sessions/read-batch', method: 'POST', startMs: 1, endMs: 2,
      requestBodyBytes: null, decodedBytes: null, encodedBodyBytes: null, encodedBytes: 0 },
  ];
  const network = summarizeNetwork(requests);
  assert.equal(network.routeClasses['session-list'], 1);
  assert.equal(network.routeClasses['session-read-batch'], 1);
  assert.equal(network.endpoints[0].requestBodyBytes, 12);
  assert.equal(network.endpoints[0].decodedBodyBytes, 400);
  assert.equal(network.endpoints[0].encodedBodyBytes, 40);
  assert.equal(network.endpoints[1].requestBodyBytes, null);
  const frame = (payload, opcode = 1) => ({ ...analysis.socketFrameClassification(payload, opcode),
    direction: 'received', bytes: Buffer.byteLength(payload) });
  const hint = '42["update",{"body":{"t":"new-message","delivery":"hint","message":{"id":"private"}}}]';
  const full = '42["update",{"body":{"t":"new-message","delivery":"full","message":{"content":"private"}}}]';
  const update = '42/admin,17["update",{"body":{"t":"update-session","metadata":"private"}}]';
  const frames = [frame(hint), frame(full), frame(update), frame('2'), frame('3'), frame('42["private",{}]')];
  const counts = analysis.transferCounts(network, frames);
  assert.equal(counts['transfer.http.POST.session-list.requests'], 1);
  assert.equal(counts['transfer.http.POST.session-list.requestBodyBytes'], 12);
  assert.equal(counts['transfer.http.POST.session-read-batch.requestBodyBytes'], null);
  assert.equal(counts['transfer.socket.received.update.new-message.hint.payloadBytes'], Buffer.byteLength(hint));
  assert.equal(counts['transfer.socket.received.update.new-message.full.payloadBytes'], Buffer.byteLength(full));
  assert.equal(counts['transfer.socket.received.update.update-session.unspecified.payloadBytes'], Buffer.byteLength(update));
  assert.equal(counts['transfer.socket.received.engine.ping.unspecified.frames'], 1);
  assert.equal(counts['transfer.socket.received.engine.pong.unspecified.frames'], 1);
  assert.equal(counts['transfer.socket.received.unknown.unknown.unspecified.frames'], 1);
  assert.ok(!JSON.stringify(counts).includes('private'));
  const run = counts => ({ journey: 'J13', cache: 'warm', uiMode: 'dev', counts });
  const comparison = compareRuns([run(counts)], [run(analysis.transferCounts(summarizeNetwork([]), []))])[0];
  assert.equal(comparison.counts['transfer.socket.received.update.new-message.full.payloadBytes'].after, 0);
  assert.equal(comparison.counts['transfer.http.POST.session-read-batch.requestBodyBytes'].delta, null);
  assert.equal(compareRuns([run({})], [run(counts)])[0].counts['transfer.http.POST.session-list.requests'].before, null);
});

test('frame classification projects fixed vocabulary across namespaces, ACKs, binary headers and unknown types', () => {
  assert.deepEqual(analysis.socketFrameClassification('42/ns,1["update",{"body":{"t":"private","delivery":"private"}}]', 1),
    { kind: 'event', event: 'update', type: 'unknown', delivery: 'unspecified' });
  assert.equal(analysis.socketFrameClassification('451-/ns,1["update",{"body":{"t":"message-updated","delivery":"hint"}}]', 1).type, 'message-updated');
  assert.equal(analysis.socketFrameClassification('42["update",{"body":{"t":"account-change","changeKinds":["session"]}}]', 1).type, 'account-change');
  assert.equal(analysis.socketFrameClassification('43/ns,12["private"]', 1).kind, 'ack');
  assert.equal(analysis.socketFrameClassification('42[broken', 1).event, 'unknown');
  assert.equal(analysis.socketFrameClassification('private', 2).event, 'binary');
  assert.equal(analysis.socketFrameClassification('', 9).type, 'ping');
});

test('network aggregation brackets starts and distinguishes failed, canceled, late and unfinished requests', () => {
  const request = (startMs, extra = {}) => ({ endpoint: 'https://qa.test/v2/sessions/active', method: 'GET', startMs, ...extra });
  const result = summarizeNetwork([
    request(99, { endMs: 110, encodedBytes: 1000 }),
    request(101, { endMs: 120, encodedBytes: 10 }),
    request(102, { endMs: 220, encodedBytes: 20 }),
    request(103, { endMs: 150, failed: true, canceled: true }),
    request(104, { endMs: 160, failed: true, canceled: false }),
    request(105), request(201, { endMs: 210, encodedBytes: 1000 }),
    { ...request(106, { endMs: 130 }), endpoint: 'https://qa.test/v2/sessions/metadata-upgrades' },
    { ...request(107, { endMs: 130 }), endpoint: 'https://qa.test/v2/sessions/01234567-89ab-cdef-0123-456789abcdef' },
  ], { startMs: 100, endMs: 200 });
  assert.equal(result.requests, 7);
  assert.deepEqual(result.dispositions, { completed: 3, failed: 1, canceled: 1, pendingAtEnd: 2, completedAfterWindow: 1 });
  assert.equal(result.encodedBytesCompletedWithinWindow, 10);
  assert.equal(result.encodedBytesObserved, 30);
  assert.equal(result.routeClasses['session-exact'], 1, 'fixed list routes must not be exact Session rows');
});

test('Home pending admission joins an existing turn by the admitted Session and input', () => {
  const atMs = Date.parse('2026-12-04T18:00:00.250Z');
  const json = JSON.stringify({ time: atMs, module: 'session-input-journey', phase: 'home_pending_input_accepted',
    sessionId: 'session-1', localId: 'send-1', durationMs: 30, body: 'private' });
  const pretty = `[18:00:00.260] INFO: [Session input] Pending admission | [${atMs + 10}]
    module: "session-input-journey"
    phase: "home_pending_input_accepted"
    sessionId: "session-1"
    localId: "send-2"
    durationMs: 25
    body: "private"`;
  const native = `[${new Date(atMs + 20).toISOString()}] [NativeAgentSession] Turn phase {"phase":"first_assistant_text","sessionId":"session-1","localId":"send-1"}`;
  const result = summarizeLogs([json, pretty, native].join('\n'), {
    date: '2026-12-04', startMs: atMs - 100, endMs: atMs + 100,
  });
  assert.deepEqual(result.journeyPhases.map(journey => [journey.identity, journey.spans.map(span => span.phase)]), [
    [['session-1', 'send-1'], ['home_pending_input_accepted', 'first_assistant_text']],
    [['session-1', 'send-2'], ['home_pending_input_accepted']],
  ]);
  assert.equal(result.journeyPhases[0].spans[0].durationMs, 30);
  assert.equal(result.journeyPhases[1].spans[0].atMs, atMs + 10);
  assert.ok(!JSON.stringify(result).includes('private'));
});

test('H5 fails uncovered Session birth intervals and respects overlapping phase coverage', () => {
  const phase = (atMs, phase, durationMs) => ({ module: 'session-launch', operationId: 'birth', atMs, phase, durationMs });
  const result = summarizeLogs([
    phase(1000, 'admitted', 0),
    phase(8280, 'runner_selection', 0),
    phase(8600, 'runner_launch', 320),
    phase(8390, 'connected_services', 50),
    phase(8750, 'webhook', 50),
    phase(8855, 'presentation', 50),
  ], { startMs: 1000, endMs: 9000 });
  assert.deepEqual(result.journeyPhases[0].gaps, [
    { startMs: 1000, endMs: 8280, durationMs: 7280, before: 'admitted', after: 'runner_selection' },
  ]);
  assert.equal(result.journeyPhases[0].status, 'INCOMPLETE');
  assert.match(result.journeyGaps[0], /unattributed gap.*7280 ms.*admitted.*runner_selection/);
});

test('a runner webhook wait shows where child startup coverage is missing', () => {
  const phase = (atMs, phase, durationMs) => ({ module: 'session-launch', operationId: 'birth', atMs, phase, durationMs });
  const result = summarizeLogs([
    phase(1200, 'runner_process_start', 200),
    phase(1400, 'environment_loaded', 200),
    phase(4200, 'runner_wait_for_webhook', 3000),
    phase(4200, 'runner_webhook', 3000),
    phase(4300, 'accepted', 100),
  ], { startMs: 1000, endMs: 4500 });
  assert.equal(result.journeyPhases[0].status, 'INCOMPLETE');
  assert.match(result.journeyGaps[0], /unattributed gap.*2800 ms.*environment_loaded.*runner_wait_for_webhook/);
});

test('H5 includes a later freeze report only when its measured sample overlapped the journey', () => {
  const result = summarizeLogs([
    '[00:00:01.000] [Session launch] Phase timing {"phase":"admitted","operationId":"launch","durationMs":0}',
    '[00:00:01.800] [Session launch] Phase timing {"phase":"webhook","operationId":"launch","durationMs":800}',
    '[00:00:02.000] [WARN] [Event loop] Freeze detected {"processRole":"session-host","operation":"runner_preload","maxDelayMs":650,"sampleStartedAtMs":1200}',
    '[00:00:03.000] [WARN] [Event loop] Freeze detected {"processRole":"session-host","operation":"unrelated","maxDelayMs":700,"sampleStartedAtMs":2000}',
    '[00:00:04.000] [WARN] [Event loop] Freeze detected {"processRole":"daemon","operation":"legacy","maxDelayMs":850}',
  ].join('\n'), { startMs: 1000, endMs: 1800, date: '1970-01-01' });
  assert.deepEqual(result.journeyPhases[0].freezes.map(row => row.operation), ['runner_preload']);
});

test('H5 reports operation-tagged freezes over 500 ms in the observed journey window', () => {
  const result = summarizeLogs([
    '[00:00:01.000] [Session launch] Phase timing {"phase":"admitted","operationId":"launch","durationMs":0}',
    '[00:00:01.800] [Session launch] Phase timing {"phase":"webhook","operationId":"launch","durationMs":800}',
    '[00:00:01.900] [WARN] [Event loop] Freeze detected {"processRole":"daemon","operation":"launch_custody","maxDelayMs":501}',
    '[00:00:01.910] [WARN] [Event loop] Freeze detected {"processRole":"session-host","operation":"agent_runtime_open","maxDelayMs":500}',
    '{"time":1950,"module":"runtime-metrics","level":40,"msg":"Long event-loop block","durationMs":1200,"httpRoutes":[{"route":"/v1/sessions/:id/inputs"},{"route":"/private?token=omit"}],"socketEvents":[{"event":"rpc-call"}]}',
    '[00:00:02.000] [Session launch] Phase timing {"phase":"presentation","operationId":"launch","durationMs":200}',
    '[00:00:02.010] [WARN] [Event loop] Freeze detected {"processRole":"session-host","operation":"agent_runtime_open","maxDelayMs":550}',
  ].join('\n'), { startMs: 1000, endMs: 2100, date: '1970-01-01' });
  assert.deepEqual(result.journeyPhases[0].freezes.map(({ processRole, operation, maxDelayMs }) => [processRole, operation, maxDelayMs]), [
    ['daemon', 'launch_custody', 501],
    ['home', 'home_http_and_socket', 1200],
  ]);
  assert.deepEqual(result.journeyPhases[0].freezes[1].operations, ['HTTP /v1/sessions/:id/inputs', 'socket rpc-call']);
  assert.ok(!JSON.stringify(result).includes('token=omit'));
});

test('H5 requires the actual start and first assistant text on the same initial input', () => {
  const turn = (phase, localId, atMs) => ({ module: 'session-turn', phase, sessionId: 'new-session', localId, atMs });
  const result = summarizeLogs([
    { module: 'session-launch', role: 'ui', phase: 'ui_start_to_acceptance', operationId: 'birth',
      startedAtMs: 1000, durationMs: 20, atMs: 1020 },
    { module: 'session-launch', phase: 'spawn_initial_input_admission', sessionId: 'new-session',
      operationId: 'birth', localId: 'launch-input', atMs: 1050 },
    turn('first_assistant_text', 'later-send', 1060),
  ], { startMs: 1000, endMs: 1200 });
  assert.deepEqual(result.journeyPhases.map(({ kind, missingBoundaries, status, gaps }) =>
    [kind, missingBoundaries, status, gaps]), [
    ['session-creation', ['first_assistant_text'], 'INCOMPLETE', []],
    ['session-turn', ['ui_delivery_decision'], 'INCOMPLETE', []],
  ]);
  const complete = summarizeLogs([...result.records, turn('first_assistant_text', 'launch-input', 1065)],
    { startMs: 1000, endMs: 1200 });
  assert.equal(complete.journeyPhases[0].status, 'NO_GAPS');
  assert.deepEqual(complete.journeyPhases[0].missingBoundaries, []);
});
