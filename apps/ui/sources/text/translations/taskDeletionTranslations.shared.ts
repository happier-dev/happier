/**
 * What deleting a Task does to the Tasks inside it and to those that waited for it: one line in the shared confirmation.
 * `count` is a number of Tasks, `names` an already joined list, `title` the Task they stay in.
 */
export type TaskDeletionCopy = Readonly<{
    phaseTitle: string;
    jobTitle: string;
    /** Leads when anything can begin because of the deletion. */
    canStart: (params: { count: number; names: string }) => string;
    andMore: (params: { count: number }) => string;
    stayIn: (params: { count: number; title: string }) => string;
    stayInList: (params: { count: number }) => string;
    incomplete: string;
}>;

/** Turning one step of an agent's checklist into a saved Task, with Undo and Open beside `made`. */
export type TaskFromStepCopy = Readonly<{ makeTask: string; made: string; failed: string }>;

export function createTaskDeletionTranslations(copy: TaskDeletionCopy, step: TaskFromStepCopy) {
    return { taskDeletion: copy, taskFromStep: step };
}
