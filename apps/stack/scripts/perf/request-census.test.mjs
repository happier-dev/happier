// @happier-test-preparation source
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { runNodeCapture } from '../testkit/core/run_node_capture.mjs';
import { registeredBudgets } from './journeys/registry.mjs';
import { summarizeHowYouWorkEvidenceRequest } from './journeys/usage.mjs';
import { budgetsFromRuns, censusRouteKey, checkCensusBudgets, summarizeCensusFlow } from './request-census.mjs';
import { joinWholeFlow } from './whole-flow.mjs';

const frame = (type, extra = '') => ({ direction: 'received', opcode: 1, payload: `42["update",{"body":{"t":"${type}"${extra}}}]` });

function mountedCensusCdp(readPostData) {
  const cdp = new EventEmitter();
  cdp.send = async (method, { requestId } = {}) => {
    if (method === 'Network.enable') return {};
    if (method === 'Network.getResponseBody') return { body: 'private-response' };
    if (method === 'Network.getRequestPostData' && readPostData) return { postData: await readPostData(requestId) };
    assert.fail(`Unexpected command on a mounted page: ${method}`);
  };
  return cdp;
}

test('a mounted journey records only its action window and keeps unavailable roles explicit', async () => {
  const { createJourneyCensus } = await import('./journey-census.mjs');
  const origin = 'https://private-home.test';
  const marketplace = 'https://private-marketplace.test';
  const cdp = mountedCensusCdp();
  const request = (requestId, url, method = 'POST', type = 'Fetch') => {
    cdp.emit('Network.requestWillBeSent', { requestId, timestamp: 2, wallTime: Date.now() / 1000, type,
      request: { url, method, headers: { authorization: 'private-header' }, postData: 'private-body' } });
    cdp.emit('Network.responseReceived', { requestId, response: { status: 200, headers: { 'x-request-id': 'req-secret' } } });
    cdp.emit('Network.dataReceived', { requestId, dataLength: 23, encodedDataLength: 14 });
    cdp.emit('Network.loadingFinished', { requestId, timestamp: 2.035, encodedDataLength: 38 });
  };
  const census = await createJourneyCensus({ cdp, serverOrigin: origin, publicOrigins: { marketplace },
    routeTemplates: ['/v2/account/settings/history/:version/restore'] });
  request('before', origin + '/v1/features');
  await census.start('restore');
  request('in-window', origin + '/v2/account/settings/history/9/restore?token=private-query');
  request('unknown', origin + '/v1/unregistered/private-item');
  request('marketplace', marketplace + '/api/private-catalog', 'GET');
  request('image', marketplace + '/v1/images/private-thumbnail', 'GET', 'Image');
  request('out-of-origin', 'https://external.test/v1/private-external');
  cdp.emit('Network.requestWillBeSent', { requestId: 'redirect', timestamp: 3, type: 'Fetch',
    request: { url: marketplace + '/private-image-redirect', method: 'GET' } });
  cdp.emit('Network.requestWillBeSent', { requestId: 'redirect', timestamp: 3.02, type: 'Fetch',
    request: { url: 'https://external.test/private-cdn-image', method: 'GET' }, redirectResponse: { status: 302 } });
  cdp.emit('Network.dataReceived', { requestId: 'redirect', dataLength: 59, encodedDataLength: 53 });
  cdp.emit('Network.loadingFinished', { requestId: 'redirect', timestamp: 3.05, encodedDataLength: 76 });
  const row = await census.stop();
  assert.equal(row.status, 'ok');
  assert.equal(row.requests, 4);
  assert.deepEqual(row.routeBytes['POST /v2/account/settings/history/:version/restore'],
    { count: 1, up: 12, encoded: 38, decoded: 23, bodyWire: 14 });
  assert.equal(row.requestDetails[0].process, 'ui');
  assert.equal(row.routes['POST [route 1]'], 1);
  assert.equal(row.routes['GET [marketplace route 1]'], 1);
  assert.deepEqual(row.routeBytes['GET [marketplace route 2]'], { count: 1, up: 0 });
  assert.deepEqual(row.coverage, { uiNetwork: 'observed', uiWebSocket: 'unobserved', reactProbe: 'unobserved', homeLog: 'unobserved',
    uiNetworkOrigins: { home: { requests: 2, preflights: 0, assets: 0 }, marketplace: { requests: 2, preflights: 0, assets: 1 } },
    daemonSpans: 'unobserved', sessionLogSpans: 'unobserved', cliTransport: 'unobserved' });
  assert.doesNotMatch(JSON.stringify(row), /private-|req-secret/u);
});

