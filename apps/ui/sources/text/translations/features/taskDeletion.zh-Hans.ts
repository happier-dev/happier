import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? '删除此阶段？' : `删除“${title}”？`,
    jobTitle: ({ title }) => title === null ? '删除此工作？' : `删除“${title}”？`,
    taskTitle: ({ title }) => title === null ? '删除此任务？' : `删除“${title}”？`,
    confirmPhase: '删除阶段',
    confirmJob: '删除工作',
    confirmTask: '删除任务',
    taskLabel: '任务',
    irreversible: '此操作无法撤销。',
    canStart: ({ count, names }) => `删除后有 ${count} 个任务可以开始：${names}。`,
    andMore: ({ count }) => `另外 ${count} 个`,
    stayInJob: ({ count, job }) => count === 1 ? `其中的任务会留在“${job}”中，直接位于该工作下。` : `其中的 ${count} 个任务会留在“${job}”中，直接位于该工作下。`,
    orderStays: '谁等待谁保持不变。',
    nothingInside: '里面没有任何内容。',
    stayInList: ({ count }) => `其中的 ${count} 个任务会留在你的列表中。`,
    incomplete: '有些任务无法在此打开，因此可能还有其他任务依赖它。',
}, {
    makeTask: '转为任务',
    made: '已从此步骤创建任务',
    failed: '无法将此步骤转为任务。未保存任何内容。',
    notLinked: '已从此步骤创建任务，但尚未关联到此会话。',
    linkUnsure: '已从此步骤创建任务，但可能尚未关联到此会话。',
    link: '关联',
    saveUnsure: '任务可能未保存。重试前请先在“任务”中查看。',
    undoUnsure: '任务可能仍然存在。请在“任务”中查看。',
});
