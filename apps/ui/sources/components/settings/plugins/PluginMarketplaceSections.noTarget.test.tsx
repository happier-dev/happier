import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';

installSettingsViewCommonModuleMocks();
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ View: 'View' });
});
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());

// Collect the screen graph before the case timer starts, as the adjacent installed suite does.
await import('./PluginMarketplaceSections');

/**
 * With no machine chosen nothing has been read or searched: the page says what to do next instead
 * of an empty list or "No plugins matched this search".
 */
describe('Plugins page without a chosen machine', () => {
    afterEach(standardCleanup);

    it('shows the shared loading mark while catalog discovery is active and removes it when loading ends', async () => {
        const { DiscoverStatusSummary } = await import('./PluginMarketplaceSections');
        const props = { error: null, stale: false, entryCount: 0, sourceStatuses: [], diagnostics: [], nonInstallable: [], selectedSourceTitle: null };
        const screen = await renderScreen(<DiscoverStatusSummary {...props} loading />);
        const marks = () => screen.findAll((node) => node.type === 'span' && node.props?.['data-happier-activity-spinner'] !== undefined);
        expect(marks()).toHaveLength(1);
        await screen.update(<DiscoverStatusSummary {...props} loading={false} />);
        expect(marks()).toHaveLength(0);
    });


    it('asks for a machine instead of claiming Browse found nothing', async () => {
        const { DiscoverStatusSummary } = await import('./PluginMarketplaceSections');
        const screen = await renderScreen(<DiscoverStatusSummary loading={false} error={null} stale={false} entryCount={0}
            sourceStatuses={[]} diagnostics={[]} nonInstallable={[]} selectedSourceTitle={null} noTarget />);
        const text = screen.getTextContent();
        expect(text).toContain('settingsPlugins.surfaces.chooseMachineBrowse');
        expect(text).not.toContain('settingsPlugins.discover.status.empty');
    });

    it('says what the Home needs instead of asking to choose when it has no Machine', async () => {
        const { DiscoverStatusSummary } = await import('./PluginMarketplaceSections');
        const screen = await renderScreen(<DiscoverStatusSummary loading={false} error={null} stale={false} entryCount={0}
            sourceStatuses={[]} diagnostics={[]} nonInstallable={[]} selectedSourceTitle={null} noTarget
            noTargetMessage="settingsPlugins.targetSelection.noMachine" />);
        const text = screen.getTextContent();
        expect(text).toContain('settingsPlugins.targetSelection.noMachine');
        expect(text).not.toContain('settingsPlugins.surfaces.chooseMachineBrowse');
    });

    it('asks for a machine instead of rendering an empty Installed list', async () => {
        const { InstalledPluginsSection } = await import('./PluginMarketplaceSections');
        const screen = await renderScreen(<InstalledPluginsSection collectionState="noTarget" installedPlugins={[]}
            presentation="grid" searchText="" onClearSearch={() => {}} onRetry={() => {}}
            onAdd={() => {}} canRunActions={false} isPluginActionInFlight={() => false}
            onNavigateToPlugin={() => {}} onRunAction={() => {}} />);
        expect(screen.findByTestId('settings.plugins.marketplace.installed.noTarget')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.loading')).toBeNull();
    });

    it('asks for a machine instead of saying the machine reported no development sources', async () => {
        const { DevelopmentPluginsSection } = await import('./PluginMarketplaceSections');
        const noop = () => {};
        const screen = await renderScreen(<DevelopmentPluginsSection developmentPlugins={[]} targetNeed={{ kind: 'choose' }}
            createAvailable={false} sourceInstallAvailable={false} canRunActions={false} createdPlugin={null}
            operationSettlement={null} isPluginActionInFlight={() => false} onCreate={noop} onCreateWithAgent={noop}
            onStartCreatedDevelopment={noop} onCreateWithAgentFromCreated={noop} onDevelopSourceRoot={noop}
            onEditWithAgent={noop} onRunAction={noop} />);
        const text = screen.getTextContent();
        // Development says what choosing a machine lets you do here, not the installed list's copy.
        expect(text).toContain('settingsPlugins.surfaces.chooseMachineDevelopment');
        expect(text).not.toContain('settingsPlugins.developmentEmpty');
    });

    it('leaves out the development list when the Home has no Machine, and says none only for a chosen one', async () => {
        const { DevelopmentPluginsSection } = await import('./PluginMarketplaceSections');
        const noop = () => {};
        const view = (targetNeed: { kind: 'noMachine' } | null) => (
            <DevelopmentPluginsSection developmentPlugins={[]} targetNeed={targetNeed}
                createAvailable={false} sourceInstallAvailable={false} canRunActions={false} createdPlugin={null}
                operationSettlement={null} isPluginActionInFlight={() => false} onCreate={noop} onCreateWithAgent={noop}
                onStartCreatedDevelopment={noop} onCreateWithAgentFromCreated={noop} onDevelopSourceRoot={noop}
                onEditWithAgent={noop} onRunAction={noop} />
        );
        const screen = await renderScreen(view({ kind: 'noMachine' }));
        // No list can exist, so neither its heading nor its "reported by this machine" description stands over nothing.
        expect(screen.getTextContent()).not.toContain('settingsPlugins.surfaces.developmentSourcesTitle');
        expect(screen.getTextContent()).not.toContain('settingsPlugins.developmentFooter');
        expect(screen.findByTestId('settings.plugins.management.development.action.create')).not.toBeNull();
        await screen.update(view(null));
        expect(screen.getTextContent()).toContain('settingsPlugins.surfaces.developmentSourcesTitle');
        expect(screen.findByTestId('settings.plugins.management.development.empty')).not.toBeNull();
    });

    it('keeps visible loading rows until the machine answers about development sources', async () => {
        const { DevelopmentPluginsSection } = await import('./PluginMarketplaceSections');
        const { HappierSkeletonBlock } = await import('@happier-dev/plugin-ui/presentation');
        const noop = () => {};
        const screen = await renderScreen(<DevelopmentPluginsSection developmentPlugins={[]}
            startUnavailableReason="waitingForMachine"
            createAvailable={false} sourceInstallAvailable={false} canRunActions={false} createdPlugin={null}
            operationSettlement={null} isPluginActionInFlight={() => false} onCreate={noop} onCreateWithAgent={noop}
            onStartCreatedDevelopment={noop} onCreateWithAgentFromCreated={noop} onDevelopSourceRoot={noop}
            onEditWithAgent={noop} onRunAction={noop} />);
        expect(screen.findAll((node) => node.type === HappierSkeletonBlock).length).toBeGreaterThan(0);
        expect(screen.getTextContent()).not.toContain('settingsPlugins.developmentEmpty');
    });

    it('never says a search matched nothing when nothing was searched', async () => {
        const { DiscoverStatusSummary } = await import('./PluginMarketplaceSections');
        const screen = await renderScreen(<DiscoverStatusSummary loading={false} error={null} stale={false} entryCount={0}
            sourceStatuses={[]} diagnostics={[]} nonInstallable={[]} selectedSourceTitle={null} searchText="" />);
        const text = screen.getTextContent();
        expect(text).toContain('settingsPlugins.surfaces.browseEmpty');
        expect(text).not.toContain('settingsPlugins.discover.status.empty');
    });

    it('claims an empty catalog only after a query returned an empty result', async () => {
        const { DiscoverStatusSummary } = await import('./PluginMarketplaceSections');
        const props = { loading: false, error: null, stale: false, entryCount: 0, sourceStatuses: [], diagnostics: [], nonInstallable: [], selectedSourceTitle: null };
        const screen = await renderScreen(<DiscoverStatusSummary {...props} searchText={null} />);
        expect(screen.findByTestId('settings.plugins.marketplace.discover.status.summary')).toBeNull();
        await screen.update(<DiscoverStatusSummary {...props} searchText={null} loading />);
        expect(screen.findByTestId('settings.plugins.marketplace.discover.status.summary')).not.toBeNull();
        await screen.update(<DiscoverStatusSummary {...props} searchText={null} error="read failed" />);
        // Finite read failures use the shared registry source notice, not the result summary.
        expect(screen.findByTestId('settings.plugins.marketplace.discover.status.summary')).toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.discover.issue.index')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('settingsPlugins.surfaces.browseEmpty');
        await screen.update(<DiscoverStatusSummary {...props} searchText="" />);
        expect(screen.getTextContent()).toContain('settingsPlugins.surfaces.browseEmpty');
    });

    it('answers a search with no results inline, naming the query, with a way to clear it', async () => {
        const { DiscoverStatusSummary } = await import('./PluginMarketplaceSections');
        const onClearSearch = vi.fn();
        const screen = await renderScreen(<DiscoverStatusSummary loading={false} error={null} stale={false} entryCount={0}
            sourceStatuses={[]} diagnostics={[]} nonInstallable={[]} selectedSourceTitle={null} searchText="jira"
            onClearSearch={onClearSearch} />);
        expect(screen.getTextContent()).toContain('settingsPlugins.surfaces.noMatch');
        // A changed query has one quiet status announcement, not another page-sized empty state.
        const announcements = screen.findAll((node) => node.props.accessibilityRole === 'status' || node.props.role === 'status');
        expect(announcements).toHaveLength(1);
        await screen.pressByTestIdAsync('settings.plugins.marketplace.discover.clearSearch');
        expect(onClearSearch).toHaveBeenCalledTimes(1);
    });

    it('defers an empty Browse summary to the page cause and keeps returned results quiet', async () => {
        const { DiscoverStatusSummary } = await import('./PluginMarketplaceSections');
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const props = { loading: false, error: null, stale: false, entryCount: 0, sourceStatuses: [], diagnostics: [], nonInstallable: [], selectedSourceTitle: null, searchText: '' };
        const view = (entryCount: number, pageNoticeActive: boolean) => (
            <ListPresentationProvider value="page" pageNoticeActive={pageNoticeActive}>
                <DiscoverStatusSummary {...props} entryCount={entryCount} />
            </ListPresentationProvider>
        );
        const screen = await renderScreen(view(0, true));
        expect(screen.findByTestId('settings.plugins.marketplace.discover.status.summary')).toBeNull();
        // Returned results are their own statement (STORE-ACCEPT-1119 fix 3): no healthy count line.
        await screen.update(view(3, true));
        expect(screen.findByTestId('settings.plugins.marketplace.discover.status.summary')).toBeNull();
        await screen.update(view(0, false));
        expect(screen.findByTestId('settings.plugins.marketplace.discover.status.summary')).not.toBeNull();
    });
});
