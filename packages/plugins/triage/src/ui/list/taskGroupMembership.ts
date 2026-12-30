import type { HappierCollectionGroup, PluginTranslate } from '@happier-dev/plugin-ui';
import type { TriageTransitionTaskActionInputV1Schema } from '../../actions/tasksProtocol.js';
import { TRIAGE_TASK_STATUS_DROP_TARGET_ID_V1 } from './entryDragDropProtocol.js';
import type { TriageListItemV1, TriageListTaskFactsV1 } from './sections.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import { buildTriageTaskTransitionV1 } from '../../projection/taskTransitions.js';

type TriageTaskStatusCategoryV1 = NonNullable<TriageListTaskFactsV1['category']>;
type TriageTaskStatusGroupV1 = HappierCollectionGroup & Readonly<{ key: TriageTaskStatusCategoryV1 }>;
type TriageTaskTransitionActionInputV1 = ReturnType<typeof TriageTransitionTaskActionInputV1Schema.parse>;

/** Status categories stay presentation facts; the selected source offers the actual native transition. */
export function assignTriageTaskStatusGroups(
  groups: readonly TriageTaskStatusGroupV1[],
  items: readonly TriageListItemV1[],
  vocabulary: Readonly<{ verb: string; unavailableReason: string; fieldsRequiredReason?: string }>,
): readonly TriageTaskStatusGroupV1[] {
  const candidatesByCategory = new Map<TriageTaskStatusCategoryV1, Record<string, TriageTaskTransitionActionInputV1>>();
  for (const group of groups) {
    if (!candidatesByCategory.has(group.key)) candidatesByCategory.set(group.key, {});
  }

  const fieldsByCategory = new Map<TriageTaskStatusCategoryV1, Record<string, true>>();

  // Bucket the offered transitions for every requested status category in one pass.
  for (const item of items) {
    const { row, task } = item;
    const transitions = task?.transitions;
    if (row.stale || !row.materialized || row.sourceInstanceId === null || task == null || transitions == null || transitions.length === 0) {
      continue;
    }
    const matchedByCategory = new Map<TriageTaskStatusCategoryV1, (typeof transitions)[number] | null>();
    for (const transition of transitions) {
      const category = transition.category;
      if (category == null || category === task.category || !candidatesByCategory.has(category)) continue;
      if (transition.id === category) {
        // The status the column is named after, such as In progress beside Ready for review.
        matchedByCategory.set(category, transition);
      } else if (matchedByCategory.has(category)) {
        // Several native statuses can share a category. The existing status menu owns that choice.
        if (matchedByCategory.get(category)?.id !== category) matchedByCategory.set(category, null);
      } else {
        matchedByCategory.set(category, transition);
      }
    }
    let entryKey: string | undefined;
    for (const [category, transition] of matchedByCategory) {
      if (transition === null) continue;
      const needsFields = (transition.requiredFields?.length ?? 0) > 0;
      if (needsFields && vocabulary.fieldsRequiredReason === undefined) continue;
      entryKey ??= triageEntryRowKey(row.entryRef);
      if (needsFields) {
        const fields = fieldsByCategory.get(category) ?? {};
        fields[entryKey] = true;
        fieldsByCategory.set(category, fields);
      }
      candidatesByCategory.get(category)![entryKey] = buildTriageTaskTransitionV1({
        entryRef: row.entryRef,
        sourceInstanceId: row.sourceInstanceId,
        lastKnownLocator: item.locator ?? undefined,
      }, transition.id);
    }
  }

  return groups.map(group => ({
    ...group,
    membership: {
      kind: 'assignable',
      target: {
        targetId: TRIAGE_TASK_STATUS_DROP_TARGET_ID_V1,
        input: {
          candidatesByEntry: candidatesByCategory.get(group.key) ?? {},
          preview: { verb: vocabulary.verb, target: group.title },
          unavailableReason: vocabulary.unavailableReason,
          ...(vocabulary.fieldsRequiredReason === undefined ? {} : {
            fieldsRequiredReason: vocabulary.fieldsRequiredReason,
            fieldsByEntry: fieldsByCategory.get(group.key) ?? {},
          }),
        },
      },
    },
  }));
}

/** Status categories stay presentation facts; the selected source offers the actual native transition. */
export function assignTriageTaskStatusGroup(
  group: TriageTaskStatusGroupV1,
  items: readonly TriageListItemV1[],
  vocabulary: Readonly<{ verb: string; unavailableReason: string; fieldsRequiredReason?: string }>,
): TriageTaskStatusGroupV1 {
  return assignTriageTaskStatusGroups([group], items, vocabulary)[0]!;
}

/** The Tasks page and Session widget use the same columns and source-provided transitions. */
export function triageTaskStatusGroups(
  items: readonly TriageListItemV1[] | null,
  text: PluginTranslate,
  completedDescription?: string,
  editRequiredFields = false,
): readonly TriageTaskStatusGroupV1[] {
  const groups: readonly TriageTaskStatusGroupV1[] = [
    { key: 'started', title: text('plugins.triage.tasks.started', 'In progress') },
    { key: 'unstarted', title: text('plugins.triage.tasks.unstarted', 'To do') },
    { key: 'backlog', title: text('plugins.triage.tasks.backlog', 'Backlog') },
    { key: 'completed', title: text('plugins.triage.tasks.completed', 'Done'), description: completedDescription },
    { key: 'canceled', title: text('plugins.triage.tasks.canceled', 'Canceled') },
  ];
  if (items === null) return groups;

  return assignTriageTaskStatusGroups(groups, items, {
    verb: text('plugins.triage.tasks.changeStatus', 'Change task status'),
    ...(editRequiredFields ? { fieldsRequiredReason: text('plugins.triage.tasks.transition.fieldsRequired',
      'Complete the required fields to change status.') } : {}),
    unavailableReason: text('plugins.triage.tasks.statusDropUnavailable', 'This status needs a choice or is unavailable. Use the task’s status menu.'),
  });
}