async function mountedSessionCensus(readPostData) {
  const { createJourneyCensus } = await import('./journey-census.mjs');
  const home = 'https://private-home.test';
  const external = 'https://private-external.test';
  const route = '/v2/sessions/read-batch';
  const cdp = mountedCensusCdp(readPostData);
  const census = await createJourneyCensus({ cdp, serverOrigin: home, publicOrigins: { external }, routeTemplates: [route] });
  let timestamp = 2;
  const emit = (method, event) => cdp.emit(`Network.${method}`, { timestamp: ++timestamp, ...event });
  const request = (requestId, payload, { url = home + route, method = 'POST', hasPostData } = {}) => {
    emit('requestWillBeSent', { requestId, type: 'Fetch', request: { url, method, hasPostData,
      headers: { authorization: 'private-header' }, postData: payload === undefined ? undefined : JSON.stringify(payload) } });
  };
  const finish = requestId => {
    emit('responseReceived', { requestId, response: { status: 200, headers: { 'x-request-id': 'req-secret' } } });
    emit('loadingFinished', { requestId, encodedDataLength: 10 });
  };
  const fail = (requestId, canceled) => emit('loadingFailed', { requestId, canceled, errorText: 'private-network-error' });
  emit('webSocketCreated', { requestId: 'ws', url: 'wss://private-home.test/v1/updates/?token=private-socket-query' });
  emit('webSocketHandshakeResponseReceived', { requestId: 'ws', response: { status: 101 } });
  const update = (body, direction = 'Received') => emit(`webSocketFrame${direction}`, { requestId: 'ws',
    response: { opcode: 1, payloadData: `42${JSON.stringify(['update', { id: 'private-update', body }])}` } });
  await census.start('session-demand');
  return { census, request, finish, fail, update, home, external, route };
}

test('Session batch details allowlist the projection and exclude other methods, paths and origins', async () => {
  const { census, request, finish, home, external, route } = await mountedSessionCensus();
  const payload = { sessionIds: ['private-session'], includeTurns: false, includeSnapshot: true, includeMessages: false };
  request('home', payload, { url: `${home}${route}?projection=owner-metadata&token=private-query` });
  finish('home');
  request('subtree-a', { ...payload, accessProjectionVersion: 1, underSessionId: 'private-session' });
  request('subtree-b', { ...payload, accessProjectionVersion: 1, underSessionId: 'private-other' },
    { url: `${home}${route}?projection=private-unknown` });
  request('get', payload, { method: 'GET' });
  request('sibling', payload, { url: `${home}${route}/private-path` });
  request('external', payload, { url: external + route });
  const observed = await census.stop();
  const evidence = observed.requestDetails.flatMap(row => row.sessionReadBatch ?? []);
  assert.equal(evidence.length, 3);
  assert.deepEqual(evidence[0].projection, { mode: 'owner-metadata', snapshot: true, turns: false, messages: false });
  assert.deepEqual(evidence[0].sessions, [{ ordinal: 1 }]);
  assert.deepEqual(evidence.slice(1).map(({ projection }) => [projection.accessProjectionVersion, projection.underSessionOrdinal]),
    [[1, 1], [1, 2]]);
  assert.equal(evidence[2].projection.mode, undefined);
  assert.doesNotMatch(JSON.stringify(observed), /private-|req-secret/u);
});

test('Session batch positions keep their sequence frontiers and join received updates in the same window', async () => {
  const { census, request, finish, update } = await mountedSessionCensus();
  update({ t: 'new-session', id: 'private-b', seq: 0 });
  request('batch', { sessionIds: ['private-b', 'private-a'], includeSnapshot: false, includeMessages: true, messageAfterSeqs: [0, 7] });
  census.setPhase('settle');
  update({ t: 'update-session', id: 'private-a', sid: 'private-b', metadata: 'private-content' });
  update({ t: 'new-message', id: 'private-a', sid: 'private-b', delivery: 'full',
    message: { id: 'private-message', seq: 1, content: 'private-content' } });
  update({ t: 'message-updated', sid: 'private-a', delivery: 'hint', message: { id: 'private-hint', seq: 8 } });
  update({ t: 'pending-changed', sid: 'private-b', pendingCount: 1 });
  update({ t: 'pending-changed', sid: 'private-a' }, 'Sent');
  update({ t: 'delete-session', sid: 'private-a' });
  finish('batch');
  const observed = await census.stop();
  const [detail] = observed.requestDetails;
  assert.equal(detail.phase, 'action');
  assert.ok(detail.sessionReadBatch);
  assert.deepEqual(detail.sessionReadBatch.sessions, [{ ordinal: 1, afterSeq: 0 }, { ordinal: 2, afterSeq: 7 }]);
  assert.deepEqual(observed.sessionUpdates.map(({ type, ordinal, phase, messageSeq }) => ({ type, ordinal, phase, messageSeq })), [
    { type: 'new-session', ordinal: 1, phase: 'action', messageSeq: undefined },
    { type: 'update-session', ordinal: 2, phase: 'settle', messageSeq: undefined },
    { type: 'new-message', ordinal: 1, phase: 'settle', messageSeq: 1 },
    { type: 'message-updated', ordinal: 2, phase: 'settle', messageSeq: 8 },
    { type: 'pending-changed', ordinal: 1, phase: 'settle', messageSeq: undefined },
    { type: 'delete-session', ordinal: 2, phase: 'settle', messageSeq: undefined },
  ]);
  const [birth, ...laterUpdates] = observed.sessionUpdates;
  const order = [birth.eventOrder, detail.sessionReadBatch.eventOrder, ...laterUpdates.map(row => row.eventOrder), detail.sessionReadBatch.settledOrder];
  assert.ok(order.every((value, i) => Number.isInteger(value) && (i === 0 || value > order[i - 1])));
  assert.doesNotMatch(JSON.stringify(observed), /private-|req-secret/u);

  await census.start('next-window');
  update({ t: 'update-session', id: 'private-a' });
  request('batch-next', { sessionIds: ['private-a'] });
  const next = await census.stop();
  assert.equal(next.sessionUpdates[0].ordinal, 1);
  assert.deepEqual(next.requestDetails[0].sessionReadBatch.sessions, [{ ordinal: 1 }]);
  assert.equal(next.requestDetails[0].sessionReadBatch.projection, undefined);
});

