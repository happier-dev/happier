import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { runNodeCapture } from '../testkit/core/run_node_capture.mjs';

test('perf run fails an unjustified request and prints excess before request tables', async t => {
  const temp = await createTempFixture(t, { prefix: 'perf-justification-' });
  const script = fileURLToPath(new URL('./perf.mjs', import.meta.url));
  const input = temp.path('capture.json');
  const output = temp.path('report.json');
  await writeFile(input, JSON.stringify({
    platform: 'backend', flows: { workflowCreate: { requests: [
      { method: 'GET', url: '/v1/features', origin: '1;cli;features;refresh;featureApi.ts#refresh;',
        requestBytes: 0, responseBodyWireBytes: 13, sqlStatements: 0 },
    ], frames: [] } },
  }));
  const result = await runNodeCapture([script, 'run', '--suite', 'requests', '--flow', 'workflowCreate',
    '--observations', input, '--out', output]);
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stdout.split('\n')[0], /Excess/);
  assert.match(result.stdout, /UNJUSTIFIED.*GET \/v1\/features.*featureApi\.ts#refresh/);
  const report = JSON.parse(await readFile(output, 'utf8'));
  assert.equal(report.flows.workflowCreate.justification.failures.length, 1);
});

test('the populated Session birth journey budgets zero unrelated transcript and legacy migration reads', async () => {
  const { journeys } = await import('./journeys/registry.mjs');
  const { checkJustifications } = await import('./justification.mjs');
  const flow = { status: 'ok', requests: 0, requestDetails: [] };
  const run = { flows: { sessionBirthPopulated: flow } };
  assert.equal(checkJustifications(run, journeys).failed, false);
  const routes = ['GET /v1/sessions/:id/messages', 'GET /v1/kv/session-legacy-state%3Av1', 'GET /v1/session-legacy-state'];
  flow.requestDetails = routes.map((endpoint, index) => ({
    order: index + 1, process: 'daemon', endpoint, requestBytes: 0, responseBodyWireBytes: 128, sqlStatements: 0,
  }));
  flow.requests = flow.requestDetails.length;
  assert.equal(checkJustifications(run, journeys).failed, true);
  assert.deepEqual(flow.justification.failures.filter(failure => failure.kind === 'http')
    .map(failure => [failure.endpoint, failure.excess]), routes.map(endpoint => [endpoint, 1]));
});

test('cold Home budgets the exact layout read and rejects Artifact query-hint writes', async () => {
  const { journeys } = await import('./journeys/registry.mjs');
  const { checkJustifications } = await import('./justification.mjs');
  const layout = { order: 1, endpoint: 'POST /v1/artifacts/read', requestBytes: 64, decodedBytes: 128, sqlStatements: 0 };
  const flow = { status: 'ok', requests: 1, requestDetails: [layout] };
  const run = { flows: { cold: flow } };
  assert.equal(checkJustifications(run, journeys).failed, false);
  const endpoint = 'POST /v1/artifacts/query-hints/batch';
  flow.requests++;
  flow.requestDetails.push({ ...layout, order: 2, endpoint, sqlStatements: 1,
    sqlFingerprints: [{ verb: 'UPDATE', table: 'Artifact', count: 1, fingerprint: 'a'.repeat(24), callSite: null }],
  });
  assert.equal(checkJustifications(run, journeys).failed, true);
  assert.deepEqual(flow.justification.failures.map(({ kind, endpoint, excess }) => ({ kind, endpoint, excess })), [
    { kind: 'http', endpoint, excess: 1 },
    { kind: 'sql', endpoint, excess: 1 },
  ]);
});

