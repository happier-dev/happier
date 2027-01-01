import type * as React from 'react';
import type { AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import type { ReviewReviewerSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';

import { executableParticipantOptionId } from '@/components/discussions/useExecutableParticipantSections';
import type { ContextualStartComposerBody, ContextualStartSource } from '@/components/sessions/authoring/ContextualStartComposer';
import { participantStartAsKey } from '@/components/sessions/authoring/useParticipantStartAs';
import { retainDeep } from '@/sync/domains/state/structuralSharing';

import { describeReviewTester } from './ReviewTesterOptions';
import { readReviewTesterSizes, type ReviewTryItStep } from './reviewTryItDraft';

/** Choosing a participant that already takes part takes it out again. */
export function toggleReviewParticipant(
  reviewers: readonly ReviewReviewerSelectionV1[],
  selection: AuthoredExecutableParticipantSelectionV1,
): ReviewReviewerSelectionV1[] {
  const has = (reviewer: ReviewReviewerSelectionV1) => reviewer === selection || (reviewer.kind === 'session'
    && selection.kind === 'session' && reviewer.session.serverId === selection.session.serverId
    && reviewer.session.sessionId === selection.session.sessionId)
    || (reviewer.kind === 'agent' && selection.kind === 'agent'
      && participantStartAsKey(reviewer.choice) === participantStartAsKey(selection.choice));
  return reviewers.some(has) ? reviewers.filter(reviewer => !has(reviewer)) : [...reviewers, selection];
}

/** Another setup for the same participant; a tester keeps what it tries the app on. A step can be read anew in between, so its content names it. */
export function replaceReviewTester(
  reviewers: readonly ReviewReviewerSelectionV1[],
  previous: ReviewReviewerSelectionV1,
  next: AuthoredExecutableParticipantSelectionV1,
): ReviewReviewerSelectionV1[] {
  const same = reviewers.indexOf(previous);
  const at = same >= 0 ? same : reviewers.findIndex(reviewer => retainDeep(reviewer, previous) === reviewer);
  return reviewers.map((reviewer, index) => index !== at ? reviewer
    : 'targetIds' in reviewer ? Object.assign({}, next, { targetIds: reviewer.targetIds }) : next);
}

/** A chosen tester's own options hang from its row's line, whatever kind of row it is. */
export function bindReviewTesterRows(
  step: ReviewTryItStep,
  sections: ContextualStartSource['sections'],
  renderOptions: (testerIndex: number) => React.ReactNode,
): Readonly<{
  sections: ContextualStartSource['sections'];
  details: ReadonlyMap<string, () => React.ReactNode>;
  added: React.ComponentProps<typeof ContextualStartComposerBody>['added'];
}> {
  const { reviewers } = step;
  const rows = new Map(reviewers.flatMap((reviewer, index) => {
    const id = reviewer.kind === 'session' || reviewer.kind === 'agent' ? executableParticipantOptionId(reviewer) : null;
    return id ? [[id, index] as const] : [];
  }));
  const line = (index: number, own: string | null | undefined) => describeReviewTester(own, readReviewTesterSizes(step, index));
  const addedPositions = reviewers.flatMap((reviewer, index) => reviewer.kind === 'model' ? [index] : []);
  return {
    sections: rows.size === 0 ? sections : sections.map(entry => entry.section.kind !== 'static' ? entry : { ...entry, section: { ...entry.section,
      options: entry.section.options.map(option => {
        const index = rows.get(option.id);
        return index === undefined ? option : { ...option, subtitle: line(index, option.subtitle) };
      }) } }),
    details: new Map([...rows].map(([id, index]) => [id, () => renderOptions(index)] as const)),
    added: addedPositions.length > 0 ? { line: (at, model) => line(addedPositions[at] ?? 0, model),
      render: at => addedPositions[at] === undefined ? null : renderOptions(addedPositions[at]) } : undefined,
  };
}
