import * as React from 'react';

/** Requests whose first answer this App is still carrying out: running the Action and telling the asking Session. */
type InFlightAnswer = 'approve' | 'reject' | 'cancel' | 'check_consent';

let deciding: ReadonlyMap<string, InFlightAnswer> = new Map();
const listeners = new Set<() => void>();

function publish(next: ReadonlyMap<string, InFlightAnswer>): void {
    deciding = next;
    for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

/** While it runs, no view of this App reads the request as left behind. */
export async function decideApprovalHere<T>(artifactId: string, answer: InFlightAnswer, decide: () => Promise<T>): Promise<T> {
    if (deciding.has(artifactId)) return await decide();
    publish(new Map(deciding).set(artifactId, answer));
    try {
        return await decide();
    } finally {
        const next = new Map(deciding);
        next.delete(artifactId);
        publish(next);
    }
}

export function useApprovalAnswerInFlight(artifactId: string): InFlightAnswer | undefined {
    const read = () => deciding.get(artifactId);
    return React.useSyncExternalStore(subscribe, read, read);
}

export function useApprovalsDecidingHere(): ReadonlyMap<string, InFlightAnswer> {
    return React.useSyncExternalStore(subscribe, () => deciding, () => deciding);
}
