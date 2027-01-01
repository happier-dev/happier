import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? '刪除此階段？' : `刪除「${title}」？`,
    jobTitle: ({ title }) => title === null ? '刪除此工作？' : `刪除「${title}」？`,
    taskTitle: ({ title }) => title === null ? '刪除此任務？' : `刪除「${title}」？`,
    confirmPhase: '刪除階段',
    confirmJob: '刪除工作',
    confirmTask: '刪除任務',
    taskLabel: '任務',
    irreversible: '此操作無法復原。',
    canStart: ({ count, names }) => `刪除後有 ${count} 個任務可以開始：${names}。`,
    andMore: ({ count }) => `另外 ${count} 個`,
    stayInJob: ({ count, job }) => count === 1 ? `其中的任務會留在「${job}」中，直接位於該工作下。` : `其中的 ${count} 個任務會留在「${job}」中，直接位於該工作下。`,
    orderStays: '誰等待誰保持不變。',
    nothingInside: '裡面沒有任何內容。',
    stayInList: ({ count }) => `其中的 ${count} 個任務會留在你的清單中。`,
    incomplete: '有些任務無法在此開啟，因此可能還有其他任務依賴它。',
}, {
    makeTask: '轉為任務',
    made: '已從此步驟建立任務',
    already: '此步驟已有任務',
    failed: '無法將此步驟轉為任務。未儲存任何內容。',
    saveUnsure: '無法確認儲存。請再次點選「轉為任務」。',
    undoUnsure: '任務可能仍然存在。請在「任務」中查看。',
}, {
    ready: ({ title }) => `「${title}」可以審查了`,
    accept: '接受，或說明需要改什麼',
    merge: '合併，或說明需要改什麼',
    several: ({ count }) => `${count} 個任務`,
});
