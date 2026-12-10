import { parseSessionPaneUrlState, serializeSessionPaneUrlState, type SessionPaneUrlState } from './sessionPaneUrlState';

const SESSION_PANE_STORED_STATE_KEY_PREFIX = 'happier.sessionPaneState.v1:';
const probedSessionStorageAvailability = new WeakMap<Storage, boolean>();

function getSessionStorage(): Storage | null {
    const candidate = (globalThis as { sessionStorage?: Storage }).sessionStorage;
    if (!candidate) {
        return null;
    }

    const cached = probedSessionStorageAvailability.get(candidate);
    if (cached !== undefined) {
        return cached ? candidate : null;
    }

    try {
        const probeKey = `${SESSION_PANE_STORED_STATE_KEY_PREFIX}__probe__`;
        candidate.setItem(probeKey, '1');
        candidate.removeItem(probeKey);
        probedSessionStorageAvailability.set(candidate, true);
        return candidate;
    } catch {
        probedSessionStorageAvailability.set(candidate, false);
        return null;
    }
}

function createStorageKey(scopeKey: string): string {
    return `${SESSION_PANE_STORED_STATE_KEY_PREFIX}${scopeKey}`;
}

export function readStoredSessionPaneUrlState(scopeKey: string): SessionPaneUrlState | null {
    const storage = getSessionStorage();
    if (!storage) {
        return null;
    }

    const raw = storage.getItem(createStorageKey(scopeKey));
    if (!raw) {
        return null;
    }

    try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        return parseSessionPaneUrlState(parsed);
    } catch {
        return null;
    }
}

export function writeStoredSessionPaneUrlState(scopeKey: string, state: SessionPaneUrlState | null): void {
    const storage = getSessionStorage();
    if (!storage) {
        return;
    }

    const storageKey = createStorageKey(scopeKey);
    if (!state) {
        if (storage.getItem(storageKey) !== null) {
            storage.removeItem(storageKey);
        }
        return;
    }

    const serialized = JSON.stringify(serializeSessionPaneUrlState(state));
    if (storage.getItem(storageKey) !== serialized) {
        storage.setItem(storageKey, serialized);
    }
}
