import * as React from 'react';

/** Requests whose first answer this App is still carrying out: running the Action and telling the asking Session. */
let deciding: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function publish(next: ReadonlySet<string>): void {
    deciding = next;
    for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

/** While it runs, no view of this App reads the request as left behind. */
export async function decideApprovalHere<T>(artifactId: string, decide: () => Promise<T>): Promise<T> {
    if (deciding.has(artifactId)) return await decide();
    publish(new Set([...deciding, artifactId]));
    try {
        return await decide();
    } finally {
        publish(new Set([...deciding].filter(id => id !== artifactId)));
    }
}

export function useApprovalsDecidingHere(): ReadonlySet<string> {
    return React.useSyncExternalStore(subscribe, () => deciding, () => deciding);
}
