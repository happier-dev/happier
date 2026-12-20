import { createApiTokenActionsTranslations } from '../apiTokenActionsTranslations.shared';
export const apiTokenActions = createApiTokenActionsTranslations({
    custom: "カスタム選択",
    customDescription: "アクションを 1 つずつ選びます。",
    customCount: "選んだアクション: {count}",
    chooseActions: "アクションを選ぶ",
    readOnlyDescription: "組み込み。現在と今後の、読み取りだけを行うすべてのアクション。",
    allDescription: "選んだセッション、マシン、モデルの範囲で、アカウント設定が許可するすべて。",
    sharedDescription: "他の人が所有しているため、ここでは使えません。自分用のコピーを作ってください。",
    makeCopy: "{name} のコピーを作成",
    profilesUnread: "プロファイルを読み取れませんでした。上の選択肢は引き続き使えます。",
    profilesNote: "プロファイルは「設定」→「アクション」にあります。変更は、それを使うすべてのキーと接続に反映されます。",
});
