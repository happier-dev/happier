import { describe, expect, it } from 'vitest';

import { WorkflowGoalConditionV1Schema } from './workflowGoalConditionsV1.js';
import { WorkflowAddressedReadingV1Schema } from './workflowReadingV1.js';
import { executeWorkflowExperimentV1, readWorkflowExperimentIdeasV1, WorkflowExperimentIdeaCollectionV1Schema, WorkflowExperimentInputV1Schema } from './workflowExperimentV1.js';

const invocation = { runId: 'run', invocationRecordId: 'sample', invocationAttempt: '1' };
const observation = { kind: 'value', measure: 'latency', subject: 'home', unit: 's',
  value: 1.8, coverage: 'complete', period: { from: 0, to: 10 } } as const;

describe('Experiment measurement admission', () => {
  it('accepts a measured sample with a revision and refuses a catalog sample without one', async () => {
    const report = { reading: observation, source: { invocation, revision: 'abc', environment: 'local', runner: 'machine' } };
    const catalog = { reading: observation, source: { kind: 'catalog', invocation,
      action: { pluginId: 'com.acme.metrics', localId: 'latency' } } };
    const admitted = WorkflowExperimentInputV1Schema.parse({ phase: 'sample', reading1: report });
    await expect(executeWorkflowExperimentV1(admitted, async () => undefined, async () => undefined)).resolves.toEqual(report);
    expect(WorkflowAddressedReadingV1Schema.safeParse(catalog).success).toBe(true);
    expect(WorkflowExperimentInputV1Schema.safeParse({ phase: 'sample', reading1: catalog }).success).toBe(false);
  });

  it('explains why a command reading without a revision cannot establish a baseline', async () => {
    const report = { reading: observation, source: { invocation, environment: 'local', runner: 'machine' } };
    const input = WorkflowExperimentInputV1Schema.parse({
      phase: 'read_baseline', baseline: [{ results: { 'baseline-evidence': report } }],
    });
    await expect(executeWorkflowExperimentV1(input, async () => undefined, async () => undefined)).resolves.toEqual({
      hasValue: false, reason: 'revision_unavailable',
    });
  });

  it('requires the names of the criteria measured by the Experiment command', async () => {
    const criterion = { kind: 'measure', id: 'speed', name: 'Page speed', mustStay: false, proof: 'self',
      unit: 's', comparator: 'lt', target: '2', precision: 1 };
    const input = {
      phase: 'rule', objective: 'Speed up the home page', goodEnough: null, aimFor: '',
      measurement: 'measure.sh', confirmation: '', confirmationReset: '', repeats: 2,
      misses: 0, strikes: 1, boldness: 'careful',
    };
    const named = WorkflowExperimentInputV1Schema.parse({
      ...input, conditions: [{ ...criterion, measure: 'latency', subject: 'home' }],
    });
    await expect(executeWorkflowExperimentV1(named, async () => undefined, async () => undefined)).resolves.toMatchObject({
      samples: [{ measure: 'latency', subject: 'home', unit: 's' }, { measure: 'latency', subject: 'home', unit: 's' }],
    });
    const withSource = { ...criterion, source: { kind: 'command',
      input: { command: 'measurement.sh' }, report: { kind: 'reading' } } };
    expect(WorkflowGoalConditionV1Schema.safeParse(withSource).success).toBe(true);
    expect(WorkflowExperimentInputV1Schema.safeParse({ ...input, conditions: [withSource] }).success).toBe(false);
  });
});

const speed = { kind: 'measure', id: 'speed', name: 'Page speed', mustStay: false, proof: 'self',
  measure: 'latency', subject: 'home', unit: 's', comparator: 'lt', target: '2', precision: 1 } as const;

const comparisonVersion = (index: number, value: number, suffix = '') => {
  const reading = {
    reading: { ...observation, value },
    source: { invocation: { ...invocation, invocationRecordId: `sample-${index}${suffix}` },
      revision: String(index + 1).repeat(40), environment: 'local', runner: 'machine' },
  };
  return { index, revision: reading.source.revision, readings: [reading], checks: [] };
};

