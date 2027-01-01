/**
 * What deleting a Task does to the Tasks inside it and to those that waited for it: one line in the shared confirmation.
 * `count` is a number of Tasks, `names` an already joined list, `title` the Task being deleted, `job` the one its Tasks stay in.
 */
export type TaskDeletionCopy = Readonly<{
    phaseTitle: (params: { title: string | null }) => string;
    jobTitle: (params: { title: string | null }) => string;
    taskTitle: (params: { title: string | null }) => string;
    confirmPhase: string;
    confirmJob: string;
    confirmTask: string;
    taskLabel: string;
    irreversible: string;
    canStart: (params: { count: number; names: string }) => string;
    andMore: (params: { count: number }) => string;
    stayInJob: (params: { count: number; job: string }) => string;
    orderStays: string;
    nothingInside: string;
    stayInList: (params: { count: number }) => string;
    incomplete: string;
}>;

/** Turning one step of an agent's checklist into a saved Task, with Undo and Open beside `made`. */
export type TaskFromStepCopy = Readonly<{
    makeTask: string; made: string; failed: string;
    /** Pressed again, or on a step with the same words: its Task is there and somebody has worked with it. */
    already: string;
    /** Nobody knows whether the Task was saved, or deleted by Undo. */
    saveUnsure: string; undoUnsure: string;
}>;

/** A Task an agent brought back, as one row in the Inbox. */
export type TaskReturnedCopy = Readonly<{
    ready: (params: { title: string }) => string;
    /** What the person can do now: accept it, or merge its pull request. */
    accept: string; merge: string;
    /** `count` Tasks about the same issue share the row. */
    several: (params: { count: number }) => string;
}>;

export function createTaskDeletionTranslations(copy: TaskDeletionCopy, step: TaskFromStepCopy, returned: TaskReturnedCopy) {
    return { taskDeletion: copy, taskFromStep: step, taskReturned: returned };
}
