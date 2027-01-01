import type { ReactNode } from 'react';
import type { PluginUiActionBinding } from '@happier-dev/plugin-sdk/ui';
import type {
  PropertyChoice,
  PropertyChoiceDirectory,
  PropertyListItem,
  PropertyNameTones,
  RelationListEntry,
  TaskStatusCategory,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  projectTriageDisplayTextV1,
  triageTaskStatusCategoryV1,
  type TriageEntryRefV1,
  type TriageRowFactV1,
  type TriageTaskFieldChoicesV1,
  type TriageTaskFieldV1,
  type TriageTaskFieldsV1,
} from '@happier-dev/triage-protocol/v1';
import { sameTriageSourceIdentity } from '../../corpus/identity/components.js';
import {
  triageEntryRowKey,
  type TriageListRowV1,
} from '../../projection/listWindow.js';
import { readTriageSelectedObservationV1 } from '../window/selectedObservation.js';
import type { HostTaskShareRef } from '@happier-dev/plugin-ui/hostApi';
import { INTERNAL_TASK_SOURCE_V1, internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1 } from '../../internalTasks/identity.js';
import { internalTaskRef, internalTaskStateV1, type TaskList } from '../../internalTasks/source.js';
import type { TriageTaskDiscussionDirectoryV1 } from './taskDiscussionLink.js';
import type { TriagePluralCountV1 } from '../pluralCount.js';
import { formatTriageDateTime } from '../triageIntlCache.js';

const UTC_MEDIUM_DATE_OPTIONS: Intl.DateTimeFormatOptions = {
  dateStyle: 'medium',
  timeZone: 'UTC',
};

type Text = ReturnType<typeof usePluginTranslation>;

type TaskFieldCommit = Readonly<{ commit(fields: TriageTaskFieldsV1): unknown; action?: never }>
  | Readonly<{ action: Extract<PluginUiActionBinding<TriageTaskFieldsV1>, { action: unknown }>; commit?: never }>;

/** Map a physical editor's value once, for either a local draft or the host-owned edit Action. */
function fieldCommit<Value>(input: Readonly<{
  commit?: (fields: TriageTaskFieldsV1) => unknown;
  action?: Extract<PluginUiActionBinding<TriageTaskFieldsV1>, { action: unknown }>;
}>, fields: (value: Value) => TriageTaskFieldsV1 | null) {
  if (input.action !== undefined) {
    const binding = input.action;
    return { action: { ...binding, prepare(value: Value, options: Parameters<typeof binding.prepare>[1]) {
      const next = fields(value);
      return next === null ? null : binding.prepare(next, options);
    } } };
  }
  return { onCommit(value: Value) {
    const next = fields(value);
    return next === null ? undefined : input.commit?.(next);
  } };
}

/** The fields a task's property list carries; title and notes are its text, blockers its relation list. */
export const TRIAGE_TASK_PROPERTY_FIELDS_V1 = [
  'assigneeIds',
  'labelIds',
  'scopeId',
  'projectId',
  'priority',
  'dueDate',
  'estimate',
  'parent',
  'discussion',
] as const satisfies readonly TriageTaskFieldV1[];

export const TRIAGE_TASK_FIELD_TITLES_V1 = {
  title: 'Title',
  body: 'Notes',
  howTested: 'How it is tested',
  assigneeIds: 'Assignees',
  labelIds: 'Labels',
  scopeId: 'Repository or project',
  projectId: 'Project',
  priority: 'Priority',
  dueDate: 'Due date',
  estimate: 'Estimate',
  parent: 'Parent',
  blockedBy: 'Blocked by',
  discussion: 'Discussion',
} as const satisfies Record<TriageTaskFieldV1, string>;

export function triageTaskFieldTitleV1(
  text: Text,
  field: TriageTaskFieldV1,
): string {
  return text(
    `plugins.triage.tasks.fields.${field}`,
    TRIAGE_TASK_FIELD_TITLES_V1[field],
  );
}

/** An entry the reader can relate this task to, read from the rows the window already holds (no extra read). */
export type TriageTaskRelationCandidateV1 = Readonly<{
  key: string;
  ref: TriageEntryRefV1;
  title: string;
  designation?: string;
  status: TaskStatusCategory | null;
  /** The Task or phase this one is a part of. */
  parentKey?: string;
  /** The provider's last change, used only to offer recent entries first. */
  updatedAtMs?: number;
}>;

