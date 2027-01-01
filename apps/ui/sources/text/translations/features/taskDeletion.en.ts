import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? 'Delete this phase?' : `Delete ${title}?`,
    jobTitle: ({ title }) => title === null ? 'Delete this job?' : `Delete ${title}?`,
    taskTitle: ({ title }) => title === null ? 'Delete this Task?' : `Delete "${title}"?`,
    confirmPhase: 'Delete the phase',
    confirmJob: 'Delete the job',
    confirmTask: 'Delete the Task',
    taskLabel: 'Task',
    irreversible: "This can't be undone.",
    canStart: ({ count, names }) => count === 1 ? `1 Task can start then: ${names}.` : `${count} Tasks can start then: ${names}.`,
    andMore: ({ count }) => `${count} more`,
    stayInJob: ({ count, job }) => count === 1 ? `Its Task stays in ${job}, directly under the job.` : `Its ${count} Tasks stay in ${job}, directly under the job.`,
    orderStays: 'What waits for what stays the same.',
    nothingInside: 'There is nothing in it.',
    stayInList: ({ count }) => count === 1 ? 'Its Task stays in your list.' : `Its ${count} Tasks stay in your list.`,
    incomplete: 'Some tasks can’t be opened here, so more may depend on it.',
}, {
    makeTask: 'Make it a task',
    made: 'Made a task from this step',
    already: 'This step is already a task',
    failed: 'This step couldn’t be made a task. Nothing was saved.',
    saveUnsure: 'Save not confirmed. Press Make it a task again.',
    undoUnsure: 'The task may still be there. Look in Tasks.',
}, {
    ready: ({ title }) => `“${title}” is ready for review`,
    accept: 'Accept it, or say what should change',
    merge: 'Merge it, or say what should change',
    several: ({ count }) => `${count} tasks`,
});
