export const PANE_KEYBOARD_REGION_ORDER = ['rail', 'navigation', 'right', 'details', 'main', 'bottom'] as const;
export type PaneKeyboardRegion = typeof PANE_KEYBOARD_REGION_ORDER[number] | 'sessionList' | 'rightTabs';
type PaneRegionFocusEntry = 'first';
type PaneRegionFocusOwner = Readonly<{ visible: boolean; containsFocus: boolean; focus(entry?: PaneRegionFocusEntry): boolean }>;

/** Geometry owners publish visibility; cycling never guesses presentation from retained content. */
export function createPaneRegionFocusModel() {
    const owners = new Map<PaneKeyboardRegion, Map<() => PaneRegionFocusOwner, boolean>>();
    const readOwner = (region: PaneKeyboardRegion) => {
        const entries = [...(owners.get(region)?.entries() ?? [])].reverse();
        return entries.find(([, fallback]) => !fallback)?.[0]() ?? entries[0]?.[0]();
    };
    return {
        register(region: PaneKeyboardRegion, read: () => PaneRegionFocusOwner, fallback = false): () => void {
            let entries = owners.get(region);
            if (!entries) owners.set(region, entries = new Map());
            entries.set(read, fallback);
            return () => { entries.delete(read); if (entries.size === 0) owners.delete(region); };
        },
        /** Whether a named region is on screen now: what a "Focus …" command needs before it is offered. */
        isRegionVisible(region: PaneKeyboardRegion): boolean {
            return readOwner(region)?.visible === true;
        },
        containsFocus(region: PaneKeyboardRegion): boolean {
            return readOwner(region)?.containsFocus === true;
        },
        focusRegion(region: PaneKeyboardRegion, entry?: PaneRegionFocusEntry): boolean {
            const owner = readOwner(region);
            return owner?.visible === true && owner.focus(entry);
        },
        focus(direction: 'next' | 'previous'): boolean {
            const visible = PANE_KEYBOARD_REGION_ORDER.flatMap(region => {
                const owner = readOwner(region);
                return owner?.visible ? [owner] : [];
            });
            if (visible.length === 0) return false;
            const focused = visible.findIndex(owner => owner.containsFocus);
            const step = direction === 'next' ? 1 : -1;
            const start = focused === -1 ? (step === 1 ? -1 : 0) : focused;
            for (let offset = 1; offset <= visible.length; offset += 1) {
                const candidate = visible[(start + step * offset + visible.length) % visible.length]!;
                if (candidate.focus()) return true;
            }
            return false;
        },
    };
}

export const paneRegionFocus = createPaneRegionFocusModel();
export function focusPaneRegion(direction: 'next' | 'previous'): boolean { return paneRegionFocus.focus(direction); }
export function isNamedPaneRegionVisible(region: PaneKeyboardRegion): boolean { return paneRegionFocus.isRegionVisible(region); }
export function focusNamedPaneRegion(region: PaneKeyboardRegion, entry?: PaneRegionFocusEntry): boolean {
    return paneRegionFocus.focusRegion(region, entry);
}
