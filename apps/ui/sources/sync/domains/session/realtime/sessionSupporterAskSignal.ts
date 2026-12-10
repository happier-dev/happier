type LiveTaskEvent = 'task_started' | 'task_complete';
type Listener = (serverId: string, sessionId: string, event: LiveTaskEvent) => void;

const listeners = new Set<Listener>();

export function subscribeSessionSupporterAskSignal(listener: Listener): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function publishSessionSupporterAskSignal(serverId: string, sessionId: string, event: string): void {
    if (event !== 'task_started' && event !== 'task_complete') return;
    for (const listener of listeners) listener(serverId, sessionId, event);
}
