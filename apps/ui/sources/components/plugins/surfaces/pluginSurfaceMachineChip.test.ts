import { describe, expect, it } from 'vitest';

import { pluginSurfacePageOwnsMachineChip } from './pluginSurfaceMachineChip';

const placement = (container: string) => ({ contributionKind: 'surfacePlacement', binding: { kind: 'destination', container } });

describe('who draws a surface Machine chip', () => {
    it('leaves it to the page for an App page and for a companion that page opened', () => {
        expect(pluginSurfacePageOwnsMachineChip(placement('appPage'), false)).toBe(true);
        expect(pluginSurfacePageOwnsMachineChip(placement('rightSidebarTab'), true)).toBe(true);
    });

    it('keeps its own chip for any other side surface', () => {
        expect(pluginSurfacePageOwnsMachineChip(placement('rightSidebarTab'), false)).toBe(false);
        expect(pluginSurfacePageOwnsMachineChip(placement('rightPane'), false)).toBe(false);
        expect(pluginSurfacePageOwnsMachineChip({ contributionKind: 'composerControl', binding: null }, true)).toBe(false);
    });

    it('leaves it to the host for an inline placement, which runs in its host\'s Machine scope; a widget keeps its own', () => {
        const inline = { contributionKind: 'surfacePlacement', binding: { kind: 'inline' } };
        expect(pluginSurfacePageOwnsMachineChip(inline, false, 'agentSettings')).toBe(true);
        expect(pluginSurfacePageOwnsMachineChip(inline, false, 'sessionInfoSection')).toBe(true);
        expect(pluginSurfacePageOwnsMachineChip(inline, false, 'widget')).toBe(false);
        expect(pluginSurfacePageOwnsMachineChip(inline, false, undefined)).toBe(false);
    });

    it('leaves it to the side column for a Details surface beside its own plugin\'s side tab, which draws it once', () => {
        const details = (container: string) => ({ ...placement(container), pluginId: 'acme.db' });
        expect(pluginSurfacePageOwnsMachineChip(details('detailsTab'), false, undefined, 'acme.db')).toBe(true);
        expect(pluginSurfacePageOwnsMachineChip(details('detailsPane'), false, undefined, 'acme.db')).toBe(true);
        // Another plugin's side tab, or none presented, leaves the Details surface its own chip.
        expect(pluginSurfacePageOwnsMachineChip(details('detailsTab'), false, undefined, 'other.plugin')).toBe(false);
        expect(pluginSurfacePageOwnsMachineChip(details('detailsTab'), false, undefined, null)).toBe(false);
        // The side tab itself keeps drawing it.
        expect(pluginSurfacePageOwnsMachineChip(details('rightSidebarTab'), false, undefined, 'acme.db')).toBe(false);
    });

    it('leaves the choice to the plugin page for a task opened beside its Discussion, unless Details reads that Machine', () => {
        const beside = (targetKind: string) => ({ contributionKind: 'surfacePlacement', pluginId: 'acme.tasks',
            binding: { kind: 'destination', container: 'detailsTab', targetKind } });
        expect(pluginSurfacePageOwnsMachineChip(beside('app'), false, undefined, null, false)).toBe(true);
        expect(pluginSurfacePageOwnsMachineChip(beside('app'), false, undefined, null, true)).toBe(false);
        expect(pluginSurfacePageOwnsMachineChip(beside('session'), false, undefined, null, false)).toBe(false);
    });
});
