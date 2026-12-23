import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import { runNodeCapture } from '../../testkit/core/run_node_capture.mjs';
import { buildUsageJourney, summarizeHowYouWorkEvidenceRequest } from './usage.mjs';
import { runBrowserJourneyStep } from './browser-steps.mjs';
import { journeys, registeredBudgets } from './registry.mjs';
import { checkJustifications } from '../justification.mjs';
import { checkCensusBudgets, summarizeCensusFlow } from '../request-census.mjs';

const witness = (testId, text) => ({ testId, text });

test('Plans separates the first answered comparison from reopening its menu with the same question', () => {
  const why = 'usage-area.widget.fixture.body.usedFirst.fixture.why';
  const comparison = why + '.comparison';
  const fixture = { comparisonPool: { why, candidates: [
    witness(comparison + '.candidate.alpha', 'Alpha'), witness(comparison + '.candidate.beta', 'Beta'),
  ] } };
  const initial = buildUsageJourney('usagePlansPoolComparison', fixture);
  const rerender = buildUsageJourney('usagePlansPoolComparisonRerender', fixture);
  const clicks = steps => steps.filter(step => step.args[0] === 'click').map(step => step.args[1]);

  assert.deepEqual(clicks(initial.prepare), [`[data-testid="${why}"]`]);
  assert.deepEqual(clicks(initial.steps), [`[data-testid="${comparison}.moment"]`, '[data-testid="dropdown-option-now"]']);
  assert.deepEqual(clicks(rerender.steps), [`[data-testid="${comparison}.strategy"]`]);
  assert.ok(rerender.steps.some(step => step.args[0] === 'press' && step.args[1] === 'Escape'));
  assert.throws(() => buildUsageJourney('usagePlansPoolComparison', { comparisonPool: {
    why, candidates: [fixture.comparisonPool.candidates[0], fixture.comparisonPool.candidates[0]],
  } }), /distinct/);
});

test('the Usage export budget rejects a new route, excess requests and excess bytes', async t => {
  const tmp = await createTempFixture(t, { prefix: 'perf-usage-budget-' });
  const perf = fileURLToPath(new URL('../perf.mjs', import.meta.url));
  const census = fileURLToPath(new URL('../request-census.mjs', import.meta.url));
  const fixture = 'small';
  const flow = 'usageExport';
  const request = (encodedBytes, pathname = '/v1/automations/actions/index') => ({
    method: 'GET', url: 'https://home.test' + pathname, encodedBytes, decodedBytes: 8,
  });
  const cases = [
    { name: 'count', requests: [request(1), request(1)], metrics: ['requests', 'routes:GET /v1/automations/actions/index'] },
    { name: 'within', requests: [request(65)], metrics: [] },
    { name: 'new-route', requests: [request(1, '/v1/unexpected')], metrics: ['routes:GET /v1/unexpected'] },
    { name: 'bytes', requests: [request(66)], metrics: ['bytes:httpEncoded', 'routeBytes:GET /v1/automations/actions/index:encoded'] },
  ];
  for (const { name, requests, metrics } of cases) {
    const observations = tmp.path(name + '-observations.json');
    const output = tmp.path(name + '-suite.json');
    await writeFile(observations, JSON.stringify({ fixture, flows: { [flow]: { requests, frames: [] } } }));
    const result = await runNodeCapture([perf, 'run', '--suite', 'requests,bytes', '--flow', flow,
      '--observations', observations, '--out', output]);
    assert.equal(result.code, metrics.length ? 1 : 0, name + ': ' + result.stderr);
    const run = JSON.parse(await readFile(output, 'utf8'));
    assert.equal(run.budgets?.ok, !metrics.length, name);
    for (const metric of metrics) assert.ok(run.budgets.failures.some(failure => failure.metric === metric), metric);
    const saved = await runNodeCapture([census, '--input=' + output]);
    assert.equal(saved.code, metrics.length ? 1 : 0, name + ': ' + saved.stderr);
  }
});

