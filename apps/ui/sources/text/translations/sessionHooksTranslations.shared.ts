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
    /** Where the Agent found the hook. An unknown origin says nothing. */
    scope: Readonly<{ session: string; workspace: string; user: string; managed: string; plugin: string }>;
}>;
