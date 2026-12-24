import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "フック",
    description: "エージェントが特定のタイミングで自動的に実行するコマンドです。スイッチを切り替えるとエージェント自体のフック設定が変わるため、同じ設定を使うほかのセッションにも影響することがあります。",
    restartToApply: "変更はこのセッションの再起動後に反映されます。",
    empty: "このエージェントにはフックが設定されていません。",
    unsupported: "このエージェントはフックを Happier と共有していません。",
    notRunning: "フックはこのセッションの実行中に表示されます。",
    readFailed: "このエージェントのフックを読み取れませんでした。",
    changeFailed: "このフックを変更できませんでした。",
    changeRefused: "エージェントがこの変更を許可しませんでした。",
    hookGone: "このフックはエージェントの設定にもうありません。",
    readOnly: "読み取り専用",
    allHooksSetting: "すべてのフック",
    readOnlyReason: {
        policy: "管理者によってロックされています",
        unreadable: "このファイルを読み取れませんでした",
        allHooksSetting: "すべてのフックの設定で上書きされています",
        editInFile: "ファイルで直接変更してください",
        legacyFile: "旧形式のファイル。直接編集してください",
    },
    scope: {
        session: "このセッション",
        workspace: "このプロジェクト",
        user: "すべてのプロジェクト",
        managed: "管理対象",
        plugin: "プラグイン",
    },
};