test('the large Work budget admits the signed encrypted batch and still flags an extra Settings batch', () => {
  const flow = 'usageWork';
  const route = 'POST /v2/sessions/read-batch';
  const url = 'https://home.test/v2/sessions/read-batch';
  const budgets = registeredBudgets('large', [flow]);
  const work = { method: 'POST', url: url + '?projection=owner-metadata', encodedBytes: 116_955, decodedBytes: 116_798 };
  const settings = { method: 'POST', url, encodedBytes: 44_672, decodedBytes: 304_189 };
  const check = requests => checkCensusBudgets({ flows: {
    [flow]: { status: 'ok', ...summarizeCensusFlow({ flow, requests }) },
  } }, budgets);

  const isolated = check([work]);
  assert.deepEqual(isolated.failures, []);
  assert.equal(isolated.ok, true);
  assert.deepEqual(check([work, settings]).failures, [
    { flow, metric: `routes:${route}`, budget: 1, observed: 2 },
    { flow, metric: `routeBytes:${route}:encoded`, budget: 123_907, observed: 161_627 },
    { flow, metric: `routeBytes:${route}:decoded`, budget: 123_907, observed: 420_987 },
  ]);
});

test('the large Recap budget admits an encrypted Session batch within the retained payload boundary', () => {
  const flow = 'usageRecap';
  const route = 'POST /v2/sessions/read-batch';
  const url = 'https://home.test/v2/sessions/read-batch?projection=owner-metadata';
  const batch = { method: 'POST', url, encodedBytes: 98_994, decodedBytes: 123_907 };
  const check = requests => checkCensusBudgets({ flows: {
    [flow]: { status: 'ok', ...summarizeCensusFlow({ flow, requests }) },
  } }, registeredBudgets('large', [flow]));

  assert.deepEqual(check([batch]).failures, []);
  assert.deepEqual(check([{ ...batch, encodedBytes: 123_908 }]).failures, [
    { flow, metric: `routeBytes:${route}:encoded`, budget: 123_907, observed: 123_908 },
  ]);
  assert.deepEqual(check([{ ...batch, decodedBytes: 123_908 }]).failures, [
    { flow, metric: `routeBytes:${route}:decoded`, budget: 123_907, observed: 123_908 },
  ]);
  assert.deepEqual(check([{ ...batch, encodedBytes: 1, decodedBytes: 1 }, { ...batch, encodedBytes: 1, decodedBytes: 1 }]).failures, [
    { flow, metric: `routes:${route}`, budget: 1, observed: 2 },
  ]);
});

test('signed Usage opens bound the full App catalog by decoded bytes and count it in the wire total', () => {
  const route = 'GET /v1/features/authenticated';
  const catalog = { method: 'GET', url: 'https://home.test/v1/features/authenticated', encodedBytes: 6_045, decodedBytes: 19_252 };
  const check = (flow, fixture, requests) => checkCensusBudgets({ flows: {
    [flow]: { status: 'ok', ...summarizeCensusFlow({ flow, requests }) },
  } }, registeredBudgets(fixture, [flow]));

  for (const [flow, fixture] of [['usageRecap', 'large'], ['usageRecap', 'small'], ['usageWork', 'large']]) {
    assert.deepEqual(check(flow, fixture, [catalog]).failures, []);
    assert.deepEqual(check(flow, fixture, [{ ...catalog, decodedBytes: 20_480 }]).failures, []);
    assert.deepEqual(check(flow, fixture, [{ ...catalog, decodedBytes: 20_481 }]).failures, [
      { flow, metric: `routeBytes:${route}:decoded`, budget: 20_480, observed: 20_481 },
    ]);
    assert.deepEqual(check(flow, fixture, [catalog, { ...catalog, encodedBytes: 1, decodedBytes: 1 }]).failures, [
      { flow, metric: `routes:${route}`, budget: 1, observed: 2 },
    ]);
  }

  const flow = 'usageRecap';
  const wireTotal = registeredBudgets('large', [flow]).flows[flow].bytes.httpEncoded;
  assert.deepEqual(check(flow, 'large', [{ ...catalog, encodedBytes: wireTotal + 1 }]).failures, [
    { flow, metric: 'bytes:httpEncoded', budget: wireTotal, observed: wireTotal + 1 },
  ]);
  const ping = { method: 'GET', url: 'https://home.test/v1/auth/ping', encodedBytes: 230, decodedBytes: 11 };
  assert.deepEqual(check(flow, 'large', [catalog, ping]).failures, [
    { flow, metric: 'routeBytes:GET /v1/auth/ping:encoded', budget: 229, observed: 230 },
  ]);
});

