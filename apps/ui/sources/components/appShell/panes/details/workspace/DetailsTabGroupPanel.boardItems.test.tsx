import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionSystemRecordStoredSchema } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';

import { standardCleanup } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import type { AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import type { DetailsTabState, DetailsWorkspaceGroupView } from './detailsWorkspaceTypes';

installSettingsViewCommonModuleMocks({
    storage: 'real',
    text: async () => vi.importActual<typeof import('@/text')>('@/text'),
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
const { useOptionalCurrentUiContextReader, usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { SurfaceStateSizeProvider } = await import('@/components/ui/surfaces/surfaceStateSize');
const { useNavigationTitleChromePublisher } = await import('@/components/ui/layout/navigationTitleChrome');
const { DetailsTabHeader } = await import('@/components/appShell/panes/details/header/DetailsTabHeader');
const { createWorkspaceFileDetailsTab } = await import('@/components/appShell/panes/details/fileDetailsTab');
const { createSessionBoardDetailsTab } = await import('@/components/sessions/panes/details/sessionDetailsTabBuilders');
const { DetailsTabGroupPanel } = await import('./DetailsTabGroupPanel');
const { t } = await import('@/text');

const sessionId = 'board-pane';
const itemPath = (itemId: string) => `/v2/sessions/${sessionId}/system-records/record?owner=host&namespace=surface&kind=item.v1&localId=${itemId}`;
function storedItem(itemId: string, title: string, revision = 'ssr1.AAAACHN5c3JlY18xAAAAAQ') {
    return SessionSystemRecordStoredSchema.parse({ id: itemId, revision,
        address: { owner: 'host', namespace: 'surface', kind: 'item.v1', localId: itemId },
        content: { t: 'plain', v: { v: 1, destination: 'board', title, frame: 'card', height: { mode: 'auto', fallback: 'regular' },
            source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: title } } } } },
        createdAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z' });
}

const pane = { scopeId: `session:${sessionId}`, setActiveDetailsTab: vi.fn(), pinDetailsTab: vi.fn(), unpinDetailsTab: vi.fn(), closeDetailsTab: vi.fn() } as unknown as AppPaneScopeApi;

afterEach(async () => {
    await standardCleanup();
    await homes.reset();
});

describe('DetailsTabGroupPanel holding two Board items', () => {
    it('tells them apart in the phone overflow rows and the tab commands, follows a rename, and re-renders no tab content for a title', async () => {
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(homes.request);
        await loadSyncSingletonForTests();
        const serverUrl = 'https://board-pane.example.test';
        const serverId = await homes.addHome({ name: 'Board pane', serverUrl, serverIdentityId: 'srv_board_pane', accountId: 'alice', currentAccount: true });
        homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId, serverId })) });
        homes.answer(serverId, itemPath('plan'), { body: { record: storedItem('plan', 'Release plan') } });
        homes.answer(serverId, itemPath('risks'), { body: { record: storedItem('risks', 'Open risks') } });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        await restoreConnectionToActiveServer((await TokenStorage.getCredentialsForServerUrl(serverUrl))!);
        const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot(), true);

        const file = createWorkspaceFileDetailsTab('src/app.ts');
        const tabs = [file, createSessionBoardDetailsTab({ kind: 'item', itemId: 'plan' }), createSessionBoardDetailsTab({ kind: 'item', itemId: 'risks' })]
            .map((tab): DetailsTabState => ({ ...tab, isPinned: true, isPreview: false }));
        const group: DetailsWorkspaceGroupView = { id: 'group:1', tabKeys: tabs.map(tab => tab.key), activeTabKey: file.key, tabs, isFocused: true };
        const contentRenders: string[] = [];
        let presentFileHeading: ((title: string | null | undefined) => void) | undefined;
        function FileContent() {
            presentFileHeading = useNavigationTitleChromePublisher()?.setDetailTitle;
            return <DetailsTabHeader testID="file-header" title="src/app.ts" />;
        }
        const renderTabContent = (tab: DetailsTabState) => {
            contentRenders.push(tab.key);
            return tab.key === file.key ? <FileContent /> : null;
        };
        let reader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function Publication() {
            reader = useOptionalCurrentUiContextReader();
            const commands = useCurrentUiContextComposedCommands();
            usePublishCurrentUiContext(React.useMemo(() => ({ commands }), [commands]));
            return null;
        }
        const screen = await renderMountedCurrentUiContext(<CurrentUiContextCommandsProvider authority={captureActiveServerAccountScopeLifetime()}>
            <Publication />
            <SurfaceStateSizeProvider size="phone">
                <DetailsTabGroupPanel sessionId={sessionId} serverId={serverId} pane={pane} group={group} collapseSingleTabStrip renderTabContent={renderTabContent} />
            </SurfaceStateSizeProvider>
        </CurrentUiContextCommandsProvider>);
        const rowTitles = () => (screen.root.find(node => node.props?.testID === 'file-header.menu' && Array.isArray(node.props.actions))
            .props.actions as readonly { id: string; title: string }[]).filter(row => row.id.startsWith('details-tab-show:')).map(row => row.title);
        const commandTitles = () => reader!.readCurrentUiContext()!.commands.map(command => command.title);
        const closeOf = (title: string) => `${t('session.detailsPanel.closeTabA11y')}: ${title}`;
        try {
            await waitForHomeGovernance(() => expect(rowTitles()).toEqual(['Release plan', 'Open risks']));
            expect(commandTitles()).toEqual(expect.arrayContaining(['Release plan', 'Open risks', closeOf('Release plan'), closeOf('Open risks')]));
            expect(commandTitles()).not.toContain(t('sessionBoard.title'));

            contentRenders.length = 0;
            homes.answer(serverId, itemPath('plan'), { body: { record: storedItem('plan', 'Launch plan', 'ssr1.AAAACHN5c3JlY18xAAAAAg') } });
            const { sync } = await import('@/sync/sync');
            await act(async () => sync.readSessionSystemRecordObservation({ serverId, sessionId })!.repository.invalidate(
                { serverId, sessionId }, [{ owner: 'host', namespace: 'surface', kind: 'item.v1', localId: 'plan' }]));
            await waitForHomeGovernance(() => expect(rowTitles()).toEqual(['Launch plan', 'Open risks']));
            expect(commandTitles()).toEqual(expect.arrayContaining(['Launch plan', closeOf('Launch plan')]));

            await act(async () => presentFileHeading?.('Checkout retries'));
            expect(commandTitles()).toContain('Checkout retries');
            expect(contentRenders).toEqual([]);
        } finally { await screen.unmount(); }
    });
});
