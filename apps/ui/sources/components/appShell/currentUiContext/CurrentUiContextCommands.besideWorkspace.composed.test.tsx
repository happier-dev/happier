import * as React from 'react';
import { Pressable, Text } from 'react-native';
import { expect, it } from 'vitest';

import { renderMountedCurrentUiContext } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { standardCleanup } from '@/dev/testkit';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useAppPaneContext } from '@/components/appShell/panes/AppPaneProvider';
import { createSessionBoardDetailsTab } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { useOptionalCurrentUiContextReader, type CurrentUiContextReader } from './CurrentUiContextProvider';
import { useCurrentUiContextLocalCommands } from './CurrentUiContextCommands';

it('runs what a person presses beside an open details tab, and still offers it to no agent', async () => {
    const home = await serveAccountHomes({ homes: [{ key: 'a', serverUrl: 'https://beside-details.test', accountId: 'a' }], route: () => undefined });
    const server = home.homes.a!;
    publishAppliedActiveServerSnapshot({ serverId: server.id, serverUrl: server.serverUrl, generation: 0 });
    let reader: CurrentUiContextReader | null = null;
    /** Like the Companion's picker: it stays on screen in the right pane while a Board or file is open. */
    function RightPane() {
        reader = useOptionalCurrentUiContextReader();
        const [query, setQuery] = React.useState('nothing');
        const commands = useCurrentUiContextLocalCommands([{ key: 'search', title: 'Search widgets',
            invoke: value => { if (typeof value !== 'string') return false; setQuery(value); } }]);
        const dispatch = useAppPaneContext(value => value.dispatch);
        React.useLayoutEffect(() => {
            dispatch({ type: 'activateScope', scopeId: 'session:beside' });
            dispatch({ type: 'openDetailsTab', scopeId: 'session:beside', tab: createSessionBoardDetailsTab(), openAs: 'pinned' });
        }, [dispatch]);
        return <Pressable testID="search" onPress={() => { void commands.invoke('search', 'Shop plan'); }}><Text testID="query">{query}</Text></Pressable>;
    }
    try {
        const screen = await renderMountedCurrentUiContext(<RightPane />);
        const current = reader!.readCurrentUiContext();
        expect(current?.navigation.area).toBe('workspace');
        expect(current?.commands.map(row => row.title)).not.toContain('Search widgets');
        await screen.pressByTestIdAsync('search');
        expect(screen.findByTestId('query')?.props.children).toBe('Shop plan');
    } finally { standardCleanup(); retireActiveServerAccountScopeLifetime(); await home.dispose(); }
});
