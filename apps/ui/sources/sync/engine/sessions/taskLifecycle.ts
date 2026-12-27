export type TaskLifecycleEvent = {
    type: 'task_started' | 'task_complete' | 'turn_failed' | 'turn_cancelled' | 'turn_aborted';
    id: string;
    createdAt: number;
};

/** Transcript inference is only a fallback for Sessions without canonical Turn authority. */
export function shouldInferSessionLifecycleFromTranscript(session: Readonly<{ latestTurnId?: string | null }>): boolean {
    return !session.latestTurnId;
}

export function getTaskLifecycleEventFromRawContent(content: unknown, createdAt: number, sidechainId?: string | null): TaskLifecycleEvent | null {
    // A Run terminal belongs to its side transcript and cannot settle the parent Session.
    if (sidechainId) return null;

    const rawContent = content as { content?: { type?: string; data?: { type?: string; id?: string } } } | null;
    const contentType = rawContent?.content?.type;
    const dataType = rawContent?.content?.data?.type;
    const dataId = rawContent?.content?.data?.id;

    if (contentType !== 'acp' && contentType !== 'codex') {
        return null;
    }

    if (
        dataType === 'task_started'
        || dataType === 'task_complete'
        || dataType === 'turn_failed'
        || dataType === 'turn_cancelled'
        || dataType === 'turn_aborted'
    ) {
        if (typeof dataId !== 'string' || dataId.length === 0) {
            return null;
        }
        return { type: dataType, id: dataId, createdAt };
    }

    return null;
}
