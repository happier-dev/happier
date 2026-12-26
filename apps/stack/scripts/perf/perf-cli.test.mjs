import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { runNodeCapture } from '../testkit/core/run_node_capture.mjs';
import { runInNewContext } from 'node:vm';
import { navigateToRestoreInput } from './perf.mjs';

test('RU2 surface opens resolve through the suite CLI and replay measured ADE marks', async t => {
  const temp = await createTempFixture(t, { prefix: 'perf-ru2-surfaces-' });
  const script = fileURLToPath(new URL('./perf.mjs', import.meta.url));
  const flows = ['open-artifacts', 'open-saved-secrets', 'open-machine-guard', 'open-workspace-sync', 'open-browser-surface'];
  const observations = temp.path('observations.json');
  const samples = temp.path('samples.json');
  await writeFile(observations, JSON.stringify({ fixture: 'small', flows: Object.fromEntries(flows.map(flow => [flow, {
    requests: [], frames: [], windowMs: 42, readyMs: 20,
  }])) }));
  await writeFile(samples, JSON.stringify({ bed: 'small', host: 'qa', rev: 'a'.repeat(40), at: '2026-12-06T00:00:00.000Z',
    flows: Object.fromEntries(flows.map(flow => [flow, [{ routeOpenStartMs: 50, surfaceReadyMs: 70 }]])),
  }));
  for (const flow of flows) {
    const report = temp.path(`${flow}.json`);
    const capture = await runNodeCapture([script, 'run', '--suite', 'bytes', '--flow', flow, '--observations', observations, '--samples', samples, '--out', report]);
    assert.equal(capture.code, 0, capture.stderr);
    const saved = JSON.parse(await readFile(report, 'utf8'));
    assert.deepEqual(Object.keys(saved.flows), [flow]);
    assert.equal(saved.flows[flow].status, 'ok');
    assert.equal(saved.flows[flow].bytes.httpEncoded, 0);
    assert.equal(saved.flows[flow].timing.readyMs, 20);
    assert.equal(saved.flows[flow].ade?.p50, 20);
  }
});

test('an opening with Sessions reports the first usable Session beside the App frame', async t => {
  const temp = await createTempFixture(t, { prefix: 'perf-first-session-' });
  const script = fileURLToPath(new URL('./perf.mjs', import.meta.url));
  const observations = temp.path('observations.json');
  const report = temp.path('report.json');
  await writeFile(observations, JSON.stringify({ fixture: 'small', flows: {
    cold: { requests: [], frames: [], windowMs: 9000, readyMs: 2487, firstSessionMs: 5803 },
  } }));
  const capture = await runNodeCapture([script, 'run', '--suite', 'bytes', '--flow', 'cold', '--observations', observations, '--out', report]);
  assert.equal(capture.code, 0, capture.stderr);
  const { cold } = JSON.parse(await readFile(report, 'utf8')).flows;
  assert.equal(cold.timing.firstSessionMs, 5803);
  const { formatBytesTable } = await import('./request-census.mjs');
  assert.match(formatBytesTable({ flows: { cold: { ...cold, ...cold.timing } } }), /\| cold \| 2487 \/ Session 5803 \|/);
});

test('RU2 journey definitions open the intended surface and reject unbound fixtures', async () => {
  const { readJourneyDefinition } = await import('./journeys/registry.mjs');
  for (const [flow, path] of [
    ['open-artifacts', '/artifacts?happier_hmr=0'],
    ['open-saved-secrets', '/settings/connected-services/secrets?happier_hmr=0'],
    ['open-machine-guard', '/machines/qa%2Ffixture?tab=guard&happier_hmr=0'],
    ['open-workspace-sync', '/projects/qa%2Ffixture?happier_hmr=0'],
    ['open-browser-surface', '/session/qa%2Ffixture?right=browser&happier_hmr=0'],
  ]) {
    const definition = await readJourneyDefinition(flow);
    const open = definition.steps.find(step => step.op === 'open');
    const readiness = definition.steps.at(-1);
    assert.equal(open.path.replace('REPLACE_WITH_RESOURCE_ID', 'qa%2Ffixture'), path);
    assert.equal(readiness.op, 'browser');
    assert.equal(readiness.args[0], 'wait');
    if (path.includes('qa%2Ffixture')) {
      const guard = definition.prepare.find(step => step.op === 'browser' && step.args[0] === 'eval');
      assert.throws(() => runInNewContext(guard.args[1]), /Bind the URL-encoded fixture resource ID/);
      assert.equal(runInNewContext(guard.args[1].replace('REPLACE_WITH_RESOURCE_ID', 'qa%2Ffixture')), true);
    }
  }
});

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
  for (const name of ['workflows', 'workflow', 'workflowEvents', 'workflowRuns', 'workflowRun', 'automations', 'automation', 'channelsSettings', 'botTemplates']) {
    assert.ok(journeys[name]?.browser?.path, `expected browser route for ${name}`);
  }
  assert.equal(journeys.channels.browser.definition, true);
  assert.equal(journeys.channels.browser.fixtureOverride, true);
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

