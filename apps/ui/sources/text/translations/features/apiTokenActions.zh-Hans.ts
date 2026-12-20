import { createApiTokenActionsTranslations } from '../apiTokenActionsTranslations.shared';
export const apiTokenActions = createApiTokenActionsTranslations({
    custom: "自定义选择",
    customDescription: "逐个选择操作。",
    customCount: "已选操作：{count}",
    chooseActions: "选择操作",
    readOnlyDescription: "内置。现在和以后所有仅读取的操作。",
    allDescription: "在你选择的会话、机器和模型范围内，账户设置允许的所有操作。",
    sharedDescription: "它属于其他人，因此不能在此使用。请制作你自己的副本。",
    makeCopy: "创建“{name}”的副本",
    profilesUnread: "无法读取你的配置。你仍可使用上面的选项。",
    profilesNote: "配置位于“设置”→“操作”。更改会应用到使用它的每个密钥和连接。",
});