test('Session batch terminal events distinguish an abort, failure and completion from a pending request', async () => {
  const { census, request, finish, fail } = await mountedSessionCensus();
  for (const id of ['abort', 'failure', 'complete', 'pending']) request(id, { sessionIds: ['private-session'] });
  fail('abort', true);
  fail('failure', false);
  finish('complete');
  const observed = await census.stop();
  assert.deepEqual(observed.requestDetails.map(row => row.sessionReadBatch?.outcome), ['aborted', 'failed', 'completed', 'pending']);
  assert.equal(observed.requestDetails[3].sessionReadBatch.settledOrder, undefined);
  assert.doesNotMatch(JSON.stringify(observed), /private-|req-secret/u);
});

test('missing Session batch bodies use CDP fallback and malformed or unavailable bodies leave demand unobserved', async () => {
  const { census, request } = await mountedSessionCensus(async id => {
    if (id === 'fallback') return JSON.stringify({ sessionIds: ['private-session'], includeSnapshot: false,
      includeMessages: true, latestMessageOnly: true });
    if (id === 'malformed') return '{private-malformed';
    throw new Error('private-cdp-error');
  });
  for (const id of ['fallback', 'malformed', 'unavailable']) request(id, undefined, { hasPostData: true });
  request('misaligned', { sessionIds: ['private-session', 'private-next'], includeSnapshot: false, includeMessages: true, messageAfterSeqs: [4] });
  const observed = await census.stop();
  const [fallback, malformed, unavailable, misaligned] = observed.requestDetails.map(row => row.sessionReadBatch);
  assert.ok(fallback);
  assert.equal(fallback.projection.latestMessageOnly, true);
  assert.deepEqual(fallback.sessions, [{ ordinal: 1 }]);
  for (const row of [malformed, unavailable]) {
    assert.equal(row.projection, undefined);
    assert.equal(row.sessions, undefined);
    assert.equal(row.outcome, 'pending');
  }
  assert.deepEqual(misaligned.sessions.map(row => row.afterSeq), [undefined, undefined]);
  assert.doesNotMatch(JSON.stringify(observed), /private-|req-secret/u);
});

test('a signed CLI bracket joins Home-side observations without claiming CLI transport coverage', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_700_000_000_000 });
  const { createJourneyCensus } = await import('./journey-census.mjs');
  const { parseLogRecords } = await import('./analysis.mjs');
  const runtime = { server: { pid: 7 }, identity: { roles: { server: { selected: 'build', loaded: 'build' } } } };
  const sampleRequests = async ({ startMs, endMs }) => {
    if (endMs === undefined) return runtime;
    const records = parseLogRecords(JSON.stringify({ time: startMs, msg: 'request completed', reqId: 'req-secret', responseTime: 0,
      res: { route: '/v2/account/settings/history/:version/restore', method: 'POST', requestBytes: 16, responseBodyWireBytes: 41,
        requestOrigin: { process: 'cli', owner: 'settings', purpose: 'restore' } }, body: 'private-body' }));
    return { ...runtime, logs: { homeLogAvailable: true, records: records.map(record => ({ ...record, role: 'server' })) } };
  };
  const census = await createJourneyCensus({ sampleRequests });
  await census.start('restore-cli');
  t.mock.timers.tick(5);
  const row = await census.stop();
  assert.equal(row.wholeFlow.status, 'captured');
  assert.equal(row.coverage.uiNetwork, 'unobserved');
  assert.equal(row.coverage.homeLog, 'observed');
  assert.equal(row.coverage.cliTransport, 'unobserved');
  assert.equal(row.requests, 1);
  assert.equal(row.requestDetails[0].process, 'cli');
  assert.equal(row.bytes.httpBodyWire, 41);
  assert.doesNotMatch(JSON.stringify(row), /private-|req-secret/u);
});

