import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? '刪除此階段？' : `刪除階段「${title}」？`,
    jobTitle: ({ title }) => title === null ? '刪除此工作？' : `刪除工作「${title}」？`,
    taskTitle: ({ title }) => title === null ? '刪除此任務？' : `刪除「${title}」？`,
    confirmPhase: '刪除階段',
    confirmJob: '刪除工作',
    confirmTask: '刪除任務',
    taskLabel: '任務',
    irreversible: '此操作無法復原。',
    canStart: ({ count, names }) => `刪除後有 ${count} 個任務可以開始：${names}。`,
    andMore: ({ count }) => `另外 ${count} 個`,
    stayInJob: ({ count }) => count === 1 ? '其中的任務會留在此工作中。' : `其中的 ${count} 個任務會留在此工作中。`,
    stayInList: ({ count }) => `其中的 ${count} 個任務會留在你的清單中。`,
    incomplete: '有些任務無法在此開啟，因此可能還有其他任務依賴它。',
}, {
    makeTask: '轉為任務',
    made: '已從此步驟建立任務',
    failed: '無法將此步驟轉為任務。未儲存任何內容。',
});