test('large Recap bounds unchanged bootstrap bodies independently of HTTP transfer overhead', () => {
  const flow = 'usageRecap';
  const check = requests => checkCensusBudgets({ flows: {
    [flow]: { status: 'ok', ...summarizeCensusFlow({ flow, requests }) },
  } }, registeredBudgets('large', [flow]));
  const requests = [
    ['GET', '/v2/cursor', 79, 32],
    ['GET', '/v2/account/session-delivery-mutes', 81, 13],
    ['GET', '/v1/account/authoring-memory', 71, 11],
    ['POST', '/v1/machines/managed/actions/list', 77, 15],
    ['GET', '/v1/kv', 77, 12],
    ['GET', '/v2/account/session-follows', 80, 14],
    ['GET', '/v1/machines/managed/sign-in-occurrences', 60, 18],
    ['POST', '/v3/automations/runs/workflow-storage', 168, 139],
    ['GET', '/v3/automations/runs', 91, 29],
  ].map(([method, path, encodedBytes, decodedBytes]) => ({ method, url: 'https://home.test' + path, encodedBytes, decodedBytes }));

  assert.deepEqual(check(requests).failures, []);
  for (const request of requests) {
    const route = `${request.method} ${new URL(request.url).pathname}`;
    assert.deepEqual(check([{ ...request, decodedBytes: request.decodedBytes + 1 }]).failures, [
      { flow, metric: `routeBytes:${route}:decoded`, budget: request.decodedBytes, observed: request.decodedBytes + 1 },
    ]);
    assert.ok(check([request, request]).failures.some(failure => failure.metric === `routes:${route}`));
  }
});

test('large How You Work gates cold transcript reads by exact demand and keeps the retained byte cap', () => {
  const flow = 'usageHowYouWork';
  const route = 'POST /v2/usage/session-evidence';
  const evidence = { method: 'POST', url: 'https://home.test/v2/usage/session-evidence', status: 200 };
  const query = { includeSessionEvidence: true, includeTranscriptEvidence: false };
  const sessionIds = Array.from({ length: 800 }, (_, n) => `fixture-session-${n}`);
  const exactDemand = ids => summarizeHowYouWorkEvidenceRequest(JSON.stringify({ requests: [
    { query: { ...query, includeTranscriptEvidence: true }, sessionIds: ids },
  ] }));
  const discovery = { ...evidence, encodedBytes: 150_000, decodedBytes: 582_386,
    usageEvidence: summarizeHowYouWorkEvidenceRequest(JSON.stringify({ readWorkFacts: true, requests: [{ query }] })) };
  const exact = { ...evidence, encodedBytes: 900_000, decodedBytes: 4_012_816,
    usageEvidence: exactDemand(sessionIds) };
  const check = (fixture, requests) => checkCensusBudgets({ flows: {
    [flow]: { status: 'ok', ...summarizeCensusFlow({ flow, requests }) },
  } }, registeredBudgets(fixture, [flow]));
  const cold = (...requests) => check('large-unconverted', requests);

  assert.deepEqual(cold(discovery, exact).failures, []);
  assert.equal(cold(discovery, exact).ok, true);
  assert.equal(cold(exact).ok, false);
  assert.equal(cold(discovery, discovery).ok, false);
  assert.equal(cold(discovery, { ...exact, usageEvidence: exactDemand([sessionIds[1], ...sessionIds.slice(1)]) }).ok, false);
  assert.equal(cold(discovery, { ...exact, usageEvidence: undefined }).ok, false);
  assert.equal(cold(discovery, { ...exact, status: 503 }).ok, false);
  assert.equal(cold(discovery, { ...exact, decodedBytes: undefined }).ok, false);
  assert.equal(cold(discovery, exact, { ...evidence, method: 'PATCH', url: 'https://home.test/v2/sessions/session1234567890' }).ok, false);
  assert.ok(cold(discovery, exact, { method: 'GET', url: 'https://home.test/v1/features',
    encodedBytes: 1, decodedBytes: 18_473 }).failures.some(failure => failure.metric === 'routeBytes:GET /v1/features:decoded'));
  assert.ok(check('large', [{ ...discovery, decodedBytes: 1_073_266 }]).failures.some(failure =>
    failure.metric === `routeBytes:${route}:decoded` && failure.budget === 1_073_265));
  assert.equal(check('large', [discovery]).ok, true);
  assert.equal(check('large', [exact]).ok, false);
});