export type TriageTaskRelationReadV1 =
  | Readonly<{ kind: 'named'; candidate: TriageTaskRelationCandidateV1; refreshFailed?: boolean }>
  | Readonly<{ kind: 'loading' | 'unavailable' | 'failed' }>;

export function taskRelationReadFailed(read: TriageTaskRelationReadV1 | undefined): boolean {
  return read?.kind === 'failed' || (read?.kind === 'named' && read.refreshFailed === true);
}

type ReadRelatedTask = (ref: TriageEntryRefV1) => TriageTaskRelationReadV1 | undefined;

const closedRelation = (candidate: TriageTaskRelationCandidateV1) =>
  candidate.status === 'completed' || candidate.status === 'canceled';

/**
 * What a relation picker can offer, in the order a person picks by: open entries before finished ones, then the
 * most recently changed first (the window's own order is by status lane, not by what is being worked on now).
 */
export function triageTaskRelationCandidatesV1(
  rows: readonly TriageListRowV1[],
  inventory?: ReadonlyMap<string, TriageTaskRelationCandidateV1>,
): ReadonlyMap<string, TriageTaskRelationCandidateV1> {
  const listed = new Map<string, TriageTaskRelationCandidateV1>();
  for (const row of rows) {
    const observation = readTriageSelectedObservationV1(row)?.observation;
    if (observation === undefined) continue;
    const snapshot = observation.snapshot;
    const key = triageEntryRowKey(row.entryRef);
    listed.set(key, {
      key,
      ref: row.entryRef,
      title: snapshot.title,
      ...(snapshot.designation === undefined
        ? {}
        : { designation: snapshot.designation }),
      status: triageTaskStatusCategoryV1(snapshot.state),
      ...(observation.sourceUpdatedAtMs === undefined ? {} : { updatedAtMs: observation.sourceUpdatedAtMs }),
    });
  }
  for (const [key, candidate] of inventory ?? []) listed.set(key, candidate);
  return new Map([...listed].sort(([, a], [, b]) => Number(closedRelation(a)) - Number(closedRelation(b))
    || (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0)));
}

export function projectTriageTaskInventoryRelationsV1(inventory: TaskList) {
  const viewer = inventory.scope.accountId;
  const candidates = new Map<string, TriageTaskRelationCandidateV1>();
  for (const task of inventory.todos) {
    const ref = internalTaskRef(task.id, task.ownerAccountId ?? viewer, viewer);
    const key = triageEntryRowKey(ref);
    candidates.set(key, { key, ref, title: projectTriageDisplayTextV1(task.title).value || task.id,
      status: triageTaskStatusCategoryV1(internalTaskStateV1(task.state)), updatedAtMs: task.updatedAt,
      ...(task.parentId === undefined ? {} : { parentKey: triageEntryRowKey(internalTaskRef(task.parentId, task.ownerAccountId ?? viewer, viewer)) }) });
  }
  const invalid = new Set(inventory.unavailableTasks?.filter(task => task.reason === 'task_content_invalid')
    .map(task => triageEntryRowKey(internalTaskRef(task.taskId, task.ownerAccountId, viewer))));
  return { candidates, invalid };
}

function describe(
  ref: TriageEntryRefV1,
  candidates: ReadonlyMap<string, TriageTaskRelationCandidateV1>,
  text: Text,
): TriageTaskRelationCandidateV1 {
  const key = triageEntryRowKey(ref);
  return (
    candidates.get(key) ?? {
      key,
      ref,
      status: null,
      title: text(
        'plugins.triage.tasks.relations.unlisted',
        'An entry outside the current list',
      ),
    }
  );
}

/** One relation choice in every relation picker: the title, its designation as the row's trailing fact. */
function choice(candidate: TriageTaskRelationCandidateV1): PropertyChoice {
  return {
    id: candidate.key,
    label: candidate.title,
    ...(candidate.designation === undefined
      ? {}
      : { meta: candidate.designation }),
  };
}

/** A day as the source wrote it (`YYYY-MM-DD`, possibly with a time), read as that calendar day without a timezone. */
function calendarDay(value: string): string | null {
  const day = /^(\d{4}-\d{2}-\d{2})/.exec(value)?.[1];
  return day ?? null;
}

function formatDay(day: string, locale: string | undefined): string {
  const [year, month, date] = day.split('-').map(Number) as [
    number,
    number,
    number,
  ];
  try {
    return formatTriageDateTime(
      locale,
      'utcDateMedium',
      UTC_MEDIUM_DATE_OPTIONS,
      new Date(Date.UTC(year, month - 1, date)),
    );
  } catch {
    return day;
  }
}

