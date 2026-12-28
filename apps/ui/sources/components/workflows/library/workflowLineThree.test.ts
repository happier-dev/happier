import { isValidElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDefinitionListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { createWorkflowAutomationLastRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { formatRelativeTimeShort } from '@/utils/time/formatShortRelativeTime';
import { WorkflowTriggerSetV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});

const { projectWorkflowLibraryRecords } =
  await import('./workflowLibraryCollection');
const { buildWorkflowLibraryFields, readWorkflowLibraryRowFacts, readWorkflowLineThree } =
  await import('./workflowLibraryCells');

const NOW = Date.UTC(2026, 10, 20, 12, 0, 0);
const ALL = { steps: true, nextRun: true, lastRun: true };
const schedule = {
  kind: 'schedule',
  enabled: true,
  remainingOccurrences: null,
  schedule: {
    kind: 'interval',
    scheduleExpr: null,
    everyMs: 3_600_000,
    timezone: null,
  },
};
const turnEnds = {
  kind: 'sessionLifecycle',
  enabled: true,
  events: ['parentTurnCompleted'],
};

/** A saved Workflow as the definition list returns it, projected by the library owner. */
function savedRow(
  overrides: Readonly<{
    triggers: readonly unknown[];
    nextRunAt: number | null;
  }>,
) {
  const { definitions } = WorkflowDefinitionListResultV1Schema.parse({
    definitions: [
      {
        kind: 'workflow-definition.v1',
        definitionId: '10000000-0000-4000-8000-000000000039',
        revision: { headerVersion: 1, bodyVersion: 1 },
        metadata: { title: 'Line three' },
        ownerAccountId: 'account-a',
        access: 'owner',
        contentStatus: 'available',
        stepCount: 2,
        ...overrides,
      },
    ],
  });
  const [row] = projectWorkflowLibraryRecords({
    definitions: { library: definitions, sharedWithYou: [] },
    accountTriggers: [],
    summaries: null,
    automationSummaries: null,
  });
  return row!;
}
it('keeps the standalone trigger clause when its Library row is Off', () => {
  const accountTrigger = WorkflowTriggerSetV1Schema.parse({ automationId: 'standalone', revision: 1, enabled: false,
    health: 'available', target: { kind: 'inline', definition: { version: 1, inputs: [], blocks: [
      { kind: 'action', id: 'notify', actionId: 'notifications.notify_me',
        input: { message: { kind: 'literal', value: 'Review ready' } } },
    ] } },
    triggers: [{ kind: 'action', id: 'before', revision: 1, enabled: false, createdAt: 1, updatedAt: 1,
      phase: 'before', mode: 'wait', actionIds: ['machines.command.run'] }],
  });
  const [row] = projectWorkflowLibraryRecords({ definitions: { library: [], sharedWithYou: [] }, accountTriggers: [accountTrigger],
    summaries: null, automationSummaries: null });
  const state = readWorkflowLibraryRowFacts(row!);
  expect(state).toMatchObject({ state: 'off', triggerLine: row!.triggerSummary });
  expect(state.triggerLine).toContain('workflows.triggers.link.beforeAction');
  expect(state.triggerLine).not.toContain('workflows.triggers.row.off');
});

it.each([
  { what: 'an unseen failure', run: { state: 'failed', failureUnseen: true, attentionRequired: true }, cell: 'failed', needsYou: false },
  { what: 'a waiting question', run: { state: 'waiting_for_review', invocationAttentionRequired: true, attentionRequired: true },
    cell: 'needsYou', needsYou: true },
] as const)('shows $what of a standalone trigger in its strip', ({ run, cell, needsYou }) => {
  const accountTrigger = WorkflowTriggerSetV1Schema.parse({ automationId: 'standalone', revision: 1, enabled: true, health: 'available',
    triggers: [{ ...schedule, id: 'hourly', revision: 1, createdAt: 1, updatedAt: 1, triggerDefinitionEnvelope: null, nextRunAt: null }] });
  const lastRun = createWorkflowAutomationLastRunSummaryFixture({ id: 'last-run', ...run });
  const [row] = projectWorkflowLibraryRecords({ definitions: { library: [], sharedWithYou: [] }, accountTriggers: [accountTrigger],
    summaries: null, automationSummaries: new Map([['standalone', { automationId: accountTrigger.automationId, lastRun }]]) });
  const facts = readWorkflowLibraryRowFacts(row!);
  expect(facts.strip?.cells.at(-1)).toEqual({ kind: cell, runId: 'last-run' });
  expect(facts).toMatchObject({ state: needsYou ? 'needsYou' : null, needsYouRunId: needsYou ? 'last-run' : null });
});

it('keeps the complete missed trigger text and hides trigger copy while queued', () => {
  const triggerLine = 'Missed on Nov 26, 10:52 AM';
  const row = savedRow({ triggers: [schedule], nextRunAt: null });
  const facts = { ...readWorkflowLibraryRowFacts(row), triggerLine };
  const field = buildWorkflowLibraryFields(() => facts, () => {}).find(field => field.key === 'trigger');
  const cell = field?.render(row);
  if (!isValidElement<{ children: string }>(cell)) {
    throw new Error('Expected a Table trigger cell');
  }
  expect(cell.props.children).toBe(triggerLine);
  const queuedField = buildWorkflowLibraryFields(() => ({ ...facts, state: 'queued' }), () => {}).find(field => field.key === 'trigger');
  expect(queuedField?.render(row)).toBeNull();
});

it('shows only the age under the Last run table heading and keeps the fuller row phrase', () => {
  const row = savedRow({ triggers: [], nextRunAt: null });
  const lastRunAt = NOW - 5_400_000;
  const facts = { ...readWorkflowLibraryRowFacts(row), lastRunAt };
  const field = buildWorkflowLibraryFields(() => facts, () => {}).find(column => column.key === 'lastRun');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW);
  try {
    const age = formatRelativeTimeShort(lastRunAt, NOW);
    expect(field?.render(row)).toBe(age);
    expect(readWorkflowLineThree(row, facts, ALL, NOW).end).toContain('workflows.destination.lastRunStandalone');
  } finally {
    clock.mockRestore();
  }
});

