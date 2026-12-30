import { createContext, useContext, useLayoutEffect } from 'react';

let openEntries = 0;
let mediaLifetime = new AbortController();
const listeners = new Set<() => void>();

export const isPrivateEntryOpen = () => openEntries > 0;
/** Media prepared before a private entry stays retired after the form closes. */
export const readPrivateEntryMediaSignal = () => mediaLifetime.signal;

/** Entry withdraws active media. Only the person can share or unmute again. */
export function subscribeToPrivateEntry(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** A confidential form can cover all its fields and saved choices with one lifetime. */
export const PrivateEntryFormContext = createContext(false);

export function usePrivateEntry(open: boolean): void {
    const coveredByForm = useContext(PrivateEntryFormContext);
    useLayoutEffect(() => {
        if (!open || coveredByForm) return;
        if (++openEntries === 1) {
            mediaLifetime.abort();
            for (const listener of listeners) listener();
        }
        return () => {
            if (--openEntries === 0) {
                mediaLifetime = new AbortController();
            }
        };
    }, [coveredByForm, open]);
}