export type TriageTaskPropertyInputV1 = Readonly<{
  /** The fields this source accepts here (create or edit), in the source's declaration. */
  fields: readonly TriageTaskFieldV1[];
  /** The exact current values; a field without a value here is not offered (unknown is not empty). */
  values: Readonly<Partial<TriageTaskFieldsV1>>;
  /** Source-projected names for native values. Editors keep the native values. */
  facts?: readonly TriageRowFactV1[];
  /** The task itself, never offered as its own parent or blocker; absent for a draft. */
  self?: TriageEntryRefV1;
  /**
   * The source the task lives in, or (a draft) will be created in: a parent is always from this source. A saved task
   * names it through `self`; a draft has no entry yet, so it names its destination here (delta check 37).
   */
  source?: TriageEntryRefV1['source'];
  candidates: ReadonlyMap<string, TriageTaskRelationCandidateV1>;
  parentChoicesLoading?: boolean;
  /** Undefined for drafts and external sources; null while a saved Task's ancestry is unavailable. */
  readParentKeys?: (() => ReadonlySet<string>) | null;
  readRelated?: ReadRelatedTask;
  /** Display names already resolved by the person owner; native ids remain the editor's values. */
  assigneeLabels?: ReadonlyMap<string, string | null>;
  /** Readable assignment from the source. Null is explicitly unassigned. */
  assigneeLabel?: string | null;
  /** The Agent the task is assigned to, by name, while no person is: a task an Agent has is never said to be nobody's. */
  assignedAgent?: string;
  /** That Agent's own mark. */
  assignedAgentMark?: ReactNode;
  /** The person owner's mark for one assignee's shown name, drawn before it (lab t1: the avatar, then "You"). */
  assigneeFace?: (name: string, accountId?: string) => ReactNode;
  /** The source's own directory for these fields: people and labels are picked from it rather than typed. */
  fieldChoices?: TriageTaskFieldChoicesV1;
  /**
   * Where the assignees come from when the source's read carries no directory: the host's people (a Happier task),
   * or why none can be listed. Absent, the picker says this source's people can't be listed. Never typed names.
   */
  assigneeDirectory?: Readonly<{ choices: readonly PropertyChoice[]; state: PropertyChoiceDirectory }>;
  commitAssignee?: (fields: TriageTaskFieldsV1) => unknown;
  /** The Discussions this task can be linked to; absent, its link is not offered as a property (a draft, another source). */
  discussionDirectory?: TriageTaskDiscussionDirectoryV1;
  finished?: boolean;
  /** The labels' colours, when the source keeps them (personal tasks): chosen in the Labels editor, drawn as each chip's dot. */
  labelTones?: Readonly<{ tones: PropertyNameTones }>;
  text: Text;
  locale?: string;
  busy?: boolean;
}> & TaskFieldCommit;

