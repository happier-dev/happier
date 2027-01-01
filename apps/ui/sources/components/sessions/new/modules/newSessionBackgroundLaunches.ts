import * as React from 'react';

type BackgroundLaunchRecovery = Readonly<{ label: string; onPress: () => void }>;

export type NewSessionBackgroundLaunchSnapshot = Readonly<{
    /** Launches handed to the background and not yet settled. */
    starting: number;
    /** The latest settled: its Session to open, or the failure and the draft that kept its text. */
    latest:
        | Readonly<{ kind: 'started'; href: string }>
        | Readonly<{ kind: 'failed'; message: string; title?: string; draftId: string | null; recovery?: BackgroundLaunchRecovery }>
        | null;
}>;

/** The Session a route shows, or the one a started launch offers to open. */
export function readRouteSessionId(href: string): string | null {
    return /\/session\/([^/?#]+)/.exec(href)?.[1] ?? null;
}

const EMPTY: NewSessionBackgroundLaunchSnapshot = Object.freeze({ starting: 0, latest: null });
let snapshot = EMPTY;
const listeners = new Set<() => void>();

function publish(next: NewSessionBackgroundLaunchSnapshot): void {
    snapshot = next;
    for (const listener of listeners) listener();
}

/**
 * One owner for what a composer says about launches that left it behind: the Docked host's last started
 * Session and every other surface read this. Nothing persists, because the Session list and the retained
 * draft already outlive a restart.
 */
export const newSessionBackgroundLaunches = {
    begin(): void {
        publish({ ...snapshot, starting: snapshot.starting + 1 });
    },
    started(href: string): void {
        publish({ starting: Math.max(0, snapshot.starting - 1), latest: { kind: 'started', href } });
    },
    /** A Session this composer presented in place, or one a background launch committed but still starts. */
    presented(href: string): void {
        publish({ ...snapshot, latest: { kind: 'started', href } });
    },
    /**
     * Failed launches return to the draft that retained their text. A launch without a retained draft
     * keeps its presented Session as the receipt, where the first message states the failure.
     * `title` is what failed, where its presenter names that better than "Error".
     */
    failed(message: string, draftId: string | null, presentedHref: string | null = null, recovery?: BackgroundLaunchRecovery, title?: string): void {
        publish({ starting: Math.max(0, snapshot.starting - 1),
            latest: recovery ? { kind: 'failed', message, title, draftId, recovery }
                : presentedHref && !draftId ? { kind: 'started', href: presentedHref } : { kind: 'failed', message, title, draftId } });
    },
    /** The launch ended without an outcome to report (its Account or draft went away). */
    ended(): void {
        publish({ ...snapshot, starting: Math.max(0, snapshot.starting - 1) });
    },
    dismiss(): void {
        if (snapshot.latest) publish({ ...snapshot, latest: null });
    },
    resetForTests(): void {
        snapshot = EMPTY;
        listeners.clear();
    },
    read: (): NewSessionBackgroundLaunchSnapshot => snapshot,
    subscribe(listener: () => void): () => void {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    },
};

export function useNewSessionBackgroundLaunches(): NewSessionBackgroundLaunchSnapshot {
    return React.useSyncExternalStore(newSessionBackgroundLaunches.subscribe, newSessionBackgroundLaunches.read, newSessionBackgroundLaunches.read);
}
