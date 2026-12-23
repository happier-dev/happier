/** Session Info › Setup › Hooks: the Agent's own hooks in one Session (not Happier's External Sessions hooks). */
export type SessionHooksCopy = Readonly<{
    title: string;
    description: string;
    /** A line under `description`, and after a confirmed change, when the host says a restart is needed. */
    restartToApply: string;
    empty: string;
    unsupported: string;
    notRunning: string;
    readFailed: string;
    changeFailed: string;
    changeRefused: string;
    hookGone: string;
    readOnly: string;
    turnOn: string;
    turnOff: string;
    confirmOn: (params: { hook: string }) => string;
    confirmOff: (params: { hook: string }) => string;
    confirmBody: string;
    /** The name of an Agent's single setting that turns all its hooks on or off (the host's `kind: 'all_hooks_setting'`). */
    allHooksSetting: string;
    /** Why the host won't change a row here, from its typed `readOnlyReason`; it replaces "Read-only" on that row. */
    readOnlyReason: Readonly<{ policy: string; unreadable: string; allHooksSetting: string; editInFile: string; legacyFile: string }>;
    /** Where the Agent found the hook. An unknown origin says nothing. */
    scope: Readonly<{ session: string; workspace: string; user: string; managed: string; plugin: string }>;
}>;
