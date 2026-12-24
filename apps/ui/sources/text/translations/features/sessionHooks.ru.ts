import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Хуки",
    description: "Команды, которые агент сам запускает в определённые моменты. Переключатель меняет собственные настройки хуков агента, поэтому могут измениться и другие сессии, которые их используют.",
    restartToApply: "Изменения вступят в силу после перезапуска этой сессии.",
    empty: "У этого агента нет настроенных хуков.",
    unsupported: "Этот агент не передаёт свои хуки в Happier.",
    notRunning: "Хуки видны здесь, пока эта сессия работает.",
    readFailed: "Не удалось прочитать хуки этого агента.",
    changeFailed: "Не удалось изменить этот хук.",
    changeRefused: "Агент не разрешил это изменение.",
    hookGone: "Этого хука больше нет в настройках агента.",
    readOnly: "Только чтение",
    allHooksSetting: "Все хуки",
    readOnlyReason: {
        policy: "Заблокировано администратором",
        unreadable: "Не удалось прочитать этот файл",
        allHooksSetting: "Переопределено настройкой всех хуков",
        editInFile: "Измените это в его файле",
        legacyFile: "Устаревший файл. Измените его напрямую",
    },
    scope: {
        session: "Эта сессия",
        workspace: "Этот проект",
        user: "Все проекты",
        managed: "Управляемый",
        plugin: "Плагин",
    },
};
