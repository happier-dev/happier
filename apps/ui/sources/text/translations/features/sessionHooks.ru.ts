import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Хуки",
    description: "Команды, которые агент сам запускает в определённые моменты.",
    restartToApply: "Изменения вступят в силу после перезапуска этой сессии.",
    empty: "У этого агента нет настроенных хуков.",
    unsupported: "Этот агент не передаёт свои хуки в Happier.",
    notRunning: "Хуки видны здесь, пока эта сессия работает.",
    readFailed: "Не удалось прочитать хуки этого агента.",
    changeFailed: "Не удалось изменить этот хук.",
    changeRefused: "Агент не разрешил это изменение.",
    hookGone: "Этого хука больше нет в настройках агента.",
    readOnly: "Только чтение",
    turnOn: "Включить",
    turnOff: "Выключить",
    confirmOn: ({ hook }) => `Включить ${hook}?`,
    confirmOff: ({ hook }) => `Выключить ${hook}?`,
    confirmBody: "Это меняет собственные настройки хуков агента, поэтому могут измениться и другие сессии, которые их используют.",
    scope: {
        session: "Эта сессия",
        workspace: "Этот проект",
        user: "Все проекты",
        managed: "Управляемый",
        plugin: "Плагин",
    },
};