/** The task's typed properties, one per declared field with a known value; each change commits only its field. */
export function projectTriageTaskPropertiesV1(
  input: TriageTaskPropertyInputV1,
): PropertyListItem[] {
  const { values, text } = input;
  const label = (field: TriageTaskFieldV1) =>
    triageTaskFieldTitleV1(text, field);
  const busy = input.busy === true ? { busy: true } : {};
  const items: PropertyListItem[] = [];
  const source = input.source ?? input.self?.source;
  // Only a Happier Task keeps its people by Account; another source's ids are its own.
  const happier = source !== undefined && sameTriageSourceIdentity(source, INTERNAL_TASK_SOURCE_V1);
  const accountOf = (ids: readonly string[] | undefined) => happier && ids?.length === 1 ? ids[0] : undefined;
  const agentMark = input.assignedAgent === undefined || input.assignedAgentMark === undefined ? {} : { valueLeading: input.assignedAgentMark };
  const unassigned = () => text('plugins.triage.tasks.unassigned', 'Unassigned');
  const labelDirectory = input.labelTones === undefined ? input.fieldChoices?.labelIds : undefined;
  const unknownLabel = labelDirectory === undefined ? '' : text('plugins.triage.sessionLinks.fact.unknown', 'Unknown');
  const labelFact = input.facts?.find(fact => fact.id === 'labels');
  const labelNames = (ids: readonly string[]) => {
    if (ids.length === 0) return null;
    if (labelDirectory !== undefined) {
      const indexed = choiceIndex(labelDirectory);
      return ids.map(id => indexed.get(id)?.label ?? unknownLabel).join(', ');
    }
    // A provider with opaque label IDs projects their names separately. Other providers use the names as IDs.
    return labelFact === undefined ? ids.join(', ') : labelFact.value.kind === 'text' ? labelFact.value.value : null;
  };
  const factName = (id: string, value: string | number | null) => {
    if (value === null || input.facts === undefined) return value === null ? null : String(value);
    const fact = input.facts.find(fact => fact.id === id)?.value;
    return fact?.kind === 'text' ? fact.value : null;
  };
  for (const field of TRIAGE_TASK_PROPERTY_FIELDS_V1) {
    if (!input.fields.includes(field) || !Object.hasOwn(values, field)) {
      // What the source says but offers no edit for here (a view-only task, a pull request): read-only, in the same
      // pill as the editable one.
      if (field === 'assigneeIds' && (input.assigneeLabel !== undefined || input.assignedAgent !== undefined)) {
        items.push({ id: field, label: label(field), value: input.assigneeLabel ?? input.assignedAgent ?? null, clearLabel: unassigned(), icon: 'assigned',
          ...(input.assigneeLabel == null ? agentMark : input.assigneeFace !== undefined
            ? { valueLeading: input.assigneeFace(input.assigneeLabel, accountOf(values.assigneeIds)) } : {}) });
      } else if (field === 'labelIds' && values.labelIds !== undefined) {
        items.push({ id: field, label: label(field), value: labelNames(values.labelIds), icon: 'tag' });
      }
      continue;
    }
    if (field === 'assigneeIds') {
      const current = values.assigneeIds ?? [];
      const nameOf = (id: string) => {
        // Another source's id can be a readable name; a Happier Account id never is.
        const name = input.assigneeLabels?.has(id) ? input.assigneeLabels.get(id) : happier ? null : id;
        return name ?? null;
      };
      const shown = current.flatMap(id => { const name = nameOf(id); return name === null ? [] : [name]; });
      const directory = input.fieldChoices?.assigneeIds;
      const people = directory ?? input.assigneeDirectory?.choices ?? NO_CHOICES;
      const picker = {
        searchable: true,
        // A person the directory no longer lists can still be removed from this task.
        choices: cachedChoiceList(people, current.map(id => `${id}\u0001${nameOf(id) ?? ''}`).join('\u0000'),
          () => {
            const indexed = choiceIndex(people);
            return [...people, ...current.filter(id => !indexed.has(id))
              .map(id => ({ id, label: nameOf(id) ?? text('plugins.triage.tasks.assignees.unnamed', 'Someone') }))]
              .map(choice => ({ ...choice, person: choice.label, ...(happier ? { personAccountId: choice.id } : {}) }));
          }),
        ...(directory !== undefined ? {} : { directory: input.assigneeDirectory?.state ?? { status: 'unavailable' as const,
          unavailableLabel: text('plugins.triage.tasks.assignees.unlisted', 'This source\u2019s people can\u2019t be listed here') } }),
      };
      items.push({
        id: field,
        label: label(field),
        // Unassigned is the unset value's name; people the directory cannot name yet are still someone.
        value: current.length === 0 ? input.assignedAgent ?? null : shown.length === 0 ? text('plugins.triage.tasks.assignees.unnamed', 'Someone') : shown.join(', '),
        clearLabel: unassigned(),
        icon: 'assigned',
        ...(current.length === 0 ? agentMark : shown.length === 1 && input.assigneeFace !== undefined ? { valueLeading: input.assigneeFace(shown[0]!, accountOf(current)) } : {}),
        ...busy,
        editor: happier ? { ...picker, kind: 'choice', value: current[0] ?? null,
          ...fieldCommit(input.commitAssignee === undefined ? input : { commit: input.commitAssignee },
            (next: string | null) => ({ assigneeIds: next === null ? [] : [next] })),
        } : { ...picker, kind: 'choices', value: current,
          ...fieldCommit(input, (next: readonly string[]) => ({ assigneeIds: [...next] })),
        },
      });
    } else if (field === 'labelIds') {
      const current = values.labelIds ?? [];
      items.push({
        id: field,
        label: label(field),
        value: labelNames(current),
        icon: 'tag',
        ...busy,
        // A label's colour is kept on the name, so personal task labels stay typed names with their colours.
        editor: labelDirectory !== undefined ? {
          kind: 'choices',
          searchable: true,
          value: current,
          // A label the directory no longer lists can still be removed from this task. The closed chips name only the
          // chosen labels, through the directory's id lookup; the whole list is read when the picker opens (round-9 P2 #1).
          choices: cachedChoiceList(labelDirectory, [unknownLabel, ...current].join('\u0000'),
            () => {
              const indexed = choiceIndex(labelDirectory);
              return [...labelDirectory, ...current.filter(id => !indexed.has(id))
                .map(id => ({ id, label: unknownLabel }))];
            },
            id => choiceIndex(labelDirectory).get(id) ?? (current.includes(id) ? { id, label: unknownLabel } : undefined)),
          chips: true,
          ...fieldCommit(input, (next: readonly string[]) => ({ labelIds: [...next] })),
        } : {
          kind: 'list',
          value: current,
          ...fieldCommit(input, (next: readonly string[]) => ({ labelIds: [...next] })),
          chips: true,
          ...(input.labelTones !== undefined ? { tones: input.labelTones.tones } : {}),
        },
      });
    } else if (field === 'scopeId') {
      const current = values.scopeId ?? null;
      items.push({
        id: field,
        label: label(field),
        value: current,
        clearable: false,
        ...busy,
        editor: {
          kind: 'text',
          value: current,
          ...fieldCommit(input, (next: string | null) => next === null ? null : { scopeId: next.trim() }),
        },
      });
    } else if (field === 'projectId') {
      const current = values.projectId ?? null;
      items.push({
        id: field,
        label: label(field),
        value: factName('project', current),
        ...busy,
        editor: {
          kind: 'text',
          value: current,
          ...fieldCommit(input, (next: string | null) => ({ projectId: next === null ? null : next.trim() })),
        },
      });
    } else if (field === 'priority') {
      const current = values.priority ?? null;
      items.push({
        id: field,
        label: label(field),
        value: factName('priority', current),
        ...busy,
        editor:
          typeof current === 'string'
            ? {
                kind: 'text',
                value: current,
                ...fieldCommit(input, (next: string | null) => ({ priority: next === null ? null : next.trim() })),
              }
            : {
                kind: 'number',
                value: current,
                integer: true,
                ...fieldCommit(input, (next: number | null) => ({ priority: next })),
              },
      });
    } else if (field === 'estimate') {
      const current = values.estimate ?? null;
      items.push({
        id: field,
        label: label(field),
        value: current === null ? null : String(current),
        ...busy,
        editor: {
          kind: 'number',
          value: current,
          ...fieldCommit(input, (next: number | null) => ({ estimate: next })),
        },
      });
    } else if (field === 'dueDate') {
      const current =
        values.dueDate == null ? null : calendarDay(values.dueDate);
      items.push({
        id: field,
        label: label(field),
        value:
          current === null
            ? (values.dueDate ?? null)
            : formatDay(current, input.locale),
        ...busy,
        editor: {
          kind: 'date',
          value: current,
          ...fieldCommit(input, (next: string | null) => ({ dueDate: next })),
        },
        ...(values.dueDate == null ? {} : { icon: 'calendar' as const }),
      });
    } else if (field === 'parent') {
      const parentRead = values.parent == null ? undefined : input.readRelated?.(values.parent);
      const current = parentRead?.kind === 'named' ? parentRead.candidate
        : values.parent == null ? null : describe(values.parent, input.candidates, text);
      const self =
        input.self === undefined ? null : triageEntryRowKey(input.self);
      // A parent lives in the same source (a Linear issue's parent is a Linear issue). Without a known source nothing is
      // offered: the rule never lapses into "any entry".
      const own = input.self?.source ?? input.source ?? null;
      const allowedParent = (key: string) => key !== self
        && (input.readParentKeys === undefined || input.readParentKeys?.().has(key) === true);
      const internal = own !== null && sameTriageSourceIdentity(own, INTERNAL_TASK_SOURCE_V1);
      const eligible = (candidate: TriageTaskRelationCandidateV1) => allowedParent(candidate.key)
        && own !== null && sameTriageSourceIdentity(candidate.ref.source, own)
        && (!internal || !closedRelation(candidate));
      // Listed only when its picker reads them: a draft re-projects this on every title keystroke (round-8 P2 #1).
      const readChoices = () => {
        const choices = [...input.candidates.values()].filter(eligible);
        if (current !== null && (!internal || allowedParent(current.key))
          && !choices.some((candidate) => candidate.key === current.key)) choices.unshift(current);
        return choices.map(choice);
      };
      items.push({
        id: field,
        label: label(field),
        value:
          current === null
            ? null
            : current.designation === undefined
              ? current.title
              : `${current.designation} ${current.title}`,
        // A rarer property: unset, it waits behind the pills' ⋯ in the draft and the detail alike (polish-1130
        // follow-up c), so the row keeps the lab's few pills beside the verbs.
        behindMore: true,
        ...busy,
        editor: {
          kind: 'choice',
          searchable: true,
          value: current?.key ?? null,
          choices: lazyChoiceList(readChoices),
          ...(input.parentChoicesLoading ? { directory: { status: 'loading' as const } } : {}),
          ...fieldCommit(input, (next: string | null) => {
            if (next === null) return { parent: null };
            if (current !== null && next === current.key) return !internal || allowedParent(next) ? { parent: current.ref } : null;
            const chosen = input.candidates.get(next);
            return chosen === undefined || !eligible(chosen) ? null : { parent: chosen.ref };
          }),
        },
      });
    } else if (field === 'discussion' && input.discussionDirectory !== undefined) {
      const { serverId, title, choices, state } = input.discussionDirectory;
      const current = values.discussion ?? null;
      // One explicit link: choosing another replaces it, and it never gives anybody access.
      const name = title ?? text('plugins.triage.tasks.unnamedDiscussion', 'A Discussion');
      const currentId = current === null ? null : current.serverId === serverId ? current.discussionId : OTHER_HOME_DISCUSSION;
      items.push({
        id: field,
        label: current === null || input.finished ? text('plugins.triage.tasks.linkToDiscussion', 'Link to a Discussion\u2026') : label(field),
        value: current === null ? null : name,
        ...(current === null ? {} : { clearLabel: text('plugins.triage.tasks.unlinkDiscussion', 'Unlink from {discussion}', { discussion: name }) }),
        icon: 'conversations',
        // The title line's "From …" already names it: a second pill would say it twice.
        behindMore: 'always',
        ...busy,
        editor: {
          kind: 'choice',
          searchable: true,
          value: currentId,
          // The linked one stays in the list, so its check is seen, also before the list reaches it.
          choices: cachedChoiceList(choices, `${currentId ?? ''}\u0001${name}`, () => currentId === null || choices.some(item => item.id === currentId)
            ? choices : [{ id: currentId, label: name }, ...choices]),
          directory: state,
          ...fieldCommit(input, (next: string | null) => next === null ? { discussion: null }
            : next === currentId ? null : { discussion: { serverId, discussionId: next } }),
        },
      });
    }
  }
  return items;
}

