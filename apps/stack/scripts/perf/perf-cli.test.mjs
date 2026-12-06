import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { runNodeCapture } from '../testkit/core/run_node_capture.mjs';
import { runInNewContext } from 'node:vm';
import { navigateToRestoreInput } from './perf.mjs';

test('cold restore waits for a clicked screen to leave before choosing its next control', async () => {
  // The browser/DOM is the external boundary: React navigation may commit after
  // the click command has returned. Keep the actual navigation loop/predicates.
  let screen = 'Skip', pending;
  const evaluate = async expression => runInNewContext(expression, { document: {
    querySelector: () => screen === 'input' ? {} : null,
    querySelectorAll: () => screen === 'input' ? [] : [{ textContent: screen, getClientRects: () => [1] }],
  } });
  const browser = async args => {
    if (args[0] === 'wait') {
      if (!await evaluate(args[2]) && pending) { screen = pending; pending = undefined; }
      const ready = await evaluate(args[2]);
      // agent-browser evaluates by value over CDP: a DOM element result fails
      // serialization rather than behaving like a truthy Playwright predicate.
      assert.equal(typeof ready, 'boolean', 'browser wait predicates must return a primitive');
      assert.ok(ready, 'browser wait must reach its requested screen state');
    } else {
      assert.equal(args.at(-1), screen);
      assert.equal(pending, undefined, 'must not click the departing control twice');
      pending = screen === 'Skip' ? 'Use a key' : 'input';
    }
  };
  await navigateToRestoreInput(browser, evaluate);
  assert.equal(screen, 'input');
});

test('the existing audit CLI reads journey bundles and prints the measured comparison through its E2E mode', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-perf-cli-' });
  for (const side of ['before', 'after']) for (let index = 0; index < 5; index++) {
    const directory = fixture.path(side, String(index));
    await mkdir(directory, { recursive: true });
    await writeFile(fixture.path(side, String(index), 'bundle.json'), JSON.stringify({
      journey: 'J1', cache: 'cold', uiMode: 'export', status: 'CAPTURED', durationMs: side === 'before' ? 10 : 5,
      captureMode: 'timing', instrumentation: { storeTelemetry: false, fiberHook: false },
      counts: { requests: side === 'before' ? 5 : 1, 'transfer.measured': 1,
        'transfer.socket.received.update.new-message.hint.payloadBytes': side === 'before' ? 40 : 20 },
    }));
  }
  const repo = fileURLToPath(new URL('../../../../', import.meta.url));
  const result = await runNodeCapture(['apps/ui/scripts/perf/agentBrowserUiPerfAudit.mjs', 'compare', fixture.path('before'), fixture.path('after')], { cwd: repo, env: process.env });
  assert.equal(result.code, 0, result.stderr);
  const rows = result.stdout.split('\n').map(line => line.split('|').map(cell => cell.trim()));
  assert.deepEqual(rows.find(row => row[2] === 'requests')?.slice(3, 6), ['5', '1', '-4']);
  assert.deepEqual(rows.find(row => row[2] === 'transfer.socket.received.update.new-message.hint.payloadBytes')?.slice(3, 6), ['40', '20', '-20']);
  assert.deepEqual(rows.find(row => row[2]?.startsWith('p95Ms'))?.slice(3, 6), ['10', '5', '-5']);
});

test('local journey history prints only recent projected phases, gaps, and freezes', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-perf-history-' });
  const path = fixture.path('1970-01-01-00-00-00-pid-1.log');
  const log = (clock, phase, operationId) =>
    `[${clock}] [Session launch] Phase timing ${JSON.stringify({ phase, operationId, message: 'SECRET CONTENT' })}`;
  await writeFile(path, [
    log('00:00:01.000', 'older_phase', 'old-operation'),
    log('00:00:02.000', 'admitted', 'SECRET-CREATION-KEY'),
    '[00:00:02.600] [WARN] [Event loop] Freeze detected {"processRole":"session-host","operation":"agent_runtime_open","maxDelayMs":600}',
    log('00:00:02.900', 'runner_selection', 'SECRET-CREATION-KEY'),
  ].join('\n'));
  const entry = fileURLToPath(new URL('./perf.mjs', import.meta.url));
  const result = await runNodeCapture([entry, 'recent', '--last=1', path], { env: { ...process.env, TZ: 'UTC' } });
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stdout, /session-creation.*INCOMPLETE/);
  assert.match(result.stdout, /unattributed gap.*900 ms.*admitted.*runner_selection/);
  assert.match(result.stdout, /session-host.*agent_runtime_open.*600 ms/);
  assert.doesNotMatch(result.stdout + result.stderr, /SECRET|older_phase/);
});

test('local history reports a missing first-text boundary even when elapsed coverage has no gaps', async t => {
  const fixture = await createTempFixture(t, { prefix: 'happier-perf-partial-' });
  const path = fixture.path('1970-01-01-00-00-00-pid-1.log');
  await writeFile(path, '[00:00:02.000] [Session launch] Phase timing {"phase":"action_invoked","operationId":"launch"}\n');
  const entry = fileURLToPath(new URL('./perf.mjs', import.meta.url));
  const result = await runNodeCapture([entry, 'recent', '--last=1', path], { env: { ...process.env, TZ: 'UTC' } });
  assert.equal(result.code, 2, result.stderr);
  assert.match(result.stdout, /session-creation.*INCOMPLETE/);
  assert.match(result.stdout, /Missing journey boundary: first_assistant_text/);
});