test('a mounted capture keeps unmatched Home requests separate when browser correlation is incomplete', () => {
  const completed = (requestId, origin) => ({ module: 'home-http', role: 'server', atMs: 105, durationMs: 2,
    method: 'GET', url: '/v2/changes', requestId, origin });
  const records = [completed('req-matched'), completed('req-untagged'), completed('req-cli', { process: 'cli' })];
  const joined = joinWholeFlow(records, { startMs: 100, endMs: 110 }, { browser: true,
    browserEvidence: { requestIds: new Set(['req-matched']), hasUncorrelatedRequests: true } });
  assert.deepEqual(joined.requests.map(row => row.requestId), ['req-cli']);
  assert.deepEqual(joined.unjoinedHomeRequests.map(row => row.requestId), ['req-untagged']);
});

test('a flow counts requests by route, socket events by type and full snapshot reads', () => {
  const flow = summarizeCensusFlow({
    requests: [
      { method: 'POST', url: 'http://s.test/v2/sessions/read-batch' },
      { method: 'POST', url: 'http://s.test/v2/sessions/read-batch' },
      { method: 'GET', url: 'http://s.test/v2/changes?after=12' },
      { method: 'GET', url: 'http://s.test/v2/sessions/cmweu2epy00cwmcxjcw8lo5g3' },
      { method: 'GET', url: 'http://s.test/v2/account/settings/history/7' },
    ],
    frames: [frame('account-change', ',"changeKinds":["session"]'), frame('new-message'), { direction: 'received', opcode: 1, payload: '2' }],
  });
  assert.equal(flow.requests, 5);
  assert.equal(flow.snapshotReads, 2);
  assert.equal(flow.routes['POST /v2/sessions/read-batch'], 2);
  assert.equal(flow.routes['GET /v2/sessions/:id'], 1);
  assert.equal(flow.routes['GET /v2/account/settings/history/:n'], 1);
  assert.equal(flow.socketEvents, 2);
  assert.equal(flow.socket['received update/account-change'], 1);
  assert.deepEqual(flow.wakeKinds, { session: 1 });
  assert.equal(censusRouteKey('GET', 'http://s.test/v1/features?x=1'), 'GET /v1/features');
});

test('full Machine and Artifact reads count as snapshots, and scoped organization reads do not', () => {
  const flow = summarizeCensusFlow({ requests: [
    { method: 'GET', url: '/v1/machines' },
    { method: 'GET', url: '/v1/machines/example' },
    { method: 'GET', url: '/v1/artifacts' },
    { method: 'POST', url: '/v1/artifacts' },
    { method: 'GET', url: '/v2/session-organization?includeFolders=false' },
    { method: 'GET', url: '/v2/session-organization' },
  ] });
  assert.equal(flow.snapshotReads, 3);
  assert.deepEqual(flow.routeClasses, {
    'machine-list': 1, 'machine-exact': 1, 'artifact-list': 1, other: 1,
    'organization-scoped': 1, 'organization-full': 1,
  });
});

test('any count above its budget fails, including a route the budget never saw', () => {
  const ok = { status: 'ok', requests: 3, socketEvents: 1, snapshotReads: 1, routes: { 'GET /v2/changes': 2, 'POST /v2/sessions/read-batch': 1 }, socket: { 'received update/new-message': 1 } };
  const budgets = budgetsFromRuns([{ flows: { turn: ok } }], 'bed');
  assert.equal(checkCensusBudgets({ flows: { turn: ok } }, budgets).ok, true);
  const repeated = { ...ok, requests: 4, routes: { ...ok.routes, 'GET /v1/features': 1 } };
  const result = checkCensusBudgets({ flows: { turn: repeated } }, budgets);
  assert.equal(result.ok, false);
  assert.deepEqual(result.failures.map(failure => failure.metric).sort(), ['requests', 'routes:GET /v1/features']);
  const lower = checkCensusBudgets({ flows: { turn: { ...ok, routes: { 'GET /v2/changes': 1, 'POST /v2/sessions/read-batch': 1 }, requests: 2 } } }, budgets);
  assert.equal(lower.ok, true);
  assert.equal(lower.decreases.length, 2);
  assert.deepEqual(checkCensusBudgets({ flows: {} }, budgets).notRun, ['turn']);
});

