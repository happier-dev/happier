import { describe, expect, it } from 'vitest';
import { evaluateWorkflowGoalV1, WorkflowGoalConditionV1Schema, WorkflowGoalVerdictV1Schema,
  type WorkflowGoalConditionV1, type WorkflowGoalEvaluationInputV1 } from './workflowGoalEvaluationV1.js';
import { compareWorkflowGoalCandidatesV1, type WorkflowGoalVersionV1 } from './workflowGoalComparisonV1.js';
import type { WorkflowAddressedReadingV1 } from './workflowReadingV1.js';

const period = { from: 100, to: 200 };
const basis = { revision: 'head', environment: 'linux', runner: 'worker', workload: 'checkout traffic',
  fixtures: 'test data', harness: 'independent harness' };
const latency = { kind: 'measure', id: 'speed', name: 'Checkout latency', measure: 'p95', unit: 's',
  subject: 'checkout', comparator: 'lt', target: '2', precision: 2, mustStay: false, proof: 'self' } as const;
const payments = { kind: 'qualitative', id: 'payments', name: 'Payments still work',
  words: 'Checkout completes a payment', mustStay: true, proof: 'self' } as const;

const invocation = (id: string) => ({ runId: 'run', invocationRecordId: id, invocationAttempt: '1' });
const reference = (id: string, version = basis) => ({
  invocation: invocation(id), revision: version.revision, environment: version.environment, runner: version.runner,
});

function reading(value: number, version = basis, id = 'read', condition: typeof latency | {
  measure: string; unit: string; subject: string;
} = latency): WorkflowAddressedReadingV1 {
  return {
    source: reference(id, version),
    reading: { kind: 'value', period, value, coverage: 'complete',
      measure: condition.measure, unit: condition.unit, subject: condition.subject, workload: version.workload,
      fixtures: version.fixtures, harness: version.harness },
  };
}

function evaluate(
  observed: WorkflowAddressedReadingV1,
  extra: Partial<WorkflowGoalEvaluationInputV1> = {},
) {
  return evaluateWorkflowGoalV1({
    conditions: [latency],
    expected: { revision: 'goal-2', basis, selections: [{ conditionId: 'speed', invocation: invocation('read'), period }] },
    evidence: [{ conditionId: 'speed', revision: 'goal-2', reading: observed }],
    ...extra,
  });
}

