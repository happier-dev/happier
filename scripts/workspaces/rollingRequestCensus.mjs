import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { registeredBudgets } from '../../apps/stack/scripts/perf/journeys/registry.mjs';
import { checkCensusBudgets, formatCensusBudgetBreach } from '../../apps/stack/scripts/perf/request-census.mjs';

const byteMeasurements = { bodyWire: 'responseBodyWireBytes', encoded: 'encodedBytes', decoded: 'decodedBytes' };

function endpointOrigins(base, head, { flow, metric }) {
  const [, byteEndpoint, byteField] = /^routeBytes:(.*):([^:]+)$/u.exec(metric) ?? [];
  const [, countGroup, countEndpoint] = /^(routes|idleRoutes|repeatReadsAfterSocket):(.+)$/u.exec(metric) ?? [];
  const endpoint = countEndpoint ?? byteEndpoint;
  if (!endpoint) return '';
  const byteMeasurement = byteMeasurements[byteField];
  const labels = capture => {
    const values = new Map();
    for (const row of capture.flows[flow].attribution ?? []) {
      if (row.endpoint !== endpoint) continue;
      const label = [row.process, row.owner, row.purpose, row.callSite]
        .map(value => typeof value === 'string' && /^[a-z0-9._/#:-]{1,180}$/iu.test(value) ? value : 'unattributed').join(' / ');
      const measurement = row.measurements?.[byteMeasurement];
      const value = byteMeasurement
        ? measurement && measurement.count === row.count && Number.isFinite(measurement.total) ? measurement.total : null
        : row.count;
      const previous = values.get(label);
      values.set(label, value === null || previous === null ? null : (previous ?? 0) + value);
    }
    return values;
  };
  const hasCompleteBytes = (capture, values) => [...values.values()].every(value => value !== null) &&
    [...values.values()].reduce((sum, value) => sum + value, 0) === (capture.flows[flow].routeBytes?.[endpoint]?.[byteField] ?? 0);
  const current = labels(head);
  if (countGroup === 'repeatReadsAfterSocket') {
    // Repeated identical responses are projected by endpoint rather than by individual origin.
    return ` | observed callers: ${[...current.keys()].slice(0, 3).join(', ') || 'unattributed'}`;
  }
  const previous = labels(base);
  if (byteMeasurement && (!hasCompleteBytes(base, previous) || !hasCompleteBytes(head, current))) {
    return ` | origin: ${[...current.keys()].slice(0, 3).join(', ') || 'unattributed'} (byte attribution unavailable)`;
  }
  const origins = [...current].map(([label, value]) => ({ label, delta: value - (previous.get(label) ?? 0) }));
  const increased = origins.filter(row => row.delta > 0).sort((a, b) => b.delta - a.delta);
  const detail = increased.length
    ? increased.map(({ label, delta }) => `${label} (+${delta} ${byteMeasurement ? 'B' : delta === 1 ? 'request' : 'requests'})`)
    : origins.map(({ label }) => label);
  return ` | origin: ${detail.slice(0, 3).join(', ') || 'unattributed'}`;
}

function censusBudgets({ budgets, journeys }, fixture) {
  if (journeys === undefined) return budgets;
  if (budgets !== undefined) throw new Error('Choose registered journey budgets or a measured fixture budget');
  return registeredBudgets(fixture, journeys);
}

function judge(pair, history) {
  const { base, head } = pair;
  const range = `${base.revision}..${head.revision}`;
  if (!history.has(base.revision) || !history.has(head.revision) ||
      history.get(base.revision) <= history.get(head.revision)) {
    throw new Error('Expected exact landed commits in first-parent order BASE..HEAD');
  }
  const budgets = censusBudgets(pair, base.fixture);
  if (typeof base.fixture !== 'string' || !base.fixture || base.fixture !== head.fixture || base.fixture !== budgets?.bed) {
    throw new Error('Expected matching capture and budget fixture IDs');
  }
  const flows = Object.keys(budgets.flows ?? {}).sort();
  if (!flows.length || [base, head].some(capture =>
    Object.keys(capture.flows ?? {}).sort().join('\0') !== flows.join('\0'))) {
    throw new Error('Expected the same nonempty, budgeted flows on both revisions');
  }
  const baseline = checkCensusBudgets(base, budgets);
  if (!baseline.ok) throw new Error('Baseline capture failed its calibrated budgets');
  const { failures, notRun } = checkCensusBudgets(head, budgets);
  const breaches = failures.map(row => formatCensusBudgetBreach(row, range) + endpointOrigins(base, head, row));
  const lines = [...breaches, ...notRun.map(flow => `NOT RUN ${range} ${flow}`)];
  return { range, fixture: head.fixture, status: breaches.length ? 'RED' : notRun.length ? 'INCOMPLETE' : 'GREEN', lines };
}

async function listJson(dir) {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter(entry => entry.isFile() && /^[a-zA-Z0-9._-]+\.json$/u.test(entry.name))
      .map(entry => entry.name);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [];
  }
}

async function writeJson(path, value) {
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await rename(temp, path);
}

async function runFixtureReplay({ replay, head, fixture, scratch }) {
  if (!Array.isArray(replay) || typeof replay[0] !== 'string' || !isAbsolute(replay[0]) ||
      replay.some(arg => typeof arg !== 'string')) {
    throw new Error('Expected fixture replay argv with an absolute executable path');
  }
  const directory = await mkdtemp(join(scratch, 'capture-'));
  try {
    const output = join(directory, 'capture.json');
    await new Promise((resolve, reject) => {
      const [executable, ...args] = replay;
      const child = spawn(executable, [...args, head, fixture, output], { stdio: 'ignore' });
      child.once('error', error => reject(new Error(`Fixture replay could not start (${error.code ?? 'unknown error'})`)));
      child.once('close', (code, signal) => {
        if (code === 0) resolve();
        else reject(new Error(`Fixture replay exited with ${signal ?? code}`));
      });
    });
    const capture = JSON.parse(await readFile(output, 'utf8'));
    if (capture?.revision !== head || capture.fixture !== fixture) {
      throw new Error('Fixture replay did not observe the selected revision and fixture');
    }
    return capture;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Separate rolling lane for fixture replays and custodian-supplied pairs. */
export async function rollingRequestCensus({ git, state, reportRed = () => {} }) {
  const inbox = join(state, 'census', 'inbox');
  const results = join(state, 'census', 'results');
  const fixtures = join(state, 'census', 'fixtures');
  const completed = new Set(await listJson(results));
  const visited = new Set();
  let roundHead;
  async function publish(name, result) {
    await mkdir(results, { recursive: true });
    await writeJson(join(results, name), result);
    completed.add(name);
    console.log(`[rolling-census] ${result.status} ${name}${result.range ? ' ' + result.range : ''}`);
    for (const line of result.lines) console.log(line);
    if (result.status === 'RED') {
      try { await reportRed(result, join(results, name)); }
      catch (error) { console.error(`[rolling-census] board post failed: ${error.message}`); }
    }
  }
  for (;;) {
    const revisions = git(['rev-list', '--first-parent', 'HEAD']).trim().split('\n');
    const history = new Map(revisions.map((revision, index) => [revision, index]));
    const head = revisions[0];
    const names = (await listJson(inbox)).filter(name => !completed.has(name));
    roundHead ??= head;
    const registration = (await listJson(fixtures)).sort().find(name => !visited.has(name));
    if (registration) {
      visited.add(registration);
      const fixture = registration.slice(0, -'.json'.length);
      const headName = `replay-${fixture}-${head}.json`;
      let config, budgets, revisionsToReplay;
      try {
        config = JSON.parse(await readFile(join(fixtures, registration), 'utf8'));
        const { base, replayAfter } = config;
        budgets = censusBudgets(config, fixture);
        if (!history.has(base?.revision) || base.fixture !== fixture || budgets?.bed !== fixture ||
            !Object.keys(budgets.flows ?? {}).length || !checkCensusBudgets(base, budgets).ok) {
          throw new Error('Expected a calibrated, landed baseline for the registered fixture');
        }
        if (replayAfter !== undefined && (!history.has(replayAfter) || history.get(replayAfter) > history.get(base.revision))) {
          throw new Error('Expected replayAfter to be a landed commit at or after the calibrated baseline');
        }
        revisionsToReplay = replayAfter === undefined
          ? [head]
          : revisions.slice(0, history.get(replayAfter)).reverse();
      } catch (error) {
        if (!completed.has(headName) && !names.includes(headName)) {
          await publish(headName, { status: 'INCOMPLETE', fixture, lines: [error.message] });
        }
        continue;
      }
      const { base, replay } = config;
      for (const revision of revisionsToReplay) {
        const name = `replay-${fixture}-${revision}.json`;
        if (revision === base.revision || completed.has(name) || names.includes(name)) continue;
        const range = `${base.revision}..${revision}`;
        let result;
        try {
          await mkdir(inbox, { recursive: true });
          const candidate = await runFixtureReplay({ replay, head: revision, fixture, scratch: inbox });
          const pair = { base, head: candidate, budgets };
          result = judge(pair, history);
          await writeJson(join(inbox, name), pair);
        } catch (error) {
          result = { status: 'INCOMPLETE', fixture, range, lines: [error.message] };
        }
        await publish(name, result);
      }
      continue;
    }
    if (!names.length) {
      if (head === roundHead) return 0;
      roundHead = head;
      visited.clear();
      continue;
    }
    const pending = await Promise.all(names.map(async name => {
      try {
        return { name, pair: JSON.parse(await readFile(join(inbox, name), 'utf8')) };
      } catch (error) {
        return { name, error };
      }
    }));
    const rank = ({ pair }) => history.get(pair?.head?.revision) ?? Infinity;
    pending.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    for (const { name, pair, error } of pending) {
      let result;
      try {
        if (error) throw error;
        result = judge(pair, history);
      } catch (failure) {
        result = { status: 'INCOMPLETE', lines: [failure.message] };
      }
      await publish(name, result);
    }
  }
}
