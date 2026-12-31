import * as React from 'react';
import { readTriageTaskDueV1 } from './taskDue.js';
export { readTriageTaskDueV1 } from './taskDue.js';
import { Avatar, ProgressRing, Row, Text, useAccountActorName, type CollectionAnatomy, type PluginTranslate } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1, TriageEntryRelationsV1 } from '@happier-dev/triage-protocol/v1';
import { readTriageUnseenTaskWaitLabelV1 } from '../detail/job/jobWords.js';
import type { TodoReadinessV1 } from '@happier-dev/plugin-sdk/protocol';
import { TriageTaskStatusLabel } from '../detail/taskFields.js';
import { readTriageIssueWorkLabelV1, type TriageListItemV1 } from './sections.js';

function TaskOwner({ item, text, personName }: Readonly<{ item: TriageListItemV1; text: PluginTranslate; personName?: ReadonlyMap<string, string> | undefined }>) {
  const self = useAccountActorName({ kind: 'self' });
  const task = item.task;
  // A Task saves whose it is by Account: another person's name comes from the people directory, as on the Task's page.
  const owner = task?.assigneeLabel === undefined && task?.assigneeAccountId !== undefined
    ? personName?.get(task.assigneeAccountId) : task?.assigneeLabel;
  const label = item.task?.assignedToViewer === true ? self
    : owner === null ? text('plugins.triage.tasks.unassigned', 'Unassigned') : owner;
  // An owner this read could not say leaves the cell blank, as every empty cell is (Collection, owner 2026-12-01 D12).
  if (label === undefined) return null;
  // Nobody owning a task is the common case, so it stays quieter than a name: the column reads as who, not as a
  // repeated word.
  const name = <Text variant="meta" tone={owner === null ? 'muted' : 'secondary'} value={label} numberOfLines={1} />;
  // A person is drawn with their mark from Happier's one avatar owner (lab `tasks-everyone`); nobody has none.
  return item.task?.assignedToViewer === true || typeof owner === 'string'
    ? <Row gap="xsmall" align="center"><Avatar name={label} accountId={item.task?.assigneeAccountId} size="small" />{name}</Row> : name;
}

/**
 * The lens declares its fields; Collection owns their responsive placement (lab `tasks-*`):
 * - Mine: Status · Where · Agent · Progress · Due;
 * - Agents: Status · Agent, widened to what its Session is about, · Where (Progress and Due step back);
 * - Everyone: Status · Owner · Where · Agent · Due (Owner replaces Progress).
 */
export function createTriageTaskColumnsV1(input: Readonly<{
  audience: 'mine' | 'agents' | 'everyone';
  locale: string;
  text: PluginTranslate;
  /** The Agents lens' wide agent cell. */
  renderAgent: NonNullable<CollectionAnatomy<TriageListItemV1>['agent']>;
  /** A blocker's short name when the list holds it ("OPS-1170"), else `null`. */
  blockerName?: (blocker: TriageEntryRefV1) => string | null;
  /** The people the source could only say by Account. */
  personName?: ReadonlyMap<string, string> | undefined;
}>): NonNullable<CollectionAnatomy<TriageListItemV1>['fields']> {
  const { audience, locale, text, blockerName } = input;
  type Field = NonNullable<CollectionAnatomy<TriageListItemV1>['fields']>[number];
  const status: Field = {
    key: 'status', title: text('plugins.triage.tasks.column.status', 'Status'), leading: true, minWidth: 104, priority: 3,
    render: item => {
      const status = <TriageTaskStatusLabel entryRef={item.row.entryRef} statusLabel={item.task?.statusLabel ?? null} />;
      const outcome = readTriageIssueWorkLabelV1(item.issueWork?.outcome, text);
      return outcome === null ? status : <Row gap="xsmall" align="center">{status}<Text variant="meta" tone="muted" value={`· ${outcome}`} numberOfLines={1} /></Row>;
    },
  };
  if (audience === 'agents') return [status, {
    key: 'agent', title: text('plugins.triage.surface.column.agent', 'Agent'), leading: true, minWidth: 224, priority: 3,
    render: input.renderAgent,
  }];
  const due: Field = {
    key: 'due', title: text('plugins.triage.tasks.column.due', 'Due'), minWidth: 96, priority: 1,
    render: item => {
      const read = item.task == null ? null : readTriageTaskDueV1(item.task.dueDate, item.task.category, locale, Date.now(), text);
      return read === null ? null : <Text variant="meta" tone={read.tone ?? 'secondary'} value={read.label} numberOfLines={1} />;
    },
  };
  if (audience === 'everyone') return [status, {
    key: 'owner', title: text('plugins.triage.tasks.column.owner', 'Owner'), leading: true, minWidth: 120, priority: 2,
    render: (item: TriageListItemV1) => <TaskOwner item={item} text={text} personName={input.personName} />,
  }, due];
  return [status, {
    key: 'progress', title: text('plugins.triage.tasks.column.progress', 'Progress'), minWidth: 120, priority: 2,
    render: (item: TriageListItemV1) => {
      const progress = readTriageTaskProgressV1(item.task?.relations ?? null, text, blockerName, item.task?.readiness,
        { taskId: item.row.entryRef.entryId, working: item.task?.category === 'started' || item.agent?.kind === 'working' });
      if (progress === null) return null;
      const words = <Text variant="meta" tone="secondary" value={progress.label} numberOfLines={1} />;
      return progress.done === undefined ? words
        : <Row gap="xsmall" align="center"><ProgressRing completed={progress.done.completed} total={progress.done.total} />{words}</Row>;
    },
  }, due];
}

