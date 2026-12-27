import { describe, expect, it, vi } from 'vitest';

import type { AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';

import { moveEmbeddedTerminalToDockLocation } from './embeddedTerminalDocking';

describe('moveEmbeddedTerminalToDockLocation', () => {
    it('opens the new pane only after the browser has saved the new location', async () => {
        let savedLocation = 'bottom';
        let finishSave = () => {};
        const locationsWhenOpened: string[] = [];
        const closeBottom = vi.fn();
        const pane = {
            scopeState: {
                right: { isOpen: false, activeTabId: null },
                bottom: { isOpen: true, activeTabId: 'terminal' },
                details: { tabs: [] },
            },
            closeBottom,
            openRight: () => { locationsWhenOpened.push(savedLocation); },
            setRightTab: vi.fn(),
        } as unknown as AppPaneScopeApi;

        const moved = moveEmbeddedTerminalToDockLocation({
            pane,
            dockLocation: 'sidebar',
            saveDockLocation: (next) => new Promise<void>((resolve) => {
                finishSave = () => { savedLocation = next; resolve(); };
            }),
        });
        await Promise.resolve();
        expect(locationsWhenOpened).toEqual([]);
        expect(closeBottom).not.toHaveBeenCalled();

        finishSave();
        await moved;
        expect(locationsWhenOpened).toEqual(['sidebar']);
        expect(closeBottom).toHaveBeenCalledTimes(1);
    });
});
