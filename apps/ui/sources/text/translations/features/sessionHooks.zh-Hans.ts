import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "钩子",
    description: "代理在特定时刻自行运行的命令。切换开关会更改代理自身的钩子设置，因此使用这些设置的其他会话也可能随之改变。",
    restartToApply: "更改会在此会话重启后生效。",
    empty: "此代理没有设置钩子。",
    unsupported: "此代理不向 Happier 提供其钩子。",
    notRunning: "此会话运行时，钩子会显示在这里。",
    readFailed: "无法读取此代理的钩子。",
    changeFailed: "无法更改此钩子。",
    changeRefused: "代理不允许此更改。",
    hookGone: "此钩子已不在代理的设置中。",
    readOnly: "只读",
    allHooksSetting: "所有钩子",
    readOnlyReason: {
        policy: "已被管理员锁定",
        unreadable: "无法读取此文件",
        allHooksSetting: "已被所有钩子设置覆盖",
        editInFile: "请在其文件中更改",
        legacyFile: "旧版文件。请直接编辑",
    },
    scope: {
        session: "此会话",
        workspace: "此项目",
        user: "所有项目",
        managed: "受管理",
        plugin: "插件",
    },
};
