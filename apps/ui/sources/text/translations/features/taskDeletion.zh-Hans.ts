import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? '删除此阶段？' : `删除阶段“${title}”？`,
    jobTitle: ({ title }) => title === null ? '删除此工作？' : `删除工作“${title}”？`,
    taskTitle: ({ title }) => title === null ? '删除此任务？' : `删除“${title}”？`,
    confirmPhase: '删除阶段',
    confirmJob: '删除工作',
    confirmTask: '删除任务',
    taskLabel: '任务',
    irreversible: '此操作无法撤销。',
    canStart: ({ count, names }) => `删除后有 ${count} 个任务可以开始：${names}。`,
    andMore: ({ count }) => `另外 ${count} 个`,
    stayInJob: ({ count }) => count === 1 ? '其中的任务会留在此工作中。' : `其中的 ${count} 个任务会留在此工作中。`,
    stayInList: ({ count }) => `其中的 ${count} 个任务会留在你的列表中。`,
    incomplete: '有些任务无法在此打开，因此可能还有其他任务依赖它。',
}, {
    makeTask: '转为任务',
    made: '已从此步骤创建任务',
    failed: '无法将此步骤转为任务。未保存任何内容。',
});
