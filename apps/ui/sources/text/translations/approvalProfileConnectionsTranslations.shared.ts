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
    sharedProfileTitle: string;
    sharedProfileBody: string;
    failure: Readonly<{
        offline: string;
        profileChanged: string;
        profileUnavailable: string;
        notOwnerExclusive: string;
        connectionGone: string;
        failed: string;
    }>;
}>;

/** Every value goes in at once, so a key's or profile's own name is never read as a placeholder. */
const fill = <T extends Readonly<Record<string, string | number>>>(template: string) => (values: T): string =>
    template.replace(/\{(\w+)\}/g, (whole, key: string) => key in values ? String(values[key]) : whole);

export function createApprovalProfileConnectionsTranslations(copy: ApprovalProfileConnectionsCopy) {
    return {
        approvalProfileConnections: {
            ...copy,
            sharedProfileBody: fill<{ names: string }>(copy.sharedProfileBody),
            partialTitle: fill<{ updated: number; total: number }>(copy.partialTitle),
            partialBody: fill<{ names: string }>(copy.partialBody),
            updatingTitle: fill<{ label: string }>(copy.updatingTitle),
            outOfDateTitle: fill<{ label: string }>(copy.outOfDateTitle),
            outOfDateChanged: fill<{ profile: string }>(copy.outOfDateChanged),
            deletedTitle: fill<{ label: string }>(copy.deletedTitle),
            sharedTitle: fill<{ label: string }>(copy.sharedTitle),
            allUpdated: fill<{ count: number }>(copy.allUpdated),
        },
    } as const;
}