test('perf run projects one named observation and detects an extra attributed request against its baseline', async t => {
  const temp = await createTempFixture(t, { prefix: 'perf-suite-' });
  const script = fileURLToPath(new URL('./perf.mjs', import.meta.url));
  const input = temp.path('capture.json');
  const before = temp.path('before.json');
  const after = temp.path('after.json');
  const request = { method: 'GET', url: '/v1/settings?cursor=secret', process: 'ui',
    origin: '1;ui;settings;open;settings.ts#onNavigation;', trigger: 'route-open', phase: 'action',
    requestBytes: 0, decodedBytes: 14, encodedBytes: 70, sqlStatements: 0, durationMs: 21 };
  const capture = requests => writeFile(input, JSON.stringify({
    fixture: 'small', flows: { settings: { requests, frames: [], windowMs: 40, readyMs: 22 } },
  }));
  const args = ['run', '--suite', 'requests', '--flow', 'settings', '--observations', input];
  await capture([request]);
  const baseline = await runNodeCapture([script, ...args, '--out', before]);
  assert.equal(baseline.code, 0, baseline.stderr);
  const saved = await readFile(before, 'utf8');
  assert.doesNotMatch(saved, /cursor=secret/);
  const settings = JSON.parse(saved).flows.settings;
  assert.deepEqual(settings.timing, { windowMs: 40, readyMs: 22 });
  const row = settings.requestDetails[0];
  assert.deepEqual([row.endpoint, row.callSite, row.trigger, row.phase, row.requestBytes, row.decodedBytes, row.sqlStatements, row.durationMs],
    ['GET /v1/settings', 'settings.ts#onNavigation', 'route-open', 'action', 0, 14, 0, 21]);
  await capture([request, request]);
  const changed = await runNodeCapture([script, ...args, '--compare', before, '--out', after]);
  assert.equal(changed.code, 1, changed.stderr);
  assert.match(changed.stdout, /settings\.ts#onNavigation/);
  assert.equal(JSON.parse(await readFile(after, 'utf8')).comparison.ok, false);
});

test('native and Tauri ADE imports use the same markers, retain per-repeat evidence, and compare matched samples', async t => {
  const temp = await createTempFixture(t, { prefix: 'perf-ade-suite-' });
  const script = fileURLToPath(new URL('./perf.mjs', import.meta.url));
  const path = temp.path('samples.json');
  for (const platform of ['native', 'tauri']) {
    const before = temp.path(platform + '-before.json');
    const after = temp.path(platform + '-after.json');
    const args = ['run', '--suite', 'ademark', '--flow', 'switch', '--platform', platform, '--samples', path];
    const sample = values => writeFile(path, JSON.stringify({
      platform, bed: 'test-fixture', host: 'qa', rev: 'a'.repeat(40), at: '2026-12-06T00:00:00.000Z',
      flows: { switch: values.map(value => ({ switchStartMs: 100, sessionContentPaintedMs: 100 + value })) },
    }));
    await sample([10, 20, 40]);
    const baseline = await runNodeCapture([script, ...args, '--out', before]);
    assert.equal(baseline.code, 0, baseline.stderr);
    await sample([9, 18, 30]);
    const compared = await runNodeCapture([script, ...args, '--out', after, '--compare', before]);
    assert.equal(compared.code, 0, compared.stderr);
    const saved = JSON.parse(await readFile(after, 'utf8'));
    assert.equal(saved.flows.switch.ade.p90, 30);
    assert.deepEqual(saved.comparison.timing.switch['ade.p50'], { before: 20, after: 18, delta: -2 });
    assert.equal(saved.flows.switch.ade.samples.length, 3);
  }
});

test('FIN Workflows, Automations Everywhere, Channels, and Bot Templates flows are registered and project through perf run', async t => {
  const { journeys } = await import('./journeys/registry.mjs');
  for (const name of ['workflows', 'workflow', 'workflowEvents', 'workflowRuns', 'workflowRun', 'automations', 'automation', 'channels', 'channelsSettings', 'botTemplates']) {
    assert.ok(journeys[name]?.browser?.path, `expected browser route for ${name}`);
  }
  for (const name of ['workflowCreate', 'workflowExecute', 'workflowApprovalControl', 'automationEventTrigger', 'channelInboundDelivery']) {
    assert.ok(Array.isArray(journeys[name]?.steps) && journeys[name].steps.length > 0, `expected fixture steps for ${name}`);
  }
  const temp = await createTempFixture(t, { prefix: 'perf-fin-flows-' });
  const script = fileURLToPath(new URL('./perf.mjs', import.meta.url));
  const input = temp.path('fin-capture.json');
  const out = temp.path('fin-report.json');
  await writeFile(input, JSON.stringify({
    fixture: 'small',
    flows: {
      channelInboundDelivery: {
        requests: [{ method: 'POST', url: '/v1/plugins/data/query', process: 'daemon', origin: '1;daemon;channels;ingress;ingress.ts#deliver;', trigger: 'inbound', phase: 'action', requestBytes: 120, decodedBytes: 240, encodedBytes: 260, sqlStatements: 1, durationMs: 14 }],
        frames: [], windowMs: 30, readyMs: 14,
      },
    },
  }));
  const res = await runNodeCapture([script, 'run', '--suite', 'requests', '--flow', 'channelInboundDelivery', '--observations', input, '--out', out]);
  assert.equal(res.code, 0, res.stderr);
  const saved = JSON.parse(await readFile(out, 'utf8'));
  assert.equal(saved.flows.channelInboundDelivery.requestDetails[0].endpoint, 'POST /v1/plugins/data/query');
});