const ready = (steps, elements, layout = 'plans') => runInNewContext(steps.at(-1).args[2], {
  document: { querySelectorAll: selector => elements.filter(node => selector === `[data-testid="${node.testId}"]`), querySelector: () => null },
  location: new URL('http://127.0.0.1/settings/usage?layoutId=' + layout),
  URLSearchParams,
});

test('Work waits for an exact amount in the collapsed project collection', () => {
  const projectAmount = witness('usage-area.widget.fixture.body.projects', '$13.72');
  const { steps } = buildUsageJourney('usageWork', { work: projectAmount });
  const projects = (amount, visible = true) => ({
    ...element({ ...projectAmount, text: `Fixture project${amount}All projects` }),
    querySelectorAll: () => [{ ...element({ text: amount }), getClientRects: () => visible ? [{}] : [] }],
  });
  assert.equal(ready(steps, [projects('$13.71')], 'work'), false);
  assert.equal(ready(steps, [projects('$13.72', false)], 'work'), false);
  assert.equal(ready(steps, [projects('$13.72')], 'work'), true);
  assert.throws(() => buildUsageJourney('usageWork', {
    work: witness('usage-area.widget.fixture.body.project.alpha.toggle', 'Fixture project · Machine'),
  }), /project collection/);
});
const element = ({ testId, text }) => ({
  testId,
  textContent: text,
  getAttribute: name => name === 'data-testid' ? testId : null,
  getClientRects: () => [{}],
});

test('borrowed pool finishes only after both seeded member values and their aggregate are visible', () => {
  const memberA = witness('usage-area.widget.fixture.cell.first.datum', '25%');
  const memberB = witness('usage-area.widget.fixture.cell.second.datum', '75%');
  const aggregate = witness('usage-area.widget.fixture.pooledHeadline.figure', '50%');
  const { steps } = buildUsageJourney('borrowedPoolQuota', { pool: { memberA, memberB, aggregate } });
  assert.equal(ready(steps, [memberA, aggregate].map(element)), false);
  assert.equal(ready(steps, [memberA, memberB, { ...aggregate, text: '25%' }].map(element)), false);
  assert.equal(ready(steps, [memberA, memberB, aggregate].map(element)), true);
  assert.throws(() => buildUsageJourney('borrowedPoolQuota', { pool: { memberA, memberB: memberA, aggregate } }), /distinct/);
});

