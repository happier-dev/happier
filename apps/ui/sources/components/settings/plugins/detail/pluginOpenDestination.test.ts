import { describe, expect, it, vi } from 'vitest';
import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';
import type { CompactAppDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';

installSettingsViewCommonModuleMocks();
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());

const { selectPluginOpenDestination } = await import('./PluginDetailHeader');

function page(pluginId: string, localId: string, overrides: Partial<CompactAppDestination> = {}): CompactAppDestination {
    return {
        kind: 'plugin', container: 'appPage', id: `plugin:${pluginId}:${localId}`, destination: { pluginId, localId },
        title: localId, icon: 'puzzle-piece', order: 0, placement: 'rail', activation: 'navigate',
        routePath: `/plugins/${pluginId}/${localId}`, availability: 'available', ...overrides,
    } as CompactAppDestination;
}

describe('a plugin page offers to open the plugin', () => {
    it("opens the plugin's first openable app page and never another plugin's or a sidebar tab", () => {
        const catalog = [
            page('happier.other', 'home'),
            { ...page('happier.channels', 'panel'), container: 'rightSidebarTab' } as CompactAppDestination,
            page('happier.channels', 'channels'),
            page('happier.channels', 'bots'),
        ];
        expect(selectPluginOpenDestination(catalog, 'happier.channels')?.id).toBe('plugin:happier.channels:channels');
        expect(selectPluginOpenDestination(catalog, 'happier.tasks')).toBeNull();
    });

    it("prefers the page a plugin puts in the navigation over one reached from elsewhere", () => {
        const catalog = [page('happier.triage', 'tasks', { contextual: true }), page('happier.triage', 'triage')];
        expect(selectPluginOpenDestination(catalog, 'happier.triage')?.id).toBe('plugin:happier.triage:triage');
        expect(selectPluginOpenDestination(catalog.slice(0, 1), 'happier.triage')?.id).toBe('plugin:happier.triage:tasks');
    });
});