test('M01, M05, and M08 machine subpage and daemon-backed flows are registered with readiness selectors and project through perf run', async t => {
  const registry = await import('./journeys/registry.mjs');
  const { journeys, browserJourneyPath } = registry;
  assert.equal(journeys.machinePresets?.browser?.path, '/machines/presets');
  assert.ok(journeys.machinePresets?.browser?.readiness);
  for (const [flow, page] of [
    ['machineDoctor', 'doctor'],
    ['machineDetails', 'details'],
    ['machineAlerts', 'alerts'],
    ['machineAgents', 'agents'],
    ['machineRuns', 'runs'],
    ['machineTerminal', 'terminal'],
    ['machineConnection', 'connection'],
  ]) {
    assert.equal(journeys[flow]?.browser?.path, '/machines/', `expected /machines/ base path for ${flow}`);
    assert.equal(journeys[flow]?.browser?.option, 'machine', `expected machine option for ${flow}`);
    assert.equal(journeys[flow]?.browser?.query, `/${page}`, `expected /${page} subpage query for ${flow}`);
    assert.ok(journeys[flow]?.browser?.readiness, `expected readiness selector for ${flow}`);
    if (typeof browserJourneyPath === 'function') {
      assert.equal(browserJourneyPath(journeys[flow].browser, {}), null, `${flow} requires --machine`);
      assert.equal(browserJourneyPath(journeys[flow].browser, { machine: 'm 1' }), `/machines/m%201/${page}`);
    }
  }
  for (const flow of ['machineServiceAction', 'machineTerminalIo', 'machineGuardMutation']) {
    assert.ok(Array.isArray(journeys[flow]?.steps) && journeys[flow].steps.length >= 3, `expected steps for ${flow}`);
  }
  const temp = await createTempFixture(t, { prefix: 'perf-m01-m05-' });
  const script = fileURLToPath(new URL('./perf.mjs', import.meta.url));
  const input = temp.path('capture.json');
  const out = temp.path('report.json');
  await writeFile(input, JSON.stringify({ fixture: 'small', flows: { machineDoctor: {
    requests: [{ method: 'POST', url: '/v1/machines/m1/rpc', process: 'ui', origin: '1;ui;machines;open;MachineDoctorPageBody.tsx#load;',
      trigger: 'route-open', phase: 'action', requestBytes: 40, decodedBytes: 120, encodedBytes: 140, sqlStatements: 0, durationMs: 18 }],
    frames: [], windowMs: 40, readyMs: 22,
  } } }));
  const res = await runNodeCapture([script, 'run', '--suite', 'requests', '--flow', 'machineDoctor', '--machine', 'm1', '--observations', input, '--out', out]);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(JSON.parse(await readFile(out, 'utf8')).flows.machineDoctor.requestDetails[0].endpoint, 'POST /v1/machines/m1/rpc');
});

test('Hosted read journeys accept the Home server id required for their browser route', async t => {
  const { journeys, browserJourneyPath } = await import('./journeys/registry.mjs');
  assert.equal(journeys.accountPlanQuota.browser.readiness, '[data-testid="plan-quota"]',
    'the quota journey must wait for the hosted quota section');
  assert.equal(browserJourneyPath(journeys.homeEconomicsPeriod.browser, { 'server-id': 'srv 1' }),
    '/settings/home/srv%201/economics');
  assert.equal(browserJourneyPath(journeys.homePlansEditorRead.browser, { 'server-id': 'srv 1' }),
    '/settings/home/srv%201/plans');
  assert.equal(journeys.homePlansEditorRead.browser.readiness, '[data-testid="home-plans-editor"]');
  const temp = await createTempFixture(t, { prefix: 'perf-hosted-read-' });
  const observations = temp.path('capture.json');
  const out = temp.path('report.json');
  await writeFile(observations, JSON.stringify({ fixture: 'small', flows: { homeEconomicsPeriod: {
    requests: [], frames: [], windowMs: 1, readyMs: 1,
  } } }));
  const result = await runNodeCapture([fileURLToPath(new URL('./perf.mjs', import.meta.url)), 'run',
    '--suite', 'requests', '--flow', 'homeEconomicsPeriod', '--server-id', 'srv 1',
    '--observations', observations, '--out', out]);
  assert.equal(result.code, 0, result.stderr);
});

