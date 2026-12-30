import type { HappierCollectionGroup } from '@happier-dev/plugin-ui';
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
  vocabulary: Readonly<{ verb: string; unavailableReason: string }>,
): readonly TriageTaskStatusGroupV1[] {
  const candidatesByCategory = new Map<TriageTaskStatusCategoryV1, Record<string, TriageTaskTransitionActionInputV1>>();
  for (const group of groups) {
    if (!candidatesByCategory.has(group.key)) candidatesByCategory.set(group.key, {});
  }

  // Single pass over items: bucket unambiguous field-free transitions for every requested status category at once.
  for (const item of items) {
    const { row, task } = item;
    const transitions = task?.transitions;
    if (!row.materialized || row.sourceInstanceId === null || task == null || transitions == null || transitions.length === 0) {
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
      // Transitions that ask for fields stay on the existing status menu.
      if (transition === null || (transition.requiredFields?.length ?? 0) > 0) continue;
      entryKey ??= triageEntryRowKey(row.entryRef);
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
        },
      },
    },
  }));
}

/** Status categories stay presentation facts; the selected source offers the actual native transition. */
export function assignTriageTaskStatusGroup(
  group: TriageTaskStatusGroupV1,
  items: readonly TriageListItemV1[],
  vocabulary: Readonly<{ verb: string; unavailableReason: string }>,
): TriageTaskStatusGroupV1 {
  return assignTriageTaskStatusGroups([group], items, vocabulary)[0]!;
}
