import '@/unistyles';
import '@/sync/syncEngine';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { CommandPaletteProvider } from '@/components/appShell/commandPalette/CommandPaletteProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { AppShellMaterialFrame } from '@/components/navigation/shell/AppShellMaterialFrame';
import { AppShellColumn } from '@/components/navigation/shell/appRail/AppShellColumn';
import { RetainedActivity } from '@/components/ui/presentation/RetainedActivity';
import { buildSessionListFilterQueryHomes, resolveSessionListViewContextDefaults } from '@/components/sessions/shell/search/sessionListViewFilters';
import { InboxSummaryProvider } from '@/hooks/inbox/useInboxSummary';
import { ModalProvider } from '@/modal';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { createRootLayoutFeaturesResponse } from '../fixtures/featureFixtures';
import { createSessionFixture } from '../fixtures/sessionFixtures';
import { WorkspaceBrowserPresentation } from './WorkspaceBrowserPresentation';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';

const column = { kind: 'builtin', id: 'sessions' } as const;

function SessionsActivityContents() {
    React.useEffect(() => {
        document.documentElement.dataset.sessionsActivity = 'connected';
        return () => { document.documentElement.dataset.sessionsActivity = 'disconnected'; };
    }, []);
    return <AppShellColumn column={column} />;
}

function Sidebar() {
    const [expanded, setExpanded] = React.useState(true);
    return <AppShellMaterialFrame showChrome dragEnabled={false} leftOffsetPx={0} sidebarWidth={expanded ? 344 : 0}
        titleStrip={<button onClick={() => setExpanded(!expanded)}>{expanded ? 'Collapse' : 'Expand'}</button>}
        rail={null} peek={null} columnShown={expanded}
        column={<RetainedActivity visible={expanded}><SessionsActivityContents /></RetainedActivity>}>
        <div>Page</div>
    </AppShellMaterialFrame>;
}

async function mount() {
    const url = 'http://states-browser.test';
    const features = createRootLayoutFeaturesResponse({
        features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
    });
    setRuntimeFetch(async input => {
        const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
        if (path === '/v1/features') return Response.json(features);
        if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
        // The filtered page was already loaded. Keep its reconnect pending.
        if (path === '/v2/sessions/query') return new Promise<Response>(() => {});
        return Response.json({ error: 'not_found' }, { status: 404 });
    });
    const { id: serverId } = await upsertAndActivateServer({ serverUrl: url, name: 'Sidebar browser Home' });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    await TokenStorage.setCredentialsForServerUrl(url, { serverId }, { token: 'header.eyJzdWIiOiJhY2NvdW50LWEifQ==.signature' });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    await prepareSessionDraftPersistenceStorage();
    storage.setState({ profileScope: { serverId, accountId: 'account-a' }, isDataReady: true, isSessionDraftsReady: true });

    const now = Date.now();
    const sessions = Array.from({ length: 110 }, (_, index) => createSessionFixture({
        id: `sidebar-${index}`, serverId, owner: 'account-a', seq: 1, active: true,
        activeAt: now - index * 1000, updatedAt: now - index * 1000,
        metadata: { name: `Session ${index}`, host: 'dev', path: '/repo/sidebar', flavor: 'claude' },
    }));
    storage.getState().applySessions(sessions);
    const { defaults } = resolveSessionListViewContextDefaults({ kind: 'global' }, [serverId], 'all');
    const [homeQuery] = buildSessionListFilterQueryHomes(defaults, {
        storage: 'active', includeInactive: true, mountedHomeServerIds: [serverId], tagFacet: 'query', sectionFacet: 'query',
    });
    storage.getState().commitSessionListQueryMembership(homeQuery.queryKey, {
        serverId, accountId: 'account-a', sessionIds: sessions.map(session => session.id),
    });

    createRoot(document.getElementById('root')!).render(<WorkspaceBrowserPresentation>
        <SafeAreaProvider initialMetrics={{
            frame: { x: 0, y: 0, width: innerWidth, height: innerHeight },
            insets: { top: 0, right: 0, bottom: 0, left: 0 },
        }}>
            <InjectedAuthProvider credentials={null}>
                <ModalProvider><InboxSummaryProvider><AppPaneProvider><CommandPaletteProvider>
                    <Sidebar />
                </CommandPaletteProvider></AppPaneProvider></InboxSummaryProvider></ModalProvider>
            </InjectedAuthProvider>
        </SafeAreaProvider>
    </WorkspaceBrowserPresentation>);
}

Object.assign(globalThis, { sidebarSessionsActivityBrowser: { mount } });
