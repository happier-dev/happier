import { createStore } from 'zustand/vanilla';
import type { IconName } from '@/components/ui/icons/Icon';

/** The row's leading mark, as the palette and sidebar draw it: a Session's Agent, else the destination's icon. */
export type RecentPlaceMark = Readonly<{ kind: 'agent'; agentId: string | null }> | Readonly<{ kind: 'icon'; icon: IconName }>;
export type RecentPlace = Readonly<{ id: string; title: string; subtitle: string; mark: RecentPlaceMark;
    request: Readonly<{ actionId: 'workspace.tabs.activate' | 'session.open'; input: unknown }> }>;
export type RecentPlacesSnapshot = Readonly<{ places: readonly RecentPlace[]; index: number }> | null;

export function createRecentPlacesSwitcher(input: Readonly<{
    read: () => readonly RecentPlace[];
    activate: (place: RecentPlace) => void;
    restoreFocus: () => void;
}>) {
    const store = createStore<RecentPlacesSnapshot>(() => null);
    let releaseKey: string | null = null;
    const cancel = () => {
        if (!store.getState()) return;
        store.setState(null, true);
        input.restoreFocus();
    };
    const commit = () => {
        const snapshot = store.getState();
        if (!snapshot) return;
        store.setState(null, true);
        input.activate(snapshot.places[snapshot.index]);
    };
    const cycle = (direction: number) => {
        const snapshot = store.getState();
        const places = snapshot?.places ?? input.read();
        if (!places.length) return;
        const index = ((snapshot?.index ?? 0) + direction + places.length) % places.length;
        store.setState({ places, index }, true);
    };
    return { store, cycle, commit, cancel,
        open: () => { releaseKey = null; cycle(1); },
        keyDown: (event: Readonly<{ key: string; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean }>) => {
            if (!store.getState()) {
                releaseKey = event.ctrlKey ? 'Control' : event.altKey ? 'Alt' : event.metaKey ? 'Meta' : null;
                return false;
            }
            if (event.key === 'Escape') { cancel(); return true; }
            if (event.key === 'Enter') { commit(); return true; }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                cycle(event.key === 'ArrowDown' ? 1 : -1); return true;
            }
            return false;
        },
        keyUp: (event: Readonly<{ key: string }>) => {
            if (!store.getState() || event.key !== releaseKey) return false;
            commit(); return true;
        } };
}
