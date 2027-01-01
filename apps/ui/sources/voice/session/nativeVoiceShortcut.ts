import { resolveAppUrlScheme } from '@/utils/url/appScheme';

export function resolveNativeVoiceShortcutUrl(): string {
    return `${resolveAppUrlScheme()}://voice/start`;
}

export type VoiceShortcutRequest = Readonly<{
    claim: () => boolean;
    finish: () => void;
}>;

const listeners = new Set<() => void>();
let pendingRequest: VoiceShortcutRequest | null = null;

export function captureNativeVoiceShortcut(path: string): boolean {
    if (path !== resolveNativeVoiceShortcutUrl()) return false;
    if (pendingRequest) return true;

    let claimed = false;
    const request: VoiceShortcutRequest = {
        claim() {
            if (claimed || pendingRequest !== request) return false;
            claimed = true;
            return true;
        },
        finish() {
            if (pendingRequest !== request) return;
            pendingRequest = null;
            listeners.forEach(listener => listener());
        },
    };
    pendingRequest = request;
    listeners.forEach(listener => listener());
    return true;
}

export function readNativeVoiceShortcut(): VoiceShortcutRequest | null {
    return pendingRequest;
}

export function subscribeToNativeVoiceShortcut(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
