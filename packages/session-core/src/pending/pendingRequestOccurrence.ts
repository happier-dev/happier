/** The producer facts that distinguish repeated uses of a request ID. */
export type PendingRequestOccurrence = PendingRequestOccurrenceFacts & Readonly<{
    serverId?: string | null;
    requestId: string;
}> & (Readonly<{ sessionId: string }> | Readonly<{ runId: string }>);

export type PendingRequestOccurrenceFacts = Readonly<{
    accountId?: string | null;
    turnId?: string;
    requestCreatedAt?: number | null;
}>;

export function pendingRequestOccurrenceFacts(request?: Readonly<{
    turnId?: string;
    createdAt?: number | null;
    requestCreatedAt?: number | null;
    createdAtIsTranscriptOnly?: true;
}> | null): Readonly<{ turnId?: string; requestCreatedAt?: number }> {
    return {
        ...(request?.turnId ? { turnId: request.turnId } : {}),
        ...(request?.requestCreatedAt != null
            ? { requestCreatedAt: request.requestCreatedAt }
            : request?.createdAtIsTranscriptOnly !== true && request?.createdAt != null
                ? { requestCreatedAt: request.createdAt } : {}),
    };
}

/** A legacy capture can match by ID when it was given no more specific facts. */
export function matchesPendingRequestOccurrence(expected: PendingRequestOccurrence, actual: PendingRequestOccurrence): boolean {
    const sameAsker = 'runId' in expected ? 'runId' in actual && expected.runId === actual.runId
        : 'sessionId' in actual && expected.sessionId === actual.sessionId;
    return sameAsker && expected.requestId === actual.requestId
        && (expected.serverId == null || expected.serverId === actual.serverId)
        && (expected.accountId == null || actual.accountId == null || expected.accountId === actual.accountId)
        && (expected.turnId === undefined || expected.turnId === actual.turnId)
        && (expected.requestCreatedAt == null || expected.requestCreatedAt === actual.requestCreatedAt);
}

export function pendingRequestOccurrenceKey(occurrence: PendingRequestOccurrence): string {
    const asker = 'runId' in occurrence ? ['run', occurrence.runId] : ['session', occurrence.sessionId];
    return JSON.stringify([occurrence.serverId ?? null, occurrence.accountId ?? null, asker,
        occurrence.requestId, occurrence.turnId ?? null, occurrence.requestCreatedAt ?? null]);
}

/** A tool transcript row may be written after its request, and some rows omit the turn. */
export function matchesPendingRequestTranscript(
    expected: PendingRequestOccurrenceFacts,
    row: Readonly<{ turnId?: string; createdAt: number | null }>,
): boolean {
    return (expected.turnId === undefined || row.turnId === undefined || expected.turnId === row.turnId)
        && (expected.requestCreatedAt == null || row.createdAt === null || row.createdAt >= expected.requestCreatedAt);
}
