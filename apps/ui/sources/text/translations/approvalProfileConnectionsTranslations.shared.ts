import { fillTranslation, type CountedTranslation } from './fillTranslation';

/** The keys and assistants a profile decides for, and a key its profile stopped (lab mcp-connect-1212 r4 `p-failed`, `m-outofdate`, `m-missing`). */
export type ApprovalProfileConnectionsCopy = Readonly<{
    usedByTitle: string;
    usedByDescription: string;
    assistant: string;
    apiToken: string;
    updating: string;
    outOfDate: string;
    partialTitle: string;
    partialBody: string;
    unreadTitle: string;
    unreadBody: string;
    updatingTitle: string;
    outOfDateTitle: string;
    outOfDateChanged: string;
    outOfDateBody: string;
    outOfDateStoppedBody: string;
    deletedTitle: string;
    deletedBody: string;
    sharedTitle: string;
    sharedBody: string;
    choose: string;
    profileDeleted: string;
    profileShared: string;
    updatingConnections: string;
    allUpdated: string;
    usedByNone: string;
    nothing: string;
    doesNothing: string;
    sharedProfileTitle: string;
    sharedProfileBody: string;
    sessions: CountedTranslation;
    connections: CountedTranslation;
    usedByFact: string;
    yours: string;
    failure: Readonly<{
        offline: string;
        profileChanged: string;
        profileUnavailable: string;
        notOwnerExclusive: string;
        connectionGone: string;
        failed: string;
    }>;
}>;

export function createApprovalProfileConnectionsTranslations(copy: ApprovalProfileConnectionsCopy) {
    return {
        approvalProfileConnections: {
            ...copy,
            usedByFact: fillTranslation<{ users: string }>(copy.usedByFact),
            sharedProfileBody: fillTranslation<{ names: string }>(copy.sharedProfileBody),
            partialTitle: fillTranslation<{ updated: number; total: number }>(copy.partialTitle),
            partialBody: fillTranslation<{ names: string }>(copy.partialBody),
            updatingTitle: fillTranslation<{ label: string }>(copy.updatingTitle),
            outOfDateTitle: fillTranslation<{ label: string }>(copy.outOfDateTitle),
            outOfDateChanged: fillTranslation<{ profile: string }>(copy.outOfDateChanged),
            deletedTitle: fillTranslation<{ label: string }>(copy.deletedTitle),
            sharedTitle: fillTranslation<{ label: string }>(copy.sharedTitle),
            allUpdated: fillTranslation<{ count: number }>(copy.allUpdated),
        },
    } as const;
}