test('Machine page flows open their exact tab for --machine and project through perf run', async t => {
  const { browserJourneyPath, journeys } = await import('./journeys/registry.mjs');
  // The page otherwise reopens the tab this browser last remembered, so each flow names its tab.
  assert.equal(browserJourneyPath(journeys.machine.browser, { machine: 'm 1' }), '/machines/m%201?tab=overview');
  assert.equal(browserJourneyPath(journeys.machineProcesses.browser, { machine: 'm1' }), '/machines/m1?tab=processes');
  assert.equal(browserJourneyPath(journeys.machineServices.browser, { machine: 'm1' }), '/machines/m1?tab=services');
  assert.equal(browserJourneyPath(journeys.machine.browser, {}), null, 'a parameterized flow is not run without its option');
  assert.equal(browserJourneyPath(journeys.machineUpdates.browser, {}), '/machines/updates');
  assert.equal(browserJourneyPath(journeys.workflowRun.browser, { 'workflow-run': 'r1' }), '/workflows/runs/r1');
  const temp = await createTempFixture(t, { prefix: 'perf-machine-flows-' });
  const script = fileURLToPath(new URL('./perf.mjs', import.meta.url));
  const input = temp.path('capture.json');
  const out = temp.path('report.json');
  await writeFile(input, JSON.stringify({ fixture: 'small', flows: { machineProcesses: {
    requests: [{ method: 'POST', url: '/v1/machines/read-batch', process: 'ui', origin: '1;ui;machines;open;MachineProcessesTab.tsx#load;',
      trigger: 'route-open', phase: 'action', requestBytes: 10, decodedBytes: 20, encodedBytes: 30, sqlStatements: 0, sqlFingerprints: [], durationMs: 5 }],
    frames: [], windowMs: 30, readyMs: 12,
  } } }));
  const res = await runNodeCapture([script, 'run', '--suite', 'requests', '--flow', 'machineProcesses', '--machine', 'm1', '--observations', input, '--out', out]);
  assert.equal(res.code, 0, res.stderr);
  const saved = JSON.parse(await readFile(out, 'utf8')).flows.machineProcesses;
  assert.deepEqual([saved.status, saved.requests], ['ok', 1]);
});

test('Machine enrollment, managed creation and Team Runner flows project fixture-side captures through perf run', async t => {
  const { journeys } = await import('./journeys/registry.mjs');
  for (const flow of ['machineEnroll', 'managedMachineCreate', 'sandboxCreate', 'teamRunnerLifecycle', 'machineEnrollmentVariants']) {
    assert.ok(journeys[flow]?.steps?.length >= 3, `${flow} names its whole fixture-side flow`);
  }
  const temp = await createTempFixture(t, { prefix: 'perf-machine-enroll-' });
  const script = fileURLToPath(new URL('./perf.mjs', import.meta.url));
  const input = temp.path('capture.json');
  const out = temp.path('report.json');
  await writeFile(input, JSON.stringify({ fixture: 'small', flows: { machineEnroll: {
    requests: [{ method: 'POST', url: '/v1/auth/account/request', process: 'cli', origin: '1;cli;machines;enroll;auth.ts#request;',
      trigger: 'command', phase: 'action', requestBytes: 10, decodedBytes: 20, encodedBytes: 30, sqlStatements: 1, durationMs: 5 }],
    frames: [], windowMs: 30,
  } } }));
  const res = await runNodeCapture([script, 'run', '--suite', 'requests', '--flow', 'machineEnroll', '--observations', input, '--out', out]);
  assert.equal(res.code, 0, res.stderr);
  const saved = JSON.parse(await readFile(out, 'utf8')).flows.machineEnroll;
  assert.deepEqual([saved.status, saved.requests], ['ok', 1]);
});