const lineThree = (row: ReturnType<typeof savedRow>, details = ALL) =>
  readWorkflowLineThree(row, readWorkflowLibraryRowFacts(row), details, NOW);

// F-AUDIT row 39 + UI refinements ruling 12:52Z: Lines 3 reads as the lab's scene 8 "Lines × details" copy.
describe("a Workflow row's Lines 3", () => {
  it('says an event-triggered Workflow runs when it happens, and a schedule with no upcoming run has no next run', () => {
    expect(
      lineThree(savedRow({ triggers: [turnEnds], nextRunAt: null })).start,
    ).toBe(
      'workflows.examples.stepCount(count=2) · workflows.destination.runsWhenItHappens',
    );
    expect(
      lineThree(savedRow({ triggers: [schedule], nextRunAt: null })).start,
    ).toBe('workflows.examples.stepCount(count=2) · automations.list.noNextRun');
    expect(
      lineThree(savedRow({ triggers: [schedule], nextRunAt: NOW + 3_600_000 }))
        .start,
    ).toMatch(/^workflows\.examples\.stepCount\(count=2\) · workflows\.triggers\.row\.nextRun\(/);
  });

  it('says nothing about when a manual-only Workflow runs, and drops what its Row details turn off', () => {
    expect(lineThree(savedRow({ triggers: [], nextRunAt: null })).start).toBe(
      'workflows.examples.stepCount(count=2)',
    );
    expect(
      lineThree(savedRow({ triggers: [turnEnds], nextRunAt: null }), {
        steps: false,
        nextRun: false,
        lastRun: true,
      }),
    ).toEqual({ start: null, end: null });
  });

  it('says an Off Workflow has no next run, even when its triggers are on', () => {
    // An Account workflow whose set is off keeps its triggers enabled; its row facts say Off (live repo-dev 11-20).
    const row = savedRow({ triggers: [turnEnds], nextRunAt: null });
    expect(readWorkflowLineThree(row, { ...readWorkflowLibraryRowFacts(row), state: 'off' }, ALL, NOW).start).toBe(
      'workflows.examples.stepCount(count=2) · automations.list.noNextRun',
    );
  });
});
