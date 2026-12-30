import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? 'Delete this phase?' : `Delete the phase "${title}"?`,
    jobTitle: ({ title }) => title === null ? 'Delete this job?' : `Delete the job "${title}"?`,
    taskTitle: ({ title }) => title === null ? 'Delete this Task?' : `Delete "${title}"?`,
    confirmPhase: 'Delete the phase',
    confirmJob: 'Delete the job',
    confirmTask: 'Delete the Task',
    taskLabel: 'Task',
    irreversible: "This can't be undone.",
    canStart: ({ count, names }) => count === 1 ? `1 Task can start then: ${names}.` : `${count} Tasks can start then: ${names}.`,
    andMore: ({ count }) => `${count} more`,
    stayInJob: ({ count }) => count === 1 ? 'Its Task stays in this job.' : `Its ${count} Tasks stay in this job.`,
    stayInList: ({ count }) => count === 1 ? 'Its Task stays in your list.' : `Its ${count} Tasks stay in your list.`,
    incomplete: 'Some tasks can’t be opened here, so more may depend on it.',
}, {
    makeTask: 'Make it a task',
    made: 'Made a task from this step',
    failed: 'This step couldn’t be made a task. Nothing was saved.',
});
