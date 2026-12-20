import { fillTranslation } from './fillTranslation';

/** Where an API key's Actions come from (lab mcp-connect-1212 r4 `t-chooser`). */
export type ApiTokenActionsCopy = Readonly<{
    custom: string;
    customDescription: string;
    customCount: string;
    chooseActions: string;
    readOnlyDescription: string;
    allDescription: string;
    sharedDescription: string;
    makeCopy: string;
    profilesUnread: string;
    profilesNote: string;
}>;

export function createApiTokenActionsTranslations(copy: ApiTokenActionsCopy) {
    return {
        apiTokenActions: {
            ...copy,
            customCount: fillTranslation<{ count: number }>(copy.customCount),
            makeCopy: fillTranslation<{ name: string }>(copy.makeCopy),
        },
    } as const;
}
