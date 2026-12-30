import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: '删除此阶段？',
    jobTitle: '删除此工作？',
    canStart: ({ count, names }) => `删除后有 ${count} 个任务可以开始：${names}。`,
    andMore: ({ count }) => `另外 ${count} 个`,
    stayIn: ({ count, title }) => `其中的 ${count} 个任务会留在 ${title}。`,
    stayInList: ({ count }) => `其中的 ${count} 个任务会留在你的列表中。`,
    incomplete: '有些任务无法在此打开，因此可能还有其他任务依赖它。',
}, {
    makeTask: '转为任务',
    made: '已从此步骤创建任务',
    failed: '无法将此步骤转为任务。未保存任何内容。',
});