test('registered minimums reject overlapping entries and distinguish SQL overages from missing fingerprints', async () => {
  const { journeys } = await import('./journeys/registry.mjs');
  const { checkJustifications, compileJustification } = await import('./justification.mjs');
  const names = Object.entries(journeys).filter(([, journey]) => journey.justification).map(([name]) => name);
  for (const required of ['cold', 'sessionBirthPopulated', 'sessionBirthSmall', 'switch', 'workflowCreate', 'workflowExecute']) {
    assert.ok(names.includes(required), `Missing ledger for ${required}`);
  }
  for (const name of names) {
    const ledger = journeys[name].justification;
    compileJustification(ledger);
    if (!ledger.operations.length) continue;
    assert.throws(() => compileJustification({ ...ledger, operations: [
      ...ledger.operations, { ...ledger.operations[0], id: 'overlapping-extra-allowance' },
    ] }), /overlapping/);
  }

  const fingerprint = { table: 'Artifact', verb: 'INSERT', fingerprint: 'a'.repeat(24), callSite: 'app/artifacts/create.ts:42:4' };
  const flow = { status: 'ok', requests: 1, requestDetails: [{
    order: 1, endpoint: 'POST /v1/artifacts', callSite: 'artifacts.ts#create',
    requestBytes: 100, responseBodyWireBytes: 50, sqlStatements: 1,
    sqlFingerprints: [{ ...fingerprint, count: 1 }],
  }] };
  const evaluate = () => checkJustifications({ flows: { workflowCreate: flow } }, journeys);
  const initial = evaluate();
  assert.equal(initial.failed, false);
  assert.equal(initial.incomplete, false);
  assert.equal(flow.justification.matches.find(row => row.kind === 'sql')?.operation, 'save-definition');

  flow.requestDetails[0].sqlStatements = 2;
  assert.equal(evaluate().incomplete, true);
  assert.equal(flow.justification.totals.sql.observed, 2);
  assert.equal(flow.justification.failures.length, 0);
  flow.requestDetails[0].sqlFingerprints[0].count = 2;
  const verdict = evaluate();
  assert.equal(verdict.failed, true);
  assert.equal(verdict.incomplete, false);
  assert.match(verdict.output, /UNJUSTIFIED workflowCreate sql .*INSERT Artifact .*app\/artifacts\/create.ts:42:4/);
});

test('a retained destination can declare a zero-network minimum', async () => {
  const { checkJustifications } = await import('./justification.mjs');
  const journeys = { picker: { justification: {
    basis: 'The open picker reads the retained projection of the current selection.',
    responseBytes: 'responseBodyWireBytes', operations: [],
  } } };
  const picker = { status: 'ok', requests: 0, requestDetails: [] };
  const run = { flows: { picker } };
  const idle = checkJustifications(run, journeys);
  assert.equal(idle.failed, false);
  assert.equal(idle.incomplete, false);
  assert.deepEqual(picker.justification.totals.http, { minimum: 0, known: 0, observed: 0, excess: 0 });

  picker.requests = 1;
  picker.requestDetails = [{ order: 1, endpoint: 'GET /v1/features', callSite: 'featureApi.ts#refresh',
    requestBytes: 0, responseBodyWireBytes: 13, sqlStatements: 0 }];
  const opened = checkJustifications(run, journeys);
  assert.equal(opened.failed, true);
  assert.match(opened.output, /UNJUSTIFIED picker http GET \/v1\/features featureApi\.ts#refresh/);
});

test('a journey uses the minimum for the measured fixture', async () => {
  const { checkJustifications } = await import('./justification.mjs');
  const responseBytes = 'responseBodyWireBytes';
  const rpc = 'RPC daemon.fixture.read';
  const http = 'POST /v1/fixture/read';
  const ledger = (basis, kind, endpoint) => ({ basis, responseBytes, operations: [{
    id: 'read', consumer: 'Fixture display', reason: 'feature', why: 'Show the selected value.',
    [kind]: [{ endpoint, count: 1, bytes: 100 }],
  }] });
  const journeys = { read: { fixtureJustifications: {
    local: ledger('Local fixture', 'rpc', rpc), remote: ledger('Remote fixture', 'http', http),
  } } };
  const read = { status: 'ok', requests: 0, requestDetails: [{
    endpoint: rpc, requestBytes: 10, sqlStatements: 0,
  }] };
  const run = { fixture: 'local', flows: { read } };
  assert.equal(checkJustifications(run, journeys).failed, false);
  assert.equal(read.justification.totals.rpc.minimum, 1);
  run.fixture = 'remote';
  assert.equal(checkJustifications(run, journeys).failed, true);
  assert.equal(read.justification.totals.http.minimum, 1);
  run.fixture = 'unregistered';
  assert.throws(() => checkJustifications(run, journeys), /requires a justification fixture/);
});