/**
 * The task list row's one trailing fact on a phone, where the table's Agent, Progress and Due columns have no room
 * (lab `tasks` phone): an agent asking for you leads, then a due date that is today or past, then Blocked, then an
 * agent at work. A quiet task says nothing there.
 */
export function createTriageTaskListFactV1(input: Readonly<{
  locale: string;
  text: PluginTranslate;
  renderAgent: NonNullable<CollectionAnatomy<TriageListItemV1>['agent']>;
  /** Whether the agent has a state to say, from the row badge's owner (`readTriageAgentBadgeV1`); history does not. */
  agentSpeaks: (agent: NonNullable<TriageListItemV1['agent']>) => boolean;
}>): (item: TriageListItemV1) => React.ReactNode {
  const { locale, text } = input;
  return (item) => {
    if (item.task?.stoppedWord !== undefined || (item.agent !== null && item.agent.tone !== 'neutral')) return input.renderAgent(item);
    const due = item.task == null ? null : readTriageTaskDueV1(item.task.dueDate, item.task.category, locale, Date.now(), text);
    if (due?.tone != null) return <Text variant="meta" tone={due.tone} value={due.label} numberOfLines={1} />;
    const blocker = readTriageTaskBlockerLabelV1(text, item.task?.readiness, null,
      { taskId: item.row.entryRef.entryId, working: item.task?.category === 'started' || item.agent?.kind === 'working' });
    if (blocker !== null) {
      return <Text variant="meta" tone="secondary" value={blocker} numberOfLines={1} />;
    }
    // Otherwise the agent's state, as the lab ends a task's line ("Working", "Finished"); history (offline, archived)
    // says nothing.
    return item.agent !== null && input.agentSpeaks(item.agent) ? input.renderAgent(item) : null;
  };
}

/** A task's relation hint: what it says, and the share of sub-tasks done when the source counted them. */
export type TriageTaskProgressV1 = Readonly<{ label: string; done?: Readonly<{ completed: number; total: number }> }>;

/** The row's own Task: its own pause always shows, and one it inherits gives way to work still under way. */
export type TriageTaskPauseReaderV1 = Readonly<{ taskId: string; working: boolean }>;

export function readTriageTaskBlockerLabelV1(text: PluginTranslate, readiness: TodoReadinessV1 | undefined, name?: string | null,
  self?: TriageTaskPauseReaderV1): string | null {
  if (readiness?.ready !== false) return null;
  if (readiness.reason === 'on_hold') {
    return self?.working === true && readiness.taskId !== self.taskId ? null : text('plugins.triage.tasks.progress.paused', 'Paused');
  }
  if (readiness.reason === 'blocker_unreadable') return readTriageUnseenTaskWaitLabelV1(text);
  if (readiness.reason !== 'blocker_not_terminal') return null;
  return name ? text('plugins.triage.tasks.progress.blockedBy', 'Blocked by {name}', { name })
    : text('plugins.triage.tasks.progress.blocked', 'Blocked');
}

/**
 * Readiness supplies the blocker fact. A name is definite only when the Task has one blocker.
 */
export function readTriageTaskProgressV1(
  relations: TriageEntryRelationsV1 | null,
  text: PluginTranslate,
  nameOf?: (blocker: TriageEntryRefV1) => string | null,
  readiness?: TodoReadinessV1,
  self?: TriageTaskPauseReaderV1,
): TriageTaskProgressV1 | null {
  const blockers = relations?.blockedBy;
  const name = readiness?.ready === false && readiness.reason === 'blocker_not_terminal' && blockers?.length === 1
    ? nameOf?.(blockers[0]!) : undefined;
  const blocker = readTriageTaskBlockerLabelV1(text, readiness, name, self);
  const children = relations?.children;
  // A paused job keeps its ring: what is done goes on being true.
  if (blocker !== null) return { label: blocker, ...(readiness?.ready === false && readiness.reason === 'on_hold'
    && children?.completed !== undefined && children.total > 0 ? { done: { completed: children.completed, total: children.total } } : {}) };
  if (relations === null) return null;
  // A count of only the listed children, without their completeness, is not the job's total.
  const countKnown = children?.completed !== undefined || children?.complete === true || children?.entries?.length !== children?.total;
  if (children !== undefined && children.total > 0 && countKnown) {
    return children.completed === undefined
      ? { label: children.total === 1 ? text('plugins.triage.tasks.progress.subtasks.one', '1 sub-task')
        : text('plugins.triage.tasks.progress.subtasks', '{total} sub-tasks', { total: children.total }) }
      : { label: text('plugins.triage.tasks.relations.done', '{completed} of {total} done', { completed: children.completed, total: children.total }),
        done: { completed: children.completed, total: children.total } };
  }
  if (relations.parent !== undefined) return { label: text('plugins.triage.tasks.progress.subtask', 'Sub-task') };
  return null;
}
