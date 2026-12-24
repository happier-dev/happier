import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Hooks",
    description: "Commands the agent runs by itself at certain moments. A switch changes the agent’s own hook settings, so other sessions that use them can change too.",
    restartToApply: "Changes apply after this session restarts.",
    empty: "This agent has no hooks set up.",
    unsupported: "This agent doesn’t share its hooks with Happier.",
    notRunning: "Hooks show here while this session is running.",
    readFailed: "Couldn’t read this agent’s hooks.",
    changeFailed: "Couldn’t change this hook.",
    changeRefused: "The agent didn’t allow this change.",
    hookGone: "This hook is no longer in the agent’s settings.",
    readOnly: "Read-only",
    allHooksSetting: "All hooks",
    readOnlyReason: {
        policy: "Locked by an administrator",
        unreadable: "Couldn’t read this file",
        allHooksSetting: "Overridden by the all-hooks setting",
        editInFile: "Change it in its file",
        legacyFile: "Legacy file. Edit directly",
    },
    scope: {
        session: "This session",
        workspace: "This project",
        user: "All projects",
        managed: "Managed",
        plugin: "Plugin",
    },
};
