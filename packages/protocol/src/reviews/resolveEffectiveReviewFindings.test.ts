import { describe, expect, it } from 'vitest';

import type { ReviewQuestion } from './ReviewQuestion.js';
import type { ReviewFollowUpV1 } from '../messages/structured/reviewFollowUpV1.js';
import { resolveEffectiveReviewFindingFollowUps } from './resolveEffectiveReviewFindings.js';

describe('resolveEffectiveReviewFindingFollowUps questions', () => {
  const runRef = { runId: 'review', callId: 'call', backendId: 'claude' };
  const initialQuestions: ReviewQuestion[] = [
    { id: 'policy', text: 'Which policy applies?', status: 'open' },
    { id: 'other', text: 'Which platform?', status: 'open' },
  ];
  const followUp = (overrides: Partial<ReviewFollowUpV1> = {}): ReviewFollowUpV1 => ({
    parentRunRef: runRef, threadId: 'thread', requestMarkdown: 'Reject zero.', answerMarkdown: 'Understood.',
    replyToQuestionId: 'policy', generatedAtMs: 2,
    questions: [{ ...initialQuestions[0]!, status: 'answered' }], ...overrides,
  });

  it('applies exact-parent question updates in order while retaining unanswered questions', () => {
    const result = resolveEffectiveReviewFindingFollowUps({ runRef, initialFindings: [], initialQuestions,
      followUps: [
        followUp(),
        followUp({ questions: [{ ...initialQuestions[0]!, status: 'superseded' }] }),
        ...['runId', 'callId', 'backendId'].map(field => followUp({
          parentRunRef: { ...runRef, [field]: 'foreign' },
          questions: [{ ...initialQuestions[1]!, status: 'answered' }],
        })),
      ],
    });
    expect(result.questions).toEqual([{ ...initialQuestions[0], status: 'superseded' }, initialQuestions[1]]);
    expect(initialQuestions.map(question => question.status)).toEqual(['open', 'open']);
  });

  it('answers the parent question even when a follow-up supplies no question updates', () => {
    expect(resolveEffectiveReviewFindingFollowUps({ runRef, initialFindings: [], initialQuestions,
      followUps: [followUp({ questions: undefined })],
    }).questions).toEqual([{ ...initialQuestions[0], status: 'answered' }, initialQuestions[1]]);
  });
});
