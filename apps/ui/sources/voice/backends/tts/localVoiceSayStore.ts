import type { SessionAddress } from '@/sync/domains/session/sessionAddress';

export type LocalVoiceSayState = 'idle' | 'preparing' | 'speaking';

/** Ephemeral presentation identity; never included in synthesis or Action payloads. */
export type LocalVoiceSaySource = Readonly<{ sessionAddress: SessionAddress; routeMessageId: string }>;

let sharedSayState: LocalVoiceSayState = 'idle';
let sharedSaySource: LocalVoiceSaySource | null = null;
let sharedStopHandler: (() => boolean) | null = null;
const sharedSayListeners = new Set<() => void>();

export function readSharedVoiceSayState(): LocalVoiceSayState {
    return sharedSayState;
}

export function readSharedVoiceSaySource(): LocalVoiceSaySource | null {
    return sharedSaySource;
}

export function subscribeSharedVoiceSay(listener: () => void): () => void {
    sharedSayListeners.add(listener);
    return () => {
        sharedSayListeners.delete(listener);
    };
}

export function setSharedVoiceSaySource(source: LocalVoiceSaySource | null): void {
    sharedSaySource = source;
}

export function publishSharedVoiceSayState(next: LocalVoiceSayState): void {
    if (sharedSayState === next) return;
    sharedSayState = next;
    if (next === 'idle') sharedSaySource = null;
    for (const listener of sharedSayListeners) listener();
}

export function registerSharedVoiceSayStopper(stopper: () => boolean): void {
    sharedStopHandler = stopper;
}

export function stopSharedVoiceSay(): boolean {
    if (sharedStopHandler) return sharedStopHandler();
    if (sharedSayState === 'idle') return false;
    publishSharedVoiceSayState('idle');
    return true;
}
