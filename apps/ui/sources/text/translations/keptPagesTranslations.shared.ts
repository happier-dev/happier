export const en = {
    title: "You keep here",
    keep: "Keep in Overview",
    keepHint: "Under “You keep here”, always the newest",
    takeOut: "Take it out of Overview",
    takeOutHint: "The page itself stays",
    gone: "This page was deleted",
    remove: "Take it out",
    unavailable: "Can’t be opened right now",
    failed: "That wasn’t saved. Try again.",
    stays: "It stays in Overview",
    takenOut: "Taken out of Overview",
} as const;

export type KeptPagesTranslations = Record<keyof typeof en, string>;