test('borrowed pool only budgets measured selection bytes and keeps the shared Usage batch separate', () => {
  const selection = 'RPC daemon.connectedServices.pools.selection.get';
  const batch = 'POST /v2/usage/query-batch';
  for (const [fixture, decodedBytes] of [['small', 963220], ['large', 2577490]]) {
    const check = (selectionBytes, selections = 1) => {
      const requestDetails = [
        { endpoint: batch, requestBytes: 868, decodedBytes, sqlStatements: 0 },
        ...Array.from({ length: selections }, () => ({ endpoint: selection, requestBytes: selectionBytes, sqlStatements: 0 })),
      ];
      const row = { status: 'ok', requests: 1, requestDetails };
      checkJustifications({ fixture, flows: { borrowedPoolQuota: row } }, journeys);
      return row.justification;
    };
    const observed = check(869);
    assert.deepEqual([observed.totals.http.minimum, observed.totals.rpc.minimum, observed.totals.bytes.minimum], [1, 1, 869]);
    assert.deepEqual(observed.matches.map(({ endpoint, operation }) => [endpoint, operation]), [
      [batch, 'shared-usage-values'], [selection, 'qualified-pool-selection'],
    ]);
    assert.deepEqual(observed.failures.map(({ kind, endpoint, excess }) => [kind, endpoint, excess]), [
      ['bytes', batch, 868 + decodedBytes],
    ]);
    assert.ok(check(870).failures.some(({ kind, endpoint, excess }) => kind === 'bytes' && endpoint === selection && excess === 1));
    assert.ok(check(1, 2).failures.some(({ kind, endpoint, excess }) => kind === 'rpc' && endpoint === selection && excess === 1));
  }
});

test('borrowed accounts without comparable totals use the member count within the same Limits widget', () => {
  const memberA = witness('usage-area.widget.fixture.cell.first.datum', '100% left');
  const memberB = witness('usage-area.widget.fixture.cell.second.datum', '0% left');
  const aggregate = witness('usage-area.widget.fixture.capacity', '2 accounts');
  const { steps } = buildUsageJourney('borrowedPoolQuota', { pool: { memberA, memberB, aggregate } });
  const capacity = (text) => ({ ...element({ ...aggregate, text: text + ' other displayed facts' }),
    querySelectorAll: () => [element({ text })] });
  assert.equal(ready(steps, [...[memberA, memberB].map(element), capacity('1 account')]), false);
  assert.equal(ready(steps, [...[memberA, memberB].map(element), capacity('2 accounts')]), true);
  assert.throws(() => buildUsageJourney('borrowedPoolQuota', { pool: { memberA, memberB,
    aggregate: witness('usage-area.widget.other.capacity', '2 accounts') } }), /same Limits widget/);
});

test('period drilldown rejects the previous value as its post-interaction witness', () => {
  const overview = witness('usage-area.widget.fixture.total', '120 tokens');
  assert.throws(() => buildUsageJourney('usagePeriodDrilldown', { overview, period: overview }), /different/);
  const { prepare, steps } = buildUsageJourney('usagePeriodDrilldown', {
    overview, period: witness(overview.testId, '20 tokens'),
  });
  assert.match(prepare.at(-1).args[2], /120 tokens/);
  assert.match(steps.at(-1).args[2], /20 tokens/);
});

test('opening the Agent popover waits for its deferred choice before interacting', async () => {
  const overview = witness('usage-area.widget.fixture.total', '120 tokens');
  const agentOption = 'usage-filters.agents:claude';
  const { steps } = buildUsageJourney('usageAgentDrilldown', {
    overview, agent: witness(overview.testId, '20 tokens'), agentOption,
  });
  const selector = `[data-testid="${agentOption}"]`;
  let visible = false;
  let completed = false;
  for (const step of steps) {
    await runBrowserJourneyStep(step, { url: 'http://127.0.0.1', browser: async ([command, target]) => {
      if (target !== selector) return;
      if (command === 'wait') visible = true;
      if (command === 'click') {
        assert.ok(visible, 'The browser cannot interact with an unmounted popover choice');
        completed = true;
      }
    } });
  }
  assert.ok(completed);
});