describe('workflow Goal evaluation', () => {
  it.each([
    { target: '2', precision: 2, value: 1.994, comparator: 'lt', status: 'met' },
    { target: '2', precision: 2, value: 1.995, comparator: 'lt', status: 'not_met' },
    { target: '-1.01', precision: 2, value: -1.005, comparator: 'eq', status: 'met' },
    { target: '9007199254740993', precision: 0, value: 9007199254740992, comparator: 'lt', status: 'met' },
    { target: '0.00000001', precision: 9, value: 1e-8, comparator: 'eq', status: 'met' },
  ] as const)('compares $value with $target at agreed precision', ({ target, precision, value, comparator, status }) => {
    const condition = WorkflowGoalConditionV1Schema.parse({ ...latency, target, precision, comparator });
    const verdict = evaluate(reading(value), { conditions: [condition] });
    expect(WorkflowGoalVerdictV1Schema.parse(verdict)).toMatchObject({
      revision: 'goal-2', status, conditions: [{ conditionId: 'speed', status, value }],
    });
  });

  it.each([
    ['missing', null, 'reading_missing'],
    ['partial', { ...reading(1).reading, coverage: 'partial' }, 'reading_partial'],
    ['truncated', { kind: 'unavailable', reason: 'truncated_report' }, 'truncated_report'],
    ['unavailable', { kind: 'unavailable', reason: 'command_failed' }, 'command_failed'],
    ['unit', { ...reading(1).reading, unit: 'ms' }, 'unit_changed'],
    ['measure', { ...reading(1).reading, measure: 'mean' }, 'measure_changed'],
    ['subject', { ...reading(1).reading, subject: 'homepage' }, 'subject_changed'],
    ['workload', { ...reading(1).reading, workload: 'one idle request' }, 'basis_changed'],
    ['harness', { ...reading(1).reading, harness: 'builder changed harness' }, 'basis_changed'],
    ['report coverage', { ...reading(1).reading, samples: { observed: 33, expected: 34 } }, 'reading_partial'],
    ['window', { ...reading(1).reading, period: { from: 100, to: 201 } }, 'range_out_of_bounds'],
  ] as const)('leaves $0 unresolved without substituting a zero', (_label, payload, reason) => {
    const verdict = payload === null ? evaluate(reading(0), { evidence: [] })
      : evaluate({ ...reading(0), reading: payload } as WorkflowAddressedReadingV1);
    expect(verdict).toMatchObject({ status: 'not_known', conditions: [{ status: 'not_known', reason }] });
    expect(verdict.conditions[0]).not.toHaveProperty('value');
  });

  it.each(['gap', 'partial', 'truncated', 'unmarked gap', 'complete'] as const)(
    'reads only a fully covered series: %s', (kind) => {
      const first = { period: { from: 100, to: 150 }, value: 40 };
      const last = { period: { from: 150, to: 200 }, value: 1.5 };
      const observed: WorkflowAddressedReadingV1 = { ...reading(0), reading: {
        kind: 'series', measure: 'p95', unit: 's', subject: 'checkout', period,
        workload: basis.workload, fixtures: basis.fixtures, harness: basis.harness,
        series: {
          periods: kind === 'unmarked gap' ? [last] : [first, last],
          provenance: { queryRef: 'read', completeness: { complete: true } },
          ...(kind === 'gap' ? { missingPeriods: [first.period] } : {}),
          ...(kind === 'partial' ? { incompleteCurrentPeriod: last.period } : {}),
          ...(kind === 'truncated' ? { truncatedTail: last.period } : {}),
        },
      } };
      expect(evaluate(observed).conditions[0]).toMatchObject(kind === 'complete'
        ? { status: 'met', value: 1.5 } : { status: 'not_known', reason: kind === 'truncated' ? 'reading_truncated' : 'reading_partial' });
    });

  it.each(['wrong invocation', 'wrong head', 'wrong runner', 'old Goal'] as const)(
    'cannot reuse passing evidence from %s', (kind) => {
      const original = reading(1);
      const addressed = kind === 'wrong invocation' ? { ...original, source: reference('other') }
        : kind === 'wrong head' ? { ...original, source: { ...original.source, revision: 'head-before' } }
          : kind === 'wrong runner' ? { ...original, source: { ...original.source, runner: 'laptop' } } : original;
      const verdict = evaluate(addressed, {
        evidence: [{ conditionId: 'speed', revision: kind === 'old Goal' ? 'goal-1' : 'goal-2', reading: addressed }],
      });
      expect(verdict).toMatchObject({ status: 'not_known', conditions: [{
        reason: { 'wrong invocation': 'source_changed', 'wrong head': 'basis_changed',
          'wrong runner': 'basis_changed', 'old Goal': 'revision_changed' }[kind],
      }] });
    });

  it.each(['missing', 'skipped', 'cancelled'] as const)(
    'keeps the fixed case count with one %s case, then requires fresh evidence for a new scope', (phase) => {
      const caseIds = Array.from({ length: 34 }, (_, index) => `service-${index}`);
      const selections = caseIds.map(caseId => ({ conditionId: 'payments', caseId, invocation: invocation(caseId) }));
      const passing = caseIds.slice(0, -1).map(caseId => ({
        conditionId: 'payments', caseId, revision: 'goal-1', observation: { source: reference(caseId), passed: true },
      }));
      const failing = { conditionId: 'payments', caseId: caseIds[33], revision: 'goal-1',
        observation: { source: reference(caseIds[33]), passed: false } };
      const expected = { revision: 'goal-1', basis, selections };
      const conditions = [{ ...payments, caseIds }];
      const original = evaluateWorkflowGoalV1({ conditions, expected, evidence: [...passing, failing] });
      expect(original).toMatchObject({ status: 'not_met', conditions: [{
        coverage: { passed: 33, checked: 34, total: 34 }, status: 'not_met',
      }] });
      const evidence = phase === 'missing' ? passing : [
        ...passing, { conditionId: 'payments', caseId: caseIds[33], revision: 'goal-1', disposition: phase },
      ];
      expect(evaluateWorkflowGoalV1({ conditions, expected, evidence })).toMatchObject({
        status: 'not_known', conditions: [{ coverage: { passed: 33, checked: 33, total: 34 } }],
      });
      const revised = { conditions: [{ ...payments, caseIds: caseIds.slice(0, -1) }],
        expected: { ...expected, revision: 'goal-2', selections: selections.slice(0, -1) } };
      expect(evaluateWorkflowGoalV1({ ...revised, evidence: passing })).toMatchObject({ status: 'not_known' });
      expect(evaluateWorkflowGoalV1({ ...revised, evidence: passing.map(item => ({ ...item, revision: 'goal-2' })) }))
        .toMatchObject({ status: 'met', conditions: [{ coverage: { passed: 33, checked: 33, total: 33 } }] });
    });

  it.each([
    ['independent', 'none', 'not_known'],
    ['independent', 'independent', 'met'],
    ['person', 'independent', 'not_known'],
    ['person', 'wrong round', 'not_known'],
    ['person', 'wrong reviewer', 'not_known'],
    ['person', 'wrong head', 'not_known'],
    ['person', 'old Goal', 'not_known'],
    ['person', 'comment', 'not_known'],
    ['person', 'request_changes', 'not_met'],
    ['person', 'approve', 'met'],
  ] as const)('requires the selected %s proof when given %s', (proof, answer, status) => {
    const round = { reviewId: 'review', roundOrdinal: 3 };
    const evidence = [{ conditionId: 'payments', revision: 'goal-2',
      observation: { source: reference('self'), passed: true } }];
    const review = answer === 'none' ? [] : answer === 'independent'
      ? [{ conditionId: 'payments', revision: 'goal-2',
        opinion: { source: reference('opinion'), verdict: 'agree' as const } }]
      : [{ conditionId: 'payments', revision: answer === 'old Goal' ? 'goal-1' : 'goal-2',
        review: { round: { ...round, roundOrdinal: answer === 'wrong round' ? 2 : 3 },
          reviewedHead: answer === 'wrong head' ? 'old-head' : basis.revision,
          reviewerId: answer === 'wrong reviewer' ? 'other' : 'reviewer',
          verdict: answer === 'comment' || answer === 'request_changes' ? answer : 'approve' as const } }];
    const verdict = evaluateWorkflowGoalV1({ conditions: [latency, { ...payments, proof }],
      expected: { revision: 'goal-2', basis, selections: [{
        conditionId: 'payments', invocation: invocation('self'), opinion: invocation('opinion'), review: round, reviewerId: 'reviewer',
      }] },
      evidence: [...evidence, ...review],
    });
    expect(verdict.conditions).toMatchObject([{ status: 'not_known' }, { status }]);
    expect(verdict.status).toBe(status === 'not_met' ? 'not_met' : 'not_known');
  });
});

