import { getActionSpec } from '../actions/actionSpecs.js';
import { describe, expect, it } from 'vitest';
import { evaluateWorkflowGoalV1, readWorkflowGoalReviewVerdictsV1, WorkflowGoalConditionV1Schema, WorkflowGoalVerdictV1Schema,
  type WorkflowGoalConditionV1, type WorkflowGoalEvaluationInputV1, type WorkflowGoalEvidenceV1 } from './workflowGoalEvaluationV1.js';
import { compareWorkflowGoalCandidatesV1, type WorkflowGoalVersionV1 } from './workflowGoalComparisonV1.js';
import { SessionGoalSetRequestV1Schema } from '../sessions/work/state/sessionWorkStateRpc.js';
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
} = latency): WorkflowAddressedReadingV1 & { source: ReturnType<typeof reference> } {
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

  it('accepts and retains an exact Review round as the source of a qualitative Session Goal condition', () => {
    const source = { kind: 'review', round: { reviewId: 'review-1', roundOrdinal: 2 } } as const;
    const request = { sessionId: 'session', objective: 'Ship checkout',
      conditions: [{ ...payments, proof: 'independent', source }] };
    expect(getActionSpec('session.goal.set').inputSchema.safeParse(request)).toMatchObject({
      success: true, data: { conditions: [{ source }] },
    });
  });

  it('counts a Review round that cannot be read as not checked, with the reason of its owner, and reads a round once', async () => {
    const round = { reviewId: 'review-1', roundOrdinal: 2 };
    const reviewed = (id: string, ordinal: number) => ({ ...payments, id, proof: 'independent' as const,
      source: { kind: 'review' as const, round: { ...round, roundOrdinal: ordinal } } });
    const reads: number[] = [];
    const verdicts = await readWorkflowGoalReviewVerdictsV1(
      { revision: 'goal-2', conditions: [reviewed('first', 2), payments, reviewed('same', 2), reviewed('other', 3)] },
      async address => {
        reads.push(address.roundOrdinal);
        return { address, admitted: false, reason: address.roundOrdinal === 2 ? 'review_not_found' : 'permission_denied' };
      });
    expect(verdicts).toEqual([
      { conditionId: 'first', status: 'not_known', reason: 'no_access', detail: 'review_not_found' },
      { conditionId: 'same', status: 'not_known', reason: 'no_access', detail: 'review_not_found' },
      { conditionId: 'other', status: 'not_known', reason: 'no_access', detail: 'permission_denied' },
    ]);
    expect(reads).toEqual([2, 3]);
    expect(WorkflowGoalVerdictV1Schema.safeParse({ revision: 'goal-2', status: 'not_known', conditions: verdicts }).success).toBe(true);
  });

  describe('saving an unread Goal source', () => {
    const { measure, subject, ...unread } = latency;
    const script = {
      kind: 'project_script',
      input: { workspace: { serverId: 'home', workspaceId: 'project', machineId: 'worker', rootPath: '/project' },
        selection: { kind: 'named', name: 'checkout-bench' } },
      report: { kind: 'reading' },
    } as const;

    it.each([
      { unit: 's', declared: {}, status: 'met', value: 1.8 },
      { unit: 'ms', declared: {}, status: 'not_known', reason: 'unit_changed' },
      { unit: 's', declared: { measure: 'mean' }, status: 'not_known', reason: 'measure_changed' },
      { unit: 's', declared: { subject: 'home' }, status: 'not_known', reason: 'subject_changed' },
    ] as const)('compares a named Script report in $unit with saved labels $declared ($status $reason)',
      ({ unit, declared, ...expected }) => {
        const condition = { ...unread, ...declared, source: script };
        const saved = SessionGoalSetRequestV1Schema.parse({ conditions: [condition] }).conditions;
        const observed = reading(1.8, basis, 'read', { measure, subject, unit });
        expect(evaluate(observed, { conditions: saved }).conditions[0]).toMatchObject(expected);
        expect(saved).toEqual([condition]);
      });

    it.each(['reading', 'omitted'] as const)('requires both labels when the source is %s', kind => {
      const readingSource = { kind: 'reading', range: period, binding: {
        action: { pluginId: 'com.acme.metrics', localId: 'latency' },
        inputs: {}, measure, unit: 's', subject, granularity: 'hour', rangeInput: 'period',
      } };
      const condition = { ...unread, subject, ...(kind === 'reading' ? { source: readingSource } : {}) };
      expect(SessionGoalSetRequestV1Schema.safeParse({ conditions: [condition] }).success).toBe(false);
      expect(SessionGoalSetRequestV1Schema.safeParse({ conditions: [{ ...condition, measure }] }).success).toBe(true);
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

  it('reports the selected source failure while retaining evidence from the other conditions', () => {
    const next = { ...latency, id: 'secondary' };
    const accepted = invocation('read');
    const failing = invocation('secondary source');
    const wrongAttempt = { ...failing, invocationAttempt: '2' };
    const evaluate = (failed: WorkflowGoalEvidenceV1) => evaluateWorkflowGoalV1({ conditions: [latency, next],
      expected: { revision: 'goal-2', basis, selections: [
        { conditionId: latency.id, invocation: accepted, period },
        { conditionId: next.id, invocation: failing },
      ] },
      evidence: [{ conditionId: latency.id, revision: 'goal-2', reading: reading(1) },
        { conditionId: next.id, revision: 'goal-2', sourceFailure: { code: 'ignored', invocation: wrongAttempt } }, failed],
    });
    const address = { conditionId: next.id, revision: 'goal-2' };
    const failure = { code: 'permission_denied', invocation: failing };
    expect(WorkflowGoalVerdictV1Schema.parse(evaluate({ ...address, sourceFailure: failure })))
      .toMatchObject({ status: 'not_known', conditions: [
        { status: 'met', value: 1 }, { status: 'not_known', reason: 'source_failed', sourceFailure: failure },
      ] });
    expect(evaluate({ ...address, reading: { ...reading(1), source: reference('secondary source'),
      reading: { kind: 'unavailable', reason: 'command_failed' } } })).toMatchObject({
      status: 'not_known', conditions: [{ status: 'met' }, { status: 'not_known', reason: 'command_failed' }],
    });
  });

  it('accepts a catalog reading from the selected action without treating it as a repository report', () => {
    const action = { pluginId: 'publisher.monitoring', localId: 'latency' };
    const catalog: WorkflowAddressedReadingV1 = { ...reading(1), source: {
      kind: 'catalog', invocation: invocation('read'), action,
    }, reading: { kind: 'value', coverage: 'complete', period, value: 1,
      measure: latency.measure, unit: latency.unit, subject: latency.subject } };
    const selection = { conditionId: latency.id, invocation: invocation('read'), period, readingCatalogAction: action };
    const evaluateSelected = (observed: WorkflowAddressedReadingV1, selected = selection) => evaluate(observed, {
      expected: { revision: 'goal-2', basis, selections: [selected] },
    }).conditions[0];
    expect(evaluateSelected(catalog)).toMatchObject({ status: 'met', value: 1 });
    expect(evaluateSelected(catalog, { ...selection,
      readingCatalogAction: { ...action, pluginId: 'other.monitoring' } }))
      .toMatchObject({ status: 'not_known', reason: 'source_changed' });
    expect(evaluateSelected(reading(1))).toMatchObject({ status: 'not_known', reason: 'source_changed' });
  });

  it.each([
    ['yes', 'goal-2', 'met', undefined],
    ['no', 'goal-2', 'not_met', 'person_answered_no'],
    ['yes', 'goal-1', 'not_known', 'revision_changed'],
  ] as const)('uses a person’s %s at %s for the whole qualitative condition', (answer, revision, status, reason) => {
    const condition = { ...payments, proof: 'person' as const, caseIds: ['online', 'in-store'] };
    const person = { accountId: 'account-answering', answeredAt: 123 };
    const result = evaluateWorkflowGoalV1({ conditions: [condition],
      expected: { revision: 'goal-2', basis, selections: [{ conditionId: condition.id, person }] },
      evidence: [{ conditionId: condition.id, revision, person: { ...person, answer } }],
    });
    expect(result).toMatchObject({ status, conditions: [{ conditionId: condition.id, status,
      ...(reason ? { reason } : {}) }] });
    expect(result.conditions[0]).not.toHaveProperty('coverage');
    if (revision === 'goal-2') {
      expect(result.conditions[0]?.evidence).toEqual([{ kind: 'person', ...person }]);
    }
  });

  it('uses the admitted basis for each reading and requires its selected person answer', () => {
    const condition = { ...latency, proof: 'person' } as const;
    const person = { accountId: 'account-answering', answeredAt: 123 };
    const localBasis = { ...basis, environment: 'selected environment' };
    const selection = { conditionId: condition.id, invocation: invocation('read'), period, readingBasis: localBasis, person };
    const observed = { conditionId: condition.id, revision: 'goal-2', reading: reading(1, localBasis) };
    const answered = { conditionId: condition.id, revision: 'goal-2', person: { ...person, answer: 'yes' as const } };
    const verdict = (evidence: WorkflowGoalEvaluationInputV1['evidence']) => evaluateWorkflowGoalV1({ conditions: [condition],
      expected: { revision: 'goal-2', basis, selections: [selection] }, evidence });
    expect(WorkflowGoalVerdictV1Schema.parse(verdict([observed, answered]))).toMatchObject({ status: 'met', conditions: [{ evidence: [
      { kind: 'invocation', invocation: invocation('read') }, { kind: 'person', ...person },
    ] }] });
    expect(verdict([answered])).toMatchObject({ status: 'not_known', conditions: [{ reason: 'reading_missing' }] });
    expect(verdict([observed, { ...answered, person: { ...person, answer: 'no' } }])).toMatchObject({
      status: 'not_met', conditions: [{ reason: 'person_answered_no' }],
    });
    expect(verdict([observed, { ...answered, revision: 'goal-1' }])).toMatchObject({ status: 'not_known' });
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

  it('keeps a measured worse or equal result when what must stay was not checked', () => {
    const unchecked = (id: string, speed: number[], transfer: number[]) => {
      const { expected, evidence } = version(id, speed, transfer);
      return { id, expected, evidence: evidence.filter(({ conditionId }) => conditionId !== 'payments') };
    };
    const result = compareWorkflowGoalCandidatesV1({ conditions: experimentConditions, baseline, repeat, candidates: [
      unchecked('slower', [4, 4.1], [325, 326]),
      unchecked('same', [2.99, 3.09], [299, 303]),
      unchecked('faster', [1.5, 1.6], [225, 228]),
      unchecked('mixed', [1.35, 1.4], [326, 328]),
    ] });
    expect(result).toMatchObject({ retainId: 'base', bestCandidateIds: [], candidates: [
      { id: 'slower', comparison: 'worse' }, { id: 'same', comparison: 'tie' },
      { id: 'faster', comparison: 'not_comparable', reason: 'guard_unresolved' },
      { id: 'mixed', comparison: 'not_comparable', reason: 'guard_unresolved' },
    ] });
    expect(result.candidates[0]).not.toHaveProperty('reason');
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
