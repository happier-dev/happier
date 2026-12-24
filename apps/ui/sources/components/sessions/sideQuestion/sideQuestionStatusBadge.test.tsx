import { describe, expect, it, vi } from 'vitest';

import { resolveSideQuestionStatus } from '@/sync/domains/session/subagents/sideQuestions/sideQuestionStatus';

import {
  buildSideQuestionStatusBadge,
  SIDE_QUESTION_STATUS_BADGE_KEY,
  type SessionSideQuestionAsk,
  type SessionSideQuestionRun,
} from './useSessionSideQuestion';

/**
 * The collapsed chip (lab btw-1129 round 3): one more status item beside the Session's status, named by
 * the question, whose × says what it will do: "Stop and dismiss" while the Run works, "Dismiss" after.
 */
function sideQuestion(
  status: SessionSideQuestionRun['status'],
): SessionSideQuestionRun {
  return {
    kind: 'run',
    run: {
      runId: 'run_1',
      sidechainId: 'subagent_run_side_question_1',
      question: 'Which file owns the draft now?',
    },
    status,
    runState: null,
    controlFailure: null,
    privateAnswer: null,
    open: false,
    openOrigin: 'field',
    setOpen: vi.fn(),
    stop: vi.fn(),
    askAgain: vi.fn(),
    dismiss: vi.fn(async () => {}),
    registerCollapseMotion: vi.fn(() => () => {}),
    addToMessage: vi.fn(),
    promote: vi.fn(),
  };
}

describe('buildSideQuestionStatusBadge', () => {
  it('stands beside the Session status, named by the question, and opens the surface by its key', () => {
    const surface = vi.fn(() => null);
    const badge = buildSideQuestionStatusBadge(
      sideQuestion(resolveSideQuestionStatus({ unread: false }, null)),
      surface,
    );
    expect(badge).toMatchObject({
      key: SIDE_QUESTION_STATUS_BADGE_KEY,
      placement: 'withStatus',
      label: 'Which file owns the draft now?',
    });
    expect(badge.renderPopover).toBe(surface);
  });

  it('names × by what it does: stop first while working, dismiss once settled', () => {
    const working = sideQuestion(
      resolveSideQuestionStatus({ unread: false }, null),
    );
    const workingBadge = buildSideQuestionStatusBadge(working, () => null);
    expect(workingBadge.dismiss?.label).toBe('Stop and dismiss');
    workingBadge.dismiss?.onPress();
    expect(working.dismiss).toHaveBeenCalledTimes(1);

    const settled = buildSideQuestionStatusBadge(
      sideQuestion(
        resolveSideQuestionStatus(
          { unread: true },
          { run: { status: 'succeeded' } as never },
        ),
      ),
      () => null,
    );
    expect(settled.dismiss?.label).toBe('Dismiss');
  });

  it('keeps a chip for the empty question field on bare /btw, so it is reached and dismissed like any side question', () => {
    const asking: SessionSideQuestionAsk = {
      kind: 'ask',
      open: true,
      openOrigin: 'field',
      setOpen: vi.fn(),
      dismiss: vi.fn(async () => {}),
      registerCollapseMotion: vi.fn(() => () => {}),
      ask: vi.fn(async () => {}),
    };
    const badge = buildSideQuestionStatusBadge(asking, () => null);
    expect(badge).toMatchObject({ key: SIDE_QUESTION_STATUS_BADGE_KEY, label: 'Side question' });
    expect(badge.dismiss?.label).toBe('Dismiss');
  });
});