/** One read-only relation row, using the authorized Task inventory when supplied. */
export function projectTriageTaskRelationEntryV1(
  ref: TriageEntryRefV1,
  candidates: ReadonlyMap<string, TriageTaskRelationCandidateV1>,
  text: Text,
  read?: Extract<TriageTaskRelationReadV1, { kind: 'named' }>,
  open?: (ref: TriageEntryRefV1) => void,
): Omit<RelationListEntry, 'onRemove' | 'removeAction'> {
  const candidate = read?.candidate ?? describe(ref, candidates, text);
  return {
    id: candidate.key,
    title: candidate.title,
    ...(read !== undefined && open !== undefined ? { onOpen: () => open(ref) } : {}),
    ...(candidate.designation === undefined
      ? {}
      : { designation: candidate.designation }),
    ...(candidate.status === null ? {} : { status: candidate.status }),
  };
}

/**
 * What blocks the task, as relation rows. Inventory answers supply display facts without changing picker admission.
 */
export function projectTriageTaskBlockersV1(
  input: Readonly<{
    blockedBy: readonly TriageEntryRefV1[];
    self?: TriageEntryRefV1;
    readRelated?: ReadRelatedTask;
    openRelated?: (ref: TriageEntryRefV1) => void;
    candidates: ReadonlyMap<string, TriageTaskRelationCandidateV1>;
    text: Text;
    pluralCount: TriagePluralCountV1;
  }> & (TaskFieldCommit | Readonly<{ commit?: never; action?: never }>),
): Readonly<{
  entries: RelationListEntry[];
  open: number;
  loading: boolean;
  failed: boolean;
  /**
   * What "Add a blocker" can offer. `count` is known without listing them (whether Add has anything to offer); `read`
   * lists them once, when the picker opens. A chapter without Add never lists them (round-5 re-hunt P2 #1).
   */
  choices: TriageTaskRelationChoicesV1;
  /** What a Task of a job may wait for: no finished Task and none of `never`; one that isn't `near` says where it belongs. */
  choicesInJob(near: ReadonlySet<string>, never: ReadonlySet<string>): TriageTaskRelationChoicesV1;
  add(id: string): unknown;
  addAction?: PluginUiActionBinding<string>;
  /** The same blockers as one property, where they are a value rather than a chapter (a draft before it exists). */
  property(): PropertyListItem;
}> {
  const reads = input.blockedBy.map(ref => input.readRelated?.(ref));
  const current = input.blockedBy.map((ref, index) => {
    const read = reads[index];
    return read?.kind === 'named' ? read.candidate : describe(ref, input.candidates, input.text);
  });
  const held = new Set(current.map((candidate) => candidate.key));
  const self = input.self === undefined ? null : triageEntryRowKey(input.self);
  const offered = (key: string) => key !== self && !held.has(key);
  // The candidates left to offer, listed on the first read only: a picker that never opens never walks the window.
  let listed: TriageTaskRelationCandidateV1[] | null = null;
  const readOffered = () => listed ??= [...input.candidates.values()].filter(candidate => offered(candidate.key));
  let listedChoices: PropertyChoice[] | null = null;
  let propertyChoices: PropertyChoice[] | null = null;
  const unoffered = [...held].filter(key => input.candidates.has(key)).length
    + (self !== null && !held.has(self) && input.candidates.has(self) ? 1 : 0);
  const mutable = input.commit !== undefined || input.action !== undefined;
  const add = fieldCommit(input, (id: string) => {
    const chosen = offered(id) ? input.candidates.get(id) : undefined;
    return chosen === undefined ? null : { blockedBy: [...input.blockedBy, chosen.ref] };
  });
  const isUnseen = (index: number) => {
    const read = reads[index];
    return read === undefined ? !input.candidates.has(current[index]!.key) : read.kind === 'unavailable';
  };
  const unseen = current.filter((_, index) => isUnseen(index)).length;
  const unseenLabel = unseen === 0 ? null : input.pluralCount('tasks.relations.unseenBlockers', unseen,
    { one: '1 blocker you can\u2019t see here', other: '{count} blockers you can\u2019t see here' });
  const named = current.flatMap((candidate, index) => {
    const read = reads[index];
    return read?.kind === 'named' || (read === undefined && input.candidates.has(candidate.key))
      ? [{ candidate, index, read }] : [];
  });
  const removal = (id: string, removes: (index: number) => boolean) => {
    const remove = fieldCommit(input, (_id: string) => ({ blockedBy: input.blockedBy.filter((_, at) => !removes(at)) }));
    return !mutable ? {} : remove.action === undefined
      ? { onRemove: () => remove.onCommit(id) } : { removeAction: remove.action };
  };
  return {
    entries: [
      ...named.map(({ candidate, index, read }) => ({
        ...projectTriageTaskRelationEntryV1(candidate.ref, input.candidates, input.text, read, input.openRelated),
        ...removal(candidate.key, at => at === index),
      })),
      // Taking these away only frees this Task; the Tasks themselves stay as they are.
      ...(unseenLabel === null ? [] : [{ id: '\u0000unseen', title: unseenLabel, unavailable: true,
        ...removal('\u0000unseen', isUnseen) }]),
    ],
    // Nobody read an unseen blocker's status, and it still holds the Task.
    open: unseen + named.filter(({ candidate }) => !closedRelation(candidate)).length,
    loading: reads.some(read => read?.kind === 'loading'),
    failed: reads.some(taskRelationReadFailed),
    choices: { count: input.candidates.size - unoffered, read: () => listedChoices ??= readOffered().map(choice) },
    choicesInJob: (near, never) => ({ count: input.candidates.size - unoffered, read: () => readOffered().flatMap(candidate => {
      if (closedRelation(candidate) || never.has(candidate.key)) return [];
      const place = near.has(candidate.key) || candidate.parentKey === undefined ? undefined : input.candidates.get(candidate.parentKey)?.title;
      return [{ ...choice(candidate), ...(candidate.status === null ? {} : { taskStatus: candidate.status }), ...(place === undefined ? {} : { meta: place }) }];
    }) }),
    add: id => add.onCommit?.(id),
    ...(add.action === undefined ? {} : { addAction: add.action }),
    property: () => ({
      id: 'blockedBy',
      label: triageTaskFieldTitleV1(input.text, 'blockedBy'),
      // A rarer property: unset, it waits behind the pills' ⋯ (polish-1130 follow-up c).
      behindMore: true,
      value: current.length === 0 ? null
        : [...named.map(({ candidate }) => candidate.title), ...(unseenLabel === null ? [] : [unseenLabel])].join(', '),
      ...(!mutable ? {} : { editor: {
        kind: 'choices' as const,
        searchable: true,
        value: current.map((candidate) => candidate.key),
        // Listed only when its picker (the pill's, or ⋯'s submenu) opens: a draft re-renders on every title keystroke.
        choices: { count: current.length + input.candidates.size - unoffered,
          read: () => propertyChoices ??= [...current, ...readOffered()].map(choice) },
        ...fieldCommit(input, (next: readonly string[]) => ({ blockedBy: next.flatMap((key) => {
          const chosen = current.find((candidate) => candidate.key === key) ?? (offered(key) ? input.candidates.get(key) : undefined);
          return chosen === undefined ? [] : [chosen.ref];
        }) })),
      } }),
    }),
  };
}