function experiment(input: unknown) {
  return executeWorkflowExperimentV1(WorkflowExperimentInputV1Schema.parse(input),
    async () => undefined, async () => undefined);
}

describe('Careful builder conversation', () => {
  it.each([
    ['a finished builder', { idea: 'Cache the header', change: 'Cache it', lesson: 'It helps.' }, 'builder-session'],
    ['a failed builder that had a Session', undefined, undefined],
  ] as const)('carries the Session only from %s', async (_label, build, expected) => {
    const settled = await executeWorkflowExperimentV1(WorkflowExperimentInputV1Schema.parse({
      phase: 'settle_candidate', beginning: 'careful', builderSessionId: 'builder-session', ...(build ? { build } : {}),
    }), async () => undefined, async () => undefined, undefined, undefined, 'run');
    expect(settled).toMatchObject({ readings: [] });
    expect((settled as { builderSessionId?: string }).builderSessionId).toBe(expected);
  });
});

describe('Experiment idea list', () => {
  const ideas = [
    { name: 'Defer the index', reason: 'Remove it from the first paint', group: 'Do it later' },
    { name: 'Compress the list', reason: 'Carry fewer bytes', group: 'Send less' },
    { name: 'Send a summary', reason: 'Skip the unused detail', group: 'Send less' },
    { name: 'Cache the header', reason: 'Reuse repeated work', group: 'Reuse' },
    { name: 'Wait for intent', reason: 'Avoid unused requests', group: 'Do it later' },
  ];
  const start = {
    phase: 'rule', objective: 'Speed up the home page', conditions: [speed],
    goodEnough: null, aimFor: '', measurement: './measure', confirmation: '', confirmationReset: '',
    repeats: 1, misses: 0, strikes: 3, boldness: 'big_steps', mode: 'keep_trying', round: 0, versionLimit: 5,
  } as const;

  it('shows provisional ideas and falls back to one unassigned version for an unusable ranking', async () => {
    const rule = await experiment({ ...start, versionLimit: 2 });
    const first = { ideas: ideas.slice(0, 1) };
    expect(WorkflowExperimentIdeaCollectionV1Schema.parse(first)).toEqual(first);
    expect(readWorkflowExperimentIdeasV1([{ rule, collection: { provisionalResult: first } }])).toEqual({
      unfinished: true, ideas: [{ ...ideas[0], goesFirst: true }], remaining: [],
    });
    const fallback = [{ idea: '', displayLabel: 'One version' }];
    const duplicate = [...ideas.slice(0, 3), { ...ideas[0]!, name: ` ${ideas[0]!.name.toUpperCase()} ` }];
    await expect(experiment({ phase: 'plan_versions', count: 2, rankedIdeas: first.ideas })).resolves.toEqual(fallback);
    await expect(experiment({ phase: 'plan_versions', count: 3, rankedIdeas: duplicate })).resolves.toEqual(fallback);
    const baseline = [{ results: { 'baseline-evidence': comparisonVersion(0, 3.4).readings[0] } }];
    const evaluated = await experiment({ phase: 'evaluate', round: 0, rule, baseline, rankedIdeas: duplicate,
      plannedVersions: fallback, candidates: [] });
    expect(evaluated).not.toHaveProperty('remainingIdeas');
    expect(readWorkflowExperimentIdeasV1([{ rule, collection: { result: { ideas: duplicate } }, evaluation: evaluated }]))
      .toMatchObject({ unfinished: false, ideas: duplicate.map(idea => ({ ...idea, goesFirst: false })), remaining: [] });
    expect(readWorkflowExperimentIdeasV1([{ rule, collection: { provisionalResult: first, result: { ideas } } }]))
      .toMatchObject({ unfinished: false, remaining: ideas.slice(2) });
  });

  it('opens historical lists of names and continues from a newer saved remainder, removing a struck name', async () => {
    const oldNames = ideas.slice(0, 3).map(idea => idea.name);
    const rule = await experiment(start);
    expect(await experiment({ phase: 'plan_versions', count: 3, rankedIdeas: oldNames }))
      .toEqual(oldNames.map(idea => ({ idea, displayLabel: idea })));
    expect(readWorkflowExperimentIdeasV1([{ rule, collection: { result: { ideas: oldNames } } }])).toEqual({
      unfinished: false, ideas: oldNames.map(name => ({ name, reason: null, group: null, goesFirst: true })), remaining: [],
    });
    const baseline = [{ results: { 'baseline-evidence': comparisonVersion(0, 3.4).readings[0] } }];
    const evaluated = await experiment({ phase: 'evaluate', round: 0, rule, baseline, rankedIdeas: ideas,
      plannedVersions: oldNames.map(idea => ({ idea })), candidates: [] });
    expect(evaluated).toMatchObject({ remainingIdeas: ideas.slice(3) });
    const reopened = await experiment({ phase: 'read_baseline', baseline, priorOutcomes: [
      { blockId: 'evaluate', lifecycle: 'completed', result: evaluated },
    ] });
    expect(reopened).toMatchObject({ starting: { remainingIdeas: ideas.slice(3) } });
    if (typeof reopened !== 'object' || reopened === null || !('starting' in reopened)) throw new Error('Expected a starting outcome');
    const followUp = await experiment({ ...start, starting: reopened.starting,
      updates: { dontTryAgain: [{ id: 'strike', tryName: ideas[3]!.name }] } });
    expect(followUp).toMatchObject({ versionCount: 1, collectIdeas: false, previous: { remainingIdeas: ideas.slice(4) } });
    expect(readWorkflowExperimentIdeasV1([{ rule, collection: { result: { ideas } }, evaluation: evaluated }, { rule: followUp }]))
      .toMatchObject({ remaining: ideas.slice(4) });
    const newBeginning = await experiment({ ...start, round: 1, misses: 3, previous: evaluated });
    expect(newBeginning).toMatchObject({ collectIdeas: true });
    expect(newBeginning).not.toHaveProperty('previous.remainingIdeas');
    const fresh = [...ideas.slice(1), ideas[0]!];
    expect(readWorkflowExperimentIdeasV1([{ rule, collection: { result: { ideas } }, evaluation: evaluated },
      { rule: newBeginning, collection: { result: { ideas: fresh } } }]))
      .toMatchObject({ ideas: [{ ...fresh[0], goesFirst: true }, { ...fresh[1], goesFirst: true },
        { ...fresh[2], goesFirst: true }, { ...fresh[3], goesFirst: false }, { ...fresh[4], goesFirst: false }], remaining: fresh.slice(3) });
  });
});

