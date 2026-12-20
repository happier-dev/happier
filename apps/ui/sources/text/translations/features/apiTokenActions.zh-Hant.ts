import { createApiTokenActionsTranslations } from '../apiTokenActionsTranslations.shared';
export const apiTokenActions = createApiTokenActionsTranslations({
    custom: "自訂選擇",
    customDescription: "逐一選擇動作。",
    customCount: "已選動作：{count}",
    chooseActions: "選擇動作",
    readOnlyDescription: "內建。現在和之後所有僅讀取的動作。",
    allDescription: "在你選擇的工作階段、機器和模型範圍內，帳戶設定允許的所有動作。",
    sharedDescription: "它屬於其他人，因此不能在此使用。請製作你自己的副本。",
    makeCopy: "建立「{name}」的副本",
    profilesUnread: "無法讀取你的設定檔。你仍可使用上面的選項。",
    profilesNote: "設定檔位於「設定」→「動作」。變更會套用到使用它的每個金鑰和連線。",
});