type TriageLazyChoiceList = Readonly<{
  count: number;
  read(): readonly PropertyChoice[];
  byId?(id: string): PropertyChoice | undefined;
}>;

/** Stands for a linked Discussion on another Home, which this Home's list can't hold. */
const OTHER_HOME_DISCUSSION = '\u0000other-home';
const NO_CHOICES: readonly PropertyChoice[] = Object.freeze([]);
/** The last lazy list made from each choice source (a directory, a people list), by what else it was made from. */
const CACHED_CHOICE_LISTS = new WeakMap<object, Readonly<{ signature: string; list: TriageLazyChoiceList }>>();
/** Each directory's choices by id, made once per directory. */
const CHOICE_INDEXES = new WeakMap<readonly PropertyChoice[], ReadonlyMap<string, PropertyChoice>>();

function choiceIndex(choices: readonly PropertyChoice[]): ReadonlyMap<string, PropertyChoice> {
  let index = CHOICE_INDEXES.get(choices);
  if (index === undefined) {
    index = new Map(choices.map(choice => [choice.id, choice]));
    CHOICE_INDEXES.set(choices, index);
  }
  return index;
}

/**
 * A lazy list that stays the same object while its source and the rest of its inputs (`signature`) are unchanged, so a
 * pill re-rendered with equal inputs keeps its picker's rows (round-9 P2 #1). `byId` names one choice without listing.
 */
