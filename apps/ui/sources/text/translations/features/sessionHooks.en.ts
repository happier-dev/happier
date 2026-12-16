import type { SessionHooksCopy } from '../sessionHooksTranslations.shared';

export const sessionHooks: SessionHooksCopy = {
    title: "Hooks",
    description: "Commands the agent runs by itself at certain moments.",
    restartToApply: "Changes apply after this session restarts.",
    empty: "This agent has no hooks set up.",
    unsupported: "This agent doesn’t share its hooks with Happier.",
    notRunning: "Hooks show here while this session is running.",
    readFailed: "Couldn’t read this agent’s hooks.",
    changeFailed: "Couldn’t change this hook.",
    changeRefused: "The agent didn’t allow this change.",
    hookGone: "This hook is no longer in the agent’s settings.",
    readOnly: "Read-only",
    turnOn: "Turn on",
    turnOff: "Turn off",
    confirmOn: ({ hook }) => `Turn on ${hook}?`,
    confirmOff: ({ hook }) => `Turn off ${hook}?`,
    confirmBody: "This changes the agent’s own hook settings, so other sessions that use them can change too.",
    scope: {
        session: "This session",
        workspace: "This project",
        user: "All projects",
        managed: "Managed",
        plugin: "Plugin",
    },
};