const size = { ...latency, id: 'size', measure: 'transfer', comparator: 'lt', unit: 'kb', target: '250' } as const;
const experimentConditions: readonly WorkflowGoalConditionV1[] = [latency, size, payments];
function version(id: string, speed: number[], transfer: number[], guard = true, overrides: Partial<typeof basis> = {}): WorkflowGoalVersionV1 {
  const measured = { ...basis, revision: id, ...overrides };
  const full = [...speed.map((value, index) => ({ condition: latency, value, key: `speed-${index}` })),
    ...transfer.map((value, index) => ({ condition: size, value, key: `size-${index}` }))];
  return { id, expected: { revision: 'draft-1', basis: measured,
    selections: [...full.map(({ condition, key }) => ({ conditionId: condition.id, invocation: invocation(`${id}-${key}`), period })),
      { conditionId: 'payments', invocation: invocation(`${id}-payments`) }],
  }, evidence: [...full.map(({ condition, value, key }) => ({ conditionId: condition.id, revision: 'draft-1',
    reading: reading(value, measured, `${id}-${key}`, condition) })),
  { conditionId: 'payments', revision: 'draft-1', observation: { source: reference(`${id}-payments`, measured), passed: guard } }] };
}
const repeat = { count: 2, maxSpread: { speed: '0.25', size: '10' } };
const baseline = version('base', [3, 3.2], [300, 304]);