test('Deployment flows are registered with readiness selectors, parameterized options, and project through perf run', async t => {
  const { browserJourneyPath, journeys } = await import('./journeys/registry.mjs');
  const { compileJustification } = await import('./justification.mjs');
  for (const name of ['deployments', 'deploymentSettings', 'deploymentNew', 'deploymentProject', 'deploymentEnvironment']) {
    assert.ok(journeys[name]?.browser?.path, `expected browser route for ${name}`);
    assert.ok(journeys[name]?.browser?.readiness, `expected readiness selector for ${name}`);
  }
  for (const name of ['deployments', 'deploymentSettings', 'deploymentNew', 'deploymentProject', 'deploymentEnvironment', 'deploymentCreate', 'deploymentCloudCreate', 'deploymentLifecycle']) {
    assert.ok(journeys[name]?.justification, `expected zero-based justification ledger for ${name}`);
    const compiled = compileJustification(journeys[name].justification);
    assert.ok(compiled.minimum.http >= 1, `expected positive HTTP minimum for ${name}`);
  }
  assert.ok(Array.isArray(journeys.deploymentCreate?.steps) && journeys.deploymentCreate.steps.length >= 3, 'deploymentCreate covers source/build/install/serving');
  assert.equal(journeys.deploymentCreate?.ade?.metric, 'D02-deploy-own-server');
  assert.ok(Array.isArray(journeys.deploymentCloudCreate?.steps) && journeys.deploymentCloudCreate.steps.length >= 3, 'deploymentCloudCreate registered for D03');
  assert.equal(journeys.deploymentCloudCreate?.ade?.metric, 'D03-deploy-cloud');
  assert.ok(Array.isArray(journeys.deploymentLifecycle?.steps) && journeys.deploymentLifecycle.steps.length >= 3, 'deploymentLifecycle registered for D04');
  assert.equal(journeys.deploymentLifecycle?.ade?.metric, 'D04-deploy-lifecycle');
  assert.equal(browserJourneyPath(journeys.deployments.browser, {}), '/projects/deployments');
  assert.equal(browserJourneyPath(journeys.deploymentSettings.browser, {}), '/settings/deployments');
  assert.equal(browserJourneyPath(journeys.deploymentNew.browser, {}), '/deployments/new');
  assert.equal(browserJourneyPath(journeys.deploymentProject.browser, { 'deployment-project': 'ps 1', 'deployment-server': 'srv 1' }), '/deployments/ps%201?serverId=srv+1');
  assert.equal(browserJourneyPath(journeys.deploymentProject.browser, { 'deployment-project': 'ps 1' }), null);
  assert.equal(browserJourneyPath(journeys.deploymentProject.browser, {}), null);
  assert.equal(
    browserJourneyPath(journeys.deploymentEnvironment.browser, { 'deployment-project': 'ps 1', 'deployment-server': 'srv 1', 'deployment-environment': 'env 1' }),
    '/deployments/ps%201?serverId=srv+1&deploymentEnvironment=env+1',
  );
  assert.equal(browserJourneyPath(journeys.deploymentEnvironment.browser, { 'deployment-project': 'ps1', 'deployment-server': 'srv1' }), null);
  assert.equal(browserJourneyPath(journeys.deploymentEnvironment.browser, { 'deployment-environment': 'env1' }), null);
  const temp = await createTempFixture(t, { prefix: 'perf-deploy-flows-' });
  const script = fileURLToPath(new URL('./perf.mjs', import.meta.url));
  const input = temp.path('capture.json');
  const out = temp.path('report.json');
  await writeFile(input, JSON.stringify({ fixture: 'small', flows: { deploymentEnvironment: {
    requests: [{ method: 'GET', url: '/v1/deployments/environments/env0123456789abcdef', process: 'ui', origin: '1;ui;deployments;open;useDeploymentReads.ts#read;',
      trigger: 'route-open', phase: 'action', requestBytes: 0, decodedBytes: 128, encodedBytes: 150, sqlStatements: 2, durationMs: 9 }],
    frames: [], windowMs: 30, readyMs: 12,
  } } }));
  const res = await runNodeCapture([
    script, 'run', '--suite', 'requests', '--flow', 'deploymentEnvironment',
    '--deployment-project', 'ps1', '--deployment-server', 'srv1', '--deployment-environment', 'env0123456789abcdef',
    '--observations', input, '--out', out,
  ]);
  assert.equal(res.code, 2, res.stderr);
  const saved = JSON.parse(await readFile(out, 'utf8')).flows.deploymentEnvironment;
  assert.equal(saved.requestDetails[0].endpoint, 'GET /v1/deployments/environments/:id');
  assert.deepEqual(saved.justification.failures, []);
});
