import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: ({ title }) => title === null ? 'このフェーズを削除しますか？' : `「${title}」を削除しますか？`,
    jobTitle: ({ title }) => title === null ? 'この作業を削除しますか？' : `「${title}」を削除しますか？`,
    taskTitle: ({ title }) => title === null ? 'このタスクを削除しますか？' : `「${title}」を削除しますか？`,
    confirmPhase: 'フェーズを削除',
    confirmJob: '作業を削除',
    confirmTask: 'タスクを削除',
    taskLabel: 'タスク',
    irreversible: 'この操作は元に戻せません。',
    canStart: ({ count, names }) => `削除すると ${count} 件のタスクを開始できるようになります: ${names}。`,
    andMore: ({ count }) => `ほか ${count} 件`,
    stayInJob: ({ count, job }) => count === 1 ? `中のタスクは「${job}」の直下に残ります。` : `中の ${count} 件のタスクは「${job}」の直下に残ります。`,
    orderStays: '何が何を待つかは変わりません。',
    nothingInside: '中には何もありません。',
    stayInList: ({ count }) => `中の ${count} 件のタスクはリストに残ります。`,
    incomplete: 'ここで開けないタスクがあるため、ほかにも依存しているものがあるかもしれません。',
}, {
    makeTask: 'タスクにする',
    made: 'このステップからタスクを作成しました',
    already: 'このステップのタスクはすでにあります',
    failed: 'このステップをタスクにできませんでした。何も保存されていません。',
    saveUnsure: '保存を確認できませんでした。もう一度「タスクにする」を押してください。',
    undoUnsure: 'タスクがまだ残っている可能性があります。「タスク」を確認してください。',
}, {
    ready: ({ title }) => `「${title}」はレビューできます`,
    accept: '承認するか、何を変えるかを伝えてください',
    merge: 'マージするか、何を変えるかを伝えてください',
    several: ({ count }) => `${count}件のタスク`,
});