test('How you work budgets one evidence POST for retained records and two for unconverted Sessions', () => {
  const journey = 'usageHowYouWork';
  const route = 'POST /v2/usage/session-evidence';
  const run = count => ({ flows: { [journey]: {
    status: 'ok', ...summarizeCensusFlow({ requests: Array.from({ length: count }, () => ({
      method: 'POST', url: '/v2/usage/session-evidence', encodedBytes: 10, decodedBytes: 20,
    })) }),
  } } });
  for (const fixture of ['small', 'large']) {
    const retained = registeredBudgets(fixture, [journey]);
    const unconverted = registeredBudgets(`${fixture}-unconverted`, [journey]);
    const exceedsEvidenceBudget = (count, budgets) => checkCensusBudgets(run(count), budgets).failures
      .filter(failure => failure.metric === `routes:${route}`);
    assert.deepEqual(exceedsEvidenceBudget(1, retained), []);
    assert.deepEqual(exceedsEvidenceBudget(2, retained), [{ flow: journey, metric: `routes:${route}`, budget: 1, observed: 2 }]);
    assert.deepEqual(exceedsEvidenceBudget(2, unconverted), []);
    assert.deepEqual(exceedsEvidenceBudget(3, unconverted), [{ flow: journey, metric: `routes:${route}`, budget: 2, observed: 3 }]);
  }
});

test('retained How You Work rereads compact and transcript evidence only for the revised fixture Sessions', () => {
  const flow = 'usageHowYouWork';
  const route = 'POST /v2/usage/session-evidence';
  const demand = ({ sessionIds, includeTranscriptEvidence = false } = {}) => ({
    method: 'POST', url: '/v2/usage/session-evidence', status: 200, encodedBytes: 10, decodedBytes: 20,
    usageEvidence: summarizeHowYouWorkEvidenceRequest(JSON.stringify({
      ...(sessionIds === undefined ? { readWorkFacts: true } : {}),
      requests: [{ query: { includeSessionEvidence: true, includeTranscriptEvidence }, sessionIds }],
    })),
  });
  const changed = ['revised-one', 'revised-two'];
  const discovery = demand();
  const compact = demand({ sessionIds: changed });
  const transcripts = demand({ sessionIds: [...changed].reverse(), includeTranscriptEvidence: true });
  for (const fixture of ['small', 'large']) {
    const check = (requests, revisedUsageSessionIds = []) => {
      const observed = summarizeCensusFlow({ flow, requests, revisedUsageSessionIds, includeRequests: true });
      assert.doesNotMatch(JSON.stringify(observed), /revised-one|revised-two|unchanged-other/u);
      return checkCensusBudgets({ flows: { [flow]: { status: 'ok', ...observed } } }, registeredBudgets(fixture, [flow]));
    };
    assert.equal(check([discovery]).ok, true);
    assert.equal(check([discovery, compact, transcripts], changed).ok, true);
    for (const [requests, revisions] of [
      [[discovery, compact, transcripts], []],
      [[discovery, compact], changed],
      [[discovery, compact, transcripts, transcripts], changed],
      [[discovery, compact, { ...transcripts, decodedBytes: undefined }], changed],
      [[discovery, demand({ sessionIds: ['revised-one', 'unchanged-other'] }), transcripts], changed],
    ]) {
      const invalid = check(requests, revisions);
      assert.equal(invalid.ok, false);
      assert.ok(invalid.failures.some(failure => failure.metric.startsWith('usageEvidence:')));
    }
    const oversized = check([discovery, compact, { ...transcripts, decodedBytes: 2_000_000 }], changed);
    assert.ok(oversized.failures.some(failure => failure.metric === `routeBytes:${route}:decoded`));
  }
});

test('the five-minute idle budget allows transport but catches new application HTTP and RPC', () => {
  const flow = (requests, frames = []) => ({ status: 'ok', idleMs: 300_000, windowMs: 300_015,
    ...summarizeCensusFlow({ requests, frames }) });
  const transport = [{ method: 'GET', url: '/v1/updates/?EIO=4&transport=polling' }];
  const capture = idleVisible => ({ flows: { idleVisible } });
  const budgets = { flows: { idleVisible: { idleMs: 300_000 } } };
  const clean = flow(transport);
  assert.equal(checkCensusBudgets(capture(clean), budgets).ok, true);
  assert.deepEqual(checkCensusBudgets(capture({ ...clean, idleMs: 60_000 }), budgets).notRun, ['idleVisible']);
  const incident = flow([...transport, { method: 'GET', url: '/v1/discussions/attention' }], [
    { direction: 'sent', opcode: 1, payload: '42["rpc-call",{"method":"fixture:regression"}]' },
  ]);
  assert.deepEqual(checkCensusBudgets(capture(incident), budgets).failures.map(row => row.metric), [
    'idleRoutes:GET /v1/discussions/attention', 'idleRoutes:RPC other',
  ]);
});

test('budgeted repeat reads after push fail even when the endpoint count is unchanged', () => {
  const route = 'GET /v2/changes';
  const options = { status: 'ok', requests: 3, routes: { [route]: 3 } };
  const run = repeats => ({ flows: { home: { ...options, repeatReadsAfterSocket: { [route]: repeats } } } });
  const budgets = budgetsFromRuns([run(0)], 'fixture', [], ['repeatReadsAfterSocket']);
  assert.deepEqual(checkCensusBudgets(run(3), budgets).failures, [
    { flow: 'home', metric: `repeatReadsAfterSocket:${route}`, budget: 0, observed: 3 },
  ]);
  assert.deepEqual(checkCensusBudgets({ flows: { home: options } }, budgets).notRun, ['home']);
});

