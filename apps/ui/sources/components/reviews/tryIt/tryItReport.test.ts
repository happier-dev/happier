import { expect, it } from 'vitest';
import type { ReviewTryItStepRefV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { findTryItFinding, type TryItFinding } from './tryItReport';

const step = { reviewId: 'review', roundOrdinal: 1, reviewerId: 'tester', scenarioId: 'save', stepId: 'reload', targetId: 'desktop', row: 'Paid', occurrence: 1, attempt: 1 } satisfies ReviewTryItStepRefV1;
const finding = (rowId: string, ref: Partial<ReviewTryItStepRefV1>): TryItFinding =>
  ({ rowId, title: rowId, decision: 'undecided', decidable: true, steps: [{ ...step, ...ref }] });
const findingAt = (findings: readonly TryItFinding[], at: Partial<ReviewTryItStepRefV1>) => {
  const { reviewerId, reviewId: _review, roundOrdinal: _round, ...address } = { ...step, ...at };
  return findTryItFinding(findings, { reviewerId, address })?.rowId ?? null;
};

it('offers a finding only at the try, table row and device it was made on', () => {
  const first = finding('first try', { attempt: 1 });
  // Its own try: at the step it names, and at the steps that led there.
  expect(findingAt([first], {})).toBe('first try');
  expect(findingAt([first], { stepId: 'open' })).toBe('first try');
  // The second try of the same step passed: the first try's finding isn't about it.
  expect(findingAt([first], { attempt: 2 })).toBeNull();
  expect(findingAt([first], { attempt: 2, stepId: 'open' })).toBeNull();
  expect(findingAt([first, finding('second try', { attempt: 2 })], { attempt: 2, stepId: 'open' })).toBe('second try');
  expect(findingAt([first], { targetId: 'phone' })).toBeNull();
  expect(findingAt([first], { row: 'Open' })).toBeNull();
});

it('keeps two repeats of one step in a try apart when each has its own finding', () => {
  const findings = [finding('repeat 1', { occurrence: 1 }), finding('repeat 2', { occurrence: 2 })];
  expect(findingAt(findings, { occurrence: 1 })).toBe('repeat 1');
  expect(findingAt(findings, { occurrence: 2 })).toBe('repeat 2');
});

it('never opens the finding of one repeat for another repeat of that step, and still offers it at the steps around them', () => {
  const alone = finding('repeat 1', { occurrence: 1 });
  const wider = { ...alone, steps: [...alone.steps, { ...step, stepId: 'open' }] };
  for (const findings of [[alone], [wider]]) {
    expect(findingAt(findings, { occurrence: 1 })).toBe('repeat 1');
    expect(findingAt(findings, { occurrence: 2 })).toBeNull();
    expect(findingAt(findings, { stepId: 'press' })).toBe('repeat 1');
  }
});
