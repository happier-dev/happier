import { describe, expect, it, vi } from 'vitest';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';

import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import type { AccountTriggerRow } from '@/components/workflows/triggers/accountTriggerRows';

vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);

const { projectComingUp, projectBotPausePreview } = await import('./SessionWorkComingUp');

/** A trigger row as the Automations owner projects it, with its last Run as the attachment carries it. */
function row(
  id: string,
  overrides: Partial<AccountTriggerRow> = {},
  lastRunState?: 'failed' | 'succeeded',
): AccountTriggerRow {
  const run =
    lastRunState === undefined
      ? null
      : createWorkflowRunSummaryFixture({
          id: `run-${id}`,
          state: lastRunState,
          finishedAt: '2026-09-08T10:10:00.000Z',
        });
  return {
    automationId: id,
    triggerId: null,
    title: `When ${id}`,
    glyph: 'timer',
    subtitle: `Runs ${id}`,
    off: false,
    ...(run
      ? {
          attachment: {
            automationId: id,
            workflowDefinitionId: null,
            triggerId: AutomationTriggerIdSchema.parse(`${id}-trigger`),
            relation: 'context',
            enabled: !overrides.off,
            revision: 1,
            setUpBy: { accountId: 'account', displayName: 'Owner' },
            summary: { kind: 'ciFailed' },
            lastRun: {
              id: run.id,
              state: run.state,
              workflowCustodyState: run.workflowCustodyState,
              attentionRequired: run.attentionRequired,
              failureUnseen: run.failureUnseen,
              invocationAttentionRequired: run.invocationAttentionRequired,
              createdAt: run.createdAt,
              startedAt: run.createdAt,
            },
          },
        }
      : {}),
    ...overrides,
  };
}

describe('Work › Coming up (read-only automations preview)', () => {
  it('keeps a failed automation listed while healthy ones are cut, pointing it at the failed Run', () => {
    const preview = projectComingUp([
      row('spent', {
        attachment: {
          automationId: 'spent',
          workflowDefinitionId: null,
          triggerId: AutomationTriggerIdSchema.parse('once'),
          relation: 'context',
          enabled: true,
          revision: 1,
          setUpBy: { accountId: 'account', displayName: 'Owner' },
          summary: { kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1 }, remainingOccurrences: 0, nextRunAt: null },
          lastRun: row('spent', {}, 'succeeded').attachment?.lastRun ?? null,
        },
      }),
      row('a'),
      row('b', {}, 'succeeded'),
      row('c'),
      row('d'),
      row('e'),
      row('broken', { off: true }, 'failed'),
    ]);
    expect(preview.listed.map((entry) => entry.row.automationId)).toEqual([
      'broken',
      'a',
      'b',
      'c',
    ]);
    expect(preview.listed[0]!.failedRunId).toBe('run-broken');
    expect(
      preview.listed.slice(1).every((entry) => entry.failedRunId === null),
    ).toBe(true);
    expect(preview.hidden).toBe(2);
    expect(preview.failedCount).toBe(1);
    expect(preview.enabledCount).toBe(6);
  });

  it('lists only automations that will run: off and gone ones stay in Info', () => {
    const preview = projectComingUp([
      row('off', { off: true }),
      row('gone', { sourceGone: true }),
      row('on'),
    ]);
    expect(preview.listed.map((entry) => entry.row.automationId)).toEqual([
      'on',
    ]);
    expect(preview.hidden).toBe(0);
  });
});

describe('Pause Bot preview', () => {
  it('only holds automatic starts scoped to this Bot and preserves independent holds and admitted work', () => {
    const trigger = { id: 'monthly', revision: 1, createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null,
      kind: 'schedule', enabled: true, schedule: { kind: 'cron', scheduleExpr: '0 9 1 * *', everyMs: null, timezone: 'Europe/Berlin' },
      nextRunAt: 1_800_000_000_000 };
    const automation = { automationId: 'report', scopeSessionId: 'bot-session', revision: 1, enabled: true, health: 'available',
      name: 'Monthly report', triggers: [trigger, { ...trigger, id: 'off', enabled: false }] };
    const sets = [
      WorkflowTriggerSetV1Schema.parse(automation),
      WorkflowTriggerSetV1Schema.parse({ ...automation, automationId: 'other', scopeSessionId: 'other-session' }),
      WorkflowTriggerSetV1Schema.parse({ ...automation, automationId: 'disabled', enabled: false, triggers: [trigger] }),
    ];
    const active = createWorkflowRunSummaryFixture({ id: 'active' });
    const waiting = createWorkflowRunSummaryFixture({ id: 'waiting', state: 'queued' });
    const finished = createWorkflowRunSummaryFixture({ id: 'finished', state: 'succeeded', finishedAt: '2026-09-10T10:00:00.000Z' });
    const job = { address: { ownerAccountId: 'nora', taskId: 'job' }, title: 'Held job',
      heldBySpendingLimit: true, pause: 'held' } as const;
    expect(projectBotPausePreview({ sessionId: 'bot-session', triggerSets: sets, runs: [active, waiting, finished], taskPauses: [job] }))
      .toEqual({
        affectedTriggers: [{ set: sets[0], trigger: sets[0]!.triggers[0] }],
        independentOffTriggers: [
          { set: sets[0], trigger: sets[0]!.triggers[1] },
          { set: sets[2], trigger: sets[2]!.triggers[0] },
        ],
        admittedRuns: [active, waiting],
        independentTaskHolds: [job],
      });
  });
});
