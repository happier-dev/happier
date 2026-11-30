import type { LocalActivityItemForm } from '@happier-dev/protocol/activity/live/remoteUpdates';

import type { ActivityAttentionItem } from '@/activity/attention/activityAttentionTypes';
import type { WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { t } from '@/text';

/**
 * The "Quiet forms" grammar, one form per kind of work, held on every surface that draws items in TypeScript
 * (the desktop notch). The native island and widgets draw the same grammar in SwiftUI
 * (`apps/ui/widgets/native/HappierActivityDesign.swift`, `ActivityForm`) from the same snapshot facts and the same
 * words, which `liveActivityStrings.test.ts` keeps equal to `LiveActivity.xcstrings`.
 *
 * Filled = done or running, half = current, hollow = waiting on you, crossed = failed, faint = ahead or stalled.
 * The grammar reads without hue: amber is only the needs-you dot and the wait; rose only a failure.
 */
export type ActivityNodeState =
  | 'done'
  | 'current'
  | 'held'
  | 'failed'
  | 'ahead';

export type ActivityItemForm =
  | Readonly<{
      kind: 'rail';
      states: readonly ActivityNodeState[];
      names: readonly (string | null)[];
      position: number;
      words: string;
    }>
  | Readonly<{
      kind: 'seal';
      owed: boolean;
      stamped: boolean;
      findings: number;
      blocking: number;
      words: string | null;
    }>
  | Readonly<{
      kind: 'queue';
      outstanding: number | null;
      countLabel: string | null;
      tail: readonly string[];
      words: string | null;
    }>
  | Readonly<{
      kind: 'branch';
      nodes: readonly ActivityNodeState[];
      waiting: boolean;
      stalled: boolean;
      words: null;
    }>;

type ActivityPhase = 'needs_you' | 'working' | 'finished' | 'failed' | 'idle';

export type ActivityItemFormInput = LocalActivityItemForm &
  Readonly<{
    glyph: ActivityAttentionItem['glyph'];
    workStatus: Pick<WorkStatusPresentation, 'bucket' | 'tone'> & Partial<Pick<WorkStatusPresentation, 'state'>>;
    progress?: Readonly<{ completed: number; total: number }>;
  }>;

function readPhase(status: ActivityItemFormInput['workStatus']): ActivityPhase {
  if (status.bucket === 'needs_you') return 'needs_you';
  // A failure the person has already seen leaves the danger tone, but the Run still failed at its step.
  if (status.tone === 'danger' || status.state === 'failed') return 'failed';
  if (status.bucket === 'working' || status.bucket === 'finished')
    return status.bucket;
  return 'idle';
}

/** A branch draws one node per subagent, up to six, as the island's orbit does. */
const BRANCH_LIMIT = 6;

function resolveRail(
  input: ActivityItemFormInput,
  phase: ActivityPhase,
): ActivityItemForm | null {
  const facts = input.workflow;
  const names = facts?.stepNames ?? [];
  const count = names.length > 0 ? names.length : (input.progress?.total ?? 0);
  if (count <= 0) return null;
  const current = Math.min(
    Math.max(facts?.currentStepIndex ?? input.progress?.completed ?? 0, 0),
    count - 1,
  );
  const held = facts?.heldStepIndex ?? (phase === 'needs_you' ? current : null);
  const failed =
    facts?.failedStepIndex ?? (phase === 'failed' ? current : null);
  const states = Array.from(
    { length: count },
    (_, index): ActivityNodeState => {
      if (phase === 'finished') return 'done';
      if (index === failed) return 'failed';
      if (index === held) return 'held';
      if (index < current) return 'done';
      return index === current ? 'current' : 'ahead';
    },
  );
  const position = phase === 'finished' ? count : Math.min(current + 1, count);
  return {
    kind: 'rail',
    states,
    position,
    names: names.length > 0 ? names : Array.from({ length: count }, () => null),
    words: t('settingsNotifications.activitySurfaces.items.stepOf', {
      current: position,
      total: count,
    }),
  };
}

function resolveSeal(
  input: ActivityItemFormInput,
  phase: ActivityPhase,
): ActivityItemForm {
  const severities = input.review?.findingsBySeverity ?? {};
  // The Review owner counts blockers; an older notice without the count falls back to its blocker severity.
  const blocking = input.review?.blockingCount ?? severities.blocker ?? 0;
  const findings = Math.max(
    Object.values(severities).reduce((sum, value) => sum + (value ?? 0), 0),
    blocking,
  );
  const owed = input.review?.verdictOwed ?? phase === 'needs_you';
  const words =
    findings <= 0
      ? null
      : blocking > 0
        ? t('settingsNotifications.activitySurfaces.items.findingsBlocking', {
            count: findings,
            blocking,
          })
        : t('settingsNotifications.activitySurfaces.items.findings', {
            count: findings,
          });
  return {
    kind: 'seal',
    owed,
    stamped: !owed && input.review?.result === 'settled',
    findings,
    blocking,
    words,
  };
}

function resolveQueue(input: ActivityItemFormInput): ActivityItemForm {
  const outstanding = input.triage?.outstanding ?? null;
  const partial = input.triage?.partial === true;
  return {
    kind: 'queue',
    outstanding,
    countLabel:
      outstanding === null
        ? null
        : partial
          ? `${outstanding}+`
          : String(outstanding),
    tail: (input.triage?.tailTitles ?? []).slice(0, 2),
    words:
      outstanding === null
        ? null
        : partial
          ? t('settingsNotifications.activitySurfaces.items.queuePartial', {
              count: outstanding,
            })
          : t('settingsNotifications.activitySurfaces.items.queue', {
              count: outstanding,
            }),
  };
}

function resolveBranch(
  run: NonNullable<LocalActivityItemForm['executionRun']>,
  phase: ActivityPhase,
): ActivityItemForm {
  const stalled = run.stalled === true;
  const waiting = run.waiting === true || phase === 'needs_you';
  const nodes: ActivityNodeState[] = run.children?.length
    ? run.children
        .slice(0, BRANCH_LIMIT)
        .map((child) =>
          child.state === 'done'
            ? 'done'
            : child.state === 'waiting'
              ? 'held'
              : child.state === 'stalled'
                ? 'ahead'
                : 'current',
        )
    : [
        ...Array.from(
          {
            length:
              Math.min(Math.max(run.subagentCount ?? 1, 1), BRANCH_LIMIT) - 1,
          },
          () => 'current' as const,
        ),
        waiting ? 'held' : stalled ? 'ahead' : 'current',
      ];
  return { kind: 'branch', nodes, waiting, stalled, words: null };
}

/** An item's one form from its facts. A Workflow without step facts falls back to its progress total. */
export function resolveActivityItemForm(
  input: ActivityItemFormInput,
): ActivityItemForm | null {
  const phase = readPhase(input.workStatus);
  if (input.executionRun) return resolveBranch(input.executionRun, phase);
  switch (input.glyph) {
    case 'workflow':
      return resolveRail(input, phase);
    case 'review':
      return resolveSeal(input, phase);
    case 'triage':
      return resolveQueue(input);
  }
}

/** A Session's background runs, drawn as the branch under its row. */
export function resolveActivityExecutionRunBranch(
  run: LocalActivityItemForm['executionRun'] | undefined,
  needsYou: boolean,
): Extract<ActivityItemForm, { kind: 'branch' }> | null {
  if (!run || !(run.children?.length || run.subagentCount)) return null;
  return resolveBranch(run, needsYou ? 'needs_you' : 'working') as Extract<
    ActivityItemForm,
    { kind: 'branch' }
  >;
}

/**
 * What an item says when its content is withheld (status only): the kind's own sentence, or a counted queue's depth,
 * so the level reads as deliberate, not empty.
 */
export function resolveActivityItemHeadline(
  glyph: ActivityAttentionItem['glyph'],
  form: ActivityItemForm | null,
): string {
  if (form?.kind === 'queue' && form.words) return form.words;
  if (form?.kind === 'branch')
    return t('settingsNotifications.activitySurfaces.items.heroExecutionRun');
  switch (glyph) {
    case 'workflow':
      return t('settingsNotifications.activitySurfaces.items.heroWorkflow');
    case 'review':
      return t('settingsNotifications.activitySurfaces.items.heroReview');
    case 'triage':
      return t('settingsNotifications.activitySurfaces.items.heroTriage');
  }
}

/** Joins a line's parts with the island's separator and starts it as a sentence. */
export function formatActivitySentence(
  parts: readonly (string | null | undefined)[],
): string {
  const line = parts
    .filter((part): part is string => Boolean(part))
    .join(' · ');
  return line.length > 0
    ? line.charAt(0).toLocaleUpperCase() + line.slice(1)
    : '';
}
