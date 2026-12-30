import { expect, it } from 'vitest';
import { validateWorkflowDefinition, walkWorkflowBlocks, type WorkflowBlock } from '@happier-dev/protocol/workflows';
import { compareProductRegression, compareWindows, inconclusiveRegression } from '../../../../../packages/plugins/telemetry/src/regressionComparison';
import { TELEMETRY_REGRESSION_WORKFLOW_V1 } from '../../../../../packages/plugins/telemetry/src/regressionWorkflow';
import { evaluateWorkflowCondition, materializeWorkflowStepInput, resolveWorkflowValueReference,
  WorkflowInputResolutionError, type WorkflowValueResolutionRuntime } from './input';

const basis = { liveDeploymentId: 'live', previousDeploymentId: 'previous' };
const windows = [{ since: 0, until: 1000 }, { since: 1000, until: 2000 }] as const;

async function compareProduct(kind: 'events' | 'funnelConversion' | 'product', before: number, after: number,
  signups: readonly [number, number] = [0, 0], name = 'signup') {
  const at = <T>(window: { since: number }, earlier: T, later: T) => window.since === 0 ? earlier : later;
  const trend = (window: { since: number }) => ({ totalEvents: at(window, before, after), uniqueActors: 1, buckets: [] });
  const breakdown = (window: { since: number }) => {
    const events = at(window, ...signups);
    return { rows: events ? [{ key: name, events, uniqueActors: events }] : [], hasMore: false };
  };
  return compareProductRegression({
    resolved: { basis, windows }, kind, invokedAtMs: 2000, funnelRequested: kind === 'funnelConversion',
    signal: new AbortController().signal,
    readTrend: async window => trend(window),
    readEventBreakdown: async window => breakdown(window),
    readProductWindow: async window => ({ trend: trend(window),
      breakdowns: { path: null, referrer: null, event: breakdown(window), browser: null, device: null } }),
    ...(kind === 'funnelConversion' ? { readFunnel: async (window: { since: number }) => ({ medianSecondsToConvert: null, steps: [
      { index: 0, event: 'visit', actors: 1000, conversionFromStart: 1, dropoffFromPrevious: 0, medianSecondsFromPrevious: null },
      { index: 1, event: 'signup', actors: at(window, before, after), conversionFromStart: at(window, before, after) / 1000, dropoffFromPrevious: 0, medianSecondsFromPrevious: null },
    ] }) } : {}),
  });
}

function compareRoute(before: number, after: number, statistic: 'p95' | 'errorRate' | 'requests' = 'p95') {
  return compareWindows(basis, windows.map((window, index) => {
    const value = [before, after][index]!;
    const measurements = { measure: statistic, unit: { p95: 'ms', errorRate: '1', requests: '{request}' }[statistic], basis: 'metric_points' as const, value, producers: [],
      window, completeness: 'complete' as const, reasons: [] };
    return { measurements, evidence: { status: 'up' as const, observedAt: 2000, measurements, evidence: { v: 1 as const, items: [] } } };
  }));
}

/** Follows the authored blocks with the daemon's own condition evaluator and names every block that would run. */
async function blocksRunFor(result: unknown, onFinish?: (words: unknown) => void): Promise<string[]> {
  const runtime = {
    inputs: {},
    resolveResult: async () => JSON.parse(JSON.stringify(result)),
    resolveWorkspace: async () => ({ directory: '/', checkoutRootPath: '/' }),
  } as WorkflowValueResolutionRuntime;
  const ran: string[] = [];
  const follow = async (blocks: readonly WorkflowBlock[]): Promise<void> => {
    for (const block of blocks) {
      if (block.kind === 'if') await follow(await evaluateWorkflowCondition(block.when, runtime) ? block.then : block.otherwise);
      else if (block.kind === 'group') await follow([...block.body, ...(block.always ?? [])]);
      else if (block.kind === 'finish') {
        if (block.summary && (!block.onlyWhen || await evaluateWorkflowCondition(block.onlyWhen, runtime))) {
          onFinish?.(await resolveWorkflowValueReference(block.summary, runtime));
        }
      } else ran.push(block.id);
    }
  };
  await follow(TELEMETRY_REGRESSION_WORKFLOW_V1.definition.blocks as readonly WorkflowBlock[]);
  return ran;
}

/** The sentence a Run that ends early shows as its result. */
async function wordsFor(result: unknown): Promise<unknown> {
  expect(validateWorkflowDefinition(TELEMETRY_REGRESSION_WORKFLOW_V1.definition)).toMatchObject({ valid: true });
  let words: unknown;
  await blocksRunFor(result, value => { words = value; });
  return words;
}

const regression = ['compare', 'publish-regression', 'settle-incidents-regression', 'diagnose'];
const clean = ['compare', 'publish-clean', 'settle-incidents-clean'];

