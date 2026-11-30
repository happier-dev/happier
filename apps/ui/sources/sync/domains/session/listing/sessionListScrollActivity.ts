// Published by the Session list's existing scroll-idle timer, and read by viewport demand.
let active = false;
const listeners = new Set<() => void>();

export function getSessionListScrollActive(): boolean {
    return active;
}

export function subscribeSessionListScrollActivity(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function publishSessionListScrollActivity(next: boolean): void {
    if (active === next) return;
    active = next;
    for (const listener of listeners) listener();
}
