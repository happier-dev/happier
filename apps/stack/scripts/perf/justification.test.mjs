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

test('registered minimums reject overlapping entries and distinguish SQL overages from missing fingerprints', async () => {
  const { journeys } = await import('./journeys/registry.mjs');
  const { checkJustifications, compileJustification } = await import('./justification.mjs');
  const names = Object.entries(journeys).filter(([, journey]) => journey.justification).map(([name]) => name);
  for (const required of ['cold', 'sessionBirthPopulated', 'sessionBirthSmall', 'switch', 'workflowCreate', 'workflowExecute']) {
    assert.ok(names.includes(required), `Missing ledger for ${required}`);
  }
  for (const name of names) {
    const ledger = journeys[name].justification;
    const { minimum } = compileJustification(ledger);
    assert.ok(minimum.http + minimum.rpc + minimum.sql > 0);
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
