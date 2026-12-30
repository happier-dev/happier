import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: 'Delete this phase?',
    jobTitle: 'Delete this job?',
    canStart: ({ count, names }) => count === 1 ? `1 task can start then: ${names}.` : `${count} tasks can start then: ${names}.`,
    andMore: ({ count }) => `${count} more`,
    stayIn: ({ count, title }) => count === 1 ? `Its task stays in ${title}.` : `Its ${count} tasks stay in ${title}.`,
    stayInList: ({ count }) => count === 1 ? 'Its task stays in your list.' : `Its ${count} tasks stay in your list.`,
    incomplete: 'Some tasks can’t be opened here, so more may depend on it.',
}, {
    makeTask: 'Make it a task',
    made: 'Made a task from this step',
    failed: 'This step couldn’t be made a task. Nothing was saved.',
});
