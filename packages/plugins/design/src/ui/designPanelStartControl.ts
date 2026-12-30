/** A mounted draw control admits a new start once the same command or retry slot settles. */
export function createDesignPanelStartControl() {
    const pending = new Set<number | 'regenerate'>();
    return async (control: number | 'regenerate', start: () => Promise<void>) => {
        if (pending.has(control)) return;
        pending.add(control);
        try {
            await start();
        } finally {
            pending.delete(control);
        }
    };
}
