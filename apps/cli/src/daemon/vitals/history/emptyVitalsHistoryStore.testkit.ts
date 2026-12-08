import type { MinuteHistoryStore } from './minuteHistoryStore';

export const emptyVitalsHistoryStore = {
    read: async () => [],
    append: async () => true,
    prune: async () => undefined,
    appendAlert: async () => undefined,
    minutes: () => [],
    alerts: () => [],
    alertTransitions: () => [],
} satisfies MinuteHistoryStore;
