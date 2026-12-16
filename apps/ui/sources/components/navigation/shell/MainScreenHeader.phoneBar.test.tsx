import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The window size is the environment adapter: this page is drawn on a phone.
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/platform/responsive')>()),
    useDeviceType: () => 'phone',
}));
const router = createExpoRouterMock();
installSettingsViewCommonModuleMocks({ router: () => router.module });
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
// Use the renderer's Radix boundary. The test drives the real header and menu actions.
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());

const { MainScreenHeader } = await import('./MainScreenHeader');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { CollectionColumnsMenuButton } = await import('@/components/ui/lists/collection/CollectionColumnsMenu');
const { ScopedFilterMenu } = await import('@/components/ui/lists/collection/useCollectionConditionHeader');
const { ActionListSection } = await import('@/components/ui/lists/ActionListSection');
const { SelectableRow } = await import('@/components/ui/lists/SelectableRow');
const { t } = await import('@/text');

type Screen = Awaited<ReturnType<typeof renderScreen>>;

const buildFilter = (labels: Parameters<React.ComponentProps<typeof ScopedFilterMenu>['build']>[0]) =>
    ({ model: { rows: [], availableFields: [] }, labels, onChange: () => {} });

async function settle() {
    await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 0)); });
}

async function openBarMenu(screen: Screen) {
    await screen.pressByTestIdAsync('page-header-actions.trigger');
    // The menu defers opening until the current press has finished at the event-loop boundary.
    await settle();
}

/** The menu runs its row after it closes; wait render by render for what the row opens. */
async function pressRowUntil(screen: Screen, rowTestID: string, opened: () => boolean) {
    await screen.pressByTestIdAsync(rowTestID);
    for (let attempt = 0; attempt < 20 && !opened(); attempt += 1) {
        await act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 50)); });
    }
}

// DG-4 (FO-DESIGN-GOV-1215): a main screen pushed on a phone (Sessions from More) has a bar with Back and Side Chat.
// Its title keeps the magnifier alone (lab board-phone); its other controls and "+" are rows of the bar's one "⋯", in
// their own words, each opening its own sheet or running its action.
it('keeps only the magnifier on a pushed phone page and folds View, Filter and New into the bar\'s "⋯" as worded rows', async () => {
    const startSession = vi.fn();
    const viewLabel = t('workflows.destination.columns.view');
    const newLabel = t('commandPalette.commands.newSessionTitle');
    function SessionsHead() {
        const [filterOpen, setFilterOpen] = React.useState(false);
        return (
            <MainScreenHeader testID="sessions-head" title="Sessions" alwaysShowTitle description="Every session you can open."
                create={{ label: newLabel, onPress: startSession, testID: 'sessions-library:new' }}
                search={{ value: '', onChangeText: () => {}, placeholder: 'Search sessions', testID: 'sessions-library:search' }}
                actions={<>
                    <ScopedFilterMenu build={buildFilter} trigger="funnel" activeCount={0}
                        open={filterOpen} onOpenChange={setFilterOpen} testID="session-list-filter-open" />
                    <CollectionColumnsMenuButton testID="sessions-library:view" trigger="labelled" phoneSheet label={viewLabel}
                        collectionId="sessions-library" columns={[{ id: 'title', title: 'Session', primary: true }, { id: 'status', title: 'Status' }]}
                        beforeColumns={<ActionListSection title="Group by" actions={[
                            { id: 'none', testID: 'sessions-library:group:none', label: 'None', selected: true, onPress: () => {} },
                        ]} />} />
                </>}
            />
        );
    }
    const screen = await renderScreen(
        <DestinationInstanceHost tabId="sessions" ref={{ kind: 'settings', params: {} }} pathname="/sessions" focused visible phone
            navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
            <SessionsHead />
        </DestinationInstanceHost>,
    );
    try {
        const bar = () => screen.findHostByTestId('workspace-destination-header');
        // What the page itself draws: every host with the id, less those the bar holds.
        const inPage = (testID: string) => {
            const inBar = bar()?.findAll(node => typeof node.type === 'string' && node.props.testID === testID).length ?? 0;
            return screen.findAllHostsByTestId(testID).length - inBar;
        };
        expect(inPage('sessions-library:search:toggle'), 'the magnifier stays on the title row').toBeGreaterThan(0);
        expect(inPage('sessions-library:view'), 'View leaves the title row').toBe(0);
        expect(inPage('session-list-filter-open'), 'Filter leaves the title row').toBe(0);
        expect(inPage('sessions-library:new:header'), 'the "+" leaves the title row').toBe(0);

        await openBarMenu(screen);
        const rows = screen.findAllByType(SelectableRow as never);
        const titled = (testID: string) => rows.find(row => row.props.testID === testID)?.props.title;
        expect(titled('sessions-library:view.folded')).toBe(viewLabel);
        expect(titled('session-list-filter-open.folded')).toBe(t('sessionsList.filterButton'));
        expect(titled('sessions-library:new:header')).toBe(newLabel);

        // View opens its own sheet: Group by first, then the Columns menu.
        expect(screen.findHostByTestId('sessions-library:view.menu')).toBeNull();
        await pressRowUntil(screen, 'sessions-library:view.folded', () => screen.findHostByTestId('sessions-library:view.menu') !== null);
        expect(screen.findHostByTestId('sessions-library:group:none')).not.toBeNull();
        expect(screen.findHostByTestId('sessions-library:view.menu')).not.toBeNull();

        // Filter opens the list's one filter menu, the same instance the funnel opened.
        const filterOpen = () => screen.findAllByType(ScopedFilterMenu as never).some(menu => menu.props.open === true);
        expect(filterOpen()).toBe(false);
        await openBarMenu(screen);
        await pressRowUntil(screen, 'session-list-filter-open.folded', filterOpen);
        expect(filterOpen()).toBe(true);

        // New session runs the page's create action.
        await openBarMenu(screen);
        await pressRowUntil(screen, 'sessions-library:new:header', () => startSession.mock.calls.length > 0);
        expect(startSession).toHaveBeenCalledTimes(1);
    } finally {
        await screen.unmount();
    }
});
