import { createTaskDeletionTranslations } from '../taskDeletionTranslations.shared';

export const taskDeletion = createTaskDeletionTranslations({
    phaseTitle: 'このフェーズを削除しますか？',
    jobTitle: 'この作業を削除しますか？',
    canStart: ({ count, names }) => `削除すると ${count} 件のタスクを開始できるようになります: ${names}。`,
    andMore: ({ count }) => `ほか ${count} 件`,
    stayIn: ({ count, title }) => `中の ${count} 件のタスクは ${title} に残ります。`,
    stayInList: ({ count }) => `中の ${count} 件のタスクはリストに残ります。`,
    incomplete: 'ここで開けないタスクがあるため、ほかにも依存しているものがあるかもしれません。',
}, {
    makeTask: 'タスクにする',
    made: 'このステップからタスクを作成しました',
    failed: 'このステップをタスクにできませんでした。何も保存されていません。',
});