test('a flow counts React commits, renders and long-task blocked time from the browser probe, and budgets them', () => {
  const probe = { commits: 4, renders: 120, components: { SessionRow: { renders: 90, commits: 3 }, Header: { renders: 30, commits: 4 } },
    longTasks: [{ atMs: 1, durationMs: 80 }, { atMs: 2, durationMs: 40 }, { atMs: 3, durationMs: 150 }] };
  const flow = summarizeCensusFlow({ requests: [], frames: [], probe });
  assert.equal(flow.commits, 4);
  assert.equal(flow.renders, 120);
  assert.equal(flow.blockedMs, 130);
  assert.deepEqual(flow.topRenders, { SessionRow: 90, Header: 30 });
  const ok = { status: 'ok', requests: 0, socketEvents: 0, snapshotReads: 0, routes: {}, socket: {}, commits: 4, renders: 120 };
  const budgets = budgetsFromRuns([{ flows: { settings: ok } }], 'bed');
  assert.equal(budgets.flows.settings.renders, 120);
  assert.equal(budgets.flows.settings.commits, 4);
  const churn = checkCensusBudgets({ flows: { settings: { ...ok, renders: 121 } } }, budgets);
  assert.deepEqual(churn.failures.map(failure => failure.metric), ['renders']);
});

test('a flow sums bytes up and down per route, preflights, cached assets, socket frame bytes and repeated responses', () => {
  const flow = summarizeCensusFlow({
    requests: [
      { method: 'GET', url: 'http://s.test/v2/changes?after=1', requestBytes: 0, encodedBytes: 900, decodedBytes: 4000, bodyHash: 'a' },
      { method: 'GET', url: 'http://s.test/v2/changes?after=2', requestBytes: 0, encodedBytes: 900, decodedBytes: 4000, bodyHash: 'a' },
      { method: 'POST', url: 'http://s.test/v2/sessions/read-batch', requestBytes: 120, encodedBytes: 300, decodedBytes: 300, bodyHash: 'b' },
    ],
    preflights: [{ url: 'http://s.test/v2/changes', encodedBytes: 250 }],
    assets: [
      { url: 'http://ui.test/_expo/static/js/web/index-1.js', encodedBytes: 1000, decodedBytes: 5000, cached: false },
      { url: 'http://ui.test/favicon.ico', encodedBytes: 0, decodedBytes: 200, cached: true },
    ],
    frames: [frame('new-message'), { direction: 'sent', opcode: 1, payload: '2' }],
  });
  assert.equal(flow.bytes.up, 120 + frame('new-message').payload.length * 0 + 1);
  assert.equal(flow.bytes.httpEncoded, 2100);
  assert.equal(flow.bytes.httpDecoded, 8300);
  assert.equal(flow.bytes.preflights, 1);
  assert.equal(flow.bytes.preflightEncoded, 250);
  assert.equal(flow.bytes.assetEncoded, 1000);
  assert.equal(flow.bytes.assetDecoded, 5200);
  assert.equal(flow.bytes.assetsCached, 1);
  assert.equal(flow.bytes.wsDown, frame('new-message').payload.length);
  assert.equal(flow.bytes.wsUp, 1);
  assert.equal(flow.bytes.wsFramesDown, 1);
  assert.equal(flow.bytes.wsDownMaxFrame, frame('new-message').payload.length);
  assert.equal(flow.bytes.wsDownFramesOver1KiB, frame('new-message').payload.length >= 1024 ? 1 : 0);
  assert.equal(flow.bytes.repeatedResponses, 1);
  assert.equal(flow.bytes.repeatedEncoded, 900);
  assert.deepEqual(flow.routeBytes['GET /v2/changes'], { count: 2, up: 0, encoded: 1800, decoded: 8000 });
  assert.equal(flow.socketBytes['received update/new-message'], frame('new-message').payload.length);
});

test('reports repeated GETs of the same response only after an observed socket event', () => {
  const reads = [1, 3, 4, 5].map(timestamp => ({
    method: 'GET', url: '/v2/changes?after=PRIVATE', bodyHash: 'response', timestamp,
  }));
  const changed = { ...reads[3], bodyHash: 'different' };
  const paged = { ...reads[3], url: '/v2/changes?after=OTHER' };
  const inbound = { ...frame('account-change'), timestamp: 2 };
  assert.deepEqual(summarizeCensusFlow({ requests: reads, frames: [inbound] }).repeatReadsAfterSocket, {
    'GET /v2/changes': 3,
  });
  assert.deepEqual(summarizeCensusFlow({ requests: reads, frames: [{ ...inbound, timestamp: 5 }] }).repeatReadsAfterSocket, {});
  assert.deepEqual(summarizeCensusFlow({ requests: [...reads.slice(0, 3), changed, paged], frames: [inbound] }).repeatReadsAfterSocket, {});
});

