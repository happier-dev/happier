import { createApiTokenActionsTranslations } from '../apiTokenActionsTranslations.shared';
export const apiTokenActions = createApiTokenActionsTranslations({
    custom: "Custom selection",
    customDescription: "Pick the Actions one by one.",
    customCount: "Actions picked: {count}",
    chooseActions: "Choose Actions",
    readOnlyDescription: "Built in. Every Action that only reads, now and later.",
    allDescription: "Everything your Account settings allow, within the sessions, machines and models you choose.",
    sharedDescription: "Someone else owns it, so it can’t be used here. Make a copy of your own.",
    makeCopy: "Make a copy of {name}",
    profilesUnread: "Your profiles couldn’t be read. You can still use the choices above.",
    profilesNote: "Profiles live in Settings → Actions. Changing one reaches every key and connection that uses it.",
});