describe('Experiment choice', () => {
  it('restarts from the admitted base when the person leaves out a better try', async () => {
    const base = comparisonVersion(0, 3.4);
    const better = comparisonVersion(1, 1.8);
    const rule = await experiment({ phase: 'rule', objective: 'Speed up the home page', conditions: [speed],
      goodEnough: null, aimFor: '', measurement: './measure', confirmation: '', confirmationReset: '', repeats: 1,
      misses: 0, strikes: 3, boldness: 'careful', round: 0, starting: {
        recentLessons: [], olderLessons: '', incumbent: { readings: base.readings, round: 0, verdict: { revision: base.revision, status: 'not_met', conditions: [] } },
      } });
    const admitted = await experiment({ phase: 'evaluate', rule, round: 0, baseline: base.readings,
      measurements: [{ results: { 'measure-evidence': better.readings[0] } }],
      build: { idea: 'faster', change: 'faster', lesson: 'first lesson' } });
    const nextRule = await experiment({ phase: 'rule', objective: 'Speed up the home page', conditions: [speed],
      goodEnough: null, aimFor: '', measurement: './measure', confirmation: '', confirmationReset: '', repeats: 1,
      misses: 0, strikes: 3, boldness: 'careful', round: 1, previous: admitted, priorRule: rule, answer: 'leave_out' });
    expect(nextRule).toMatchObject({ previous: { incumbent: { readings: base.readings } }, leftOut: { round: 0 } });
    expect(nextRule).not.toHaveProperty('previous.incumbent.readings.0.reading.value', 1.8);
    expect(nextRule.previous.recentLessons).toEqual(['first lesson', nextRule.leftOut.reason]);

    const second = comparisonVersion(2, 2.8);
    const secondEvaluation = await experiment({ phase: 'evaluate', rule: nextRule, round: 1, baseline: base.readings,
      measurements: [{ results: { 'measure-evidence': second.readings[0] } }],
      build: { idea: 'steady', change: 'steady', lesson: 'second lesson' } });
    expect(secondEvaluation).toMatchObject({ outcome: 'gain', strike: 'gain', incumbent: { readings: second.readings } });
    const thirdRule = await experiment({ phase: 'rule', objective: 'Speed up the home page', conditions: [speed],
      goodEnough: null, aimFor: '', measurement: './measure', confirmation: '', confirmationReset: '', repeats: 1,
      misses: 0, strikes: 3, boldness: 'careful', round: 2, previous: secondEvaluation, priorRule: nextRule, answer: 'leave_out' });
    const third = comparisonVersion(3, 3.0);
    const thirdEvaluation = await experiment({ phase: 'evaluate', rule: thirdRule, round: 2, baseline: base.readings,
      measurements: [{ results: { 'measure-evidence': third.readings[0] } }],
      build: { idea: 'balanced', change: 'balanced', lesson: 'third lesson' } });
    expect(thirdRule).toMatchObject({ previous: { incumbent: { readings: base.readings } }, leftOut: { round: 1 } });
    expect(thirdEvaluation).toMatchObject({ outcome: 'gain', strike: 'gain', incumbent: { readings: third.readings },
      comparison: { candidates: [{ comparison: 'better' }] } });
  });

  it('does not select a better try after the person leaves it out at the limit', async () => {
    const base = comparisonVersion(0, 3.4);
    const better = comparisonVersion(1, 1.8);
    const rule = await experiment({ phase: 'rule', objective: 'Speed up the home page', conditions: [speed],
      goodEnough: null, aimFor: '', measurement: './measure', confirmation: '', confirmationReset: '', repeats: 1,
      misses: 0, strikes: 3, boldness: 'careful', round: 0 });
    const evaluated = await experiment({ phase: 'evaluate', rule, round: 0, baseline: base.readings,
      measurements: [{ results: { 'measure-evidence': better.readings[0] } }],
      build: { idea: 'faster', change: 'faster', lesson: 'first lesson' } });
    await expect(experiment({ phase: 'select', baseline: base.readings,
      trials: [{ 'what-counts-now': rule, 'trial-work': { evaluate: evaluated }, 'ask-me': 'leave_out' }] })).resolves.toEqual({});
  });
  it.each([
    ['a try no better than where the round began', 1.4, 1.8, 'did_not_hold'],
    ['a try better than where the round began', 1.4, 1.4, 'held'],
    ['the version it began from, when no try was better', 2.6, 1.8, 'held'],
  ])('confirms a continued round for %s', async (_name, tried, confirmed, status) => {
    const base = comparisonVersion(0, 3.4);
    const began = comparisonVersion(1, 1.8);
    const next = comparisonVersion(2, tried);
    const row = (key: string, version: typeof base) => [{ results: { [key]: version.readings[0] } }];
    const start = await experiment({ phase: 'read_baseline', conditions: [speed],
      baseline: row('baseline-evidence', base), retained: row('retained-evidence', began) });
    const rule = await experiment({ phase: 'rule', objective: 'Speed up the home page', conditions: [speed],
      goodEnough: null, aimFor: '', measurement: './measure', confirmation: '', confirmationReset: '', repeats: 1,
      misses: 0, strikes: 3, boldness: 'careful', round: 0, starting: start.starting });
    const evaluated = await experiment({ phase: 'evaluate', rule, round: 0, baseline: row('baseline-evidence', base),
      measurements: row('measure-evidence', next), build: { idea: 'next', change: 'next', lesson: 'lesson' } });
    await expect(experiment({ phase: 'select', baseline: row('baseline-evidence', base),
      trials: [{ 'what-counts-now': rule, evaluate: evaluated }] })).resolves.toEqual({});
    const selected = await experiment({ phase: 'select', baseline: row('baseline-evidence', base),
      trials: [{ 'what-counts-now': rule, 'trial-work': { evaluate: evaluated } }] });
    const kept = tried < 1.8 ? 2 : 1;
    expect(selected).toMatchObject({ revision: String(kept + 1).repeat(40) });
    await expect(experiment({ phase: 'confirm', selection: selected.selection,
      measurements: row('confirm-measure-evidence', comparisonVersion(kept, confirmed, '-again')) }))
      .resolves.toMatchObject({ status, keptVersion: { status: status === 'held' ? 'kept' : 'none' } });
  });
  it('carries the leave-out lesson when there was no earlier incumbent', async () => {
    const better = comparisonVersion(1, 1.8);
    const rule = await experiment({ phase: 'rule', objective: 'Speed up the home page', conditions: [speed],
      goodEnough: null, aimFor: '', measurement: './measure', confirmation: '', confirmationReset: '', repeats: 1,
      misses: 0, strikes: 3, boldness: 'careful', round: 0 });
    const evaluated = await experiment({ phase: 'evaluate', rule, round: 0, baseline: [],
      measurements: [{ results: { 'measure-evidence': better.readings[0] } }],
      build: { idea: 'faster', change: 'faster', lesson: 'first lesson' } });
    const nextRule = await experiment({ phase: 'rule', objective: 'Speed up the home page', conditions: [speed],
      goodEnough: null, aimFor: '', measurement: './measure', confirmation: '', confirmationReset: '', repeats: 1,
      misses: 0, strikes: 3, boldness: 'careful', round: 1, previous: evaluated, priorRule: rule, answer: 'leave_out' });
    expect(nextRule).toMatchObject({ previous: { recentLessons: ['first lesson', nextRule.leftOut.reason] }, leftOut: { round: 0 } });
    expect(nextRule).not.toHaveProperty('previous.incumbent.readings');
  });
  it('reports an improvement short of the target without selecting it for confirmation', async () => {
    const versions = [comparisonVersion(0, 3.4), comparisonVersion(1, 2.4)];
    const compared = await experiment({ phase: 'evaluate_compared', conditions: [speed], repeats: 1,
      versions, keepVersion: '' });
    expect(compared).toMatchObject({ comparison: { candidates: [{
      comparison: 'better', absolute: { status: 'not_met' },
    }] } });
    expect(compared).not.toHaveProperty('selectedIndex');
    expect(compared).not.toHaveProperty('best');
  });

  it('uses a new good-enough threshold only for the next admitted try', async () => {
    const base = comparisonVersion(0, 3.4);
    const candidate = comparisonVersion(1, 1.8);
    const recipe = { phase: 'rule', objective: 'Speed up the home page', conditions: [speed],
      goodEnough: null, aimFor: '', measurement: './measure', confirmation: '', confirmationReset: '', repeats: 1,
      misses: 0, strikes: 3, boldness: 'careful', round: 0 };
    const initial = await experiment(recipe);
    const evaluate = (rule: unknown, round: number) => experiment({
      phase: 'evaluate', rule, round, baseline: [{ results: { 'baseline-evidence': base.readings[0] } }],
      measurements: [{ results: { 'measure-evidence': candidate.readings[0] } }],
    });
    const first = await evaluate(initial, 0);
    expect(first).toMatchObject({ outcome: 'gain', goodEnough: false });

    const next = await experiment({ ...recipe, round: 1, priorRule: initial, previous: first,
      updates: { goodEnough: speed, aimFor: 'as fast as possible', repeats: 2 } });
    expect(next.aimFor).toBe('as fast as possible');
    expect(next.samples).toHaveLength(2);
    const second = await evaluate(next, 1);
    expect(second.goodEnough).toBe(true);
    await expect(experiment({ phase: 'select', trials: [
      { 'what-counts-now': initial, 'trial-work': { evaluate: first } },
      { 'what-counts-now': next, 'trial-work': { evaluate: second } },
    ] })).resolves.toMatchObject({ selection: { repeats: 2, samples: [{ measure: 'latency' }, { measure: 'latency' }] } });
    expect(await evaluate(initial, 0)).toEqual(first);
  });

  it('preserves the original rule JSON with an empty edit', async () => {
    const recipe = { phase: 'rule', objective: 'Speed up the home page', conditions: [speed],
      goodEnough: null, aimFor: '', measurement: './measure', confirmation: '', confirmationReset: '', repeats: 1,
      misses: 0, strikes: 3, boldness: 'careful', round: 0 };
    expect(JSON.stringify(await experiment({ ...recipe, updates: {} }))).toBe(JSON.stringify(await experiment(recipe)));
  });

  async function select(chosen: ReturnType<typeof comparisonVersion>, confirmation = '') {
    const baseline = comparisonVersion(0, 3.4);
    const compared = await experiment({ phase: 'evaluate_compared', conditions: [speed], repeats: 1,
      versions: [baseline, chosen], keepVersion: chosen.revision });
    const selection = await experiment({ phase: 'select', compared, compareRule: {
      conditions: [speed], repeats: 1, measurement: './measure', confirmation, confirmationReset: '',
    } });
    if (!selection || !('selection' in selection)) throw new Error('Expected the explicitly chosen version to be admitted');
    return selection.selection;
  }

  it('reopens the explicitly selected revision with the unmet condition after a fresh reading', async () => {
    const chosen = comparisonVersion(1, 2.4);
    const selection = await select(chosen);
    const fresh = comparisonVersion(1, 2.5, '-confirmation');
    const confirmed = await experiment({ phase: 'confirm', selection, measurements: [
      { results: { 'confirm-measure-evidence': fresh.readings[0] } },
    ] });
    expect(confirmed).toMatchObject({ status: 'did_not_hold', keptVersion: { status: 'kept', revision: chosen.revision,
      invocation: chosen.readings[0]!.source.invocation }, confirmationStatus: 'did_not_hold',
      comparison: { candidates: [{ absolute: { conditions: [{ conditionId: 'speed', status: 'not_met' }] } }] },
    });
    const retained = JSON.parse(JSON.stringify(confirmed));
    const final = await experiment({ phase: 'finish', mode: 'compare',
      keptVersion: retained.keptVersion, confirmationStatus: retained.confirmationStatus });
    expect(final).toMatchObject({ keptVersion: retained.keptVersion, confirmationStatus: 'did_not_hold' });

    const starting = await experiment({ phase: 'read_baseline', conditions: [speed],
      baseline: [{ results: { 'baseline-evidence': comparisonVersion(0, 3.4).readings[0] } }],
      retained: [{ results: { 'retained-evidence': chosen.readings[0] } }],
      priorOutcomes: [
        { blockId: 'confirm', lifecycle: 'completed', result: retained },
        { blockId: 'experiment-result', lifecycle: 'completed', result: final },
      ],
    });
    const rule = await experiment({ phase: 'rule', objective: 'Speed up the home page', conditions: [speed],
      goodEnough: null, aimFor: '', measurement: './measure', confirmation: '', confirmationReset: '', repeats: 1,
      misses: 0, strikes: 3, boldness: 'careful', round: 0, starting: starting.starting });
    expect(rule).toMatchObject({ previous: { incumbent: { confirmationStatus: 'did_not_hold', readings: chosen.readings } } });
  });

  it('does not attach another revision’s condition verdict to the chosen revision', async () => {
    const chosen = comparisonVersion(1, 2.4);
    const selection = await select(chosen);
    const other = comparisonVersion(2, 1.4);
    await expect(experiment({ phase: 'confirm', selection, measurements: [
      { results: { 'confirm-measure-evidence': other.readings[0] } },
    ] })).resolves.toMatchObject({ status: 'not_known',
      keptVersion: { status: 'kept', revision: chosen.revision }, confirmationStatus: 'not_known',
      readings: other.readings, comparison: { candidates: [] },
    });
  });

  it('uses the separately agreed command for confirmation', async () => {
    const chosen = comparisonVersion(1, 1.8);
    const selection = await select(chosen, './agreed-confirmation');
    const fresh = comparisonVersion(1, 1.5, '-confirmation');
    await expect(experiment({ phase: 'confirm', selection, measurements: [
      { results: { 'confirm-measure-evidence': fresh.readings[0] } },
    ] })).resolves.toMatchObject({ status: 'held', measurementSource: 'independent',
      keptVersion: { status: 'kept', revision: chosen.revision },
      comparison: { candidates: [{ absolute: { status: 'met' } }] },
    });
  });
});
