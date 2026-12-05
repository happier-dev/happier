import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkCensusBudgets, formatCensusBudgetBreach } from '../../apps/stack/scripts/perf/request-census.mjs';

function judge(pair, history) {
  const { base, head, budgets } = pair;
  const range = `${base.revision}..${head.revision}`;
  if (!history.has(base.revision) || !history.has(head.revision) ||
      history.get(base.revision) <= history.get(head.revision)) {
    throw new Error('Expected exact landed commits in first-parent order BASE..HEAD');
  }
  if (typeof base.fixture !== 'string' || !base.fixture || base.fixture !== head.fixture || base.fixture !== budgets.bed) {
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
  const breaches = failures.map(row => formatCensusBudgetBreach(row, range));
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

/** The fixture custodian publishes whole, immutable pairs. This mode only reads captures. */
export async function rollingRequestCensus({ git, state }) {
  const inbox = join(state, 'census', 'inbox');
  const results = join(state, 'census', 'results');
  const completed = new Set(await listJson(results));
  for (;;) {
    const names = (await listJson(inbox)).filter(name => !completed.has(name));
    if (!names.length) return 0;
    const revisions = git(['rev-list', '--first-parent', 'HEAD']).trim().split('\n');
    const history = new Map(revisions.map((revision, index) => [revision, index]));
    const pending = await Promise.all(names.map(async name => {
      try {
        return { name, pair: JSON.parse(await readFile(join(inbox, name), 'utf8')) };
      } catch (error) {
        return { name, error };
      }
    }));
    const rank = ({ pair }) => history.get(pair?.head?.revision) ?? Infinity;
    pending.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    await mkdir(results, { recursive: true });
    for (const { name, pair, error } of pending) {
      let result;
      try {
        if (error) throw error;
        result = judge(pair, history);
      } catch (failure) {
        result = { status: 'INCOMPLETE', lines: [failure.message] };
      }
      const path = join(results, name);
      const temp = `${path}.${process.pid}.tmp`;
      await writeFile(temp, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
      await rename(temp, path);
      completed.add(name);
      console.log(`[rolling-census] ${result.status} ${name}${result.range ? ' ' + result.range : ''}`);
      for (const line of result.lines) console.log(line);
    }
  }
}
