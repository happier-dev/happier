import { fillTranslation, type CountedTranslation } from './fillTranslation';

/** Creating an API token (lab mcp-connect-1212 r4 `t-limited`) and where a key's Actions come from (`t-chooser`). */
export type ApiTokenActionsCopy = Readonly<{
    custom: string;
    customDescription: string;
    customCount: string;
    chooseActions: string;
    allDescription: string;
    sharedDescription: string;
    sharedBy: string;
    makeCopy: string;
    profilesUnread: string;
    profilesNote: string;
    createSubtitle: string;
    name: string;
    canDo: string;
    fullDescription: string;
    moreAccess: string;
    moreOff: string;
    moreOn: string;
    homeReads: string;
    shownOnce: string;
    unnamed: string;
    stepLead: string;
    onlyThese: string;
    targetsTitle: string;
    targetsLead: string;
    modelsTitle: string;
    modelsLead: string;
    automationsTitle: string;
    websitesTitle: string;
    scriptsOnly: string;
    /** A saved credential a new token may use, and the removal of that access after the token is revoked. */
    savedCredential: string;
    savedCredentialNone: string;
    savedCredentialNote: string;
    credentialNotConnected: string;
    accessEnding: string;
    accessUnread: string;
    /** What a saved profile holds, and which connections use it (`t-chooser`). */
    profileActions: CountedTranslation;
    profileChanged: CountedTranslation;
    profileUsedBy: CountedTranslation<{ names: string }>;
}>;

export function createApiTokenActionsTranslations(copy: ApiTokenActionsCopy) {
    return {
        apiTokenActions: {
            ...copy,
            customDescription: fillTranslation<{ name: string }>(copy.customDescription),
            targetsTitle: fillTranslation<{ name: string }>(copy.targetsTitle),
            modelsTitle: fillTranslation<{ name: string }>(copy.modelsTitle),
            automationsTitle: fillTranslation<{ name: string }>(copy.automationsTitle),
            customCount: fillTranslation<{ count: number }>(copy.customCount),
            sharedBy: fillTranslation<{ name: string }>(copy.sharedBy),
            makeCopy: fillTranslation<{ name: string }>(copy.makeCopy),
            credentialNotConnected: fillTranslation<{ name: string }>(copy.credentialNotConnected),
        },
    } as const;
}