describe('workflow Goal comparison', () => {
  it.each([
    ['missing', undefined, 'baseline_missing'],
    ['unstable', version('base', [3, 4], [300, 304]), 'baseline_unstable'],
    ['contradictory', version('base', [1.99, 2.01], [300, 304]), 'baseline_contradictory'],
  ] as const)('returns two absolute answers with a %s baseline', (_scenario, input, reason) => {
    const result = compareWorkflowGoalCandidatesV1({ conditions: experimentConditions, baseline: input, repeat,
      candidates: [version('a', [1.5, 1.6], [200, 202]), version('b', [2.4, 2.5], [200, 202])] });
    expect(result.candidates).toMatchObject([
      { id: 'a', comparison: 'not_comparable', reason, absolute: { status: 'met' } },
      { id: 'b', comparison: 'not_comparable', reason, absolute: { status: 'not_met' } },
    ]);
    expect(result.bestCandidateIds).toEqual([]);
  });

  it('keeps the incumbent in a three-candidate comparison when gains are noise, faster with a failed guard, or measured elsewhere', () => {
    const result = compareWorkflowGoalCandidatesV1({ conditions: experimentConditions, baseline, repeat, candidates: [
      version('noise', [2.99, 3.09], [299, 303]),
      version('broken', [1.3, 1.4], [240, 242], false),
      version('different-workload', [1.4, 1.5], [220, 221], true,
        { runner: 'laptop', workload: 'an empty checkout' }),
    ] });
    expect(result).toMatchObject({ retainId: 'base', bestCandidateIds: [], candidates: [
      { id: 'noise', comparison: 'tie', measurements: [{ conditionId: 'speed', delta: '-0.06', change: 'tie' },
        { conditionId: 'size', delta: '-1', change: 'tie' }] },
      { id: 'broken', comparison: 'worse', reason: 'guard_failed', absolute: { status: 'not_met' } },
      { id: 'different-workload', comparison: 'not_comparable', reason: 'basis_changed', absolute: { status: 'met' } },
    ] });
  });

  it('shows the two distinct best measured versions among twenty without collapsing conflicting objectives', () => {
    const candidates = [
      version('fast', [1.5, 1.6], [225, 228]),
      version('small', [1.7, 1.8], [182, 183]),
      version('mixed', [1.35, 1.4], [326, 328]),
      ...Array.from({ length: 16 }, (_, index) => version(`dominated-${index}`, [2.4, 2.5], [247, 248])),
      version('worse', [4, 4.1], [325, 326]),
    ];
    const result = compareWorkflowGoalCandidatesV1({ conditions: experimentConditions, baseline, repeat, candidates });
    expect(result.bestCandidateIds).toEqual(['fast', 'small']);
    expect(result.reviewCandidateIds).toEqual(['fast', 'small', 'mixed']);
    expect(result).toMatchObject({ retainId: 'base', candidates: [
      { id: 'fast', comparison: 'better' }, { id: 'small', comparison: 'better' },
      { id: 'mixed', comparison: 'not_comparable', reason: 'conflicting_measures' },
      ...candidates.slice(3, -1).map(({ id }) => ({ id, comparison: 'better' })),
      { id: 'worse', comparison: 'worse' },
    ] });
  });

  it('uses the admitted priority to decide a comparison across conflicting measures', () => {
    const candidates = [version('fast', [1.35, 1.4], [326, 328]), version('small', [1.7, 1.8], [182, 183])];
    const result = compareWorkflowGoalCandidatesV1({ conditions: experimentConditions, baseline, repeat,
      priorities: ['speed'], candidates });
    expect(result).toMatchObject({ bestCandidateIds: ['fast'], reviewCandidateIds: [], candidates: [
      { id: 'fast', comparison: 'better', measurements: [{ change: 'better' }, { change: 'worse' }] },
      { id: 'small', comparison: 'better' },
    ] });
  });

});
