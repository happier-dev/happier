import { expect, it } from 'vitest';
import { t } from '@/text';
import { reviewSubjectFact, reviewSubjectIcon } from './reviewSubjectLabel';

it('keeps an unopened comparison generic and uses its exact kind when the record is available', () => {
  const comparison = { subjectKind: 'comparison' } as const;
  expect(reviewSubjectIcon(comparison)).toBe('git-diff');
  expect(reviewSubjectIcon(comparison, 'branch')).toBe('git-branch');
  expect(reviewSubjectIcon(comparison, 'commit')).toBe('git-commit');
});

it('names a branch Review by its comparison, with the head sha short and the fact in mono (U8 R5 L1)', () => {
  expect(reviewSubjectFact('comparison', { kind: 'branch', head: `04996b5${'a'.repeat(33)}`, base: 'main' }))
    .toEqual({ text: t('scmComparison.scope.branch', { head: '04996b5', base: 'main' }), mono: true });
  // A named head is already the Review's title: the fact says only what it was compared with (J5 D3).
  expect(reviewSubjectFact('comparison', { kind: 'branch', head: 'feature/retry', base: 'main' }))
    .toEqual({ text: t('scmComparison.scope.againstBase', { base: 'main' }), mono: true });
  expect(reviewSubjectFact('comparison', { kind: 'branch', head: 'HEAD', base: 'stable' }))
    .toEqual({ text: t('scmComparison.scope.againstBase', { base: 'stable' }), mono: true });
  // A base given as a commit id reads short too, in the page's facts and in the tester's report.
  const base = `2ab7115${'b'.repeat(33)}`;
  expect(reviewSubjectFact('comparison', { kind: 'branch', head: 'HEAD', base }))
    .toEqual({ text: t('scmComparison.scope.againstBase', { base: '2ab7115' }), mono: true });
  expect(reviewSubjectFact('comparison', { kind: 'branch', head: `04996b5${'a'.repeat(33)}`, base }))
    .toEqual({ text: t('scmComparison.scope.branch', { head: '04996b5', base: '2ab7115' }), mono: true });
  // A comparison with no refs (a working tree, a Session, no recorded comparison) says nothing: its mark and title say the
  // kind, and the generic "Changes" would lead the facts line (J5 N7). The whole repository keeps its word.
  expect(reviewSubjectFact('comparison', { kind: 'workingTree' })).toBeNull();
  expect(reviewSubjectFact('comparison', undefined)).toBeNull();
  expect(reviewSubjectFact('repository', undefined)).toEqual({ text: t('reviewWalkthrough.collection.subjectRepository'), mono: false });
});
