import { describe, expect, it } from 'vitest';

import {
  resolveActivityItemForm,
  resolveActivityItemHeadline,
} from './activityItemForm';

const waiting = { bucket: 'needs_you', tone: 'attention' } as const;
const running = { bucket: 'working', tone: 'neutral' } as const;

describe('resolveActivityItemForm', () => {
  it('draws a held Workflow as a rail: done filled, the held step hollow, steps ahead faint', () => {
    const form = resolveActivityItemForm({
      glyph: 'workflow',
      workStatus: waiting,
      workflow: {
        stepNames: ['Build', 'Test', 'Docs', 'Deploy', 'Notify'],
        currentStepIndex: 3,
        heldStepIndex: 3,
      },
      progress: { completed: 3, total: 5 },
    });
    expect(form).toMatchObject({
      kind: 'rail',
      states: ['done', 'done', 'done', 'held', 'ahead'],
      position: 4,
    });
    expect(form?.words).toBe('step 4 of 5');
  });

  it('crosses the failed step and never marks a running Run as waiting', () => {
    expect(
      resolveActivityItemForm({
        glyph: 'workflow',
        workStatus: running,
        progress: { completed: 2, total: 5 },
      }),
    ).toMatchObject({ states: ['done', 'done', 'current', 'ahead', 'ahead'] });
    expect(
      resolveActivityItemForm({
        glyph: 'workflow',
        workStatus: { bucket: 'idle', tone: 'danger' },
        workflow: { failedStepIndex: 1, currentStepIndex: 1 },
        progress: { completed: 1, total: 3 },
      }),
    ).toMatchObject({ states: ['done', 'failed', 'ahead'] });
  });

  it('seals an owed Review and says its tally in words', () => {
    const form = resolveActivityItemForm({
      glyph: 'review',
      workStatus: waiting,
      review: {
        verdictOwed: true,
        findingsBySeverity: { blocker: 1, medium: 1, nit: 1 },
        blockingCount: 1,
      },
    });
    expect(form).toMatchObject({
      kind: 'seal',
      owed: true,
      findings: 3,
      blocking: 1,
    });
    expect(form?.words).toBe('3 findings, 1 blocking');
    expect(
      resolveActivityItemForm({
        glyph: 'review',
        workStatus: waiting,
        review: { verdictOwed: true },
      })?.words,
    ).toBeNull();
  });

  it('keeps the tally on a reported Review and only stamps an explicitly settled verdict', () => {
    const review = { verdictOwed: false, result: 'reported', findingsBySeverity: { medium: 4 } } as const;
    const base = { glyph: 'review', workStatus: { bucket: 'finished', tone: 'neutral' }, review } as const;
    expect(resolveActivityItemForm(base)).toMatchObject({ owed: false, stamped: false, findings: 4 });
    expect(resolveActivityItemForm({ ...base, review: { ...review, result: 'settled' } }))
      .toMatchObject({ owed: false, stamped: true, findings: 4 });
  });

  it('counts a Triage queue as a floor when its window is partial, and claims no number without one', () => {
    expect(
      resolveActivityItemForm({
        glyph: 'triage',
        workStatus: waiting,
        triage: { outstanding: 25, partial: true },
      }),
    ).toMatchObject({
      kind: 'queue',
      countLabel: '25+',
      words: '25+ in your queue',
    });
    expect(
      resolveActivityItemForm({ glyph: 'triage', workStatus: waiting }),
    ).toMatchObject({ kind: 'queue', countLabel: null, words: null });
  });

  it('hangs an Execution run as a branch, its waiting child hollow', () => {
    expect(
      resolveActivityItemForm({
        glyph: 'workflow',
        workStatus: waiting,
        executionRun: {
          children: [
            { state: 'done' },
            { state: 'waiting' },
            { state: 'running' },
          ],
        },
      }),
    ).toMatchObject({ kind: 'branch', nodes: ['done', 'held', 'current'] });
  });
});

describe('resolveActivityItemHeadline', () => {
  it('names each kind at status only in the words the island uses', () => {
    expect(resolveActivityItemHeadline('review', null)).toBe(
      'A review needs your verdict',
    );
    expect(resolveActivityItemHeadline('workflow', null)).toBe(
      'A workflow is waiting for your review',
    );
    expect(
      resolveActivityItemHeadline(
        'triage',
        resolveActivityItemForm({
          glyph: 'triage',
          workStatus: waiting,
          triage: { outstanding: 4 },
        }),
      ),
    ).toBe('4 in your queue');
    expect(resolveActivityItemHeadline('triage', null)).toBe(
      'Something in your queue needs you',
    );
  });
});
