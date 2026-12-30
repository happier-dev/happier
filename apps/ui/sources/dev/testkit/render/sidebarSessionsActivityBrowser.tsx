import '@/unistyles';
import '@/sync/syncEngine';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SESSION_LIST_PAGE_DEFAULT_LIMIT } from '@happier-dev/protocol/sessions/listing/query';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { resolveBootCredentials } from '@/boot/resolveBootCredentials';
import { CommandPaletteProvider } from '@/components/appShell/commandPalette/CommandPaletteProvider';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { AppShellMaterialFrame } from '@/components/navigation/shell/AppShellMaterialFrame';
import { AppShellColumn } from '@/components/navigation/shell/appRail/AppShellColumn';
import { RetainedActivity } from '@/components/ui/presentation/RetainedActivity';
import { InboxSummaryProvider } from '@/hooks/inbox/useInboxSummary';
import { ModalProvider } from '@/modal';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { setActiveServer, upsertServerProfileOnly } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storage';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { restoreConnectionToActiveServer } from '@/sync/runtime/orchestration/connectionManager';
import { sync } from '@/sync/sync';
import { createRootLayoutFeaturesResponse } from '../fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '../fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '../fixtures/accountBootstrapHttpBoundary';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionOwnerViewerFixture } from '../fixtures/sessionFixtures';
import { createCompactSessionListFetchBoundary } from '../harness/sessionReadBatchHttpBoundary';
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
    const url = window.location.origin;
    const accountId = 'account-a';
    const credentials = { token: 'header.eyJzdWIiOiJhY2NvdW50LWEifQ==.signature' };
    const serverIdentityId = `srv_${'a'.repeat(32)}`;
    const features = createRootLayoutFeaturesResponse({
        capabilities: { serverIdentity: { serverIdentityId } },
        features: {
            sessions: { enabled: true, filteredListing: { enabled: false } },
            encryption: { plaintextStorage: { enabled: true } },
        },
    });
    const now = Date.now();
    const viewer = createSessionOwnerViewerFixture(createSessionFixture());
    const sessions = Array.from({ length: 110 }, (_, index) => ({
        ...createPlainSessionCurrentProjectionRecordFixture({
            id: `sidebar-${index}`, seq: 1, active: true,
            createdAt: now - index * 1000, activeAt: now - index * 1000, updatedAt: now - index * 1000,
            metadata: { name: `Session ${index}`, host: 'dev', path: '/repo/sidebar', flavor: 'claude' },
        }),
        viewer,
    }));
    function listPage(cursor: string | null, limit: number) {
        const start = cursor === null ? 0 : Number(cursor);
        const next = start + limit;
        const hasNext = next < sessions.length;
        return { sessions: sessions.slice(start, next), nextCursor: hasNext ? String(next) : null, hasNext,
            attentionNextCursor: null, attentionHasNext: false };
    }
    setRuntimeFetch(createCompactSessionListFetchBoundary(async (input, init) => {
        const target = new URL(input);
        const path = target.pathname;
        if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
        if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
        if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
        if (path === '/v2/sessions' || path === '/v2/sessions/active') {
            document.documentElement.dataset.sessionListRequest = path;
            const limit = Number(target.searchParams.get('limit') ?? SESSION_LIST_PAGE_DEFAULT_LIMIT);
            return Response.json({ ...listPage(target.searchParams.get('cursor'), limit), observationCursor: 0 });
        }
        return createEmptyAccountBootstrapHttpResponse(path, init) ?? undefined;
    }));
    await upsertServerProfileOnly({ serverUrl: url, name: 'Sidebar browser Home' });
    const home = await setServerProfileIdentityForUrl(url, serverIdentityId);
    if (!home || !await TokenStorage.setCredentialsForServerUrl(url, { serverId: serverIdentityId }, credentials)) {
        throw new Error('Sidebar browser Home credentials could not be stored');
    }
    await setActiveServer({ serverId: home.id });
    const prepared = await resolveBootCredentials('web');
    if (!prepared) throw new Error('Sidebar browser Home has no prepared credentials');
    await prepareSessionDraftPersistenceStorage();
    await restoreConnectionToActiveServer(prepared);
    await sync.refreshSessions();
    for (let loaded = SESSION_LIST_PAGE_DEFAULT_LIMIT; loaded < sessions.length; loaded += SESSION_LIST_PAGE_DEFAULT_LIMIT) {
        await sync.fetchMoreSessions();
    }

    createRoot(document.getElementById('root')!).render(<WorkspaceBrowserPresentation>
        <SafeAreaProvider initialMetrics={{
            frame: { x: 0, y: 0, width: innerWidth, height: innerHeight },
            insets: { top: 0, right: 0, bottom: 0, left: 0 },
        }}>
            <InjectedAuthProvider credentials={prepared}>
                <ModalProvider><InboxSummaryProvider><AppPaneProvider><CommandPaletteProvider>
                    <Sidebar />
                </CommandPaletteProvider></AppPaneProvider></InboxSummaryProvider></ModalProvider>
            </InjectedAuthProvider>
        </SafeAreaProvider>
    </WorkspaceBrowserPresentation>);
}

function readListObservation() {
    const state = storage.getState();
    return {
        homes: Object.values(state.concurrentSessionListCacheByServerId).map(entry => entry?.listObservation),
        sessionRows: Object.values(state.sessionListRowsByServerId).map(rows => Object.keys(rows).length),
    };
}

Object.assign(globalThis, { sidebarSessionsActivityBrowser: { mount, readListObservation } });