test('received socket frames above 1 KiB get a permessage-deflate estimate, smaller with a shared context', () => {
  const big = frame('new-message', `,"c":"${'QUJD'.repeat(400)}x"`);
  const flow = summarizeCensusFlow({ frames: [big, big, frame('new-message')] });
  assert.ok(flow.bytes.wsDownDeflatedAlone < flow.bytes.wsDown);
  assert.ok(flow.bytes.wsDownDeflatedShared < flow.bytes.wsDownDeflatedAlone);
});

test('response-byte budgets surface an endpoint increase even when request counts stay flat', () => {
  const flow = decodedBytes => ({
    status: 'ok',
    ...summarizeCensusFlow({ requests: [{ method: 'GET', url: '/v2/changes', decodedBytes }] }),
  });
  const baseline = flow(80);
  const budgets = budgetsFromRuns([{ flows: { reply: baseline } }], 'fixture', ['httpDecoded']);
  assert.equal(checkCensusBudgets({ flows: { reply: baseline } }, budgets).ok, true);
  assert.deepEqual(checkCensusBudgets({ flows: { reply: flow(100) } }, budgets).failures, [
    { flow: 'reply', metric: 'bytes:httpDecoded', budget: 80, observed: 100 },
    { flow: 'reply', metric: 'routeBytes:GET /v2/changes:decoded', budget: 80, observed: 100 },
  ]);
  const { bytes, routeBytes, ...incomplete } = baseline;
  assert.deepEqual(checkCensusBudgets({ flows: { reply: incomplete } }, budgets).notRun, ['reply']);
});


test('saved census check prints a range, flow and endpoint delta for each RED row', async t => {
  const temp = await createTempFixture(t, { prefix: 'happier-census-range-' });
  const a = fileURLToPath(new URL('./request-census.mjs', import.meta.url));
  const baseline = { status: 'ok', routes: { 'GET /v2/changes': 2 }, requests: 2, socketEvents: 0, snapshotReads: 0 };
  const path = temp.path('run.json');
  const budget = temp.path('budgets.json');
  await writeFile(budget, JSON.stringify(budgetsFromRuns([{ flows: { birth: baseline } }], 'fixture')));
  await writeFile(path, JSON.stringify({ flows: { birth: { ...baseline, requests: 4, routes: { 'GET /v2/changes': 4 } } } }));
  const result = await runNodeCapture([a, `--input=${path}`, `--budgets=${budget}`, '--commit-range=abc1234..012bcde']);
  assert.equal(result.code, 1, result.stderr);
  assert.match(result.stdout, /RED abc1234\.\.012bcde birth routes:GET \/v2\/changes.*\+2/);
});

test('attributes requests and distinguishes explicit waste from missing evidence', () => {
  const request = (id, timestamp, extra = {}) => ({
    method: 'GET', url: `https://home.test/v2/sessions/${id}`, timestamp,
    origin: { process: 'daemon', owner: 'session-detail', purpose: 'hydrate',
      callSite: 'session/transport/http/sessionsHttp.ts#readSession' },
    ...extra,
  });
  const a = 'ca12ca12ca12ca12ca12', b = 'cb12cb12cb12cb12cb12';
  const result = summarizeCensusFlow({
    flow: 'birth', usableAt: 8, pushWindows: [{ process: 'daemon', openedAt: 1, closedAt: 7 }],
    requests: [request(a, 2), request(a, 4), request(a, 6), request(b, 3,
      { disposition: { criticalPath: true, outcome: 'discarded', timestamp: 5 } }),
      request(b, 9), { method: 'GET', url: 'https://home.test/v1/features', timestamp: 10 }],
  });
  const attributed = result.attribution.find(row => row.process === 'daemon');
  assert.deepEqual(attributed, {
    flow: 'birth', endpoint: 'GET /v2/sessions/:id', process: 'daemon', owner: 'session-detail',
    purpose: 'hydrate', callSite: 'session/transport/http/sessionsHttp.ts#readSession', count: 5,
    repeated: 3, fanOutTargets: 2, readsWhilePushOpen: 3, unusedCriticalReads: 1, criticalReadObservations: 1,
  });
  assert.equal(result.attribution.find(row => row.endpoint === 'GET /v1/features').purpose, 'unattributed');
  assert.equal(JSON.stringify(result.attribution).includes(a), false);
});

