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

export function readTaskDeletionTitle(preview: TaskDeletionPreview, title: string | null): string {
  if (preview.group !== true) return t('taskDeletion.taskTitle', { title });
  return preview.parent === undefined ? t('taskDeletion.jobTitle', { title }) : t('taskDeletion.phaseTitle', { title });
}

export function readTaskDeletionConsequence(preview: TaskDeletionPreview): string {
  const { children, released, parent } = preview;
  const named = released.slice(0, released.length > NAMED_TASKS ? NAMED_TASKS - 1 : NAMED_TASKS).map(task => task.title);
  const rest = released.length - named.length;
  const parts = [
    children === 0 ? preview.group === true ? t('taskDeletion.nothingInside') : null
      : parent === undefined ? t('taskDeletion.stayInList', { count: children })
        : t('taskDeletion.stayInJob', { count: children, job: parent.title }),
    released.length === 0 ? null : t('taskDeletion.canStart', { count: released.length,
      names: joinList(rest === 0 ? named : [...named, t('taskDeletion.andMore', { count: rest })]) }),
    children === 0 || released.length > 0 || preview.incomplete === true ? null : t('taskDeletion.orderStays'),
    preview.incomplete === true ? t('taskDeletion.incomplete') : null,
  ].filter(part => part !== null);
  return parts.length === 0 ? t('taskDeletion.irreversible') : parts.join(' ');
}

export function readTaskDeletionQuestion(preview: TaskDeletionPreview, task: Readonly<{ text: string; named: boolean }>) {
  const consequence = readTaskDeletionConsequence(preview);
  return {
    title: readTaskDeletionTitle(preview, task.named ? task.text : null),
    message: !task.named && task.text ? `${consequence}\n\n${t('taskDeletion.taskLabel')}: ${task.text}` : consequence,
    confirmLabel: preview.group !== true ? t('taskDeletion.confirmTask')
      : preview.parent === undefined ? t('taskDeletion.confirmJob') : t('taskDeletion.confirmPhase'),
    // A phase or job only held its Tasks together, and they stay; an ordinary Task's own notes are gone.
    destructive: preview.group !== true,
    question: true as const,
  };
}
