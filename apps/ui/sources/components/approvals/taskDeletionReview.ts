import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

/** What the person saw before deleting: the preview that travels in the Action's own input. */
export type TaskDeletionPreview = Readonly<{
  children: number;
  released: readonly Readonly<{ taskId: string; title: string }>[];
  group?: true;
  parent?: Readonly<{ taskId: string; title: string }>;
  incomplete?: true;
}>;

const NAMED_TASKS = 3;

/** The title a phase or job gets; an ordinary Task keeps the Action's own. */
export function readTaskDeletionTitle(preview: TaskDeletionPreview): string | null {
  if (preview.group !== true) return null;
  return preview.parent === undefined ? t('taskDeletion.jobTitle') : t('taskDeletion.phaseTitle');
}

/** One line: what can begin because of the deletion leads, then where the Tasks inside it stay. */
export function readTaskDeletionConsequence(preview: TaskDeletionPreview): string | null {
  const { children, released, parent } = preview;
  const named = released.slice(0, released.length > NAMED_TASKS ? NAMED_TASKS - 1 : NAMED_TASKS).map(task => task.title);
  const rest = released.length - named.length;
  const parts = [
    released.length === 0 ? null : t('taskDeletion.canStart', { count: released.length,
      names: joinList(rest === 0 ? named : [...named, t('taskDeletion.andMore', { count: rest })]) }),
    children === 0 ? null : parent === undefined ? t('taskDeletion.stayInList', { count: children })
      : t('taskDeletion.stayIn', { count: children, title: parent.title }),
    preview.incomplete === true ? t('taskDeletion.incomplete') : null,
  ].filter(part => part !== null);
  return parts.length === 0 ? null : parts.join(' ');
}
