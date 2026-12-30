export type ActivityQuestionTarget = Readonly<{
    sessionId: string;
    requestId: string;
    turnId: string;
    requestCreatedAt: number;
}>;

/** An incomplete notice can still open its Session. Only a complete occurrence can select a question. */
export function readActivityQuestionTarget(value: unknown): ActivityQuestionTarget | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const { sessionId, requestId, turnId, requestCreatedAt } = value as Record<string, unknown>;
    if (typeof sessionId !== 'string' || !sessionId.trim()
        || typeof requestId !== 'string' || !requestId.trim()
        || typeof turnId !== 'string' || !turnId.trim()
        || typeof requestCreatedAt !== 'number' || !Number.isSafeInteger(requestCreatedAt) || requestCreatedAt < 0) return undefined;
    return { sessionId: sessionId.trim(), requestId: requestId.trim(), turnId: turnId.trim(), requestCreatedAt };
}
