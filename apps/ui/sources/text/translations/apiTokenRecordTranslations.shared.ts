import { fillTranslation, type CountedTranslation } from './fillTranslation';

/** One API token's or assistant connection's record page (lab mcp-connect-1212 r4 `m-*`). */
export type ApiTokenRecordCopy = Readonly<{
    access: string;
    /** In a list row, after what it can do. */
    used: string;
    connected: string;
    accessDescription: string;
    canDo: string;
    custom: string;
    profileNamed: string;
    openProfile: string;
    canAnswer: string;
    /** After what a read-only key can do, once it may answer permission requests. */
    readOnlyCanAnswer: string;
    everywhere: string;
    requests: string;
    youAnswer: string;
    youAnswerDetail: string;
    itAnswers: string;
    itAnswersDetail: string;
    itAnswersDetailWithBackgroundRuns: string;
    more: string;
    connection: string;
    token: string;
    signedInAs: string;
    lastsUntil: string;
    lastsUntilDetail: string;
    expires: string;
    expired: string;
    /** How long the key was made to last, in days. */
    expiresAfter: CountedTranslation;
    createdBy: string;
    never: string;
    app: string;
    appDetail: string;
    appDetailPerson: string;
    appDetailUnknown: string;
    how: string;
    howValue: string;
    howDetail: string;
    address: string;
    tokenDetail: string;
    developers: string;
    tokenId: string;
    expiredTitle: string;
    expiredTokenTitle: string;
    expiredBody: string;
    expiredTokenBody: string;
    reconnect: string;
    disconnect: string;
    disconnectDetail: string;
    saveAccessToChangeEncryptedContent: string;
    saveAccessForComputerCalls: string;
    revokeNamed: string;
    ownSelection: string;
    savedNotUsed: string;
}>;

export function createApiTokenRecordTranslations(copy: ApiTokenRecordCopy) {
    return {
        apiTokenRecord: {
            ...copy,
            used: fillTranslation<{ when: string }>(copy.used),
            connected: fillTranslation<{ date: string }>(copy.connected),
            ownSelection: fillTranslation<{ label: string }>(copy.ownSelection),
            savedNotUsed: fillTranslation<{ label: string }>(copy.savedNotUsed),
            accessDescription: fillTranslation<{ home: string }>(copy.accessDescription),
            custom: fillTranslation<{ count: number }>(copy.custom),
            profileNamed: fillTranslation<{ name: string }>(copy.profileNamed),
            youAnswerDetail: fillTranslation<{ label: string }>(copy.youAnswerDetail),
            itAnswers: fillTranslation<{ label: string }>(copy.itAnswers),
            itAnswersDetail: fillTranslation<{ label: string }>(copy.itAnswersDetail),
            itAnswersDetailWithBackgroundRuns: fillTranslation<{ label: string }>(copy.itAnswersDetailWithBackgroundRuns),
            more: fillTranslation<{ count: number }>(copy.more),
            expiredTitle: fillTranslation<{ date: string }>(copy.expiredTitle),
            expiredTokenTitle: fillTranslation<{ date: string }>(copy.expiredTokenTitle),
            expiredBody: fillTranslation<{ label: string; home: string }>(copy.expiredBody),
            expiredTokenBody: fillTranslation<{ label: string; home: string }>(copy.expiredTokenBody),
            disconnectDetail: fillTranslation<{ label: string }>(copy.disconnectDetail),
            revokeNamed: fillTranslation<{ label: string }>(copy.revokeNamed),
        },
    } as const;
}
