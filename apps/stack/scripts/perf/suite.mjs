import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { createStackRequestSampler, readLocalJourneyRecords, startHostObserver } from './host-snapshot.mjs';
import { parseBackendProfileRoles, writeBackendProfileArtifacts } from './backend-capture.mjs';
import { readRequestOrigin } from '../../../../packages/protocol/src/telemetryRequestOrigin.ts';
import { joinWholeFlow } from './whole-flow.mjs';
import { summarizeAdemark } from './ademark.mjs';
import { checkJustifications } from './justification.mjs';
import { journeys, registeredBudgets } from './journeys/registry.mjs';
import {
  budgetsFromRuns, checkCensusBudgets, formatBytesTable, formatCensusBudgetBreach,
  formatRequestDetailsTable, projectCensusObservation, runLive,
} from './request-census.mjs';

const suites = ['requests', 'bytes', 'ademark', 'timing', 'all', 'core'];
const string = { type: 'string' };
const options = Object.fromEntries([
  'journey',
  'suite', 'flow', 'compare', 'out', 'observations', 'samples', 'platform', 'fixture', 'revision', 'budgets',
  'cdp', 'page-id', 'ui', 'server', 'session', 'session-2', 'session-short', 'provider-connection',
  'stack', 'home-log', 'daemon-log', 'backend-profile', 'workflow', 'workflow-run', 'triage-entry', 'machine', 'server-id', 'deployment-project', 'deployment-environment', 'deployment-server',
  'quiet-ms', 'max-ms', 'boot-ms', 'sql-header',
].map(name => [name, string]));
const load = async path => JSON.parse(await readFile(path, 'utf8'));
const revision = /^[a-f0-9]{40}$/u;
const platforms = ['web', 'native', 'tauri', 'backend'];

