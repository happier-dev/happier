import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "掛鉤",
    description: "代理程式在特定時刻自行執行的命令。",
    restartToApply: "變更會在此工作階段重新啟動後生效。",
    empty: "此代理程式沒有設定掛鉤。",
    unsupported: "此代理程式不向 Happier 提供其掛鉤。",
    notRunning: "此工作階段執行時，掛鉤會顯示在這裡。",
    readFailed: "無法讀取此代理程式的掛鉤。",
    changeFailed: "無法變更此掛鉤。",
    changeRefused: "代理程式不允許此變更。",
    hookGone: "此掛鉤已不在代理程式的設定中。",
    readOnly: "唯讀",
    turnOn: "開啟",
    turnOff: "關閉",
    confirmOn: ({ hook }) => `要開啟 ${hook} 嗎？`,
    confirmOff: ({ hook }) => `要關閉 ${hook} 嗎？`,
    confirmBody: "這會變更代理程式本身的掛鉤設定，因此使用這些設定的其他工作階段也可能隨之改變。",
    scope: {
        session: "此工作階段",
        workspace: "此專案",
        user: "所有專案",
        managed: "受管理",
        plugin: "外掛程式",
    },
};