it.each([
  ['fewer events', () => compareProduct('events', 100, 60), -40, regression],
  ['more events', () => compareProduct('events', 100, 140), 40, clean],
  ['a lower funnel conversion', () => compareProduct('funnelConversion', 100, 60), -40, regression],
  ['a higher funnel conversion', () => compareProduct('funnelConversion', 100, 140), 40, clean],
  ['less product use', () => compareProduct('product', 100, 60), -40, regression],
  // The total can hold or rise while sign-ups fall; one event more or less in a handful is no fall.
  ['fewer sign-ups behind more events', () => compareProduct('events', 100, 140, [20, 3]), 40, regression],
  ['fewer sign-ups behind more product use', () => compareProduct('product', 100, 140, [20, 3]), 40, regression],
  ['no sign-ups left behind more events', () => compareProduct('events', 100, 140, [20, 0]), 40, regression],
  ['a handful of sign-ups moving by chance', () => compareProduct('events', 100, 140, [2, 1]), 40, clean],
  ['more sign-ups', () => compareProduct('events', 100, 140, [20, 30]), 40, clean],
  ['fewer speed measurements, which no visitor sends on purpose', () => compareProduct('events', 100, 140, [90, 10], '$web_vital'), 40, clean],
  // Five visits before and two after can be chance, so the total is judged like a named event.
  ['a handful of events moving by chance', () => compareProduct('events', 5, 2), -60, clean],
  ['a handful of product use moving by chance', () => compareProduct('product', 5, 2), -60, clean],
  ['a slower route', async () => compareRoute(100, 140), 40, regression],
  ['a faster route', async () => compareRoute(100, 60), -40, clean],
] as const)('judges %s after a deployment in the direction that hurts', async (_name, compare, changePercent, expected) => {
  const result = await compare();
  expect(result).toMatchObject({ status: 'comparable', changePercent: expect.closeTo(changePercent) });
  expect(await blocksRunFor(result)).toEqual(expected);
});

it('says there is too little traffic to judge a fall from two events', async () => {
  const result = await compareProduct('events', 2, 1, [2, 1]);
  expect(result).toMatchObject({ ...basis, status: 'inconclusive', reasons: ['no_traffic'],
    before: { measurements: { value: 2 } }, after: { measurements: { value: 1 } } });
  expect(await blocksRunFor(result)).toEqual(['compare']);
});

it.each([
  ['nothing arrived after the deployment', () => compareProduct('events', 100, 0), 'Inconclusive. Nothing was recorded after the deployment.'],
  ['nothing arrived before the deployment', () => compareProduct('events', 0, 100), 'Inconclusive. Nothing was recorded before the deployment.'],
  ['nothing arrived at all', () => compareProduct('events', 0, 0), 'Inconclusive. Nothing was recorded before or after the deployment.'],
  ['the whole traffic is too little', () => compareProduct('events', 2, 1), 'Inconclusive. One window has too little recorded traffic.'],
  ['there is no earlier release', async () => inconclusiveRegression('previous_deployment_required'), 'Inconclusive. There is no previous distinct deployment to compare.'],
  ['one named event was too rare', () => compareProduct('events', 100, 140, [2, 1]), 'Too few to judge: signup (2 before, 1 after).'],
  ['everything could be judged', () => compareProduct('events', 100, 140, [20, 19]), undefined],
] as const)('says in words when %s', async (_name, compare, words) => {
  expect(await wordsFor(await compare())).toBe(words);
});

it.each([
  ['first errors after none', async () => compareRoute(0, 0.2, 'errorRate'), regression],
  ['no errors before or after', async () => compareRoute(0, 0, 'errorRate'), clean],
  ['a first conversion after none', () => compareProduct('funnelConversion', 0, 100), clean],
  ['no conversion before or after', () => compareProduct('funnelConversion', 0, 0), clean],
  ['first requests after none', async () => compareRoute(0, 5, 'requests'), ['compare']],
] as const)('judges %s although no percentage exists', async (_name, compare, expected) => {
  const result = await compare();
  expect(result).toMatchObject({ status: 'comparable', changePercent: null, worsePercent: null });
  expect(await blocksRunFor(result)).toEqual(expected);
});

it.each([true, false])('materializes the diagnosis prompt with settlement available=%s', async available => {
  const block = walkWorkflowBlocks(TELEMETRY_REGRESSION_WORKFLOW_V1.definition.blocks as readonly WorkflowBlock[]).find(({ id }) => id === 'diagnose');
  if (block?.kind !== 'step') throw new Error('Missing diagnosis step');
  const comparison = { status: 'comparable', changePercent: -40 };
  const settlement = { incidents: [{ taskId: 'incident-for-this-deployment' }] };
  const prompt = await materializeWorkflowStepInput({
    document: block.document,
    references: block.input,
    runtime: {
      inputs: {},
      resolveWorkspace: async () => ({ directory: '/', checkoutRootPath: '/' }),
      resolveResult: async ({ blockId }) => {
        if (blockId === 'compare') return comparison;
        if (blockId !== 'settle-incidents-regression') throw new Error(`Unexpected result producer ${blockId}`);
        if (!available) throw new WorkflowInputResolutionError('referenced_step_did_not_run');
        return settlement;
      },
    },
  });
  expect(prompt.values).toEqual(available ? [comparison, settlement] : [comparison]);
  if (available) expect(prompt.text).toContain('incident-for-this-deployment');
});