async function loadComparison(ref, runs, cwd) {
  try {
    return await load(resolve(cwd, ref));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const { stdout } = await promisify(execFile)('git', ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'], { cwd });
  const sha = stdout.trim();
  const baseline = await load(join(runs, sha + '.json'));
  if (baseline.revision !== sha) throw new Error('Baseline artifact does not identify the selected revision');
  return baseline;
}

function timingRow(row) {
  return Object.fromEntries(['windowMs', 'readyMs', 'firstRowMs', 'firstTextMs', 'startMs', 'stopMs']
    .filter(field => Number.isFinite(row[field]) && row[field] >= 0).map(field => [field, row[field]]));
}

function compareSuite(run, baseline) {
  if (run.fixture !== baseline.fixture || !run.fixture || run.platform !== baseline.platform) {
    throw new Error('Comparison requires the same named fixture and platform');
  }
  if (run.platform === 'web' && !run.revision && baseline.revision) {
    throw new Error('Comparison to an identified web capture requires the current loaded revision');
  }
  const flowNames = Object.keys(run.flows);
  const timing = Object.fromEntries(flowNames.flatMap(flow => {
    const before = baseline.flows?.[flow];
    const after = run.flows[flow];
    if (before?.status !== 'ok' || after.status !== 'ok') return [];
    const metrics = Object.entries(after.timing).filter(([name]) => Number.isFinite(before.timing?.[name]));
    if (before.ade?.metric === after.ade?.metric && after.ade && before.ade.n === after.ade.n) {
      for (const field of ['p50', 'p90']) {
        metrics.push([`ade.${field}`, after.ade[field]]);
      }
    }
    return [[flow, Object.fromEntries(metrics.map(([name, value]) => {
      const prior = name.startsWith('ade.') ? before.ade[name.slice(4)] : before.timing[name];
      return [name, { before: prior, after: value, delta: value - prior }];
    }))]];
  }));
  if (['timing', 'ademark'].includes(run.suite)) {
    const notRun = flowNames.filter(flow => !Object.keys(timing[flow] ?? {}).length);
    return { ok: !notRun.length, timing, failures: [], notRun };
  }
  const wholeFlow = row => row?.wholeFlow?.status === 'captured';
  const comparable = flowNames.filter(flow => baseline.flows?.[flow]?.status === 'ok' && Number.isSafeInteger(baseline.flows[flow].requests)
    && wholeFlow(run.flows[flow]) === wholeFlow(baseline.flows[flow]));
  const absent = flowNames.filter(flow => !comparable.includes(flow));
  const baselineCensus = { flows: Object.fromEntries(comparable.map(flow => [flow, baseline.flows[flow]])) };
  const measureBytes = ['bytes', 'all', 'core'].includes(run.suite);
  const byteMetrics = comparable.some(flow => wholeFlow(run.flows[flow])) ? ['httpBodyWire'] : ['httpEncoded', 'httpDecoded'];
  const unavailable = [];
  if (measureBytes) {
    for (const [flow, row] of Object.entries(baselineCensus.flows)) {
      const fields = wholeFlow(row) ? ['bodyWire'] : ['encoded', 'decoded'];
      if (byteMetrics.some(metric => !Number.isSafeInteger(row.bytes?.[metric]))
        || Object.keys(row.routes ?? {}).some(route => fields.some(field => !Number.isSafeInteger(row.routeBytes?.[route]?.[field])))) {
        unavailable.push(flow);
        delete baselineCensus.flows[flow];
      }
    }
  }
  const result = checkCensusBudgets(run, budgetsFromRuns([baselineCensus], run.fixture, measureBytes ? byteMetrics : []));
  const notRun = [...absent, ...unavailable, ...result.notRun];
  return { ok: result.ok && !notRun.length, timing, failures: result.failures, notRun };
}

export async function runSuite(args, cwd = process.cwd()) {
  const { values } = parseArgs({ args, options });
  const { flow, observations, samples, cdp } = values;
  // The bytes suite already emits the request census and its per-request rows.
  const suite = values.suite === 'requests,bytes' ? 'bytes' : values.suite;
  if (!suites.includes(suite)) throw new Error('Expected --suite ' + suites.join('|'));
  if (flow && !Object.hasOwn(journeys, flow)) throw new Error('Unknown journey ' + flow);
  if (values.journey && (!cdp || !journeys[flow]?.browser?.definition)) {
    throw new Error('--journey requires --cdp and one named browser definition');
  }
  if (cdp && (!values.ui || !values.server)) throw new Error('--cdp requires --ui and --server');
  if (!observations && !samples && !cdp) throw new Error('Provide --cdp, --observations, or --samples');
  const observation = observations ? await load(resolve(cwd, observations)) : null;
  const samplesCapture = samples ? await load(resolve(cwd, samples)) : null;
  const platform = values.platform ?? observation?.platform ?? samplesCapture?.platform ?? 'web';
  if (!platforms.includes(platform) || (cdp && platform !== 'web')
    || [observation, samplesCapture].some(input => input?.platform && input.platform !== platform)) {
    throw new Error('The capture and runner must use the same platform');
  }
  const fixture = values.fixture ?? observation?.fixture ?? samplesCapture?.bed ?? null;
  if (fixture !== null && (typeof fixture !== 'string' || !/^[a-z0-9._-]+$/iu.test(fixture))
    || (observation?.fixture && observation.fixture !== fixture)
    || (samplesCapture && samplesCapture.bed !== fixture)) throw new Error('Capture fixture identities must match');
  const rev = values.revision ?? observation?.revision ?? samplesCapture?.rev ?? null;
  if (rev !== null && (typeof rev !== 'string' || !revision.test(rev))
    || (observation?.revision && observation.revision !== rev) || (samplesCapture && samplesCapture.rev !== rev)) throw new Error('Capture revisions must match');
  const names = flow ? [flow] : Object.keys(journeys).filter(name => {
    const journey = journeys[name];
    if (suite === 'core') return journey.core;
    if (suite === 'ademark') return journey.ade && samplesCapture?.flows?.[name];
    return Object.hasOwn(observation?.flows ?? {}, name) || (cdp && journey.core)
      || Object.hasOwn(samplesCapture?.flows ?? {}, name);
  });
  if (!names.length) throw new Error('The input has no matching registered journeys');
  const requireCensus = suite !== 'ademark' && !(suite === 'timing' && !observation && !cdp);
  const configured = values.budgets ? await load(resolve(cwd, values.budgets))
    : requireCensus ? registeredBudgets(fixture, names, { allowUnbudgeted: true }) : null;
  if (configured && configured.bed !== fixture) throw new Error('Named fixture must match the measured budget');
  const runs = resolve(cwd, '.happier/qa/perf/suites');
  const at = new Date().toISOString();
  const output = resolve(cwd, values.out ?? join(runs, at.replace(/[:.]/gu, '-') + '-' + process.pid + '.json'));
  const roles = parseBackendProfileRoles(values['backend-profile']);
  if (roles.length && (!values.stack || !cdp)) throw new Error('--backend-profile requires --stack and --cdp');
  if (values.stack && !rev) throw new Error('--stack requires the full loaded --revision');
  if (values.stack && (values['home-log'] || values['daemon-log'])) throw new Error('--stack and saved logs are separate capture sources');
  const paths = [values['home-log'], values['daemon-log']].filter(Boolean).map(path => resolve(cwd, path));
  const liveNames = cdp ? names.filter(name => journeys[name].browser && (!journeys[name].browser.explicit || flow)) : [];
  const liveLogs = paths.length > 0 && liveNames.length > 0;
  if (liveLogs) {
    // Validate the log inputs before an effect, then read the completions at collection.
    for (const path of paths) {
      if (!(await stat(path)).isFile()) throw new Error('Expected a local log file');
      await access(path, constants.R_OK);
    }
  }
  const savedRecords = paths.length && !liveLogs ? await readLocalJourneyRecords(paths, { wholeFlow: true }) : null;
  const sampleRequests = values.stack && !roles.length ? await createStackRequestSampler(values.stack) : null;
  const observer = roles.length ? await startHostObserver(values.stack) : null;
  try {
  const initial = observer?.readiness.initial ?? await sampleRequests?.({ startMs: Date.now() });
  const hasJoin = Boolean(initial || paths.length);
  const collectFlow = async (name, { startMs, endMs }, browser) => {
    const window = { startMs, endMs };
    const profile = observer ? await observer.finishBackendProfiles() : null;
    const snapshot = observer ? await observer.sample({ ...window, wholeFlow: true }) : await sampleRequests?.(window);
    if (snapshot) {
      for (const role of observer || initial.daemon ? ['server', 'daemon'] : ['server']) {
        const identity = snapshot.identity.roles[role];
        const before = initial.identity.roles[role];
        if (!identity?.loaded || identity.selected !== identity.loaded || identity.loaded !== before?.loaded
          || !snapshot[role] || snapshot[role].pid !== initial[role]?.pid) {
          throw new Error(`${role} loaded runtime identity or PID changed during the capture`);
        }
      }
    }
    const records = snapshot?.logs.records ?? savedRecords ?? await readLocalJourneyRecords(paths, { wholeFlow: true });
    const joined = joinWholeFlow(records, window, { browser });
    let backendProfiles;
    if (profile) {
      const directory = join(output + '.profiles', name);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      backendProfiles = await writeBackendProfileArtifacts(directory, profile);
      joined.daemonTimeline.backendProfiles = backendProfiles;
    }
    const homeAvailable = snapshot ? snapshot.logs.homeLogAvailable : Boolean(values['home-log']);
    return { ...joined, wholeFlow: { status: !homeAvailable || joined.unmeasuredHomeRequests || backendProfiles?.status === 'INCOMPLETE' ? 'incomplete' : 'captured',
      unmeasuredHomeRequests: joined.unmeasuredHomeRequests,
      source: snapshot ? 'stack' : 'logs', ...window,
      ...(snapshot ? { runtimeRoles: Object.fromEntries(Object.entries(snapshot.identity.roles).filter(([role]) => snapshot[role])) } : {}) } };
  };
  const live = liveNames.length ? await runLive({ ...values, flows: liveNames.join(','), requests: true,
    attribution: hasJoin,
    beginFlow: observer ? async () => {
      const begun = await observer.startBackendProfiles(roles);
      if (begun.status !== 'RECORDING') throw new Error('Backend profile setup incomplete');
    } : undefined,
    collectFlow: hasJoin ? (name, window) => collectFlow(name, window, true) : undefined,
  }) : null;
  const run = { version: 1, suite, platform, fixture, revision: rev, at, flows: {} };
  const requireAde = suite === 'ademark';
  let incomplete = false;
  for (const name of names) {
    const input = observation?.flows?.[name];
    const hasObservation = Array.isArray(input?.requests) && Array.isArray(input?.frames);
    const joined = !live?.flows[name] && hasObservation && hasJoin
      ? await collectFlow(name, input, input.requests.some(request => (typeof request.origin === 'string'
        ? readRequestOrigin(request.origin)?.process : request.origin?.process ?? request.process) === 'ui')) : null;
    const { adeSample, ...browserRow } = live?.flows[name] ?? {};
    const row = live?.flows[name] ? browserRow : (hasObservation ? projectCensusObservation(name, joined
      ? { ...input, requests: [...input.requests, ...joined.requests], rpcCalls: joined.rpcCalls, wholeFlow: true } : input) : null);
    const ade = journeys[name].ade;
    const externalMarks = samplesCapture?.flows?.[name];
    const capturedMarks = adeSample && fixture && rev ? { at, bed: fixture, rev } : null;
    const markSamples = externalMarks ?? (capturedMarks ? [adeSample] : null);
    const marks = ade && Array.isArray(markSamples) && markSamples.length
      ? summarizeAdemark({ ...(externalMarks ? samplesCapture : capturedMarks),
        metric: ade.metric, samples: markSamples }, markSamples.length) : null;
    if (journeys[name].fixture && fixture !== journeys[name].fixture && input) {
      throw new Error('Journey ' + name + ' requires fixture ' + journeys[name].fixture);
    }
    const status = input?.status === 'failed' ? 'failed' : (requireCensus && row?.status !== 'ok') || (requireAde && !marks) || (!row && !marks)
      ? row?.status === 'failed' ? 'failed' : 'not-run' : 'ok';
    run.flows[name] = { ...row, status, timing: timingRow(live?.flows[name] ?? input ?? {}), ade: marks };
    if (markSamples && marks) {
      run.flows[name].ade.samples = markSamples.map(sample => ({ [ade.start]: sample[ade.start], [ade.end]: sample[ade.end] }));
      if (!externalMarks) run.flows[name].ade.source = 'browser-paint';
    }
    const flowReport = run.flows[name];
    flowReport.wholeFlow = joined?.wholeFlow ?? row?.wholeFlow ?? { status: 'unavailable' };
    if (joined) {
      flowReport.serverTimeline = joined.serverTimeline;
      flowReport.daemonTimeline = joined.daemonTimeline;
    }
    incomplete ||= status !== 'ok' || (hasJoin && flowReport.wholeFlow.status !== 'captured');
  }
  if (values.compare) {
    run.comparison = compareSuite(run, await loadComparison(values.compare, runs, cwd));
  }
  if (configured && (values.budgets || Object.keys(configured.flows).length)) {
    const flows = Object.fromEntries(names.filter(name => Object.hasOwn(configured.flows, name))
      .map(name => [name, configured.flows[name]]));
    const result = checkCensusBudgets(run, { ...configured, flows });
    const missing = values.budgets ? names.filter(name => !Object.hasOwn(flows, name)) : [];
    run.budgets = { ok: result.ok && !missing.length, failures: result.failures, notRun: [...result.notRun, ...missing] };
  }
  if (observer) {
    const cleanup = await observer.stop();
    run.observer = { status: cleanup.status };
    incomplete ||= cleanup.status !== 'CLOSED';
  }
  const justification = requireCensus ? checkJustifications(run, journeys) : null;
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(run, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  if (justification?.output) console.log(justification.output);
  console.log('| Flow | Status | HTTP requests | Window ms | ADE p50 ms | ADE p90 ms |');
  console.log('| --- | --- | ---: | ---: | ---: | ---: |');
  for (const [name, row] of Object.entries(run.flows)) {
    console.log(`| ${name} | ${row.status} | ${row.requests ?? '—'} | ${row.windowMs ?? '—'} | ${row.ade?.p50 ?? '—'} | ${row.ade?.p90 ?? '—'} |`);
  }
  if (['bytes', 'all', 'core'].includes(suite)) console.log(formatBytesTable(run));
  const table = formatRequestDetailsTable(run);
  if (table) console.log(table);
  for (const verdict of [run.budgets, run.comparison].filter(Boolean)) {
    for (const failure of verdict.failures) console.log(formatCensusBudgetBreach(failure));
    for (const name of verdict.notRun) console.log(`NOT RUN ${name}`);
  }
  if (run.comparison?.timing) {
    console.log('| Flow | Timing metric | Before ms | After ms | Delta ms |');
    console.log('| --- | --- | ---: | ---: | ---: |');
    for (const [name, metrics] of Object.entries(run.comparison.timing)) {
      for (const [metric, values] of Object.entries(metrics)) {
        console.log(`| ${name} | ${metric} | ${values.before} | ${values.after} | ${values.delta} |`);
      }
    }
  }
  console.log(output);
  if (justification?.failed || run.comparison?.failures.length || run.budgets?.failures.length) return 1;
  return incomplete || justification?.incomplete || run.comparison?.ok === false || run.budgets?.ok === false ? 2 : 0;
  } finally {
    if (observer) await observer.stop();
  }
}