test('projects multi-process observations through the existing census without retaining trace or exact identity', async t => {
  const temp = await createTempFixture(t, { prefix: 'happier-census-origin-' });
  const script = fileURLToPath(new URL('./request-census.mjs', import.meta.url));
  const observations = temp.path('observations.json');
  const output = temp.path('run.json');
  const traceId = 'c3b9dd37-bc10-4f2e-bd40-b06f33afbdca';
  const base = { method: 'GET', url: '/v2/changes?after=private-cursor', timestamp: 1 };
  await writeFile(observations, JSON.stringify({ flows: { birth: { requests: [
    { ...base, origin: `1;daemon;session-inventory;resume;daemon/resume.ts#fetchPage;${traceId}`,
      fingerprint: 'private-exact-key', journeyId: 'private-journey' },
    { ...base, process: 'session-host', fingerprint: null },
    { ...base, process: 'session-host', fingerprint: null },
  ] } } }));
  const result = await runNodeCapture([script, `--observations=${observations}`, `--out=${output}`]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /birth \| GET \/v2\/changes \| daemon \| session-inventory \| resume .*unobserved/);
  const projected = await readFile(output, 'utf8');
  assert.doesNotMatch(projected, /private-|c3b9dd37/);
  const rows = JSON.parse(projected).flows.birth.attribution;
  assert.equal(rows.find(row => row.process === 'session-host').repeated, 0);
});

test('the per-request census projects trigger, phase and caller without private request data', async t => {
  const temp = await createTempFixture(t, { prefix: 'happier-census-rows-' });
  const script = fileURLToPath(new URL('./request-census.mjs', import.meta.url));
  const observations = temp.path('observations.json');
  const output = temp.path('run.json');
  const endpoint = '/v2/changes?after=private-cursor';
  await writeFile(observations, JSON.stringify({ flows: { birth: { requests: [
    { method: 'GET', url: endpoint, phase: 'settle', trigger: 'account-change', initiator: 'script', timestamp: 2,
      origin: { process: 'ui', owner: 'session-list', purpose: 'read-page', callSite: 'sessionsHttp.ts#fetchPage' } },
    { method: 'GET', url: endpoint, phase: 'private/bad-phase', trigger: 'private/bad-trigger', timestamp: 1 },
  ], frames: [
    { direction: 'sent', opcode: 1, payload: '42["rpc-call",{"method":"fixture:regression"}]', phase: 'action', timestamp: 1.5 },
  ] } } }));
  const result = await runNodeCapture([script, `--observations=${observations}`, '--requests', `--out=${output}`]);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /birth \| 3 \| settle \| account-change \| script \| GET \/v2\/changes.*sessionsHttp.ts#fetchPage/);
  const projected = await readFile(output, 'utf8');
  assert.doesNotMatch(projected, /private-/);
  const flow = JSON.parse(projected).flows.birth;
  assert.equal(flow.requests, 2);
  assert.deepEqual(flow.requestDetails.map(({ order, endpoint, phase, trigger }) => [order, endpoint, phase, trigger]), [
    [1, 'GET /v2/changes', 'unobserved', 'unobserved'],
    [2, 'RPC other', 'action', 'unobserved'],
    [3, 'GET /v2/changes', 'settle', 'account-change'],
  ]);
});

test('attributes an identical request to the second caller within the same journey', () => {
  const request = (owner, timestamp, journeyId) => ({
    method: 'GET', url: '/v2/changes?after=13', timestamp, journeyId,
    origin: { process: 'daemon', owner, purpose: 'read-changes', callSite: `daemon/${owner}.ts#readChanges` },
  });
  const result = summarizeCensusFlow({ requests: [
    request('reconnect', 3, 'journey-a'),
    request('warmup', 1, 'journey-a'),
    request('warmup', 4, 'journey-b'),
  ] });
  assert.equal(result.attribution.find(row => row.owner === 'reconnect').repeated, 1);
  assert.equal(result.attribution.find(row => row.owner === 'warmup').repeated, 0);
});

test('projects measured bytes and duration by origin and only budgets complete proxy bytes', () => {
  const route = 'GET /v2/changes';
  const request = (process, durationMs, responseBodyWireBytes) => ({
    method: 'GET', url: '/v2/changes', process, durationMs, responseBodyWireBytes,
  });
  const daemonRequests = [request('daemon', 8, 24), request('daemon', 4, 0)];
  const missing = summarizeCensusFlow({ requests: [...daemonRequests, request('session-host', 5)] });
  assert.deepEqual(missing.attribution.find(row => row.process === 'daemon').measurements, {
    durationMs: { count: 2, total: 12 }, responseBodyWireBytes: { count: 2, total: 24 },
  });
  assert.equal(missing.attribution.find(row => row.process === 'session-host').measurements.responseBodyWireBytes, undefined);
  assert.equal(missing.bytes.httpBodyWire, undefined);
  assert.equal(missing.routeBytes[route].bodyWire, undefined);

  const full = summarizeCensusFlow({ requests: [...daemonRequests, request('session-host', 5, 6)] });
  assert.equal(full.bytes.httpBodyWire, 30);
  assert.equal(full.routeBytes[route].bodyWire, 30);
});
