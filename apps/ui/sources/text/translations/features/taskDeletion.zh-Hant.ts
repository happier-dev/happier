import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: '刪除此階段？',
    jobTitle: '刪除此工作？',
    canStart: ({ count, names }) => `刪除後有 ${count} 個任務可以開始：${names}。`,
    andMore: ({ count }) => `另外 ${count} 個`,
    stayIn: ({ count, title }) => `其中的 ${count} 個任務會留在 ${title}。`,
    stayInList: ({ count }) => `其中的 ${count} 個任務會留在你的清單中。`,
    incomplete: '有些任務無法在此開啟，因此可能還有其他任務依賴它。',
}, {
    makeTask: '轉為任務',
    made: '已從此步驟建立任務',
    failed: '無法將此步驟轉為任務。未儲存任何內容。',
});