function cachedChoiceList(
  source: readonly PropertyChoice[],
  signature: string,
  build: () => readonly PropertyChoice[],
  byId?: (id: string) => PropertyChoice | undefined,
): TriageLazyChoiceList {
  const cached = CACHED_CHOICE_LISTS.get(source);
  if (cached?.signature === signature) return cached.list;
  const lazy = lazyChoiceList(build);
  const list: TriageLazyChoiceList = byId === undefined ? lazy : { get count() { return lazy.count; }, read: lazy.read, byId };
  CACHED_CHOICE_LISTS.set(source, { signature, list });
  return list;
}

/**
 * A property's choices as the picker reads them: built once, on the first read (the picker opening), never by the
 * projection itself. `count` is answered from the same listing, so asking it lists them too; a caller that knows its
 * count cheaply (the blockers) gives its own (round-8 P2 #1).
 */
function lazyChoiceList(build: () => readonly PropertyChoice[]): Readonly<{ count: number; read(): readonly PropertyChoice[] }> {
  let built: readonly PropertyChoice[] | null = null;
  const read = () => built ??= build();
  return { get count() { return read().length; }, read };
}

/** A relation picker's options: how many there are, known at once, and the options themselves, listed on first read. */
export type TriageTaskRelationChoicesV1 = Readonly<{ count: number; read(): readonly PropertyChoice[] }>;

/**
 * The host ShareSheet's exact task identity for a selected entry, or null when it is not a Happier task or the
 * viewer's Home/Account is not known. A personal alias names the viewer as owner; an `account:` scope keeps its owner.
 */
export function readTriageTaskShareRefV1(
  entryRef: TriageEntryRefV1,
  viewer: Readonly<{ serverId?: string; accountId?: string }> | undefined,
): HostTaskShareRef | null {
  if (!isInternalTaskReferenceV1(entryRef) || viewer?.serverId === undefined || viewer.accountId === undefined) return null;
  const ownerAccountId = internalTaskOwnerAccountIdV1(entryRef, viewer.accountId);
  if (ownerAccountId === null) return null;
  return { taskId: entryRef.entryId, ownerAccountId, scope: { serverId: viewer.serverId, accountId: viewer.accountId } };
}
