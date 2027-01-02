import * as React from 'react';
import { Animated, Dimensions, Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiskScanStateV1, HappierStorageSummaryV1, MachineStorageCategoryListResultV1, StorageItemV1 } from '@happier-dev/protocol/storage/storageV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { LOCAL_HISTORY_ACTION } from '@happier-dev/protocol/actions/specs/localHistoryActionIdsV1';
import { LOCAL_HISTORY_NOTICE_DAYS, type LocalHistorySessionRowV1, type LocalHistorySessionsListResultV1, type LocalHistoryStatusResultV1 } from '@happier-dev/protocol/storage/localHistoryV1';
import { RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { DiskScanStateV1Schema, HappierStorageSummaryV1Schema, MachineStorageScanStartInputV1Schema } from '@happier-dev/protocol/storage/storageV1';
import { MachineResourcesPolicyPatchV1Schema, MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import type { WorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { peekTempData } from '@/utils/sessions/tempDataStore';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionFixture, renderScreen } from '@/dev/testkit';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { measureMountedCollections } from '@/dev/testkit/render/renderInCollectionLayout';
import { formatStorageDay } from './storageCategoryText';
import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installSessionActionFixture } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { MachinePageListHostContext, type MachinePageListHost } from '@/components/machines/page/machinePageContext';

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', () => ({ useRouter: () => ({ push: routerPush }) }));
const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
// The platform clipboard boundary; Copy path's own owner runs above it.
const clipboard = vi.hoisted(() => ({ setStringAsync: vi.fn(async (_text: string) => true) }));
vi.mock('expo-clipboard', () => clipboard);
// The folder chooser is a modal presentation boundary; the scan Action that follows its answer runs for real.
const folderChooser = vi.hoisted(() => ({ open: vi.fn(async (_input: unknown): Promise<string | null> => null) }));
vi.mock('@/components/ui/pathBrowser/openMachinePathBrowserModal', () => ({ openMachinePathBrowserModal: folderChooser.open }));
// The modal presentation boundary: the review sheet's own component is rendered by the test from what the tab hands it.
const modal = vi.hoisted(() => ({ current: null as null | Awaited<ReturnType<typeof import('@/dev/testkit/mocks/modal')['createModalModuleMock']>> }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    modal.current = createModalModuleMock({ renderCustomModals: true });
    return modal.current.module;
});
vi.mock('@/components/ui/popover', async (importOriginal) => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal);
});
// Only the Machine network is replaced; credential binding, Actions, the storage and policy stores and the tab run for real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: transport.rpc }));
// The list recycler measures a viewport the test renderer does not have: this stands in for it and shows the first
// `viewport.count` entries it is handed, the way a window of rows is shown, while keeping every entry reachable.
const viewport = vi.hoisted(() => {
    const listeners = new Set<() => void>();
    return {
        start: 0, count: 3, listeners,
        /** The recycler's latest props and its scroll element, as the page wires them. */
        props: null as null | { onScroll?: (event: unknown) => void },
        scrollNode: { recyclerScrollElement: true },
        scrollTo(start: number) { this.start = start; for (const listener of listeners) listener(); },
    };
});
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
    const ReactModule = await import('react');
    const element = (part: unknown) => ReactModule.isValidElement(part) ? part
        : typeof part === 'function' ? ReactModule.createElement(part as React.ComponentType) : null;
    return {
        ...(await importOriginal<Record<string, unknown>>()),
        LegendList: ReactModule.forwardRef((props: {
            data?: readonly unknown[]; keyExtractor: (item: unknown, index: number) => string;
            renderItem: (info: { item: unknown; index: number }) => React.ReactElement | null;
            ListHeaderComponent?: unknown; ListFooterComponent?: unknown; testID?: string;
            onScroll?: (event: unknown) => void;
        }, ref) => {
            viewport.props = props;
            ReactModule.useImperativeHandle(ref, () => ({
                getScrollableNode: () => viewport.scrollNode,
                getNativeScrollRef: () => ({ scrollTo: () => {}, getScrollableNode: () => viewport.scrollNode }),
            }), []);
            const [, rescroll] = ReactModule.useReducer((tick: number) => tick + 1, 0);
            ReactModule.useEffect(() => { viewport.listeners.add(rescroll); return () => { viewport.listeners.delete(rescroll); }; }, []);
            const data = props.data ?? [];
            const shown = data.slice(viewport.start, viewport.start + viewport.count);
            return ReactModule.createElement('RecyclerViewport', { testID: props.testID, 'data-entries': data.length },
                element(props.ListHeaderComponent),
                ...shown.map((item, offset) => ReactModule.createElement(ReactModule.Fragment,
                    { key: props.keyExtractor(item, viewport.start + offset) }, props.renderItem({ item, index: viewport.start + offset }))),
                element(props.ListFooterComponent));
        }),
    };
});
const home = createHomeGovernanceHarness();
const httpBoundary = { ...home, request: createSessionReadBatchFetchBoundary(home.request) };
installHomeGovernanceBoundaries(httpBoundary);
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { preloadTranslationsForSettings, setPreferredLanguageFromSettings, t } = await import('@/text');
const { machineStorageStore } = await import('@/sync/domains/machines/storage/machineStorageStore');
const { storage } = await import('@/sync/domains/state/storageStore');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { MachineStorageTab } = await import('./MachineStorageTab');
const { StorageItemRow } = await import('./StorageItemRow');
const { localHistoryRowKey, showLocalHistoryKeepSheet } = await import('./LocalHistoryKeepSheet');
const { MachineAlertsPage } = await import('../vitals/MachineAlertsPage');
await import('@/sync/ops/actions/defaultActionExecutor');

const GB = 1_000_000_000;
const size = (bytes: number) => ({ allocatedBytes: bytes, freesBytes: bytes, sharedBytes: 0, sharedExtentsUnmeasured: false, atLeast: false });

const SUMMARY: HappierStorageSummaryV1 = {
    revision: 1, sizedAt: Date.UTC(2026, 9, 10, 10, 41),
    volumes: [
        { volume: { volumeId: 'mac', mountPath: '/', label: 'Macintosh HD' }, totalBytes: 994 * GB, freeBytes: 412 * GB, happierBytes: 96 * GB, pileBytes: 0, trashBytes: 0 },
        { volume: { volumeId: 'work', mountPath: '/Volumes/Work', label: 'Work' }, totalBytes: 2_000 * GB, freeBytes: 1_200 * GB, happierBytes: 0, pileBytes: 0, trashBytes: 0 },
    ],
    categories: [
        { categoryId: 'caches', size: size(17.6 * GB), canGoBytes: 17 * GB, count: 3, detailFacts: { canGoCount: 3, keepCount: 0, factsReported: true } },
        { categoryId: 'worktrees', size: size(58.4 * GB), canGoBytes: 23.8 * GB, count: 192, detailFacts: { canGoCount: 61, keepCount: 131, factsReported: true } },
        { categoryId: 'agentHomes', size: size(1.9 * GB), canGoBytes: 0, count: 2, detailFacts: { canGoCount: 0, keepCount: 2, factsReported: true } },
    ],
    suggestionsTop: [], pile: { count: 0, freesBytes: 0, droppedSinceLastView: [] }, trash: { count: 0, allocatedBytes: 0 },
    wholeDisk: { enabled: false, scans: [] },
};

function item(itemId: string, title: string, bytes: number, verdict: StorageItemV1['verdict'], code: StorageItemV1['reason']['code']): StorageItemV1 {
    return { itemId, kind: 'category-item', categoryId: 'caches', title, evidence: [], path: `/Users/leeroy/Library/Caches/${itemId}`,
        size: size(bytes), verdict, reason: { code }, collectable: verdict !== 'forbidden' };
}

const CACHES: MachineStorageCategoryListResultV1 = {
    revision: 1, sizedAt: SUMMARY.sizedAt, categoryId: 'caches',
    items: [
        item('pw', 'Playwright 1.56', 0.6 * GB, 'keep', 'in_use'),
        item('pnpm', 'pnpm store', 9.8 * GB, 'safe', 'downloads_again'),
        item('sys', 'System caches', 2 * GB, 'forbidden', 'system'),
    ],
};

function machine(overrides: Partial<Machine> = {}): Machine {
    return createMachineFixture({ id: 'machine', activeAt: Date.now(), presenceProtocolVersion: 1, storageMode: 'plain', isShared: false,
        metadata: { host: 'studio-mac', platform: 'darwin', happyCliVersion: '0.3.0', happyHomeDir: '/Users/leeroy/.happier', homeDir: '/Users/leeroy' },
        access: { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
        daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } } },
        ...overrides });
}

type Rpc = Readonly<{ method: string; payload?: Record<string, unknown> }>;
/** What the machine answers for a served reference: its own identity and who collected it. */
const resolved = (ref: Record<string, unknown>) => ({ itemId: ref.itemId, path: ref.path, identity: { dev: '1', ino: String(ref.itemId), kind: 'directory' },
    collectedAt: 1, collectedBy: { accountId: 'owner', kind: 'person' } });
/** The machine page owns the tab's params; a controlled host lets a test follow them as the page would. */
let setControlledParams: ((next: React.ComponentProps<typeof MachineStorageTab>['params']) => void) | null = null;
function ControlledStorageTab(props: Readonly<{ serverId: string; initial: React.ComponentProps<typeof MachineStorageTab>['params'] }>) {
    const [params, setParams] = React.useState(props.initial);
    setControlledParams = setParams;
    return <MachineStorageTab serverId={props.serverId} machineId="machine" machineName="studio-mac" online params={params}
        setParams={(next) => setParams(next as typeof params)} />;
}
async function mount(params: React.ComponentProps<typeof MachineStorageTab>['params'], overrides: Partial<Machine> = {},
    answer?: (rpc: Rpc) => unknown, controlled = false, listHost: MachinePageListHost | null = null,
    frame: (page: React.ReactElement) => React.ReactElement = (page) => page, presence: 'answered' | 'pending' = 'answered',
    currentAccount = false) {
    const serverId = await home.addHome({ name: 'Storage Home', serverUrl: `https://storage-tab-${Math.random().toString(36).slice(2)}.test`,
        serverIdentityId: 'srv_storage_tab', accountId: 'owner', currentAccount });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse() } });
    // Chart tests exercise admitted view changes; approval policy stays real and this person permits Settings writes.
    const settings = settingsParse({
        actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
    });
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 1 } });
    // Mounted settings and known Project rows consume the applied Home/Account lifetime.
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const resolution = await resolveServerCredentialAccountScope(serverId);
    if (resolution.kind !== 'bound') throw new Error('Storage Home must be bound');
    storage.getState().activateProfileScope(resolution.scope);
    await storage.getState().activateSettingsScope(resolution.scope);
    storage.getState().applySettings(settings, 1);
    storage.setState({ machines: {}, machineDisplayById: {}, machineListByServerId: {}, machineRecordsByServerId: {},
        machinePresenceById: {}, machinePresenceByServerId: {}, machineListStatusByServerId: {} });
    if (presence === 'pending') {
        storage.getState().replaceMachineDisplays([machine(overrides)], { sourceServerId: serverId, sourceAccountId: 'owner' });
    } else {
        await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine(overrides)]);
    }
    transport.rpc.mockImplementation(async (rpc: Rpc) => {
        const { method } = rpc;
        const answered = answer?.(rpc);
        if (answered !== undefined) return answered;
        if (method === RPC_METHODS.DAEMON_STORAGE_WATCH) return new Promise(() => {});
        if (method === RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST) return CACHES;
        return SUMMARY;
    });
    const setParams = vi.fn();
    // The machine page is a page-presentation list; the tab renders inside it.
    const screen = await renderScreen(frame(<ListPresentationProvider value="page"><MachinePageListHostContext.Provider value={listHost}>{controlled
        ? <ControlledStorageTab serverId={serverId} initial={params} />
        : <MachineStorageTab serverId={serverId} machineId="machine" machineName="studio-mac" online params={params} setParams={setParams} />}</MachinePageListHostContext.Provider></ListPresentationProvider>));
    return { screen, setParams, serverId };
}
/** A running session on this machine whose worktree is in use (the real session stop Action reaches it by the Machine network). */
async function holdingSession(serverId: string) {
    await loadSyncSingletonForTests();
    const metadata = createSessionFixture().metadata;
    if (!metadata) throw new Error('The canonical Session fixture must have readable metadata');
    const session = installSessionActionFixture({ homes: home, storage, serverId, session: { id: 'sess-1',
        metadata: { ...metadata, summary: { text: 'Keep my release session', updatedAt: 1 }, path: '/Users/leeroy/dev/happier/.dev/worktree/live', host: 'studio-mac', homeDir: '/Users/leeroy', machineId: 'machine', flavor: 'codex' } } });
    const http = createSessionMetadataHttpBoundary(() => ({ [session.id]: session }));
    // Keep the real owner metadata writer available: resource Stop must leave it untouched.
    const answer = { select: async (_input: unknown, request: Readonly<{ url: string; init: RequestInit | undefined }>) => {
        const response = http.handle(request.url, request.init);
        if (!response) throw new Error('Holding Session metadata route was not handled');
        return { status: response.status, body: await response.json() };
    } };
    home.answer(serverId, `/v2/sessions/${session.id}`, answer);
    home.answer(serverId, `/v2/sessions/${session.id}?accessProjectionVersion=1`, answer);
    return http;
}

const before = storage.getState();
beforeEach(async () => { viewport.start = 0; viewport.listeners.clear(); await home.reset(); installHomeGovernanceBoundaries(httpBoundary); machineStorageStore.reset(); transport.rpc.mockReset(); routerPush.mockReset(); folderChooser.open.mockReset(); });
afterEach(async () => { standardCleanup(); setPreferredLanguageFromSettings('en'); machineStorageStore.reset(); storage.setState(before); await home.reset(); });

describe('MachineStorageTab', () => {
    it('opens Agent sessions from the Storage overview and keeps the Storage back link', async () => {
        const source = { agentId: 'codex', sourceKey: 'default' };
        const status: LocalHistoryStatusResultV1 = {
            sources: [{ source, label: 'Codex', storage: 'files', canKeep: false, retention: null,
                olderThanDays: null, count: 2, sizeBytes: 2 * GB }],
            keptDueAtMs: null,
        };
        const row: LocalHistorySessionRowV1 = {
            source, remoteSessionId: 'first', title: 'Bring session logs home', project: 'happier',
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: GB, subagentTranscripts: 2, linkedSessionId: 'linked-session',
            leavesAtMs: null, kept: false, ref: null, item: null,
        };
        const { screen, serverId } = await mount({ id: 'storage' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return status;
            if (rpc.method === LOCAL_HISTORY_ACTION.list) {
                return rpc.payload?.cursor === 'second'
                    ? { rows: [{ ...row, remoteSessionId: 'second', title: 'Follow-up changes' }], nextCursor: null, totalCount: 2 }
                    : { rows: [row], nextCursor: 'second', totalCount: 2 };
            }
        }, true);
        const historyWatches = () => transport.rpc.mock.calls.filter(([rpc]) => rpc.method === RPC_METHODS.DAEMON_STORAGE_WATCH
            && rpc.payload?.agentSessions === true);
        const totalsReads = () => transport.rpc.mock.calls.filter(([rpc]) => rpc.method === LOCAL_HISTORY_ACTION.status
            && rpc.payload?.includeTotals === true);
        const listReads = () => transport.rpc.mock.calls.filter(([rpc]) => rpc.method === LOCAL_HISTORY_ACTION.list);
        await vi.waitFor(() => expect(screen.findByTestId('machine-storage-agent-sessions-entry')).not.toBeNull());
        await vi.waitFor(() => expect(historyWatches()).toHaveLength(1));
        await vi.waitFor(() => expect(totalsReads()).toHaveLength(1));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Codex'));
        expect(listReads()).toHaveLength(0);
        await screen.pressByTestIdAsync('machine-storage-agent-sessions-entry');
        expect(screen.findByTestId('machine-storage-agent-sessions')).not.toBeNull();
        expect(screen.findByTestId('machine-storage-page-back')).not.toBeNull();
        await act(async () => {
            screen.findHostByTestId('machine-storage-agent-sessions')!.props.onLayout({ nativeEvent: { layout: { width: 390 } } });
        });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Bring session logs home'));
        expect(screen.getTextContent()).toContain(t('machineStorage.localHistory.subagents', { count: 2 }));
        expect(listReads()).toHaveLength(1);
        const linked = screen.root.findAll(node => node.props.label === t('machineStorage.localHistory.linked')
            && typeof node.props.onPress === 'function')[0];
        expect(linked).toBeDefined();
        await act(async () => { linked!.props.onPress(); });
        expect(routerPush).toHaveBeenCalledWith(`/session/linked-session?serverId=${serverId}`);
        await screen.pressByTestIdAsync('local-history-next');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Follow-up changes'));
        expect(screen.getTextContent()).not.toContain('Bring session logs home');
        expect(listReads()).toHaveLength(2);
        await act(async () => {
            screen.findHostByTestId('machine-storage-agent-sessions')!.props.onLayout({ nativeEvent: { layout: { width: 1000 } } });
        });
        // The column that orders the list names it; pressing it again turns the order round.
        await screen.pressByTestIdAsync('local-history-sort-activity');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Bring session logs home'));
        expect(listReads()).toHaveLength(3);
        expect(listReads().at(-1)?.[0].payload).toMatchObject({ sort: 'oldest' });
        expect(listReads().at(-1)?.[0].payload?.cursor).toBeUndefined();
        expect(historyWatches()).toHaveLength(1);
        expect.soft(totalsReads(), 'opening detail reuses the loaded totals').toHaveLength(1);
        await screen.pressByTestIdAsync('machine-storage-page-back');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Codex'));
        expect(totalsReads(), 'returning to overview reuses the same totals').toHaveLength(1);
        expect(listReads()).toHaveLength(3);
    });

    it('keeps the previous history page during a search and reads only when the query changes', async () => {
        const source = { agentId: 'claude', sourceKey: 'claudeConfig::' };
        const row: LocalHistorySessionRowV1 = {
            source, remoteSessionId: 'first', title: 'First conversation', project: null,
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: GB, subagentTranscripts: 0, linkedSessionId: null,
            leavesAtMs: null, kept: false, ref: null, item: null,
        };
        const answerSearch = createDeferred<unknown>();
        const watches: ReturnType<typeof createDeferred<unknown>>[] = [];
        const summary = { ...SUMMARY, agentSessionsAvailable: true, itemsRevision: 1 };
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return summary;
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_WATCH) {
                const pending = createDeferred<unknown>();
                watches.push(pending);
                return pending.promise;
            }
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return { sources: [], keptDueAtMs: null } satisfies LocalHistoryStatusResultV1;
            if (rpc.method === LOCAL_HISTORY_ACTION.list) {
                return rpc.payload?.search ? answerSearch.promise : { rows: [row], nextCursor: null, totalCount: 1 };
            }
        });
        const reads = (method: string) => transport.rpc.mock.calls.filter(([rpc]) => rpc.method === method);
        await vi.waitFor(() => expect(screen.findByTestId('local-history-session-first')).not.toBeNull());
        await vi.waitFor(() => expect(watches.length).toBeGreaterThan(0));
        expect(reads(LOCAL_HISTORY_ACTION.list)).toHaveLength(1);
        expect(reads(LOCAL_HISTORY_ACTION.status)).toHaveLength(1);

        await act(async () => {
            watches.at(-1)!.resolve({ changed: true, summary: { ...summary, revision: summary.revision + 1, itemsRevision: 2 } });
        });
        expect.soft(reads(LOCAL_HISTORY_ACTION.list), 'worktree and suggestion updates leave history alone').toHaveLength(1);
        expect.soft(reads(LOCAL_HISTORY_ACTION.status), 'worktree and suggestion updates leave history totals alone').toHaveLength(1);

        await act(async () => { screen.changeTextByTestId('local-history-search', ' A title '); });
        const submit = () => act(async () => { screen.findHostByTestId('local-history-search')!.props.onSubmitEditing(); });
        await submit();
        await submit();
        expect.soft(screen.findByTestId('local-history-session-first'), 'pending search leaves the previous result visible').not.toBeNull();
        expect.soft(screen.findByTestId('local-history-refreshing')).not.toBeNull();
        expect.soft(reads(LOCAL_HISTORY_ACTION.list).filter(([rpc]) => rpc.payload?.search === 'A title')).toHaveLength(1);
        await act(async () => {
            answerSearch.resolve({ rows: [{ ...row, remoteSessionId: 'match', title: 'A title' }], nextCursor: null, totalCount: 1 });
        });
        await vi.waitFor(() => expect(screen.findByTestId('local-history-session-match')).not.toBeNull());
        expect(screen.findByTestId('local-history-session-first')).toBeNull();
        expect(screen.findByTestId('local-history-refreshing')).toBeNull();
        await act(async () => { screen.changeTextByTestId('local-history-search', 'a title'); });
        await submit();
        expect(reads(LOCAL_HISTORY_ACTION.list)).toHaveLength(2);
    });

    it('says on the Storage overview what each Agent is about to remove and opens its own sessions', async () => {
        const store = (agentId: string, label: string, extra: Partial<LocalHistoryStatusResultV1['sources'][number]>) => ({
            source: { agentId, sourceKey: 'native' }, label, storage: 'files' as const, canKeep: true, retention: null, olderThanDays: null,
            count: 4, sizeBytes: GB, ...extra });
        const retention = { currentDays: null, never: false, defaultDays: 30, minDays: 1, presets: [30, 90], neverDays: null, writable: true };
        const dueAt = Date.now() - 10_000;
        const kept: LocalHistorySessionRowV1 = {
            source: { agentId: 'claude', sourceKey: 'native' }, remoteSessionId: 'kept', title: 'Kept Session', project: null,
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: GB, subagentTranscripts: 0, linkedSessionId: null,
            leavesAtMs: Date.now() + 60_000, kept: true, ref: null, item: null };
        const { screen } = await mount({ id: 'storage' }, { metadata: { ...machine().metadata!, keptDueAtMs: dueAt } }, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return { keptDueAtMs: dueAt, sources: [
                store('claude', 'Claude Code', { retention, leavingSoonCount: 14, sizeBytes: 3 * GB }),
                store('codex', 'Codex', { leavingSoonCount: 0, sizeBytes: 2 * GB }),
                // A computer that does not report the count: the row says nothing rather than none.
                store('gemini', 'Gemini CLI', { retention }),
            ] } satisfies LocalHistoryStatusResultV1;
            if (rpc.method === LOCAL_HISTORY_ACTION.due) return { rows: [kept] };
            if (rpc.method === LOCAL_HISTORY_ACTION.list) return { rows: [], nextCursor: null, totalCount: 0 };
        }, true);
        const row = (agentId: string, index: number) => screen.getTextContent(screen.findByTestId(`machine-storage-agent-sessions-${agentId}-${index}`)!);
        const leaveSoon = t('machineStorage.localHistory.leaveSoon', { count: 14 });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-agent-sessions-claude-0')).not.toBeNull(); });
        expect(row('claude', 0)).toMatch(new RegExp(`14\\s*${leaveSoon}`, 'u'));
        expect(row('codex', 1)).toContain(t('machineStorage.localHistory.agentStays'));
        expect(row('gemini', 2)).not.toContain(leaveSoon);
        expect(screen.getTextContent(screen.findByTestId('machine-storage-sentence')!))
            .toContain(t('machineStorage.localHistory.agentsKeepAnother', { amount: '6 GB' }));

        await vi.waitFor(() => expect(screen.findByTestId('machine-storage-kept-review')).not.toBeNull());
        await screen.pressByTestIdAsync('machine-storage-kept-review');
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as unknown as { props: { rows: LocalHistorySessionRowV1[] } };
        expect(shown.props.rows.map(entry => entry.remoteSessionId)).toEqual(['kept']);

        await screen.pressByTestIdAsync('machine-storage-agent-sessions-codex-1');
        const lists = () => transport.rpc.mock.calls.filter(([rpc]) => rpc.method === LOCAL_HISTORY_ACTION.list).map(([rpc]) => rpc.payload);
        await vi.waitFor(() => expect(lists()).toMatchObject([{ source: { agentId: 'codex', sourceKey: 'native' } }]));
    });

    it('offers no Linked filter on a computer of another Account, which never answers it there', async () => {
        const source = { agentId: 'claude', sourceKey: 'native' };
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, { isShared: true,
            access: { role: 'manage', custodian: { accountId: 'somebody-else', displayName: 'Somebody' }, resourceMode: 'plain', accessState: 'ready' } }, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return { sources: [{ source, label: 'Claude Code', storage: 'files', canKeep: true,
                retention: null, olderThanDays: null, count: 1, sizeBytes: GB }], keptDueAtMs: null } satisfies LocalHistoryStatusResultV1;
            return rpc.method === LOCAL_HISTORY_ACTION.list ? { rows: [], nextCursor: null, totalCount: 0, projectFacets: { paths: ['/work/site'], complete: true } } : undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('local-history-filter:kept')).not.toBeNull()); });
        expect(screen.findByTestId('local-history-filter:linked')).toBeNull();
    });

    it('filters by Kept, Linked and one Project where the computer lists its Projects, and pages with a range', async () => {
        const source = { agentId: 'claude', sourceKey: 'native' };
        const row = (id: string): LocalHistorySessionRowV1 => ({ source, remoteSessionId: id, title: id, project: '/work/one/app',
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: GB, subagentTranscripts: 0, linkedSessionId: null, leavesAtMs: null, kept: false, ref: null, item: null });
        let unavailableSources: LocalHistorySessionsListResultV1['unavailableSources'];
        const projectFacets = { paths: ['/work/one/app', '/work/two/app', '/work/site'], complete: false };
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return { sources: [{ source, label: 'Claude Code', storage: 'files', canKeep: true,
                retention: null, olderThanDays: null, count: 5, sizeBytes: GB }], keptDueAtMs: null } satisfies LocalHistoryStatusResultV1;
            if (rpc.method !== LOCAL_HISTORY_ACTION.list) return undefined;
            const query = rpc.payload!;
            if (query.linked) return { rows: [row('l1')], nextCursor: null, totalCount: 1, projectFacets, annotationsIncomplete: true };
            if (query.projectPath) return { rows: [row('p1')], nextCursor: null, totalCount: 1, projectFacets: { paths: [query.projectPath], complete: true } };
            if (query.kept) return { rows: [row('k1')], nextCursor: null, totalCount: 1, projectFacets, ...(unavailableSources && { unavailableSources }) };
            if (query.cursor === '4') return { rows: [row('s5')], nextCursor: null, totalCount: 5, projectFacets };
            if (query.cursor === '2') return { rows: [row('s3'), row('s4')], nextCursor: '4', totalCount: 5, projectFacets };
            return { rows: [row('s1'), row('s2')], nextCursor: '2', totalCount: 5, projectFacets };
        });
        const lists = () => transport.rpc.mock.calls.filter(([rpc]) => rpc.method === LOCAL_HISTORY_ACTION.list).map(([rpc]) => rpc.payload);
        const shows = (id: string) => vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId(`local-history-session-${id}`)).not.toBeNull(); });
        const range = (from: number, to: number) => t('machineStorage.localHistory.range', { from, to, total: 5 });
        await shows('s1');
        expect(screen.getTextContent()).toContain(range(1, 2));
        expect(screen.getTextContent()).toContain(t('machineStorage.localHistory.showMore', { count: 2 }));
        await screen.pressByTestIdAsync('local-history-next');
        await shows('s3');
        expect(screen.getTextContent()).toContain(range(3, 4));
        // One is left, whatever the page before it held.
        expect(screen.getTextContent()).toContain(t('machineStorage.localHistory.showMore', { count: 1 }));
        await screen.pressByTestIdAsync('local-history-next');
        await shows('s5');
        expect(screen.getTextContent()).toContain(range(5, 5));
        await screen.pressByTestIdAsync('local-history-previous');
        await shows('s3');
        expect(screen.getTextContent()).toContain(range(3, 4));

        await screen.pressByTestIdAsync('local-history-filter:kept');
        await shows('k1');
        expect(lists().at(-1)).toMatchObject({ kept: true });
        const filterText = (id: string) => screen.getTextContent(screen.findByTestId(`local-history-filter:${id}`)!);
        expect(filterText('kept')).toContain('1');
        expect(lists().at(-1)?.cursor).toBeUndefined();
        await screen.pressByTestIdAsync('local-history-filter:linked');
        await shows('l1');
        expect(lists().at(-1)?.kept).toBeUndefined();
        // Some links could not be checked: the list says it may be short.
        expect(screen.findByTestId('local-history-links-partial')).not.toBeNull();
        expect(filterText('linked')).not.toContain('1');
        await act(async () => {
            screen.findHostByTestId('machine-storage-agent-sessions')!.props.onLayout({ nativeEvent: { layout: { width: 390 } } });
        });
        await screen.pressByTestIdAsync('local-history-filter:all');
        await shows('s1');
        // A phone offers every filter, open or not.
        expect(screen.findByTestId('local-history-filter:kept')).not.toBeNull();
        expect(screen.findByTestId('local-history-filter:linked')).not.toBeNull();
        await act(async () => {
            screen.findHostByTestId('machine-storage-agent-sessions')!.props.onLayout({ nativeEvent: { layout: { width: 1000 } } });
        });
        // A store that could not be read leaves Kept without an exact number.
        unavailableSources = [{ source, label: 'Claude Code', code: 'unavailable', retryable: true }];
        await screen.pressByTestIdAsync('local-history-filter:kept');
        await shows('k1');
        expect(filterText('kept')).not.toContain('1');
        await screen.pressByTestIdAsync('local-history-filter:all');
        await shows('s1');

        await screen.pressByTestIdAsync('local-history-project.trigger');
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('local-history-project:/work/two/app')).not.toBeNull(); });
        await screen.pressByTestIdAsync('local-history-project:/work/two/app');
        await shows('p1');
        expect(lists().at(-1)).toMatchObject({ projectPath: '/work/two/app' });
        // The chosen Project's own answer names it alone; the others stay to be chosen.
        await screen.pressByTestIdAsync('local-history-project.trigger');
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('local-history-project:/work/site')).not.toBeNull(); });
    });

    it('offers a computer that lists no Projects only what it can filter by', async () => {
        const source = { agentId: 'claude', sourceKey: 'native' };
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return { sources: [], keptDueAtMs: null };
            if (rpc.method === LOCAL_HISTORY_ACTION.list) return { rows: [{ source, remoteSessionId: 's1', title: 's1', project: null,
                updatedAtMs: SUMMARY.sizedAt, sizeBytes: GB, subagentTranscripts: 0, linkedSessionId: null, leavesAtMs: null, kept: false, ref: null, item: null }],
                nextCursor: null, totalCount: 1 };
        });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('local-history-session-s1')).not.toBeNull(); });
        expect(screen.findByTestId('local-history-filter:leavingSoon')).not.toBeNull();
        expect(screen.findByTestId('local-history-filter:kept')).toBeNull();
        expect(screen.findByTestId('local-history-filter:linked')).toBeNull();
        expect(screen.findByTestId('local-history-project.trigger')).toBeNull();
        expect(screen.findHostByTestId('local-history-project')).not.toBeNull();
    });

    it('lists only Agents with sessions or a period to set, and tells two stores of one Agent apart', async () => {
        const store = (agentId: string, sourceKey: string, label: string, count: number): LocalHistoryStatusResultV1['sources'][number] => ({
            source: { agentId, sourceKey }, label, storage: 'files', canKeep: false, retention: null, olderThanDays: null, count, sizeBytes: null,
        });
        const status: LocalHistoryStatusResultV1 = { keptDueAtMs: null, sources: [
            store('cursor', 'cursorHome:/home/dev/.cursor', 'Cursor', 3), store('cursor', 'cursorApp:/home/dev/.config/Cursor', 'Cursor', 1),
            store('grok', 'grokHome:', 'Grok', 0),
            { ...store('claude', 'claudeConfig:/home/dev/.claude:', 'Claude', 0), canKeep: true, retention: {
                currentDays: 30, never: false, defaultDays: 30, minDays: 1, presets: [30, 90], neverDays: 36_500, writable: true } },
        ] };
        const { screen } = await mount({ id: 'storage' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return status;
            if (rpc.method === LOCAL_HISTORY_ACTION.list) return { rows: [], nextCursor: null, totalCount: 0 };
        }, true);
        const expectSources = () => {
            const text = screen.getTextContent();
            for (const label of [t('externalSessions.browseSourceCursorCli'), t('externalSessions.browseSourceCursorApp'), 'Claude']) expect(text).toContain(label);
            expect(text).not.toContain('Grok');
        };
        await vi.waitFor(expectSources);
        await screen.pressByTestIdAsync('machine-storage-agent-sessions-entry');
        await vi.waitFor(expectSources);
    });

    it('opens Agent sessions again after leaving for the disk view', async () => {
        const { screen } = await mount({ id: 'storage', view: 'disk' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) {
                return { ...SUMMARY, agentSessionsAvailable: true, wholeDisk: { enabled: true, scans: [] } };
            }
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return { sources: [], keptDueAtMs: null };
            if (rpc.method === LOCAL_HISTORY_ACTION.list) return { rows: [], nextCursor: null, totalCount: 0 };
        }, true);
        const watchFacets = () => transport.rpc.mock.calls
            .filter(([rpc]) => rpc.method === RPC_METHODS.DAEMON_STORAGE_WATCH)
            .map(([rpc]) => rpc.payload?.agentSessions === true);
        await vi.waitFor(() => expect(watchFacets()).toEqual([false]));
        await act(async () => setControlledParams?.({ id: 'storage', page: 'agentSessions' }));
        expect(screen.findByTestId('machine-storage-agent-sessions')).not.toBeNull();
        await vi.waitFor(() => expect(watchFacets()).toEqual([false, true]));
        await act(async () => setControlledParams?.({ id: 'storage', view: 'disk' }));
        expect(screen.findByTestId('machine-storage-agent-sessions')).toBeNull();
        await vi.waitFor(() => expect(watchFacets()).toEqual([false, true, false]));
        await act(async () => setControlledParams?.({ id: 'storage', page: 'agentSessions' }));
        expect(screen.findByTestId('machine-storage-agent-sessions')).not.toBeNull();
        await vi.waitFor(() => expect(watchFacets()).toEqual([false, true, false, true]));
    });

    it.each([
        { inventory: 'available', unavailable: false, sizing: false },
        { inventory: 'unavailable', unavailable: true, sizing: false },
        { inventory: 'unavailable during first sizing', unavailable: true, sizing: true },
    ])('sets Never for writable native history when inventory is $inventory', async ({ unavailable, sizing }) => {
        const claude = { agentId: 'claude', sourceKey: 'native' };
        const opencode = { agentId: 'opencode', sourceKey: 'native' };
        let retention = { currentDays: 30, never: false, defaultDays: 30, minDays: 1, presets: [30], neverDays: 36500, writable: true };
        const status = (): LocalHistoryStatusResultV1 => ({
            sources: [
                { source: { agentId: 'codex', sourceKey: 'default' }, label: 'Codex', storage: 'files',
                    canKeep: true, retention: null, olderThanDays: 90, count: unavailable ? null : 0, sizeBytes: unavailable ? null : 0 },
                { source: claude, label: 'Claude Code', storage: 'files', canKeep: true, olderThanDays: null, count: unavailable ? null : 0, sizeBytes: unavailable ? null : 0, retention },
                { source: opencode, label: 'OpenCode', storage: 'database', canKeep: false,
                    retention: null, olderThanDays: null, count: unavailable ? null : 1, sizeBytes: null },
            ],
            keptDueAtMs: null,
        });
        const row: LocalHistorySessionRowV1 = {
            source: opencode, remoteSessionId: 'database-log', title: 'Native OpenCode log', project: null,
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: null, subagentTranscripts: null, linkedSessionId: null,
            leavesAtMs: null, kept: false, ref: null, item: null, externalSource: { kind: 'opencodeServer' },
        };
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) {
                return { ...SUMMARY, agentSessionsAvailable: true,
                    ...(sizing ? { measurement: { status: 'measuring', hasMeasured: false } } : {}) };
            }
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return status();
            if (rpc.method === LOCAL_HISTORY_ACTION.list) {
                if (unavailable) throw new RpcError('Inventory unavailable', 'agent_unavailable');
                return { rows: [row], nextCursor: null, totalCount: 1 };
            }
            if (rpc.method === LOCAL_HISTORY_ACTION.setRetention && rpc.payload?.days === 'never') {
                retention = { ...retention, currentDays: 36500, never: true };
                return { currentDays: 36500, never: true };
            }
        });
        if (sizing) {
            await vi.waitFor(() => {
                const opening = transport.rpc.mock.calls.find(([rpc]) =>
                    rpc.method === RPC_METHODS.DAEMON_STORAGE_WATCH && rpc.payload?.agentSessions === true);
                expect(opening).toBeDefined();
                expect(opening?.[0].payload).not.toHaveProperty('sinceRevision');
            });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Claude Code'), { timeout: 1000 });
        }
        const inventoryLabel = unavailable ? t('machineStorage.localHistory.failed') : 'Native OpenCode log';
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(inventoryLabel));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Claude Code'));
        expect(screen.findByTestId('local-history-retention-codex-default-switch')).toBeNull();
        await screen.pressByTestIdAsync('local-history-retention-claude-native-period.trigger');
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findByTestId('local-history-retention-claude-native-period:never')).not.toBeNull();
        });
        await screen.pressByTestIdAsync('local-history-retention-claude-native-period:never');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineStorage.localHistory.neverDescription', {
            label: 'Claude Code', period: t('machineStorage.localHistory.years', { years: 100 }),
        })));
        expect(screen.getTextContent()).toContain(inventoryLabel);
    });

    it('shows inventory after retry even while disk sizing has failed', async () => {
        const source = { agentId: 'codex', sourceKey: 'default' };
        const row: LocalHistorySessionRowV1 = {
            source, remoteSessionId: 'retry-log', title: 'Recovered Codex log', project: null,
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: null, subagentTranscripts: null, linkedSessionId: null,
            leavesAtMs: null, kept: false, ref: null, item: null,
        };
        let unavailable = true;
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return {
                ...SUMMARY, agentSessionsAvailable: true,
                measurement: { status: 'failed', hasMeasured: true, error: 'Disk sizing failed' },
            };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return { sources: [], keptDueAtMs: null };
            if (rpc.method === LOCAL_HISTORY_ACTION.list) {
                if (unavailable) throw new RpcError('Inventory unavailable', 'agent_unavailable');
                return { rows: [row], nextCursor: null, totalCount: 1 };
            }
        });
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const title = t('machineStorage.localHistory.failed');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(title));
        unavailable = false;
        const errorCard = screen.root.findAllByType(SurfaceStateCard).find(card => card.props.title === title);
        const retry = errorCard?.props.action;
        if (!retry) throw new Error('Expected the local history retry action');
        await act(async () => { retry.onPress(); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(row.title));
        expect(screen.getTextContent()).not.toContain(title);
    });

    it('lengthens Claude retention at once and shortens it only after the person confirms how many logs go', async () => {
        const claude = { agentId: 'claude', sourceKey: 'native' };
        let retention = { currentDays: 365, never: false, defaultDays: 30, minDays: 1, presets: [30, 90, 365, 3650], neverDays: 36500, writable: true };
        const status = (): LocalHistoryStatusResultV1 => ({
            sources: [{ source: claude, label: 'Claude Code', storage: 'files', canKeep: true, olderThanDays: null, count: 6, sizeBytes: 600, retention }],
            keptDueAtMs: null, leavingSoonCount: retention.currentDays === 30 ? 2 : 0,
        });
        const previews: unknown[] = [];
        const writes: unknown[] = [];
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) {
                if (!rpc.payload?.retentionPreview) return status();
                previews.push(rpc.payload.retentionPreview);
                return { ...status(), retentionPreviewCount: 4 };
            }
            if (rpc.method === LOCAL_HISTORY_ACTION.list) return { rows: [], nextCursor: null, totalCount: 0 };
            if (rpc.method === LOCAL_HISTORY_ACTION.setRetention) {
                writes.push(rpc.payload);
                retention = { ...retention, currentDays: rpc.payload?.days as number };
                return { currentDays: retention.currentDays, never: false };
            }
        });
        const period = 'local-history-retention-claude-native-period';
        const choose = async (id: string) => {
            await vi.waitFor(() => expect(screen.findByTestId(`${period}.trigger`)).not.toBeNull());
            await screen.pressByTestIdAsync(`${period}.trigger`);
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(screen.findByTestId(`${period}:${id}`)).not.toBeNull();
            });
            await screen.pressByTestIdAsync(`${period}:${id}`);
        };
        // The period reads in bold inside its sentence, so the text comes in parts.
        const bare = (text: string) => text.replace(/\s+/g, '');
        const periodText = (days: number) => t('machineStorage.localHistory.retentionDays', {
            days: t('machineStorage.localHistory.days', { days }),
        });
        modal.current!.spies.confirm.mockClear();

        await choose('3650');
        await vi.waitFor(() => expect(writes).toMatchObject([{ source: claude, days: 3650, expectedCurrentDays: 365 }]));
        await vi.waitFor(() => expect(bare(screen.getTextContent())).toContain(bare(periodText(3650))));
        expect(previews).toEqual([]);
        expect(modal.current!.spies.confirm).not.toHaveBeenCalled();

        const shorten = t('machineStorage.localHistory.shorten', {
            label: 'Claude Code', days: t('machineStorage.localHistory.days', { days: 30 }), count: 4,
        });
        modal.current!.spies.confirm.mockResolvedValueOnce(false);
        await choose('30');
        await vi.waitFor(() => expect(modal.current!.spies.confirm).toHaveBeenCalledTimes(1));
        expect(previews).toMatchObject([{ source: claude, days: 30 }]);
        expect(modal.current!.spies.confirm.mock.calls[0]?.[1]).toBe(shorten);
        expect(writes).toHaveLength(1);

        modal.current!.spies.confirm.mockResolvedValueOnce(true);
        await choose('30');
        await vi.waitFor(() => expect(writes).toMatchObject([{ days: 3650 }, { source: claude, days: 30, expectedCurrentDays: 3650 }]));
        await vi.waitFor(() => expect(bare(screen.getTextContent())).toContain(bare(periodText(30))));
        expect(modal.current!.spies.confirm).toHaveBeenCalledTimes(2);
        // The shorter period leaves two logs leaving soon; the page says so without being left and opened again.
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineStorage.localHistory.leaveWithin', { count: 2, days: LOCAL_HISTORY_NOTICE_DAYS })));
    });

    it('says Claude retention changed, shows the new period and saves against it on the next choice', async () => {
        const claude = { agentId: 'claude', sourceKey: 'native' };
        let retention = { currentDays: 30, never: false, defaultDays: 30, minDays: 1, presets: [30, 90, 365], neverDays: 36500, writable: true };
        let statusReads = 0;
        const writes: unknown[] = [];
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) {
                statusReads += 1;
                return { sources: [{ source: claude, label: 'Claude Code', storage: 'files', canKeep: true, olderThanDays: null,
                    count: 2, sizeBytes: 200, retention }], keptDueAtMs: null } satisfies LocalHistoryStatusResultV1;
            }
            if (rpc.method === LOCAL_HISTORY_ACTION.list) return { rows: [], nextCursor: null, totalCount: 0 };
            if (rpc.method === LOCAL_HISTORY_ACTION.setRetention) {
                writes.push(rpc.payload);
                if (rpc.payload?.expectedCurrentDays !== retention.currentDays) {
                    throw new RpcError('Local History retention changed', 'local_history_policy_changed');
                }
                retention = { ...retention, currentDays: rpc.payload?.days as number };
                return { currentDays: retention.currentDays, never: false };
            }
        });
        const period = 'local-history-retention-claude-native-period';
        const choose = async (id: string) => {
            await vi.waitFor(() => expect(screen.findByTestId(`${period}.trigger`)).not.toBeNull());
            await screen.pressByTestIdAsync(`${period}.trigger`);
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(screen.findByTestId(`${period}:${id}`)).not.toBeNull();
            });
            await screen.pressByTestIdAsync(`${period}:${id}`);
        };
        // The period reads in bold inside its sentence, so the text comes in parts.
        const bare = (text: string) => text.replace(/\s+/g, '');
        const periodText = (days: number) => t('machineStorage.localHistory.retentionDays', {
            days: t('machineStorage.localHistory.days', { days }),
        });
        await vi.waitFor(() => expect(bare(screen.getTextContent())).toContain(bare(periodText(30))));
        const readsBefore = statusReads;
        modal.current!.spies.alert.mockClear();
        // Claude itself moved the period to 90 days after the page showed 30.
        retention = { ...retention, currentDays: 90 };

        await choose('365');
        await vi.waitFor(() => expect(modal.current!.spies.alert.mock.calls.at(-1)?.[1]).toBe(t('machineStorage.localHistory.changed')), { timeout: 5_000 });
        await vi.waitFor(() => expect(statusReads).toBeGreaterThan(readsBefore), { timeout: 5_000 });
        await vi.waitFor(() => expect(bare(screen.getTextContent())).toContain(bare(periodText(90))));

        await choose('365');
        await vi.waitFor(() => expect(writes).toMatchObject([
            { source: claude, days: 365, expectedCurrentDays: 30 },
            { source: claude, days: 365, expectedCurrentDays: 90 },
        ]));
        await vi.waitFor(() => expect(bare(screen.getTextContent())).toContain(bare(periodText(365))));
    });

    describe('Session logs a person can remove', () => {
        const pi = { agentId: 'pi', sourceKey: 'native' };
        const codex = { agentId: 'codex', sourceKey: 'native' };
        const logRow = (id: string, source: typeof pi, verdict: StorageItemV1['verdict'], code: StorageItemV1['reason']['code'],
            extra: Partial<LocalHistorySessionRowV1> = {}): LocalHistorySessionRowV1 => {
            const entry: StorageItemV1 = { ...item(id, id, 64, verdict, code), categoryId: 'agentSessions', path: `/Users/leeroy/logs/${id}.jsonl` };
            return { source, remoteSessionId: id, title: id, project: null, updatedAtMs: SUMMARY.sizedAt, sizeBytes: 64, subagentTranscripts: 0,
                linkedSessionId: null, leavesAtMs: null, kept: false, ref: { itemId: entry.itemId, path: entry.path }, item: entry, ...extra };
        };
        const files = { storage: 'files' as const, canKeep: false, retention: null, olderThanDays: null, count: 5, sizeBytes: 320 };
        const allowed = { bulkRemove: { allowed: true as const }, cleanup: { allowed: true as const } };
        const codexHeld = { allowed: false as const, reason: 'codex_retained_by_rule' as const };
        const piRows = () => [logRow('old-one', pi, 'caution', 'not_rebuildable'), logRow('old-two', pi, 'caution', 'not_rebuildable')];
        const cleanupId = 'local-history-retention-pi-native-cleanup';

        /** The machine as this page meets it: its lists, pile and Trash; what a test adds is answered first. */
        async function mountLogs(input: Readonly<{ sources: LocalHistoryStatusResultV1['sources']; rows: LocalHistorySessionRowV1[]; answer?: (rpc: Rpc) => unknown; deferMove?: Promise<void>; pileFreesBytes?: number }>) {
            const calls: Rpc[] = [];
            let pile: Array<Record<string, unknown>> = [];
            let trashed: string[] = [];
            let revision = 1;
            const pileSummary = () => ({ count: pile.length, freesBytes: input.pileFreesBytes ?? pile.length * 64, droppedSinceLastView: [] });
            viewport.count = 20;
            const mounted = await mount({ id: 'storage', page: 'agentSessions' }, {}, rpc => {
                calls.push(rpc);
                const answered = input.answer?.(rpc);
                if (answered !== undefined) return answered;
                switch (rpc.method) {
                    case RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET: return { ...SUMMARY, agentSessionsAvailable: true, pile: pileSummary() };
                    case LOCAL_HISTORY_ACTION.status: return { sources: input.sources, keptDueAtMs: null };
                    case LOCAL_HISTORY_ACTION.list: {
                        const rows = input.rows.filter(row => !trashed.includes(row.remoteSessionId));
                        return { rows, nextCursor: null, totalCount: rows.length };
                    }
                    case RPC_METHODS.DAEMON_STORAGE_PILE_GET: return { revision, items: pile, summary: pileSummary() };
                    case RPC_METHODS.DAEMON_STORAGE_PILE_SET: {
                        revision += 1;
                        const remove = (rpc.payload?.remove as string[] | undefined) ?? [];
                        pile = [...pile.filter(entry => !remove.includes(String(entry.itemId))),
                            ...((rpc.payload?.add as Array<Record<string, unknown>> | undefined) ?? []).map(resolved)];
                        return { revision, items: pile, summary: pileSummary() };
                    }
                    case RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK: return {
                        items: pile.map(ref => ({ ref, expect: `expect-${String(ref.itemId)}`, verdict: 'caution', reason: { code: 'not_rebuildable' }, size: size(64), absorbs: [] })),
                        staying: [], countedOnceBytes: 0, totalFreesBytes: pile.length * 64, trashVolumes: [{ volumeId: 'mac', trashAvailable: true }] };
                    case RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE: {
                        trashed = (rpc.payload?.items as Array<{ ref: { itemId: string } }>).map(entry => entry.ref.itemId);
                        pile = pile.filter(entry => !trashed.includes(String(entry.itemId)));
                        const result = { batchId: 'batch-logs', mode: 'trash', inTrashBytes: trashed.length * 64, freedBytes: 0,
                            trashEntryIds: trashed.map(id => `e-${id}`), outcomes: trashed.map(itemId => ({ itemId, status: 'moved' })) };
                        return input.deferMove ? input.deferMove.then(() => result) : result;
                    }
                    case RPC_METHODS.DAEMON_STORAGE_TRASH_RESTORE: {
                        const back = trashed;
                        trashed = [];
                        return { outcomes: back.map(id => ({ entryId: `e-${id}`, status: 'restored', path: `/Users/leeroy/logs/${id}.jsonl` })) };
                    }
                    default: return undefined;
                }
            });
            return { ...mounted, calls };
        }
        const seen = (assert: () => void) => vi.waitFor(async () => { await act(async () => {}); assert(); }, { timeout: 5_000 });
        afterEach(() => { viewport.count = 3; });

        it('opens directly ticked Session logs selected and names their loss', async () => {
            const { screen, calls } = await mountLogs({
                sources: [{ source: pi, label: 'Pi', ...files, ...allowed }], rows: piRows(), pileFreesBytes: 0,
            });
            for (const id of ['old-one', 'old-two']) {
                await seen(() => expect(screen.findByTestId(`local-history-session-${id}-collect`)?.props.accessibilityLabel)
                    .toBe(t('machineStorage.pile.collectLabel', { title: id })));
                await act(async () => { screen.pressByTestId(`local-history-session-${id}-collect`); });
            }
            await seen(() => expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull());
            await seen(() => expect(calls.filter(call => call.method === RPC_METHODS.DAEMON_STORAGE_PILE_SET)).toHaveLength(2));
            expect.soft(screen.getTextContent()).not.toContain(t('machineStorage.pile.frees', { amount: formatMachineBytes(0, 'storage') }));
            const { sheet, setChrome } = await openLogReview(screen);
            await seen(() => expect(sheet.findByTestId('machine-storage-review-row-old-two')).not.toBeNull());
            expect.soft(setChrome.mock.calls.at(-1)?.[0]).toMatchObject({ title: t('machineStorage.review.title', { count: 2 }) });
            expect(sheet.findByTestId('machine-storage-review-row-old-one')?.props.accessibilityState?.checked).toBe(true);
            expect(sheet.getTextContent()).toContain(t('machineStorage.reasons.not_rebuildable'));
        });

        async function openLogReview(screen: Awaited<ReturnType<typeof mountLogs>>['screen']) {
            await seen(() => expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull());
            await act(async () => { screen.pressByTestId('machine-storage-pile-review'); });
            const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
            const Sheet = shown.component;
            const setChrome = vi.fn();
            const sheet = await renderScreen(<Sheet {...shown.props} onClose={vi.fn()} setChrome={setChrome} />);
            return { sheet, setChrome };
        }

        const switchCleanup = async (screen: Awaited<ReturnType<typeof mountLogs>>['screen'], on: boolean) => {
            await seen(() => expect(screen.findByTestId(`${cleanupId}-switch`)).not.toBeNull());
            await act(async () => { screen.findByTestId(`${cleanupId}-switch`)!.props.onValueChange(on); });
        };

        it.each([1000, 390])('keeps only the ticked linked Session and moves only a removable pick at %i px', async width => {
            const claude = { agentId: 'claude', sourceKey: 'native' };
            const leavesAtMs = Date.now() + 3 * 86400_000;
            const { screen, calls } = await mountLogs({
                sources: [{ source: claude, label: 'Claude Code', ...files, ...allowed, canKeep: true }],
                rows: [logRow('linked', claude, 'forbidden', 'facts_unavailable', { leavesAtMs, linkedSessionId: 'happier-1' }),
                    logRow('other', claude, 'forbidden', 'facts_unavailable', { leavesAtMs, linkedSessionId: 'happier-2' }),
                    logRow('removable', claude, 'caution', 'not_rebuildable')],
                answer: rpc => rpc.method === LOCAL_HISTORY_ACTION.keep ? { changed: 1 } : undefined,
            });
            await act(async () => {
                screen.findHostByTestId('machine-storage-agent-sessions')!.props.onLayout({ nativeEvent: { layout: { width } } });
            });
            const linkedBox = 'local-history-session-linked-collect';
            await seen(() => expect(screen.findHostByTestId(linkedBox)).not.toBeNull());
            expect(screen.findByTestId('local-history-session-linked-keep')).toBeNull();
            await screen.pressByTestIdAsync(linkedBox);
            await seen(() => expect(screen.findByTestId('machine-storage-pile-keep')).not.toBeNull());
            expect(screen.findByTestId('machine-storage-pile-review')).toBeNull();
            expect(calls.filter(rpc => rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_SET)).toHaveLength(0);
            await screen.pressByTestIdAsync('machine-storage-pile-keep');
            const { sheet: keep } = await openKeepSheet();
            await keep.pressByTestIdAsync('keep-stack-keep');
            await seen(() => expect(keep.findByTestId('keep-or-let-go-all-set')).not.toBeNull());
            await keep.unmount();
            expect(calls.filter(rpc => rpc.method === LOCAL_HISTORY_ACTION.keep).map(rpc => rpc.payload?.items))
                .toEqual([[{ source: claude, remoteSessionId: 'linked' }]]);

            await screen.pressByTestIdAsync('local-history-session-removable-collect');
            await seen(() => expect(screen.findByTestId('machine-storage-pile-keep')).not.toBeNull());
            const { sheet: review, setChrome } = await openLogReview(screen);
            await seen(() => expect(review.findByTestId('machine-storage-review-row-removable')).not.toBeNull());
            expect(setChrome.mock.calls.at(-1)?.[0]).toMatchObject({ title: t('machineStorage.review.title', { count: 1 }) });
            expect(review.findByTestId('machine-storage-review-row-linked')).toBeNull();
            const footer = await renderScreen(setChrome.mock.calls.at(-1)?.[0].footer as React.ReactElement);
            await footer.pressByTestIdAsync('machine-storage-review-confirm');
            await seen(() => expect(screen.findByTestId('local-history-session-removable')).toBeNull());
            expect(calls.filter(rpc => rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_SET).flatMap(rpc => rpc.payload?.add ?? []))
                .toMatchObject([{ itemId: 'removable' }]);
            expect(calls.filter(rpc => rpc.method === RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE)).toMatchObject([
                { payload: { items: [{ ref: { itemId: 'removable' } }] } },
            ]);
            expect(screen.findByTestId('local-history-session-linked')).not.toBeNull();
        });

        it.each([1000, 390])('names the one period Keep adds and the ticked Session without a date at %i px', async width => {
            const claude = { agentId: 'claude', sourceKey: 'native' };
            const codex = { agentId: 'codex', sourceKey: 'native' };
            const retention = { currentDays: 30, never: false, defaultDays: 30, minDays: 1, presets: [30], neverDays: 36500, writable: true };
            const leavesAtMs = Date.now() + 3 * 86400_000;
            const { screen } = await mountLogs({
                sources: [{ source: claude, label: 'Claude Code', ...files, ...allowed, canKeep: true, retention },
                    { source: codex, label: 'Codex', ...files, ...allowed, canKeep: false }],
                rows: [logRow('first', claude, 'caution', 'not_rebuildable', { leavesAtMs }), logRow('dateless', codex, 'caution', 'not_rebuildable')],
            });
            await act(async () => {
                screen.findHostByTestId('machine-storage-agent-sessions')!.props.onLayout({ nativeEvent: { layout: { width } } });
            });
            const tick = async (id: string) => {
                await seen(() => expect(screen.findByTestId(`local-history-session-${id}-collect`)).not.toBeNull());
                await screen.pressByTestIdAsync(`local-history-session-${id}-collect`);
            };
            const noDate = t('machineStorage.localHistory.noKeepDate', { label: 'Codex' });
            await tick('first');
            await seen(() => expect(screen.getTextContent()).toContain(t('machineStorage.localHistory.keepMore', { count: 30, days: '30 days' })));
            expect(screen.getTextContent()).not.toContain(noDate);
            await tick('dateless');
            await seen(() => expect(screen.getTextContent()).toContain(`${t('machineStorage.localHistory.canKeepDates', { count: 1 })} ${noDate}`));
        });

        it('ticks and unticks from the table head every row that has a box, and moves nothing', async () => {
            const claude = { agentId: 'claude', sourceKey: 'native' };
            const leavesAtMs = Date.now() + 3 * 86400_000;
            const { screen, calls } = await mountLogs({
                sources: [{ source: claude, label: 'Claude Code', ...files, ...allowed, canKeep: true }],
                rows: [logRow('linked', claude, 'forbidden', 'facts_unavailable', { leavesAtMs, linkedSessionId: 'happier-1' }),
                    logRow('busy', claude, 'forbidden', 'in_use', { leavesAtMs }),
                    logRow('removable', claude, 'caution', 'not_rebuildable'), logRow('second', claude, 'caution', 'not_rebuildable')],
            });
            const head = 'local-history-collect-all';
            const checked = (id: string) => screen.findByTestId(id)?.props.accessibilityState?.checked;
            const boxes = ['linked', 'removable', 'second'].map(id => `local-history-session-${id}-collect`);
            const pileWrites = () => calls.filter(rpc => rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_SET).map(rpc => rpc.payload);
            await seen(() => expect(checked(head)).toBe(false));
            await screen.pressByTestIdAsync(boxes[0]!);
            await seen(() => expect(checked(head)).toBe('mixed'));
            await screen.pressByTestIdAsync(head);
            await seen(() => expect([head, ...boxes].map(checked)).toEqual([true, true, true, true]));
            expect(pileWrites().flatMap(payload => payload?.add ?? [])).toMatchObject([{ itemId: 'removable' }, { itemId: 'second' }]);
            expect(screen.findAllHostsByTestId('local-history-session-busy-collect')).toHaveLength(0);
            await screen.pressByTestIdAsync(head);
            await seen(() => expect([head, ...boxes].map(checked)).toEqual([false, false, false, false]));
            expect(pileWrites().flatMap(payload => payload?.remove ?? [])).toEqual(['removable', 'second']);
            expect(calls.filter(rpc => rpc.method === RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE)).toHaveLength(0);
        });

        it('offers Undo immediately after moving only part of the Agent Sessions pile', async () => {
            const { screen, calls } = await mountLogs({
                sources: [{ source: pi, label: 'Pi', ...files, ...allowed }], rows: piRows(),
            });
            for (const id of ['old-one', 'old-two']) {
                await seen(() => expect(screen.findByTestId(`local-history-session-${id}-collect`)).not.toBeNull());
                await act(async () => { screen.pressByTestId(`local-history-session-${id}-collect`); });
            }
            const { sheet, setChrome } = await openLogReview(screen);
            await seen(() => expect(sheet.findByTestId('machine-storage-review-row-old-two')?.props.accessibilityState?.checked).toBe(true));
            await act(async () => { sheet.pressByTestId('machine-storage-review-row-old-two'); });
            const footer = await renderScreen(setChrome.mock.calls.at(-1)?.[0].footer as React.ReactElement);
            await act(async () => { footer.pressByTestId('machine-storage-review-confirm'); });
            await seen(() => expect(screen.findByTestId('local-history-session-old-one')).toBeNull());
            expect(calls.filter(rpc => rpc.method === RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE)).toMatchObject([
                { payload: { items: [{ ref: { itemId: 'old-one' } }] } },
            ]);
            expect(screen.findByTestId('local-history-session-old-two')).not.toBeNull();
            expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull();
            expect(screen.findByTestId('machine-storage-pile-undo')).not.toBeNull();
            await screen.pressByTestIdAsync('machine-storage-pile-undo');
            await seen(() => expect(screen.findByTestId('local-history-session-old-one')).not.toBeNull());
        });

        it('says in the pile bar why a reviewed Session log was not removed', async () => {
            const { screen } = await mountLogs({
                sources: [{ source: pi, label: 'Pi', ...files, ...allowed }], rows: piRows(),
                answer: rpc => rpc.method === RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE ? { batchId: 'batch-logs', mode: 'trash', inTrashBytes: 0,
                    freedBytes: 0, outcomes: [{ itemId: 'old-one', status: 'skipped', reason: { code: 'changed_since_review' } }] } : undefined,
            });
            await seen(() => expect(screen.findByTestId('local-history-session-old-one-collect')).not.toBeNull());
            await act(async () => { screen.pressByTestId('local-history-session-old-one-collect'); });
            const { sheet, setChrome } = await openLogReview(screen);
            await seen(() => expect(sheet.findByTestId('machine-storage-review-row-old-one')?.props.accessibilityState?.checked).toBe(true));
            const footer = await renderScreen(setChrome.mock.calls.at(-1)?.[0].footer as React.ReactElement);
            await act(async () => { footer.pressByTestId('machine-storage-review-confirm'); });
            await seen(() => expect(screen.findHostByTestId('machine-storage-pile')?.props.accessibilityLabel).toContain(
                t('machineStorage.pile.notRemoved', { count: 1, reason: t('machineStorage.reasons.changed_since_review') })));
            expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull();
        });

        it('follows the Session move receipt while the Storage refresh is still held', async () => {
            let finishMove!: () => void;
            const deferMove = new Promise<void>(resolve => { finishMove = resolve; });
            let finishSummary!: () => void;
            const deferSummary = new Promise<void>(resolve => { finishSummary = resolve; });
            let holdSummary = false;
            const { screen, calls } = await mountLogs({
                sources: [{ source: pi, label: 'Pi', ...files, ...allowed }], rows: piRows(), deferMove,
                answer: rpc => holdSummary && rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET
                    ? deferSummary.then(() => ({ ...SUMMARY, agentSessionsAvailable: true })) : undefined,
            });
            await seen(() => expect(screen.findByTestId('local-history-session-old-one-collect')).not.toBeNull());
            await act(async () => { screen.pressByTestId('local-history-session-old-one-collect'); });
            const { sheet, setChrome } = await openLogReview(screen);
            await seen(() => expect(sheet.findByTestId('machine-storage-review-row-old-one')).not.toBeNull());
            const row = sheet.findByTestId('machine-storage-review-row-old-one');
            if (!row?.props.accessibilityState?.checked) {
                await act(async () => { sheet.pressByTestId('machine-storage-review-row-old-one'); });
            }
            const footer = await renderScreen(setChrome.mock.calls.at(-1)?.[0].footer as React.ReactElement);
            const pileReads = calls.filter(rpc => rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_GET).length;
            const summaryReads = calls.filter(rpc => rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET).length;
            holdSummary = true;
            try {
                await act(async () => { footer.pressByTestId('machine-storage-review-confirm'); });
                expect.soft(screen.getTextContent()).toContain('Moving to Trash…');
                expect.soft(screen.findByTestId('machine-storage-pile-review') === null).toBe(true);
                finishMove();
                await seen(() => expect(calls.filter(rpc => rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET)).toHaveLength(summaryReads + 1));
                expect.soft(screen.findByTestId('machine-storage-pile-undo')).not.toBeNull();
                expect.soft(screen.findByTestId('machine-storage-pile-review') === null).toBe(true);
                expect(calls.filter(rpc => rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_GET)).toHaveLength(pileReads);
                expect(calls.filter(rpc => rpc.method === RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK)).toHaveLength(1);
                expect(calls.filter(rpc => rpc.method === RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE)).toMatchObject([
                    { payload: { items: [{ ref: { itemId: 'old-one' }, claimedVerdict: 'caution' }] } },
                ]);
            } finally {
                holdSummary = false;
                finishMove();
                finishSummary();
            }
            await seen(() => expect(screen.findByTestId('local-history-session-old-one')).toBeNull());
            await act(async () => { screen.pressByTestId('machine-storage-pile-undo'); });
            await seen(() => expect(screen.findByTestId('local-history-session-old-one')).not.toBeNull());
        });

        it('describes an overdue log as leaving at the next cleanup and still gives future dates', async () => {
            const past = new Date(2020, 6, 12).getTime();
            const future = Date.now() + 14 * 86400_000;
            const { screen } = await mountLogs({
                sources: [{ source: pi, label: 'Pi', ...files, ...allowed }],
                rows: [logRow('overdue', pi, 'caution', 'not_rebuildable', { leavesAtMs: past }),
                    logRow('future', pi, 'caution', 'not_rebuildable', { leavesAtMs: future })],
            });
            await seen(() => expect(screen.findByTestId('local-history-session-future')).not.toBeNull());
            expect.soft(screen.getTextContent()).not.toContain(t('machineStorage.localHistory.leavesOn', { date: formatStorageDay(past) }));
            expect.soft(screen.getTextContent()).toContain('Leaves at the Agent’s next cleanup');
            expect(screen.getTextContent()).toContain(formatStorageDay(future));
        });

        const cleanedByHappier = { source: pi, label: 'Pi', ...files, ...allowed, canKeep: true, olderThanDays: 30 };
        const openKeepSheet = async () => {
            const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
            const setChrome = vi.fn();
            const sheet = await renderScreen(<shown.component {...shown.props} onClose={vi.fn()} setChrome={setChrome} />);
            return { sheet, setChrome };
        };

        it('says Happier moves an overdue log to Trash where the date is its own, and that a linked one stays', async () => {
            const past = new Date(2020, 6, 12).getTime();
            const { screen } = await mountLogs({
                sources: [cleanedByHappier],
                rows: [logRow('overdue', pi, 'caution', 'not_rebuildable', { leavesAtMs: past }),
                    logRow('linked', pi, 'forbidden', 'facts_unavailable', { leavesAtMs: past, linkedSessionId: 'happier-1' })],
            });
            await seen(() => expect(screen.findByTestId('local-history-session-linked')).not.toBeNull());
            const text = screen.getTextContent();
            expect.soft(text.split(t('machineStorage.localHistory.leavesNextStart'))).toHaveLength(2);
            expect.soft(text).not.toContain(t('machineStorage.localHistory.leavesNextCleanup'));
            expect.soft(text).toContain(t('machineStorage.localHistory.staysLinked'));
            expect(screen.findByTestId('local-history-session-linked-keep')).toBeNull();
        });

        it('promises a period only where the Agent has one, and none where Happier alone cleans up', async () => {
            const claude = { agentId: 'claude', sourceKey: 'native' };
            const leavesAtMs = Date.now() + 3 * 86400_000;
            const kept: unknown[] = [];
            const { screen } = await mountLogs({
                sources: [cleanedByHappier, { source: claude, label: 'Claude Code', ...files, ...allowed, canKeep: true,
                    retention: { currentDays: 30, never: false, defaultDays: 30, minDays: 1, presets: [30], neverDays: 36500, writable: true } }],
                rows: [logRow('pi-log', pi, 'caution', 'not_rebuildable', { leavesAtMs }), logRow('claude-log', claude, 'caution', 'not_rebuildable', { leavesAtMs })],
                answer: rpc => {
                    if (rpc.method !== LOCAL_HISTORY_ACTION.keep) return undefined;
                    kept.push(rpc.payload?.items);
                    return { changed: 1 };
                },
            });
            for (const id of ['pi-log', 'claude-log']) {
                await seen(() => expect(screen.findByTestId(`local-history-session-${id}-collect`)).not.toBeNull());
                await act(async () => { screen.pressByTestId(`local-history-session-${id}-collect`); });
            }
            await seen(() => expect(screen.findByTestId('machine-storage-pile-keep')).not.toBeNull());
            await act(async () => { screen.pressByTestId('machine-storage-pile-keep'); });
            const { sheet } = await openKeepSheet();
            const keepButton = () => sheet.findByTestId('keep-stack-keep')!;
            const period = t('machineStorage.localHistory.keepCard', { days: '30 days' });
            await seen(() => expect(sheet.getTextContent()).toContain('pi-log'));
            expect.soft(sheet.getTextContent()).not.toContain(period);
            expect.soft(keepButton().props.accessibilityHint).toBe(t('machineStorage.localHistory.keepOpenEndedHint'));
            await sheet.pressByTestIdAsync('keep-stack-keep');
            await seen(() => expect(kept).toEqual([[{ source: pi, remoteSessionId: 'pi-log' }]]));
            expect.soft(sheet.getTextContent()).toContain(period);
            expect(keepButton().props.accessibilityHint).toBe(t('machineStorage.localHistory.keepHint'));
        });

        it.each([
            { cleanup: 'on', source: cleanedByHappier },
            { cleanup: 'off again', source: { ...cleanedByHappier, canKeep: false, olderThanDays: null } },
        ])('lets go a log kept without a date while the cleanup is $cleanup', async ({ source }) => {
            const letGo: unknown[] = [];
            let kept = true;
            const { screen, calls } = await mountLogs({
                sources: [source], rows: [],
                answer: rpc => {
                    if (rpc.method === LOCAL_HISTORY_ACTION.list) return { nextCursor: null, totalCount: 1, rows: [kept
                        ? logRow('kept', pi, 'forbidden', 'always_kept', { kept: true }) : logRow('kept', pi, 'caution', 'not_rebuildable')] };
                    if (rpc.method !== LOCAL_HISTORY_ACTION.letGo) return undefined;
                    letGo.push(rpc.payload?.items);
                    kept = false;
                    return { changed: 1 };
                },
            });
            await seen(() => expect(screen.getTextContent()).toContain(t('machineStorage.localHistory.staysKept')));
            expect(screen.findByTestId('local-history-session-kept-keep')).toBeNull();
            await screen.pressByTestIdAsync('local-history-session-kept-collect');
            await seen(() => expect(screen.getTextContent()).toContain(t('keepOrLetGo.letGo')));
            expect(screen.findByTestId('machine-storage-pile-review')).toBeNull();
            await screen.pressByTestIdAsync('machine-storage-pile-keep');
            const first = await openKeepSheet();
            const trashNote = t('machineStorage.localHistory.letGoToTrash', { days: '30 days' });
            expect.soft(first.sheet.getTextContent().includes(trashNote)).toBe(source.olderThanDays !== null);
            expect.soft(first.sheet.getTextContent()).not.toContain(t('machineStorage.localHistory.keepTitle', { count: 1 }));
            // Keep leaves it as it is: there is no further period to ask the computer for.
            await first.sheet.pressByTestIdAsync('keep-stack-keep');
            await seen(() => expect(first.sheet.findByTestId('keep-or-let-go-all-set')).not.toBeNull());
            await first.sheet.unmount();
            expect(calls.filter(rpc => rpc.method === LOCAL_HISTORY_ACTION.keep)).toHaveLength(0);

            await screen.pressByTestIdAsync('machine-storage-pile-keep');
            const { sheet } = await openKeepSheet();
            await sheet.pressByTestIdAsync('keep-stack-let-go');
            await seen(() => expect(letGo).toEqual([[{ source: pi, remoteSessionId: 'kept' }]]));
            await sheet.unmount();
            await seen(() => expect(screen.findByTestId('machine-storage-pile-keep')).toBeNull());
            expect(screen.findByTestId('local-history-session-kept-collect')).not.toBeNull();
        });

        it('says on a phone what clearing an item frees, under its size', async () => {
            const row = (freesBytes: number) => <StorageItemRow testID="item" title="tidy-fixtures" evidence="tidy-fixtures" bytes={2 * GB} atLeast={false}
                largest={2 * GB} freesBytes={freesBytes} chip={null} compact showDivider={false} />;
            const frees = t('machineStorage.page.frees', { amount: formatMachineBytes(GB, 'storage') });
            expect((await renderScreen(row(GB))).getTextContent()).toContain(frees);
            expect((await renderScreen(row(2 * GB))).getTextContent()).not.toContain(t('machineStorage.page.frees', { amount: formatMachineBytes(2 * GB, 'storage') }));
        });

        it('gives compact Session activity its own line and makes the linked reason the link', async () => {
            const project = 'Very long project path that can fill the whole subtitle at 390 pixels';
            const { screen } = await mountLogs({
                sources: [{ source: pi, label: 'Pi', ...files, ...allowed }],
                rows: [logRow('linked', pi, 'forbidden', 'facts_unavailable', { linkedSessionId: 'happier-1', project })],
            });
            await act(async () => {
                screen.findHostByTestId('machine-storage-agent-sessions')!.props.onLayout({ nativeEvent: { layout: { width: 390 } } });
            });
            await seen(() => expect(screen.findByTestId('local-history-session-linked')).not.toBeNull());
            expect.soft(screen.getTextContent()).not.toContain(`${project} · ${formatStorageDay(SUMMARY.sizedAt)}`);
            expect.soft(screen.getTextContent()).not.toMatch(/Linked, so it stays\s*Linked/);
            expect(screen.getTextContent()).toContain(formatStorageDay(SUMMARY.sizedAt));
            expect(screen.getTextContent()).toContain(t('machineStorage.localHistory.staysLinked'));
        });

        it('gives a Session that stays no box and says why, and offers Codex and database Agents no control', async () => {
            const { screen } = await mountLogs({
                sources: [{ source: pi, label: 'Pi', ...files, ...allowed },
                    { source: codex, label: 'Codex', ...files, bulkRemove: codexHeld, cleanup: codexHeld }],
                rows: [...piRows(), logRow('running', pi, 'forbidden', 'in_use'), logRow('kept', pi, 'forbidden', 'always_kept'),
                    logRow('linked', pi, 'forbidden', 'facts_unavailable', { linkedSessionId: 'happier-1' }),
                    logRow('unchecked', pi, 'forbidden', 'facts_unavailable'), logRow('codex-log', codex, 'caution', 'not_rebuildable')],
            });
            await seen(() => expect(screen.findByTestId('local-history-session-old-one-collect')).not.toBeNull());
            for (const id of ['running', 'kept', 'linked', 'unchecked', 'codex-log']) {
                expect(screen.findByTestId(`local-history-session-${id}`)).not.toBeNull();
                expect(screen.findAllHostsByTestId(`local-history-session-${id}-collect`)).toHaveLength(0);
            }
            const text = screen.getTextContent();
            for (const why of ['inUse', 'staysKept', 'staysLinked', 'staysUnchecked', 'cleanupOff'] as const) {
                expect(text).toContain(t(`machineStorage.localHistory.${why}`));
            }
            expect(screen.findByTestId(`${cleanupId}-switch`)).not.toBeNull();
            expect(screen.findByTestId('local-history-retention-codex-native-cleanup-switch')).toBeNull();
        });

        it('turns cleanup on only after the first batch is confirmed and shows the batch again when it changed', async () => {
            let batches = 0;
            const previews: unknown[] = [];
            const writes: unknown[] = [];
            const { screen } = await mountLogs({
                sources: [{ source: pi, label: 'Pi', ...files, ...allowed }], rows: piRows(),
                answer: rpc => {
                    if (rpc.method === LOCAL_HISTORY_ACTION.preview) {
                        previews.push(rpc.payload);
                        batches += 1;
                        return { count: batches, bytes: batches * 64, reviewedBatch: `batch-${batches}` };
                    }
                    if (rpc.method !== LOCAL_HISTORY_ACTION.setCleanup) return undefined;
                    writes.push(rpc.payload);
                    // Another Session became due while the person read the second preview.
                    if (writes.length === 1) throw new RpcError('The due Sessions changed', 'local_history_batch_changed');
                    return { olderThanDays: rpc.payload?.olderThanDays, applied: rpc.payload?.olderThanDays === 90
                        ? { batchId: 'cleanup-1', mode: 'trash', inTrashBytes: 192, freedBytes: 0, trashEntryIds: ['e-old-one'], outcomes: [{ itemId: 'old-one', status: 'moved' }] } : null };
                },
            });
            const days = t('machineStorage.localHistory.days', { days: 90 });
            const body = (count: number) => t('machineStorage.localHistory.cleanupPreview', { count, size: formatMachineBytes(count * 64, 'storage'), days });
            const confirm = modal.current!.spies.confirm;
            confirm.mockClear();

            confirm.mockResolvedValueOnce(false);
            await switchCleanup(screen, true);
            await seen(() => expect(confirm).toHaveBeenCalledTimes(1));
            expect(confirm.mock.calls[0]?.slice(0, 2)).toEqual([t('machineStorage.localHistory.cleanupTitle', { label: 'Pi' }), body(1)]);
            expect(writes).toEqual([]);

            confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
            await switchCleanup(screen, true);
            await seen(() => expect(writes).toHaveLength(2));
            expect(confirm.mock.calls.slice(1).map(call => call[1])).toEqual([body(2), body(3)]);
            expect(writes).toMatchObject([{ agentId: 'pi', olderThanDays: 90, reviewedBatch: 'batch-2' }, { olderThanDays: 90, reviewedBatch: 'batch-3' }]);
            // The moved batch offers Undo where every other move to Trash does.
            await seen(() => expect(screen.findByTestId('machine-storage-pile-undo')).not.toBeNull());
        });

        it('offers Keep on the newly dated logs after saving cleanup with nothing to move', async () => {
            let cleanupEnabled = false;
            const leavesAtMs = Date.now() + 2 * 86_400_000;
            const { screen } = await mountLogs({
                sources: [{ source: pi, label: 'Pi', ...files, ...allowed }], rows: piRows(),
                answer: rpc => {
                    if (rpc.method === LOCAL_HISTORY_ACTION.preview) return { count: 0, bytes: 0, reviewedBatch: 'empty-batch' };
                    if (rpc.method === LOCAL_HISTORY_ACTION.setCleanup) {
                        cleanupEnabled = true;
                        return { olderThanDays: 90, applied: null };
                    }
                    if (!cleanupEnabled) return undefined;
                    if (rpc.method === LOCAL_HISTORY_ACTION.status) {
                        return { keptDueAtMs: null, leavingSoonCount: 1, sources: [{
                            source: pi, label: 'Pi', ...files, ...allowed, olderThanDays: 90, canKeep: true, leavingSoonCount: 1,
                        }] };
                    }
                    if (rpc.method === LOCAL_HISTORY_ACTION.list) {
                        const rows = [logRow('old-one', pi, 'caution', 'not_rebuildable', { leavesAtMs })];
                        return { rows, nextCursor: null, totalCount: rows.length };
                    }
                    return undefined;
                },
            });
            const checkbox = 'local-history-session-old-one-collect';
            await seen(() => expect(screen.findByTestId(checkbox)).not.toBeNull());
            await screen.pressByTestIdAsync(checkbox);
            expect(screen.findByTestId('machine-storage-pile-keep')).toBeNull();

            modal.current!.spies.confirm.mockResolvedValueOnce(true);
            await switchCleanup(screen, true);

            await seen(() => expect(screen.findByTestId('machine-storage-pile-keep')).not.toBeNull());
        });

        it('switches cleanup off at once without asking', async () => {
            const writes: unknown[] = [];
            let olderThanDays: number | null = 90;
            const { screen } = await mountLogs({
                sources: [{ source: pi, label: 'Pi', ...files, ...allowed, olderThanDays: 90 }], rows: piRows(),
                answer: rpc => {
                    if (rpc.method === LOCAL_HISTORY_ACTION.status) {
                        return { keptDueAtMs: null, sources: [{ source: pi, label: 'Pi', ...files, ...allowed, olderThanDays }] };
                    }
                    if (rpc.method !== LOCAL_HISTORY_ACTION.setCleanup) return undefined;
                    writes.push(rpc.payload);
                    olderThanDays = null;
                    return { olderThanDays, applied: null };
                },
            });
            modal.current!.spies.confirm.mockClear();
            await seen(() => expect(screen.findByTestId(`${cleanupId}.trigger`)).not.toBeNull());
            expect(screen.getTextContent()).toContain(t('machineStorage.localHistory.cleanupOn'));
            await switchCleanup(screen, false);
            await seen(() => expect(screen.getTextContent()).toContain(t('machineStorage.localHistory.cleanupAvailable')));
            expect(writes).toMatchObject([{ agentId: 'pi', olderThanDays: null, expectedCurrentDays: 90 }]);
            expect(modal.current!.spies.confirm).not.toHaveBeenCalled();
        });

        it('shows the saved cleanup period and warns when the first move did not finish', async () => {
            let olderThanDays: number | null = null;
            const { screen } = await mountLogs({
                sources: [{ source: pi, label: 'Pi', ...files, ...allowed }], rows: piRows(),
                answer: rpc => {
                    if (rpc.method === LOCAL_HISTORY_ACTION.status) {
                        return { keptDueAtMs: null, sources: [{ source: pi, label: 'Pi', ...files, ...allowed, olderThanDays }] };
                    }
                    if (rpc.method === LOCAL_HISTORY_ACTION.preview) return { count: 1, bytes: 64, reviewedBatch: 'first-batch' };
                    if (rpc.method === LOCAL_HISTORY_ACTION.setCleanup) {
                        olderThanDays = 90;
                        return { olderThanDays, applied: null, applicationFailure: { errorCode: 'EIO' } };
                    }
                    return undefined;
                },
            });
            modal.current!.spies.confirm.mockResolvedValueOnce(true);
            await switchCleanup(screen, true);
            await seen(() => expect(modal.current!.spies.alert).toHaveBeenCalledWith(
                t('common.warning'), t('machineStorage.localHistory.cleanupApplicationFailed'),
            ));
            expect(screen.getTextContent()).toContain(t('machineStorage.localHistory.cleanupOn'));
            expect(screen.findByTestId(`${cleanupId}.trigger`)).not.toBeNull();
            expect(screen.findByTestId('local-history-session-old-one')).not.toBeNull();
        });

        it('can turn cleanup off after the last log has gone to Trash', async () => {
            const writes: unknown[] = [];
            const { screen } = await mountLogs({
                sources: [{ source: pi, label: 'Pi', ...files, ...allowed, olderThanDays: 90, count: 0, sizeBytes: 0 }],
                rows: [],
                answer: rpc => {
                    if (rpc.method !== LOCAL_HISTORY_ACTION.setCleanup) return undefined;
                    writes.push(rpc.payload);
                    return { olderThanDays: null, applied: null };
                },
            });
            await switchCleanup(screen, false);
            await seen(() => expect(writes).toMatchObject([{ agentId: 'pi', olderThanDays: null, expectedCurrentDays: 90 }]));
        });

        it('shows the page as before on a computer that refuses the cleanup question', async () => {
            const { screen, calls } = await mountLogs({
                sources: [{ source: pi, label: 'Pi', ...files }],
                rows: piRows().map(row => ({ ...row, item: row.item && { ...row.item, verdict: 'forbidden', reason: { code: 'facts_unavailable' }, collectable: false } })),
                answer: rpc => {
                    if (rpc.method === LOCAL_HISTORY_ACTION.status && rpc.payload?.includeCleanupCapabilities) throw new RpcError('Invalid input', 'action_failed');
                    return undefined;
                },
            });
            await seen(() => expect(screen.getTextContent()).toContain(t('machineStorage.localHistory.cleanupOff')));
            await seen(() => expect(screen.findByTestId('local-history-session-old-one')).not.toBeNull());
            expect(screen.findAllHostsByTestId('local-history-session-old-one-collect')).toHaveLength(0);
            expect(screen.findByTestId(`${cleanupId}-switch`)).toBeNull();
            expect(screen.findByTestId('machine-storage-pile-review')).toBeNull();
            expect(screen.getTextContent()).not.toContain(t('machineStorage.localHistory.staysUnchecked'));
            expect(calls.filter(call => call.method === LOCAL_HISTORY_ACTION.status)).toHaveLength(2);
        });
    });

    it('shows a source refusal alongside healthy Local History entries', async () => {
        const claude = { agentId: 'claude', sourceKey: 'native' };
        const opencode = { agentId: 'opencode', sourceKey: 'managed' };
        const row: LocalHistorySessionRowV1 = {
            source: claude, remoteSessionId: 'healthy-log', title: 'Claude Session', project: null,
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: 40, subagentTranscripts: 0, linkedSessionId: null,
            leavesAtMs: null, kept: false, ref: null, item: null,
        };
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return {
                sources: [{ source: opencode, label: 'OpenCode', storage: 'database', canKeep: false, retention: null,
                    unavailableCode: 'agent_unavailable', olderThanDays: null, count: null, sizeBytes: null }],
                keptDueAtMs: null,
            } satisfies LocalHistoryStatusResultV1;
            if (rpc.method === LOCAL_HISTORY_ACTION.list) return {
                rows: [row], nextCursor: null, totalCount: 1,
                unavailableSources: [{ source: opencode, label: 'OpenCode', code: 'agent_unavailable', retryable: true }],
            };
        });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Claude Session'), { timeout: 1000 });
        expect(screen.findByTestId('local-history-unavailable-opencode-managed')).not.toBeNull();
        expect(screen.getTextContent()).toContain('OpenCode');
        await vi.waitFor(() => expect(screen.findByTestId('local-history-retention-opencode-managed')).not.toBeNull());
        // An Agent that did not answer has an unknown cleanup period, not the ordinary database guidance.
        expect(screen.getTextContent()).not.toContain(t('machineStorage.localHistory.cleanupDatabase'));
    });

    it('can return to earlier Leaving Soon results after keeping the only row on the last page', async () => {
        const source = { agentId: 'claude', sourceKey: 'claudeConfig::' };
        const first: LocalHistorySessionRowV1 = {
            source, remoteSessionId: 'first', title: 'Earlier matching Session', project: null,
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: GB, subagentTranscripts: 0, linkedSessionId: null,
            leavesAtMs: Date.now() + 60_000, kept: false, ref: null, item: null,
        };
        const last = { ...first, remoteSessionId: 'last', title: 'Last matching Session' };
        let kept = false;
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return {
                sources: [{ source, label: 'Claude Code', storage: 'files', canKeep: true, retention: null,
                    olderThanDays: null, count: 2, sizeBytes: 2 * GB }],
                keptDueAtMs: null,
            } satisfies LocalHistoryStatusResultV1;
            if (rpc.method === LOCAL_HISTORY_ACTION.list) {
                if (!rpc.payload?.leavingSoon) return { rows: [first, last], nextCursor: null, totalCount: 2 };
                if (rpc.payload.cursor === 'last') return { rows: kept ? [] : [last], nextCursor: null, totalCount: kept ? 1 : 2 };
                return { rows: [first], nextCursor: kept ? null : 'last', totalCount: kept ? 1 : 2 };
            }
            if (rpc.method === LOCAL_HISTORY_ACTION.keep) {
                expect(rpc.payload?.items).toEqual([{ source, remoteSessionId: last.remoteSessionId }]);
                kept = true;
                return { changed: 1 };
            }
        });
        const listReads = () => transport.rpc.mock.calls.filter(([rpc]) => rpc.method === LOCAL_HISTORY_ACTION.list);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(first.title));
        await screen.pressByTestIdAsync('local-history-filter:leavingSoon');
        await vi.waitFor(() => expect(screen.findByTestId('local-history-next')).not.toBeNull());
        expect(listReads()).toHaveLength(2);
        await screen.pressByTestIdAsync('local-history-next');
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain(last.title);
            expect(screen.getTextContent()).not.toContain(first.title);
        });

        await screen.pressByTestIdAsync('local-history-session-last-collect');
        await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile-keep')).not.toBeNull());
        await screen.pressByTestIdAsync('machine-storage-pile-keep');
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as {
            component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown>;
        };
        const sheet = await renderScreen(<shown.component {...shown.props} onClose={() => {}} />);
        await sheet.pressByTestIdAsync('keep-stack-keep');
        await vi.waitFor(() => expect(sheet.findByTestId('keep-or-let-go-all-set')).not.toBeNull());
        await sheet.unmount();
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain(last.title));

        expect(screen.findByTestId('local-history-previous')).not.toBeNull();
        await screen.pressByTestIdAsync('local-history-previous');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(first.title));
        expect(screen.getTextContent()).not.toContain(last.title);
        expect(listReads().map(([rpc]) => [rpc.payload?.leavingSoon, rpc.payload?.cursor])).toEqual([
            [undefined, undefined], [true, undefined], [true, 'last'], [true, 'last'], [true, undefined],
        ]);
    });

    it.each(['incomplete', 'refused'] as const)('restores a due Machine reminder after a %s read and reads only the visible Keep card', async failure => {
        const now = Date.now();
        const newNotice = now + 10_000;
        const oldNotice = now + 365 * 86_400_000;
        const source = { agentId: 'claude', sourceKey: 'claudeConfig::' };
        const row: LocalHistorySessionRowV1 = {
            source, remoteSessionId: 'kept-local', title: 'Kept on this machine', project: null,
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: GB, subagentTranscripts: 0, linkedSessionId: null,
            leavesAtMs: Date.now() + 60_000, kept: true, ref: null, item: null,
            externalSource: { kind: 'claudeConfig' },
        };
        const status: LocalHistoryStatusResultV1 = {
            sources: [{ source, label: 'Claude Code', storage: 'files', canKeep: true, olderThanDays: null, count: 1, sizeBytes: GB,
                retention: { currentDays: 30, never: false, defaultDays: 30, minDays: 1, presets: [30], neverDays: 36500, writable: true } }],
            keptDueAtMs: newNotice,
        };
        let sourceAvailable = false;
        const { screen, serverId } = await mount({ id: 'storage', page: 'agentSessions' }, {
            metadata: { ...machine().metadata!, keptDueAtMs: oldNotice },
        }, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return status;
            if (rpc.method === LOCAL_HISTORY_ACTION.list) return { rows: [row], nextCursor: null, totalCount: 1 };
            if (rpc.method === LOCAL_HISTORY_ACTION.due) {
                if (sourceAvailable) return { rows: [row] };
                if (failure === 'refused') throw new RpcError('Due unavailable', 'agent_unavailable');
                return { rows: [], incomplete: true };
            }
            if (rpc.method === LOCAL_HISTORY_ACTION.keep) return { changed: 1 };
            if (rpc.method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE) return { ok: true, hasMore: false, items: [
                { id: 'reply', createdAtMs: 1000, messageRole: 'agent', raw: { role: 'agent', content: { type: 'acp', agentId: 'claude',
                    data: { type: 'message', message: 'The last native reply' } } } },
            ] };
        });
        const transcriptReads = () => transport.rpc.mock.calls.filter(([rpc]) => rpc.method === RPC_METHODS.DAEMON_EXTERNAL_SESSION_TRANSCRIPT_PAGE);
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        try {
            vi.setSystemTime(now);
            await act(async () => {
                await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine({
                    metadata: { ...machine().metadata!, keptDueAtMs: newNotice },
                })]);
            });
            expect(screen.findByTestId('local-history-due-review')).toBeNull();
            expect(transport.rpc.mock.calls.some(([rpc]) => rpc.method === LOCAL_HISTORY_ACTION.due)).toBe(false);
            await act(async () => { await vi.advanceTimersByTimeAsync(newNotice - now); });
            expect(screen.findByTestId('local-history-due-retry')).not.toBeNull();
            sourceAvailable = true;
            await screen.pressByTestIdAsync('local-history-due-retry');
            expect(screen.findByTestId('local-history-due-review')).not.toBeNull();
        } finally {
            vi.useRealTimers();
        }
        expect(transcriptReads()).toHaveLength(0);
        await screen.pressByTestIdAsync('local-history-due-review');
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        const Sheet = shown.component;
        const sheet = await renderScreen(<Sheet {...shown.props} onClose={() => {}} />);
        await vi.waitFor(() => expect(sheet.getTextContent()).toContain('The last native reply'));
        // The card says how big the log is beside when it leaves (lab `lhKeep`).
        const card = sheet.getTextContent(sheet.findByTestId(`keep-stack-card-${localHistoryRowKey(row)}`)!);
        expect(card).toContain(formatMachineBytes(GB, 'storage'));
        expect(card).toContain(t('machineStorage.localHistory.leavesOn', { date: formatStorageDay(row.leavesAtMs!) }));
        expect(transcriptReads()).toHaveLength(1);
        await sheet.pressByTestIdAsync('keep-stack-keep');
        await vi.waitFor(() => expect(sheet.findByTestId('keep-or-let-go-all-set')).not.toBeNull());
        expect(transcriptReads()).toHaveLength(1);
        expect(transport.rpc.mock.calls.find(([rpc]) => rpc.method === LOCAL_HISTORY_ACTION.keep)?.[0].payload?.items)
            .toEqual([{ source, remoteSessionId: row.remoteSessionId }]);
    });

    it.each([
        { cards: 2, dismissBeforeLastWrite: false, changes: true },
        { cards: 5, dismissBeforeLastWrite: false, changes: true },
        { cards: 2, dismissBeforeLastWrite: true, changes: true },
        { cards: 1, dismissBeforeLastWrite: false, changes: false },
    ])('refreshes History for a $cards-card review only once if it changed ($dismissBeforeLastWrite dismissal, $changes changes)', async ({
        cards, dismissBeforeLastWrite, changes,
    }) => {
        const source = { agentId: 'claude', sourceKey: 'claudeConfig::' };
        const dueAt = Date.now() - 10_000;
        const rows: LocalHistorySessionRowV1[] = Array.from({ length: cards }, (_, i) => ({
            source, remoteSessionId: `review-${i}`, title: `Native Session ${i}`, project: null,
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: GB, subagentTranscripts: 0, linkedSessionId: null,
            leavesAtMs: Date.now() + 60_000, kept: true, ref: null, item: null,
        }));
        const lastWrite = createDeferred<void>();
        let savedCards = 0;
        let startedWrites = 0;
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, {
            metadata: { ...machine().metadata!, keptDueAtMs: dueAt },
        }, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return {
                sources: [{ source, label: 'Claude Code', storage: 'files', canKeep: true, retention: null,
                    olderThanDays: null, count: cards, sizeBytes: cards * GB }],
                keptDueAtMs: dueAt,
            } satisfies LocalHistoryStatusResultV1;
            if (rpc.method === LOCAL_HISTORY_ACTION.list) return { rows, nextCursor: null, totalCount: cards };
            if (rpc.method === LOCAL_HISTORY_ACTION.due) return { rows: rows.slice(savedCards) };
            if (rpc.method === LOCAL_HISTORY_ACTION.keep) {
                startedWrites += 1;
                const settle = () => {
                    if (changes) savedCards += 1;
                    return { changed: changes ? 1 : 0 };
                };
                return dismissBeforeLastWrite && startedWrites === cards ? lastWrite.promise.then(settle) : settle();
            }
        });
        const reads = () => {
            const methods = transport.rpc.mock.calls.map(([rpc]) => rpc.method);
            return [LOCAL_HISTORY_ACTION.status, LOCAL_HISTORY_ACTION.list, LOCAL_HISTORY_ACTION.due]
                .map(method => methods.filter(actual => actual === method).length);
        };
        await vi.waitFor(() => expect(screen.findByTestId('local-history-due-review')).not.toBeNull());
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(rows[0]!.title));
        await screen.pressByTestIdAsync('local-history-due-review');
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as {
            component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown>;
        };
        const Sheet = shown.component;
        const sheet = await renderScreen(<Sheet {...shown.props} onClose={() => {}} />);
        const before = reads();
        for (let i = 0; i < cards - 1; i++) {
            await sheet.pressByTestIdAsync('keep-stack-keep');
            await vi.waitFor(() => expect(savedCards).toBe(i + 1));
        }
        const beforeLastCard = reads();
        await sheet.pressByTestIdAsync('keep-stack-keep');
        await vi.waitFor(() => expect(startedWrites).toBe(cards));
        if (dismissBeforeLastWrite) {
            await sheet.unmount();
            expect(savedCards).toBe(cards - 1);
            await act(async () => lastWrite.resolve());
        } else {
            await vi.waitFor(() => expect(sheet.findByTestId('keep-or-let-go-all-set')).not.toBeNull());
            await sheet.unmount();
        }
        if (changes) {
            await vi.waitFor(() => expect(screen.findByTestId('local-history-due-review')).toBeNull());
        } else {
            expect(screen.findByTestId('local-history-due-review')).not.toBeNull();
        }
        expect(beforeLastCard.map((count, i) => count - before[i]!)).toEqual([0, 0, 0]);
        const expectedReadCount = changes ? 1 : 0;
        expect(reads().map((count, i) => count - before[i]!)).toEqual(Array(3).fill(expectedReadCount));
    });

    it('reads the latest pushed Local History due notice once after review dismissal', async () => {
        const source = { agentId: 'claude', sourceKey: 'claudeConfig::' };
        const earliest = Date.now() - 10_000;
        const rows: LocalHistorySessionRowV1[] = Array.from({ length: 3 }, (_, i) => ({
            source, remoteSessionId: `notice-${i}`, title: `Due Session ${i}`, project: null,
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: GB, subagentTranscripts: 0, linkedSessionId: null,
            leavesAtMs: Date.now() + 60_000, kept: true, ref: null, item: null,
        }));
        let released = 0;
        const machineAtNotice = (i: number) => machine({
            metadata: { ...machine().metadata!, keptDueAtMs: earliest + i * 1_000 },
        });
        const { screen, serverId } = await mount({ id: 'storage', page: 'agentSessions' }, machineAtNotice(0), rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return { sources: [], keptDueAtMs: earliest + released * 1_000 };
            if (rpc.method === LOCAL_HISTORY_ACTION.list) return { rows, nextCursor: null, totalCount: rows.length };
            if (rpc.method === LOCAL_HISTORY_ACTION.due) return { rows: rows.slice(released) };
            if (rpc.method === LOCAL_HISTORY_ACTION.letGo) {
                released += 1;
                return (async () => {
                    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machineAtNotice(released)]);
                    return { changed: 1 };
                })();
            }
        });
        const dueReads = () => transport.rpc.mock.calls.filter(([rpc]) => rpc.method === LOCAL_HISTORY_ACTION.due).length;
        await vi.waitFor(() => expect(screen.findByTestId('local-history-due-review')).not.toBeNull());
        await screen.pressByTestIdAsync('local-history-due-review');
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as {
            component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown>;
        };
        const Sheet = shown.component;
        const sheet = await renderScreen(<Sheet {...shown.props} onClose={() => {}} />);
        const before = dueReads();
        for (const i of [1, 2]) {
            await sheet.pressByTestIdAsync('keep-stack-let-go');
            await vi.waitFor(() => expect(sheet.getTextContent()).toContain(`Due Session ${i}`));
        }
        const during = dueReads() - before;
        await sheet.unmount();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineStorage.localHistory.dueCount', { count: 1 })));
        expect([during, dueReads() - before]).toEqual([0, 1]);
    });

    it('lets three kept sessions go together and restores all three on refusal', async () => {
        const source = { agentId: 'claude', sourceKey: 'claudeConfig::' };
        const dueAt = Date.now() - 10_000;
        const rows: LocalHistorySessionRowV1[] = Array.from({ length: 3 }, (_, i) => ({
            source, remoteSessionId: `review-bulk-${i}`, title: `Kept Session ${i}`, project: null,
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: GB, subagentTranscripts: 0, linkedSessionId: null,
            leavesAtMs: Date.now() + 60_000, kept: true, ref: null, item: null,
        }));
        const refusal = createDeferred<{ changed: number }>();
        let released = false;
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, {
            metadata: { ...machine().metadata!, keptDueAtMs: dueAt },
        }, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return { sources: [], keptDueAtMs: released ? null : dueAt };
            if (rpc.method === LOCAL_HISTORY_ACTION.list) return { rows, nextCursor: null, totalCount: rows.length };
            if (rpc.method === LOCAL_HISTORY_ACTION.due) return { rows: released ? [] : rows };
            if (rpc.method === LOCAL_HISTORY_ACTION.letGo) return released ? { changed: rows.length } : refusal.promise;
        });
        const submitted = () => transport.rpc.mock.calls.filter(([rpc]) => rpc.method === LOCAL_HISTORY_ACTION.letGo)
            .map(([rpc]) => rpc.payload?.items);
        await vi.waitFor(() => expect(screen.findByTestId('local-history-due-review')).not.toBeNull());
        await screen.pressByTestIdAsync('local-history-due-review');
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as {
            component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown>;
        };
        const Sheet = shown.component;
        const sheet = await renderScreen(<Sheet {...shown.props} onClose={() => {}} />);
        await sheet.pressByTestIdAsync('keep-stack-view:list');
        await sheet.pressByTestIdAsync('keep-stack-finish');
        const items = rows.map(({ source, remoteSessionId }) => ({ source, remoteSessionId }));
        await vi.waitFor(() => expect(submitted()).toEqual([items]));
        expect(sheet.findByTestId('keep-or-let-go-all-set')).toBeNull();

        await act(async () => refusal.reject(new Error('Machine refused retention update')));
        await vi.waitFor(() => {
            for (const row of rows) expect(sheet.getTextContent()).toContain(row.title);
        });
        expect(sheet.findByTestId('keep-or-let-go-all-set')).toBeNull();

        released = true;
        await sheet.pressByTestIdAsync('keep-stack-finish');
        await vi.waitFor(() => expect(sheet.findByTestId('keep-or-let-go-all-set')).not.toBeNull());
        expect(submitted()).toEqual([items, items]);
    });

    it.each([
        { agents: 'one Agent', decisions: ['keep', 'let-go'] },
        { agents: 'one Agent', decisions: ['keep', 'keep'] },
        { agents: 'one Agent', decisions: ['let-go', 'let-go'] },
        { agents: 'several Agents', decisions: ['keep', 'let-go'] },
    ])('names the Agent that removes the kept logs in the due review of $agents, and says what $decisions leaves', async ({ agents, decisions }) => {
        const claude = { agentId: 'claude', sourceKey: 'claudeConfig::' };
        const gemini = { agentId: 'gemini', sourceKey: 'native' };
        const retention = { currentDays: 30, never: false, defaultDays: 30, minDays: 1, presets: [30], neverDays: 36500, writable: true };
        const rows: LocalHistorySessionRowV1[] = [claude, agents === 'one Agent' ? claude : gemini].map((source, i) => ({
            source, remoteSessionId: `due-${i}`, title: `Due Session ${i}`, project: null,
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: GB, subagentTranscripts: 0, linkedSessionId: null,
            leavesAtMs: Date.now() + 60_000, kept: true, ref: null, item: null,
        }));
        const dueAt = Date.now() - 10_000;
        const stored = { storage: 'files' as const, canKeep: true, olderThanDays: null, count: 1, sizeBytes: GB, retention };
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, {
            metadata: { ...machine().metadata!, keptDueAtMs: dueAt },
        }, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return {
                sources: [{ source: claude, label: 'Claude Code', ...stored }, { source: gemini, label: 'Gemini', ...stored }], keptDueAtMs: dueAt,
            } satisfies LocalHistoryStatusResultV1;
            if (rpc.method === LOCAL_HISTORY_ACTION.list) return { rows, nextCursor: null, totalCount: rows.length };
            if (rpc.method === LOCAL_HISTORY_ACTION.due) return { rows };
            if (rpc.method === LOCAL_HISTORY_ACTION.keep || rpc.method === LOCAL_HISTORY_ACTION.letGo) return { changed: 1 };
        });
        await vi.waitFor(() => expect(screen.findByTestId('local-history-due-review')).not.toBeNull());
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Gemini'));
        await screen.pressByTestIdAsync('local-history-due-review');
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        const setChrome = vi.fn();
        const sheet = await renderScreen(<shown.component {...shown.props} onClose={vi.fn()} setChrome={setChrome} />);
        const never = t('machineStorage.localHistory.neverDescription', { label: 'Claude Code', period: t('machineStorage.localHistory.years', { years: 100 }) });
        const onItsDate = t('machineStorage.localHistory.letGoOnItsDate', { label: 'Claude Code' });
        if (agents === 'one Agent') {
            expect(setChrome.mock.calls.at(-1)?.[0]).toMatchObject({
                title: t('machineStorage.localHistory.dueTitle', { count: 2, machine: 'studio-mac' }),
                subtitle: t('machineStorage.localHistory.dueExplained', { label: 'Claude Code', days: '30 days' }),
            });
            expect(sheet.getTextContent()).toContain(onItsDate);
        } else {
            expect(setChrome.mock.calls.at(-1)?.[0]).toMatchObject({ title: t('machineStorage.localHistory.keepTitle', { count: 2 }), subtitle: null });
            expect(sheet.getTextContent()).toContain(never);
            expect(sheet.getTextContent()).not.toContain(onItsDate);
        }
        expect(sheet.findByTestId('local-history-keep-never')).not.toBeNull();
        expect(sheet.getTextContent()).toContain(t('machineStorage.localHistory.keepAgain', { days: '30 days' }));
        const keptUntil = formatStorageDay(Date.now() + 30 * 86_400_000);
        await sheet.pressByTestIdAsync(`keep-stack-${decisions[0]}`);
        // The decided card's picture still moves away; the card a person decides on is the next one.
        await vi.waitFor(() => expect(sheet.findByTestId(`keep-stack-card-${localHistoryRowKey(rows[0]!)}`)).toBeNull());
        await sheet.pressByTestIdAsync(`keep-stack-${decisions[1]}`);
        await vi.waitFor(() => expect(sheet.findByTestId('keep-or-let-go-all-set')).not.toBeNull());
        const kept = decisions.filter(decision => decision === 'keep').length;
        const letGo = decisions.length - kept;
        const keptText = t('machineStorage.localHistory.reviewKept', { count: kept, date: keptUntil, last: letGo === 0 });
        const letGoText = t('machineStorage.localHistory.reviewLetGo', { count: letGo, date: formatStorageDay(rows[1]!.leavesAtMs!), sameDay: true });
        const said = sheet.getTextContent();
        expect(said.includes(keptText)).toBe(agents === 'one Agent' && kept > 0);
        expect(said.includes(t('machineStorage.localHistory.reviewAgain', { date: keptUntil }))).toBe(agents === 'one Agent' && kept > 0);
        expect(said.includes(letGoText)).toBe(agents === 'one Agent' && letGo > 0);
    });

    it.each(['phone', 'desktop'])('says on a %s due card what its room holds, and every fact in its list row', async device => {
        const source = { agentId: 'claude', sourceKey: 'native' };
        const retention = { currentDays: 30, never: false, defaultDays: 30, minDays: 1, presets: [30], neverDays: 36500, writable: true };
        const row: LocalHistorySessionRowV1 = { source, remoteSessionId: 'due', title: 'Due Session', project: null, updatedAtMs: SUMMARY.sizedAt, sizeBytes: GB,
            subagentTranscripts: 2, linkedSessionId: 'happier-1', leavesAtMs: Date.now() + 60_000, kept: true, ref: null, item: null };
        const change = async () => ({ ok: true, value: { changed: 1 } }) as const;
        const size = vi.spyOn(Dimensions, 'get').mockReturnValue(device === 'phone' ? { width: 390, height: 844, scale: 1, fontScale: 1 } : { width: 1440, height: 900, scale: 1, fontScale: 1 });
        try {
            showLocalHistoryKeepSheet({ rows: [row, { ...row, remoteSessionId: 'next' }], beginDueReview: () => () => {}, dueOnMachine: 'studio-mac',
                sources: [{ source, label: 'Claude Code', storage: 'files', canKeep: true, olderThanDays: null, count: 1, sizeBytes: GB, retention }],
                target: { key: { machineId: 'm', serverId: 's', expectedAccountId: null }, keep: change, letGo: change, setNever: async () => ({ ok: false, reason: 'request_failed' }) } });
            const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
            const sheet = await renderScreen(<shown.component {...shown.props} onClose={vi.fn()} setChrome={vi.fn()} />);
            const linked = t('machineStorage.localHistory.linked');
            expect(sheet.getTextContent()).toContain(t('machineStorage.localHistory.subagents', { count: 2 }));
            expect(sheet.getTextContent().includes('studio-mac')).toBe(device === 'desktop');
            expect(sheet.getTextContent().includes(linked)).toBe(device === 'desktop');
            await sheet.pressByTestIdAsync('keep-stack-view:list');
            expect(sheet.getTextContent()).toContain('studio-mac');
            expect(sheet.getTextContent()).toContain(linked);
        } finally { size.mockRestore(); }
    });

    it('sets Never from the Keep review for that card’s native source', async () => {
        const source = { agentId: 'claude', sourceKey: 'claudeConfig::' };
        const unrelated = { agentId: 'claude', sourceKey: 'claudeConfig::work' };
        const retention = { currentDays: 30, never: false, defaultDays: 30, minDays: 1, presets: [30], neverDays: 36500, writable: true };
        const row: LocalHistorySessionRowV1 = {
            source, remoteSessionId: 'native-log', title: 'Recent native session', project: null,
            updatedAtMs: SUMMARY.sizedAt, sizeBytes: GB, subagentTranscripts: 0, linkedSessionId: null,
            leavesAtMs: Date.now() + 60_000, kept: true, ref: null, item: null,
        };
        const dueAt = Date.now() - 10_000;
        let never = false;
        const { screen } = await mount({ id: 'storage', page: 'agentSessions' }, {
            metadata: { ...machine().metadata!, keptDueAtMs: dueAt },
        }, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, agentSessionsAvailable: true };
            if (rpc.method === LOCAL_HISTORY_ACTION.status) return {
                sources: [
                    { source, label: 'Claude Code', storage: 'files', canKeep: true, olderThanDays: null, count: 1, sizeBytes: GB,
                        retention: never ? { ...retention, currentDays: 36500, never: true } : retention },
                    { source: unrelated, label: 'Claude Code (work)', storage: 'files', canKeep: true, olderThanDays: null, count: 0, sizeBytes: 0, retention },
                ],
                keptDueAtMs: never ? null : dueAt,
            } satisfies LocalHistoryStatusResultV1;
            if (rpc.method === LOCAL_HISTORY_ACTION.list) return { rows: [row], nextCursor: null, totalCount: 1 };
            if (rpc.method === LOCAL_HISTORY_ACTION.due) return { rows: never ? [] : [row] };
            if (rpc.method === LOCAL_HISTORY_ACTION.setRetention && rpc.payload?.days === 'never') {
                expect(rpc.payload.source).toEqual(source);
                never = true;
                return { currentDays: 36500, never: true };
            }
        });
        await vi.waitFor(() => expect(screen.findByTestId('local-history-due-review')).not.toBeNull());
        await screen.pressByTestIdAsync('local-history-due-review');
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        const Sheet = shown.component;
        const onClose = vi.fn();
        const sheet = await renderScreen(<Sheet {...shown.props} onClose={onClose} />);
        await sheet.pressByTestIdAsync('local-history-keep-never');
        await vi.waitFor(() => {
            expect(onClose).toHaveBeenCalledOnce();
            expect(screen.findByTestId('local-history-due-review')).toBeNull();
        });
        expect(modal.current!.spies.confirm).not.toHaveBeenCalled();
        expect(screen.findByTestId('local-history-retention-claude-claudeConfig::work-period.trigger')).not.toBeNull();
    });

    it('starts the storage summary when a pending Machine receives its online census answer', async () => {
        const { screen, serverId } = await mount({ id: 'storage' }, {}, undefined, false, null, undefined, 'pending');
        const summaryReads = () => transport.rpc.mock.calls.filter(([rpc]) => rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET);
        expect(summaryReads()).toHaveLength(0);
        expect(screen.findByTestId('machine-storage-loading')).toBeNull();
        expect(screen.findByTestId('machine-storage-waiting')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('projects.checkouts.waiting', { machine: 'studio-mac' }));
        expect(screen.getTextContent()).not.toContain(t('machineStorage.states.sizingOn', { machine: 'studio-mac' }));

        await act(async () => {
            await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine()]);
        });
        await act(async () => { await vi.waitFor(() => expect(summaryReads()).toHaveLength(1)); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-loading')).toBeNull()); });
        expect(screen.getTextContent()).toContain(formatMachineBytes(17.6 * GB, 'storage'));
    });
    it.each([
        { version: '0.2.10', expectsUpdate: true },
        { version: '0.0.9', expectsUpdate: true },
        { version: '0.3.0-dev.0', expectsUpdate: false },
        { version: 'custom-build', expectsUpdate: false },
    ])('shows an old daemon untyped Storage reason for $version with only existing minimum-version update guidance, then recovers on retry', async ({ version, expectsUpdate }) => {
        // Actual 0.2.10 direct daemon reply: browser-r77-pressure-storage-transport-correct.json.
        const reason = "EACCES: permission denied, lstat '/boot/efi/.happier-trash-1000'";
        let failed = true;
        const { screen } = await mount({ id: 'storage' }, { metadata: { ...machine().metadata!, happyCliVersion: version } }, ({ method }) => {
            if (failed && method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { error: reason };
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-error')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain(reason);
        expect(screen.getTextContent().includes(t('sessionInfo.updateCliInstructions'))).toBe(expectsUpdate);
        failed = false;
        await act(async () => { screen.pressByTestId('machine-storage-retry'); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage')).not.toBeNull()); });
        expect(screen.getTextContent()).not.toContain(reason);
    });

    it.each([
        ['summary', { id: 'storage' }, RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET, 'caches'],
        ['category', { id: 'storage', page: 'category', categoryId: 'caches' }, RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST, 'caches'],
        ['worktrees', { id: 'storage', page: 'worktrees' }, RPC_METHODS.DAEMON_STORAGE_WORKTREES_LIST, 'worktrees'],
        ['suggestions', { id: 'storage', page: 'suggestions' }, RPC_METHODS.DAEMON_STORAGE_SUGGESTIONS_LIST, 'caches'],
    ] as const)('keeps readable Storage data and explains an incomplete %s read', async (_label, params, method, categoryId) => {
        const readable = { ...item('readable', 'Readable storage', GB, 'safe', 'downloads_again'), categoryId };
        let partial = true;
        const issues = [{ categoryId, reason: 'permission_denied', remedy: 'grant_admin_access_or_run_as_machine_owner' }];
        const { screen, setParams } = await mount(params, {}, rpc => {
            if (rpc.method !== method) return undefined;
            const incomplete = partial ? issues : [];
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, incomplete };
            if (method === RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST) return { ...CACHES, items: [readable], incomplete };
            return { revision: 1, items: [readable], incomplete };
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-incomplete')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain(t(`machineStorage.categories.${categoryId}.title`));
        expect(screen.getTextContent()).toMatch(/permission/i);
        expect(screen.getTextContent()).toMatch(/administrator|admin access/i);
        expect(screen.getTextContent()).toMatch(/Machine owner/i);
        expect(screen.findByTestId('machine-storage-error')).toBeNull();
        if (_label === 'summary') expect(screen.getTextContent()).toContain(formatMachineBytes(17.6 * GB, 'storage'));
        else expect(screen.getTextContent()).toContain('Readable storage');
        // The remedy is a way there, not a loop: admin access is brought into view in the Security tab.
        await act(async () => { screen.pressByTestId('machine-storage-incomplete-remedy'); });
        expect(setParams).toHaveBeenCalledWith({ id: 'security', reveal: 'admin' });
        partial = false;
        await act(async () => { screen.pressByTestId('machine-storage-incomplete-retry'); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-incomplete')).toBeNull()); });
    });

    it('keeps readable scan rows with the typed incomplete Trash reason and recovers on retry', async () => {
        const scan: DiskScanStateV1 = { scanId: 'partial-scan', target: { folderPath: '/Users/leeroy' }, status: 'complete',
            startedAt: 1, finishedAt: 2, progress: { sizedBytes: GB, items: 1 },
            unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'happier-support', path: '/x' } } };
        let partial = true;
        const { screen } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...machine().metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [scan] } };
            if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: scan, coverage: [], nodes: [{
                nodeId: '/Users/leeroy/readable', parentId: '/Users/leeroy', name: 'Readable scanned folder', kind: 'folder',
                size: size(GB), logicalBytes: GB, items: 1, changedAt: 1, childCount: 0,
                verdict: 'safe', collectable: true, flags: { happier: false, protection: 'none', atLeast: false, inUse: false },
            }], incomplete: partial ? [{ categoryId: 'trash', reason: 'permission_denied', remedy: 'grant_admin_access_or_run_as_machine_owner' }] : [] };
            return undefined;
        });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.getTextContent()).toContain('Readable scanned folder'); });
        expect(screen.findByTestId('machine-storage-disk-list-unreadable')).toBeNull();
        expect(screen.findByTestId('machine-storage-incomplete')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('machineStorage.categories.trash.title'));
        expect(screen.getTextContent()).toMatch(/permission/i);
        expect(screen.getTextContent()).toMatch(/administrator|admin access/i);
        expect(screen.getTextContent()).toMatch(/Machine owner/i);
        partial = false;
        await act(async () => { screen.pressByTestId('machine-storage-incomplete-retry'); });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-incomplete')).toBeNull(); });
        expect(screen.getTextContent()).toContain('Readable scanned folder');
    });

    it.each([
        ['read_only_filesystem', /read.only/i],
        ['pseudo_or_cloud_filesystem', /system/i],
    ] as const)('explains a native root refusal %s and recovers when choosing another folder is denied', async (reason, explanation) => {
        const path = '/boot/efi';
        const scan: DiskScanStateV1 = { scanId: 'excluded-root', target: { folderPath: path }, status: 'failed',
            startedAt: 1, finishedAt: 2, progress: { sizedBytes: 0, items: 0 },
            unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [{ path, reason }] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'happier-support', path: '/x' } } };
        let currentScan = scan;
        let denied = true;
        const { screen } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...machine().metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [currentScan] } };
            if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: currentScan, coverage: [{ path, scannedAt: 2, complete: false }], nodes: [] };
            if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_START) {
                if (denied) throw new RpcError('Permission denied', 'storage_permission_denied', { phase: 'storage.owner', errorClass: 'Error', errorCode: 'EACCES', httpStatus: null });
                currentScan = { scanId: 'writable-root', target: { folderPath: '/writable' }, status: 'running', startedAt: 3,
                    progress: scan.progress, unreadable: { ...scan.unreadable, examples: [] }, fullDiskAccess: scan.fullDiskAccess };
                return currentScan;
            }
            return undefined;
        });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-disk-root-unavailable')).not.toBeNull(); });
        expect(screen.findByTestId('machine-storage-disk-root-unavailable')).not.toBeNull();
        expect(screen.getTextContent()).toMatch(explanation);
        expect(screen.getTextContent()).toMatch(/writable folder or disk/i);
        expect(screen.findByTestId('machine-storage-disk-folder')).not.toBeNull();
        expect(screen.findByTestId('machine-storage-disk-resume')).toBeNull();
        folderChooser.open.mockResolvedValueOnce('/writable');
        await act(async () => { screen.pressByTestId('machine-storage-disk-folder'); });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-disk-start-failed')).not.toBeNull(); });
        expect(screen.getTextContent()).toMatch(/permission/i);
        expect(screen.getTextContent()).toMatch(/permissions.*try again/i);
        denied = false;
        await act(async () => { screen.pressByTestId('machine-storage-disk-start-retry'); });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.findByTestId('machine-storage-disk-root-unavailable')).toBeNull();
            expect(screen.findByTestId('machine-storage-disk-start-failed')).toBeNull();
        });
    });

    it('says a lost read was a read, reads again without sizing, and keeps "size again" for a failed sizing', async () => {
        const lost = createDeferred<never>();
        let sizings = 0;
        let connected = false;
        const { screen } = await mount({ id: 'storage' }, {}, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_WATCH && !connected) return lost.promise;
            if (method === RPC_METHODS.DAEMON_STORAGE_SIZE_REFRESH) {
                sizings += 1;
                throw new RpcError('Connection closed', 'rpc_unreachable');
            }
            return undefined;
        });
        const freshness = () => screen.getTextContent();
        await vi.waitFor(() => expect(screen.findByTestId('machine-storage-size-again')).not.toBeNull());
        await act(async () => { lost.reject(new RpcError('Connection closed', 'rpc_unreachable')); });
        await vi.waitFor(() => expect(freshness()).toContain(t('machineStorage.states.error', { machine: 'studio-mac' })));
        expect(freshness()).not.toContain(t('machineStorage.sizeAgainFailed'));

        connected = true;
        await act(async () => { screen.pressByTestId('machine-storage-size-again'); });
        await vi.waitFor(() => expect(freshness()).not.toContain(t('machineStorage.states.error', { machine: 'studio-mac' })));
        expect(sizings).toBe(0);

        await act(async () => { screen.pressByTestId('machine-storage-size-again'); });
        await vi.waitFor(() => expect(freshness()).toContain(t('machineStorage.sizeAgainFailed')));
        expect(sizings).toBe(1);
    });

    it.each([RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET, RPC_METHODS.DAEMON_STORAGE_WATCH])
        ('ends first sizing when %s refuses Machine access, and reads again on Try again', async refusedMethod => {
            let refused = true;
            const reply = createDeferred<never>();
            const { screen } = await mount({ id: 'storage' }, {}, ({ method }) => {
                if (refused && method === refusedMethod) return reply.promise;
                if (refused && method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) {
                    return { ...SUMMARY, sizedAt: 0, storageOpenAvailable: true,
                        measurement: { status: 'measuring', hasMeasured: false } };
                }
            });
            await vi.waitFor(() => expect(screen.findByTestId('machine-storage-sizing')).not.toBeNull());
            await act(async () => { reply.reject(new RpcError('Private Machine diagnostic', 'RPC_FORBIDDEN')); });
            await vi.waitFor(() => expect(screen.findByTestId('machine-storage-retry')).not.toBeNull());
            expect(screen.findByTestId('machine-storage-sizing')).toBeNull();
            expect(screen.getTextContent()).toContain(t('machineStorage.states.machineAccessDenied'));
            expect(screen.getTextContent()).not.toContain('Private Machine diagnostic');
            await act(async () => { screen.pressByTestId('machine-storage-error-details-toggle'); });
            expect(screen.getTextContent()).toContain('RPC_FORBIDDEN');
            refused = false;
            await act(async () => { screen.pressByTestId('machine-storage-retry'); });
            await vi.waitFor(() => expect(screen.findByTestId('machine-storage')).not.toBeNull());
            expect(screen.findByTestId('machine-storage-error')).toBeNull();
        });

    it.each([
        ['typed', 'storage_permission_denied', 'storage.trash.read', 'EACCES'],
        ['0.2 EACCES', 'action_failed', 'dispatch', 'EACCES'],
        ['0.2 EPERM', 'action_failed', 'dispatch', 'EPERM'],
    ] as const)('explains a %s Storage permission failure through the real Action and recovers on retry', async (_label, errorCode, phase, nativeCode) => {
        let denied = true;
        const { screen } = await mount({ id: 'storage' }, {}, ({ method }) => {
            if (denied && (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET || method === RPC_METHODS.DAEMON_STORAGE_SIZE_REFRESH)) {
                throw new RpcError("Permission denied, lstat '/private/storage/.happier-trash-1000'", errorCode, {
                    phase, errorClass: 'Error', errorCode: nativeCode, httpStatus: null,
                });
            }
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-error')).not.toBeNull()); });
        expect(screen.findByTestId('machine-storage-error-details-toggle')).not.toBeNull();
        expect(screen.getTextContent()).toMatch(/permission/i);
        expect(screen.getTextContent()).toMatch(/check.*permissions.*try again/i);
        expect(screen.getTextContent()).not.toContain('storage_permission_denied');
        expect(screen.getTextContent()).not.toContain('/private/storage');

        await act(async () => { screen.pressByTestId('machine-storage-error-details-toggle'); });
        expect(screen.getTextContent()).toContain(errorCode);
        expect(screen.getTextContent()).toContain(phase);
        expect(screen.getTextContent()).toContain(nativeCode);

        denied = false;
        await act(async () => { screen.pressByTestId('machine-storage-retry'); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage')).not.toBeNull()); });
        expect(screen.findByTestId('machine-storage-error')).toBeNull();
        expect(screen.getTextContent()).not.toContain('storage_permission_denied');

        denied = true;
        await act(async () => { screen.pressByTestId('machine-storage-size-again'); });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toMatch(/check.*permissions.*try again/i)); });
        expect(screen.findByTestId('machine-storage')).not.toBeNull();
        denied = false;
        await act(async () => { screen.pressByTestId('machine-storage-size-again'); });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).not.toMatch(/folder permissions/i)); });
    });

    it.each([
        ['Trash', { id: 'storage', page: 'category', categoryId: 'trash' }, RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST, 'machine-storage-page-error', 'machine-storage-page-retry'],
        ['Caches', { id: 'storage', page: 'category', categoryId: 'caches' }, RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST, 'machine-storage-page-error', 'machine-storage-page-retry'],
        ['Free up space', { id: 'storage', prepare: 'lowDisk', volumeId: 'mac' }, RPC_METHODS.DAEMON_STORAGE_SUGGESTIONS_LIST, 'machine-storage-lowdisk-state', 'machine-storage-lowdisk-retry'],
        ['Worktrees', { id: 'storage', page: 'worktrees' }, RPC_METHODS.DAEMON_STORAGE_WORKTREES_LIST, 'machine-storage-worktrees-state', 'machine-storage-worktrees-retry'],
        ['Suggestions', { id: 'storage', page: 'suggestions' }, RPC_METHODS.DAEMON_STORAGE_SUGGESTIONS_LIST, 'machine-storage-suggestions-can-be-rebuilt-error', 'machine-storage-suggestions-can-be-rebuilt-retry'],
    ] as const)('explains a permission failure on the %s read page and retries through the real Action', async (_label, params, method, cardId, retryId) => {
        let denied = true;
        const { screen } = await mount(params, {}, rpc => {
            if (rpc.method !== method) return undefined;
            if (denied && (method !== RPC_METHODS.DAEMON_STORAGE_SUGGESTIONS_LIST || rpc.payload?.group === 'can-be-rebuilt' || rpc.payload?.quickestForVolume === 'mac')) {
                throw new RpcError('EACCES: denied /private/storage', 'storage_permission_denied', {
                    phase: 'storage.owner', errorClass: 'Error', errorCode: 'EACCES', httpStatus: null,
                });
            }
            return method === RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST
                ? { revision: 1, sizedAt: SUMMARY.sizedAt, categoryId: rpc.payload?.categoryId, items: [] }
                : { revision: 1, items: [] };
        });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineStorage.page.error'))); });
        expect(screen.getTextContent()).toContain(t('machineStorage.states.permissionDeniedReason'));
        expect(screen.getTextContent()).toContain(t('machineStorage.states.permissionDeniedRemedy'));
        expect(screen.getTextContent()).not.toContain('/private/storage');
        expect(screen.getTextContent()).not.toContain('storage_permission_denied');
        await act(async () => { screen.pressByTestId(`${cardId}-details-toggle`); });
        expect(screen.getTextContent()).toContain('storage_permission_denied');
        expect(screen.getTextContent()).toContain('storage.owner');
        expect(screen.getTextContent()).toContain('EACCES');
        denied = false;
        await act(async () => { screen.pressByTestId(retryId); });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).not.toContain(t('machineStorage.page.error'))); });
        expect(screen.getTextContent()).not.toContain(t('machineStorage.states.permissionDeniedRemedy'));
        expect(screen.getTextContent()).not.toContain('storage_permission_denied');
    });

    it('shows unavailable policy instead of an empty protected-folder list', async () => {
        const { screen } = await mount({ id: 'storage', page: 'protected' }, { metadata: null });
        await act(async () => {});
        expect(screen.findByTestId('machine-storage-policy-unavailable')).not.toBeNull();
        expect(screen.findByTestId('machine-storage-protected-none')).toBeNull();
        expect(screen.findByTestId('machine-storage-protected-add')).toBeNull();
    });

    it('keeps the added folder visible and explains a built-in protection refusal', async () => {
        const path = '/Users/leeroy/Documents';
        const policy = MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { protectedFolders: [{ path, addedAt: 1 }] } });
        const removals: unknown[] = [];
        const { screen } = await mount({ id: 'storage', page: 'protected' }, {
            metadata: { ...machine().metadata!, resourcesPolicyV1: policy },
        }, rpc => {
            if (rpc.method !== RPC_METHODS.DAEMON_STORAGE_PROTECTED_REMOVE) return undefined;
            removals.push(rpc.payload?.path);
            return { status: 'unsupported', reason: 'built_in_protection' };
        });
        await vi.waitFor(() => expect(screen.findByTestId('machine-storage-protected-0-remove')).not.toBeNull());
        await screen.pressByTestIdAsync('machine-storage-protected-0-remove');
        await vi.waitFor(() => expect(removals).toEqual([path]));
        expect(screen.findByTestId('machine-storage-protected-0')).not.toBeNull();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain("This folder is always kept. Its built-in protection can’t be removed."));
    });

    it('retains sized content but removes cleanup controls while policy is unavailable', async () => {
        const suggestion = item('pnpm', 'pnpm store', GB, 'safe', 'downloads_again');
        let unavailablePolicy = false;
        const { screen, serverId } = await mount({ id: 'storage' }, {}, ({ method }) => {
            if (unavailablePolicy) throw new RpcError('Storage policy is unavailable', 'policy_unavailable');
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, suggestionsTop: [suggestion] };
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage')).not.toBeNull()); });
        unavailablePolicy = true;
        const resolution = await resolveServerCredentialAccountScope(serverId);
        if (resolution.kind !== 'bound') throw new Error('Storage Home must be bound');
        await act(async () => { await machineStorageStore.read({ serverId: resolution.scope.serverId, machineId: 'machine', expectedAccountId: resolution.scope.accountId }); });
        expect(screen.findByTestId('machine-storage-policy-unavailable')).not.toBeNull();
        expect(screen.findByTestId('machine-storage-policy-retry')).not.toBeNull();
        // The last good sizes stay; no "can go" claim and no pile dock.
        expect(screen.getTextContent()).toContain(t('machineStorage.categories.caches.title'));
        expect(screen.getTextContent()).not.toContain('pnpm store');
        expect(screen.getTextContent()).not.toContain(t('machineStorage.breakdown.canGo'));
        expect(screen.findByTestId('machine-storage-pile')).toBeNull();
    });
    it('says a machine has no worktrees and offers nothing to search or filter', async () => {
        const { screen } = await mount({ id: 'storage', page: 'worktrees' }, {}, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_WORKTREES_LIST) return { revision: 1, items: [] };
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-worktrees-empty')).not.toBeNull()); });
        expect(screen.getTextContent()).not.toContain(t('machineStorage.worktrees.none'));
        expect(screen.findByTestId('machine-storage-worktrees-find')).toBeNull();
    });
    it('names a worktree by its branch, and says when it has none', async () => {
        const tree = (id: string, extra: Partial<StorageItemV1>): StorageItemV1 => ({ ...item(id, id, GB, 'safe', 'merged_clean'),
            kind: 'worktree', categoryId: 'worktrees', evidence: ['scm_registered_worktree'], path: `/Users/leeroy/dev/project/.dev/worktree/${id}`, ...extra });
        const { screen } = await mount({ id: 'storage', page: 'worktrees' }, {}, ({ method }) => method === RPC_METHODS.DAEMON_STORAGE_WORKTREES_LIST
            ? { revision: 1, items: [tree('named', { worktreeBranch: 'issues/282-pi-contract' }), tree('detached', { worktreeBranch: null }), tree('unknown', {})] } : undefined);
        const text = (id: string) => screen.getTextContent(screen.findByTestId(`machine-storage-worktree-${id}`)!);
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-worktree-named')).not.toBeNull(); });
        const registered = t('machineStorage.evidence.scm_registered_worktree');
        expect(text('named')).toContain('issues/282-pi-contract');
        expect(text('named')).not.toContain(registered);
        expect(text('detached')).toContain(t('files.detachedHead'));
        expect(text('unknown')).toContain(registered);
        await act(async () => { screen.changeTextByTestId('machine-storage-worktrees-find', '282-PI'); });
        expect(screen.findByTestId('machine-storage-worktree-named')).not.toBeNull();
        expect(screen.findByTestId('machine-storage-worktree-unknown')).toBeNull();
    });
    it('shows observed PR numbers and running Agent names on worktree rows with older rows still readable', async () => {
        const tree = (id: string, reason: StorageItemV1['reason'], verdict: StorageItemV1['verdict']): StorageItemV1 => ({
            ...item(id, id, GB, verdict, reason.code), reason,
            kind: 'worktree', categoryId: 'worktrees', evidence: ['scm_registered_worktree'],
            path: `/Users/leeroy/dev/project/.dev/worktree/${id}`,
        });
        const active = { code: 'in_use' as const, runningAgentIds: ['claude'] };
        const multiple = { code: 'in_use' as const, runningAgentIds: ['claude', 'codex'] };
        const { screen } = await mount({ id: 'storage', page: 'worktrees' }, {}, ({ method }) => method === RPC_METHODS.DAEMON_STORAGE_WORKTREES_LIST
            ? { revision: 1, items: [tree('merged', { code: 'merged_clean', detail: { number: 309 } }, 'safe'),
                tree('older-merge', { code: 'merged_clean' }, 'safe'), tree('active', active, 'keep'),
                tree('multiple', multiple, 'keep'), tree('older-active', { code: 'in_use' }, 'keep')] } : undefined);
        const row = (id: string) => screen.getTextContent(screen.findByTestId(`machine-storage-worktree-${id}`)!);
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-worktree-merged')).not.toBeNull(); });
        expect(row('merged')).toContain('merged in #309');
        expect(row('merged')).toContain(t('machineStorage.reasons.merged_clean'));
        expect(row('active')).toContain('Claude is working here');
        expect(row('active')).toContain(t('machineStorage.reasons.in_use'));
        expect(row('multiple')).toContain('Claude and Codex are working here');
        expect(row('older-merge')).toContain(t('machineStorage.reasons.merged_clean'));
        expect(row('older-active')).toContain(t('machineStorage.reasons.in_use'));
    });
    it('names the Session at work in a worktree by its title, and its Agent while no title is known', async () => {
        await loadSyncSingletonForTests();
        const tree = (id: string, sessionId?: string): StorageItemV1 => ({
            ...item(id, id, GB, 'keep', 'in_use'),
            reason: { code: 'in_use', ...(sessionId ? { detail: { sessionId } } : {}), runningAgentIds: ['claude'] },
            kind: 'worktree', categoryId: 'worktrees', worktreeBranch: `branch-${id}`, path: `/Users/leeroy/dev/project/.dev/worktree/${id}`,
        });
        const { screen, serverId } = await mount({ id: 'storage', page: 'worktrees' }, {}, ({ method }) => method === RPC_METHODS.DAEMON_STORAGE_WORKTREES_LIST
            ? { revision: 1, items: [tree('titled', 'sess-1'), tree('untitled', 'sess-untitled'), tree('unlisted', 'sess-elsewhere'), tree('no-session')] } : undefined);
        const row = (id: string) => screen.getTextContent(screen.findByTestId(`machine-storage-worktree-${id}`)!);
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-worktree-titled')).not.toBeNull(); });
        expect(row('titled')).toContain('Claude is working here');

        await act(async () => {
            await holdingSession(serverId);
            const { summary: _title, ...untitled } = createSessionFixture().metadata!;
            installSessionActionFixture({ homes: home, storage, serverId, session: { id: 'sess-untitled',
                metadata: { ...untitled, path: '/Users/leeroy/dev/project/.dev/worktree/untitled', homeDir: '/Users/leeroy', machineId: 'machine' } } });
        });

        expect(row('titled')).toContain('branch-titled · Keep my release session is working here');
        expect(row('titled')).not.toContain('Claude');
        expect(row('titled')).toContain(t('machineStorage.reasons.in_use'));
        for (const id of ['untitled', 'unlisted', 'no-session']) expect(row(id)).toContain(`branch-${id} · Claude is working here`);
    });
    it('reads the title for a running worktree Session without opening the Session', async () => {
        await loadSyncSingletonForTests();
        const path = '/Users/leeroy/dev/project/.dev/worktree/cold';
        const session = createSessionFixture({ id: 'sess-cold-worktree', active: true, metadata: {
            ...createSessionFixture().metadata!,
            path, machineId: 'machine', summary: { text: 'Refactor the glass pipeline', updatedAt: 1 },
        } });
        const worktree: StorageItemV1 = {
            ...item('cold', 'cold', GB, 'keep', 'in_use'), kind: 'worktree', categoryId: 'worktrees', path,
            reason: { code: 'in_use', detail: { sessionId: session.id }, runningAgentIds: ['claude'] },
        };
        const listing = createDeferred<{ revision: number; items: StorageItemV1[] }>();
        const { screen, serverId } = await mount({ id: 'storage', page: 'worktrees' }, {}, ({ method }) =>
            method === RPC_METHODS.DAEMON_STORAGE_WORKTREES_LIST ? listing.promise : undefined);
        home.answer(serverId, `/v2/sessions/${session.id}?accessProjectionVersion=1`, {
            body: createPlainSessionByIdResponseFixture(session),
        });
        await act(async () => { listing.resolve({ revision: 1, items: [worktree] }); });
        const row = screen.findByTestId('machine-storage-worktree-cold');
        expect(row).not.toBeNull();
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(screen.getTextContent(screen.findByTestId('machine-storage-worktree-cold')!)).toContain('Refactor the glass pipeline is working here');
        });
    });
    it('refreshes mounted worktree evidence search when the language changes', async () => {
        await preloadTranslationsForSettings('fr');
        setPreferredLanguageFromSettings('fr');
        const frenchEvidence = t('machineStorage.evidence.scm_registered_worktree');
        setPreferredLanguageFromSettings('en');
        const worktree: StorageItemV1 = { ...item('locale', 'Feature branch', GB, 'safe', 'merged_clean'),
            kind: 'worktree', categoryId: 'worktrees', evidence: ['scm_registered_worktree'],
            path: '/Users/leeroy/dev/project/.dev/worktree/locale' };
        const { screen } = await mount({ id: 'storage', page: 'worktrees' }, {}, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_WORKTREES_LIST) return { revision: 1, items: [worktree] };
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-worktree-locale')).not.toBeNull()); });
        await act(async () => { screen.changeTextByTestId('machine-storage-worktrees-find', frenchEvidence); });
        expect(screen.findByTestId('machine-storage-worktree-locale')).toBeNull();
        await act(async () => { setPreferredLanguageFromSettings('fr'); });
        expect(screen.findByTestId('machine-storage-worktree-locale')).not.toBeNull();
        expect(screen.getTextContent()).toContain(frenchEvidence);
        await act(async () => { setPreferredLanguageFromSettings('en'); });
        expect(screen.findByTestId('machine-storage-worktree-locale')).toBeNull();
    });

    describe('Docker Free space', () => {
        const sha = (c: string) => `sha256:${c.repeat(64)}`;
        const candidates = [
            { nativeId: sha('a'), configDigest: sha('b'), platform: 'linux/amd64', sizeBytes: 400_000_000, reclaimableBytes: 300_000_000 },
            { nativeId: sha('c'), configDigest: sha('d'), platform: 'linux/amd64', sizeBytes: 200_000_000, reclaimableBytes: 150_000_000 },
        ];
        const ready = (custody: unknown = { kind: 'complete', candidates }) => ({ kind: 'ready', engineId: 'engine-1',
            images: { count: 7, sizeBytes: 2 * GB, reclaimableBytes: 450_000_000, custody },
            volumes: { count: 2, sizeBytes: 800_000_000, alwaysKept: true },
            buildCache: { count: 4, sizeBytes: 600_000_000, reclaimableBytes: 0, reason: 'build_cache_custody_unavailable' },
            releases: { kind: 'ready', environments: [{ environmentId: 'env-1', keptReleaseCount: 2 }, { environmentId: 'env-2', keptReleaseCount: 1 }] } });

        it('reviews the owner\'s exact unused images in place and removes them through the one prune Action', async () => {
            const prunes: Rpc[] = [];
            const { screen } = await mount({ id: 'storage' }, {}, (rpc) => {
                if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET || rpc.method === RPC_METHODS.DAEMON_STORAGE_SIZE_REFRESH) return { ...SUMMARY, docker: ready() };
                if (rpc.method === RPC_METHODS.DAEMON_STORAGE_DOCKER_PRUNE) {
                    prunes.push(rpc);
                    return { kind: 'completed', buildCache: 'unsupported', removed: [sha('a'), sha('c')], kept: [sha('e')] };
                }
                return undefined;
            });
            await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-docker')).not.toBeNull(); });
            const facts = screen.getTextContent();
            expect(facts).toContain(t('machineStorage.verdicts.alwaysKept'));
            expect(facts).toContain(t('machineStorage.docker.releasesKept', { count: 3 }));
            expect(facts).not.toContain(sha('a'));
            await act(async () => { screen.pressByTestId('machine-storage-docker-free-space'); });
            expect(screen.getTextContent()).toContain(t('machineStorage.docker.reviewLead', { count: 2 }));
            expect(screen.getTextContent()).toContain(formatMachineBytes(450_000_000, 'storage'));
            expect(prunes).toHaveLength(0);
            await act(async () => { screen.pressByTestId('machine-storage-docker-remove'); });
            await vi.waitFor(async () => { await act(async () => {}); expect(screen.getTextContent()).toContain(t('machineStorage.docker.removed', { removed: 2, kept: 1 })); });
            expect(prunes).toHaveLength(1);
            expect(prunes[0]!.payload).toMatchObject({ expectedEngineId: 'engine-1', selection: { kind: 'explicit',
                images: candidates.map(({ nativeId, configDigest, platform }) => ({ nativeId, configDigest, platform })), buildCacheIds: [] } });
        });

        it('opens the review full height on a phone with Remove pinned in its footer', async () => {
            const prunes: Rpc[] = [];
            const { screen } = await mount({ id: 'storage' }, {}, (rpc) => {
                if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET || rpc.method === RPC_METHODS.DAEMON_STORAGE_SIZE_REFRESH) return { ...SUMMARY, docker: ready() };
                if (rpc.method === RPC_METHODS.DAEMON_STORAGE_DOCKER_PRUNE) {
                    prunes.push(rpc);
                    return { kind: 'completed', buildCache: 'unsupported', removed: [sha('a'), sha('c')], kept: [] };
                }
                return undefined;
            });
            await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-docker')).not.toBeNull(); });
            const tab = screen.root.find((entry) => entry.props.testID === 'machine-storage' && typeof entry.type === 'string');
            await act(async () => { tab.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 358, height: 800 } } }); });
            modal.current!.spies.show.mockClear();
            await act(async () => { screen.pressByTestId('machine-storage-docker-free-space'); });
            const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as { component: React.ComponentType<Record<string, unknown>>;
                props: Record<string, unknown>; chrome?: { phonePresentation?: string } };
            expect(shown.chrome?.phonePresentation).toBe('fullscreen');
            // The page itself stays on its facts; the review lives in the full-height sheet.
            expect(screen.findAllHostsByTestId('machine-storage-docker-review')).toHaveLength(0);
            const chrome = vi.fn();
            const close = vi.fn();
            const Sheet = shown.component;
            const sheet = await renderScreen(<Sheet {...shown.props} onClose={close} setChrome={chrome} />);
            expect(sheet.getTextContent()).toContain(t('machineStorage.docker.reviewLead', { count: 2 }));
            const footer = chrome.mock.calls.map((call) => call[0]).filter(Boolean).at(-1)?.footer as React.ReactElement;
            const pinned = await renderScreen(footer);
            await act(async () => { pinned.pressByTestId('machine-storage-docker-remove'); });
            await vi.waitFor(async () => { await act(async () => {}); expect(prunes).toHaveLength(1); });
            await vi.waitFor(() => expect(close).toHaveBeenCalled());
        });

        it('shows the Machine permission refusal when the owner refuses Docker cleanup', async () => {
            const { screen } = await mount({ id: 'storage' }, {}, ({ method }) => {
                if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET || method === RPC_METHODS.DAEMON_STORAGE_SIZE_REFRESH) {
                    return { ...SUMMARY, docker: ready() };
                }
                if (method === RPC_METHODS.DAEMON_STORAGE_DOCKER_PRUNE) {
                    throw new RpcError('Private path from the Machine', 'storage_permission_denied');
                }
                return undefined;
            });
            await vi.waitFor(() => expect(screen.findByTestId('machine-storage-docker-free-space')).not.toBeNull());
            await act(async () => { screen.pressByTestId('machine-storage-docker-free-space'); });
            await act(async () => { screen.pressByTestId('machine-storage-docker-remove'); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineStorage.states.permissionDeniedReason')));
            expect(screen.getTextContent()).not.toContain('Private path from the Machine');
        });

        it('offers nothing to remove when custody is unproven, and hides Docker where it does not run', async () => {
            let docker: unknown = ready({ kind: 'unavailable', reason: 'image_custody_unavailable' });
            const { screen } = await mount({ id: 'storage' }, {}, (rpc) => rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET
                || rpc.method === RPC_METHODS.DAEMON_STORAGE_SIZE_REFRESH ? { ...SUMMARY, docker } : undefined);
            await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-docker')).not.toBeNull(); });
            expect(screen.getTextContent()).toContain(t('machineStorage.docker.custodyUnavailable'));
            expect(screen.findAllHostsByTestId('machine-storage-docker-free-space')).toHaveLength(0);
            docker = { kind: 'unavailable', reason: 'native_runtime_unavailable' };
            await act(async () => { screen.pressByTestId('machine-storage-size-again'); });
            await vi.waitFor(async () => { await act(async () => {}); expect(screen.findAllHostsByTestId('machine-storage-docker')).toHaveLength(0); });
        });
    });

    it('collects an in-use row from page two without asking for permission to remove it', async () => {
        const inUse = { ...item('pw', 'Playwright 1.56', 0.6 * GB, 'keep', 'in_use'), loses: [{ code: 'in_use' as const }] };
        const writes: unknown[] = [];
        const { screen } = await mount({ id: 'storage', page: 'category', categoryId: 'caches' }, {}, ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST) {
                if (payload?.categoryId !== 'caches') return undefined;
                if (payload.cursor) return { ...CACHES, items: [inUse] };
                return { ...CACHES, items: CACHES.items.slice(1), nextCursor: 'second-page' };
            }
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_SET) {
                writes.push(payload?.add);
                return { revision: 2, items: [resolved({ itemId: inUse.itemId, path: inUse.path })],
                    summary: { ...SUMMARY.pile, count: 1 } };
            }
            return undefined;
        });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-item-pw')).not.toBeNull(); });
        expect(screen.findAllHostsByTestId('machine-storage-item-pnpm-collect')).not.toHaveLength(0);
        expect(screen.findAllHostsByTestId('machine-storage-item-pw-collect')).not.toHaveLength(0);
        expect(screen.findAllHostsByTestId('machine-storage-item-sys-collect')).toHaveLength(0);
        modal.current!.spies.confirm.mockClear();
        await act(async () => { screen.pressByTestId('machine-storage-item-pw-collect'); });
        expect(modal.current!.spies.confirm).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(writes).toEqual([[{ itemId: inUse.itemId, path: inUse.path }]]));
    });

    it.each(['collect', 'clear'] as const)('shows the owner permission refusal when trying to %s the Storage pile', async operation => {
        const ref = resolved({ itemId: 'pnpm', path: CACHES.items[1]!.path });
        const clearing = operation === 'clear';
        const pile = { count: clearing ? 1 : 0, freesBytes: clearing ? GB : 0, droppedSinceLastView: [] };
        const { screen } = await mount({ id: 'storage', page: 'category', categoryId: 'caches' }, {}, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, pile };
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: clearing ? [ref] : [], summary: pile };
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_SET) throw new RpcError('Private path from the Machine', 'storage_permission_denied');
            return undefined;
        });
        const button = clearing ? 'machine-storage-pile-clear' : 'machine-storage-item-pnpm-collect';
        await vi.waitFor(() => expect(screen.findByTestId(button)).not.toBeNull());
        modal.current!.spies.alert.mockClear();
        await act(async () => { screen.pressByTestId(button); });
        await vi.waitFor(() => expect(modal.current!.spies.alert.mock.calls.at(-1)?.[1])
            .toContain(t('machineStorage.states.permissionDeniedReason')));
        expect(modal.current!.spies.alert.mock.calls.at(-1)?.[1]).not.toContain('Private path from the Machine');
    });

    it('says in words that a first sizing is still running, and on a swapping machine offers its processes', async () => {
        // A busy machine can take minutes to answer its first sizing (the daemon joins its running measurement);
        // the tab says so instead of a wordless skeleton, and offers the one step that helps: the machine's processes.
        const pressure = { key: 'memory', level: 'needs_you', since: 1, metric: 'memory',
            kind: 'memory_pressure', pressure: 'critical', swapping: true } as const;
        const { screen, setParams } = await mount({ id: 'storage' }, { daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'needs_you', reasons: [pressure] } } } },
            (rpc) => rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET ? new Promise(() => {}) : undefined);
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-sizing')).not.toBeNull(); });
        expect(screen.getTextContent()).toContain(t('machineStorage.states.sizingOn', { machine: 'studio-mac' }));
        await act(async () => { screen.pressByTestId('machine-storage-sizing-action'); });
        expect(setParams).toHaveBeenCalledWith({ id: 'processes', sort: 'memory' });
    });

    it('offers no control that cannot speed up a first sizing on a calm machine', async () => {
        const { screen } = await mount({ id: 'storage' }, {}, (rpc) => rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET ? new Promise(() => {}) : undefined);
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-sizing')).not.toBeNull(); });
        expect(screen.findAllHostsByTestId('machine-storage-sizing-action')).toHaveLength(0);
    });

    it('never calls a nearly full disk tidy even with nothing reclaimable, and opens the prepared low-disk view', async () => {
        const reason = { key: 'disk:mac', level: 'needs_you', since: 1, metric: 'disk',
            kind: 'disk_nearly_full', volumeId: 'mac', volumeLabel: 'Macintosh HD' } as const;
        const { screen, setParams } = await mount({ id: 'storage' }, { daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'needs_you', reasons: [reason] } } } },
            ({ method }) => method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET
                ? { ...SUMMARY, categories: SUMMARY.categories.map(category => ({ ...category, canGoBytes: 0 })), suggestionsTop: [] } : undefined);
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-disk-attention')).not.toBeNull(); });
        expect(screen.getTextContent()).toContain(t('machineAttention.words.diskNearlyFull', { volume: 'Macintosh HD' }));
        expect(screen.getTextContent()).not.toContain(t('machineStorage.nothing.lead'));
        await act(async () => { screen.pressByTestId('machine-storage-disk-attention-action'); });
        expect(setParams).toHaveBeenCalledWith({ id: 'storage', prepare: 'lowDisk', volumeId: 'mac' });
    });

    it('names why a nearly full disk cannot be cleaned and offers no clean action there', async () => {
        const reason = { key: 'disk:mac', level: 'needs_you', since: 1, metric: 'disk',
            kind: 'disk_nearly_full', volumeId: 'mac', volumeLabel: 'Macintosh HD' } as const;
        const volumes = SUMMARY.volumes.map((volume) => volume.volume.volumeId === 'mac'
            ? { ...volume, cleanup: { kind: 'unavailable', reason: 'read_only' } } : volume);
        const { screen } = await mount({ id: 'storage' }, { daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'needs_you', reasons: [reason] } } } },
            ({ method }) => method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET ? { ...SUMMARY, volumes } : undefined);
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-disk-attention')).not.toBeNull(); });
        expect(screen.findAllHostsByTestId('machine-storage-disk-attention-action')).toHaveLength(0);
        expect(screen.getTextContent()).toContain(t('machineStorage.volumes.cleanupUnavailable.read_only'));
    });

    it('reviews safe suggestions on the linked Work volume without writing to the pile', async () => {
        const { machinePageHref } = await import('../page/machinePageHref');
        const { resolveMachinePageTab } = await import('../page/machinePageTabs');
        const url = new URL(machinePageHref({ door: 'rail', target: { machineId: 'machine' },
            tab: { id: 'storage', volumeId: 'work' } }), 'https://app.test');
        const { params } = resolveMachinePageTab(Object.fromEntries(url.searchParams));
        const suggestion = { ...item('work-cache', 'Work cache', GB, 'safe', 'downloads_again'), path: '/Volumes/Work/cache' };
        const { screen } = await mount(params, {}, ({ method, payload }) =>
            method === RPC_METHODS.DAEMON_STORAGE_SUGGESTIONS_LIST && payload?.quickestForVolume === 'work'
                ? { revision: 1, items: [suggestion] } : undefined);
        await vi.waitFor(() => expect(screen.findByTestId('machine-storage-lowdisk-work-cache')).not.toBeNull());
        // Nothing was collected, so the page can't say that these things are in the pile.
        expect(screen.getTextContent()).toContain(t('machineStorage.suggestions.about', { count: 1 }));
        expect(transport.rpc.mock.calls.some(([rpc]) => rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_SET)).toBe(false);
    });

    it('shows loading then only the empty message when Free up space finds no safe items', async () => {
        const pending = createDeferred<unknown>();
        const { screen } = await mount({ id: 'storage', prepare: 'lowDisk', volumeId: 'mac' }, {},
            ({ method }) => method === RPC_METHODS.DAEMON_STORAGE_SUGGESTIONS_LIST ? pending.promise : undefined);
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.getTextContent()).toContain(t('machineStorage.page.loading')); });
        expect(screen.findByTestId('machine-storage-lowdisk-sentence')).toBeNull();
        await act(async () => { pending.resolve({ revision: 1, items: [] }); });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.getTextContent()).toContain(t('machineStorage.lowDisk.none', { volume: 'Macintosh HD' })); });
        expect(screen.findByTestId('machine-storage-lowdisk-sentence')).toBeNull();
        expect(screen.getTextContent()).not.toContain(t('machineStorage.lowDisk.description', { count: 0, machine: 'studio-mac' }));
    });

    it.each([
        [30, ['7', '14', 'custom']],
        [null, ['7', '14', '30', '90', 'custom']],
        [1, []],
    ] as const)('explains cleanup only beside choices that can shorten log retention from %s days', async (days, expected) => {
        const { screen } = await mount({ id: 'storage' }, { metadata: { ...machine().metadata!, resourcesPolicyV1:
            MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { logRetentionDays: days } }) } });
        const menuId = 'machine-storage-tidy-logs-select';
        const menu = await vi.waitFor(() => {
            const node = screen.findAll(candidate => candidate.props.testID === menuId && Array.isArray(candidate.props.items)).at(0);
            expect(node).toBeDefined();
            return node!;
        });
        const choices = menu.props.items as Array<{ id: string; subtitle?: string }>;
        expect(choices.filter(choice => choice.subtitle).map(choice => choice.id)).toEqual(expected);
        for (const choice of choices.filter(choice => choice.subtitle)) {
            expect(choice.subtitle).toContain('next cleanup');
        }
        expect(transport.rpc.mock.calls.some(([rpc]) => rpc.method === RPC_METHODS.MACHINES_RESOURCES_POLICY_SET)).toBe(false);
    });

    it('keeps a calm disk free of the low-disk callout', async () => {
        const { screen } = await mount({ id: 'storage' });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-sentence')).not.toBeNull(); });
        expect(screen.findByTestId('machine-storage-disk-attention')).toBeNull();
    });

    it.each([
        { id: 'storage' },
        { id: 'storage', page: 'category', categoryId: 'caches' },
        { id: 'storage', page: 'suggestions' },
        { id: 'storage', page: 'worktrees' },
        { id: 'storage', prepare: 'lowDisk', volumeId: 'mac' },
    ] satisfies Array<React.ComponentProps<typeof MachineStorageTab>['params']>)('presents evidence without exposing machine codes on %j', async (params) => {
        // A Machine transport response may contain a future evidence code or native recognizer identifiers.
        const evidence = ['managed_cache_root', 'recognizer:private-cache-detector', 'manifest:private-project.json', 'future_private_evidence'];
        const suggestion = { ...item('evidence', 'Tool cache', GB, 'safe', 'downloads_again'), evidence };
        const { screen } = await mount(params, {}, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, suggestionsTop: [suggestion] };
            if (method === RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST) return { ...CACHES, items: [suggestion] };
            if (method === RPC_METHODS.DAEMON_STORAGE_SUGGESTIONS_LIST || method === RPC_METHODS.DAEMON_STORAGE_WORKTREES_LIST) {
                return { revision: 1, items: [suggestion] };
            }
            return undefined;
        });
        const rowId = 'prepare' in params ? 'machine-storage-lowdisk-evidence'
            : params.page === 'category' ? 'machine-storage-item-evidence'
            : params.page === 'suggestions' ? 'machine-storage-suggestion-evidence'
            : params.page === 'worktrees' ? 'machine-storage-worktree-evidence'
            : 'machine-storage-top-suggestion-evidence';
        // Commit each render before polling: holding act open until the assertion
        // passes can prevent credential-bound child effects from mounting at all.
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId(rowId)).not.toBeNull(); });
        if ('prepare' in params) expect(screen.findByTestId('machine-storage-lowdisk-sentence')).not.toBeNull();
        const text = screen.getTextContent();
        for (const raw of evidence) expect(text).not.toContain(raw);
        expect(text).not.toContain('private-cache-detector');
        expect(text).not.toContain('private-project.json');
        for (const key of ['managed_cache_root', 'recognizer', 'manifest', 'unknown'] as const) {
            expect(text).toContain(t(`machineStorage.evidence.${key}`));
        }
    });

    it.each(['detail', 'held', 'overview'] as const)('reports partial Allowed Empty from Trash (%s)', async source => {
        const calls: Rpc[] = [];
        let emptied = false;
        const entry = (entryId: string) => ({ entryId, batchId: 'batch-a', volumeId: 'mac', originalPath: '/logs/' + entryId,
            title: entryId, size: size(64), movedAt: 1, movedBy: { accountId: 'owner', kind: 'person' }, emptiesAt: null, restorable: true });
        const overview = source === 'overview';
        const address = overview ? { id: 'storage' } as const : { id: 'storage', page: 'category', categoryId: 'trash' } as const;
        const emptyButton = overview ? 'machine-storage-category-trash-empty' : 'machine-storage-trash-empty-all';
        const { screen, serverId } = await mount(address, {}, rpc => {
            calls.push(rpc);
            const revision = emptied ? 2 : 1;
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return {
                ...SUMMARY, revision, categories: [...SUMMARY.categories, { categoryId: 'trash', revision, size: size(emptied ? 64 : 128), count: emptied ? 1 : 2, canGoBytes: 0, detailFacts: {} }],
                trash: { ...SUMMARY.trash, count: emptied ? 1 : 2, allocatedBytes: emptied ? 64 : 128 },
            };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST) return { revision, sizedAt: SUMMARY.sizedAt, categoryId: 'trash', items: [],
                trashEntries: emptied ? [entry('entry-b')] : [entry('entry-a'), entry('entry-b')] };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_TRASH_EMPTY) {
                emptied = true;
                return { outcomes: [{ entryId: 'entry-a', status: 'deleted' }, { entryId: 'entry-b', status: 'refused', reason: { code: 'unauthorized' } }], freedBytes: 64 };
            }
            return undefined;
        });
        const settings = settingsParse({ actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'machines.storage.trash.empty': ['ui'] } } });
        home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 2 } });
        storage.getState().applySettings(settings, 2);
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(emptyButton)).not.toBeNull()); });
        if (source === 'held') {
            const resolution = await resolveServerCredentialAccountScope(serverId);
            if (resolution.kind !== 'bound') throw new Error('Storage Home must be bound');
            await act(async () => {
                machineStorageStore.acceptTrashMove({ serverId: resolution.scope.serverId, expectedAccountId: resolution.scope.accountId, machineId: 'machine' }, {
                    batchId: 'batch-a', mode: 'trash', inTrashBytes: 128, freedBytes: 0, trashEntryIds: ['entry-a', 'entry-b'],
                    outcomes: [{ itemId: 'a', status: 'moved' }, { itemId: 'b', status: 'moved' }],
                });
            });
            expect(screen.findByTestId('machine-storage-trash-undo')).not.toBeNull();
        }
        modal.current!.spies.alert.mockClear();
        modal.current!.spies.confirm.mockClear().mockResolvedValue(false);
        await act(async () => { screen.pressByTestId(emptyButton); });
        await act(async () => { await vi.waitFor(() => expect(calls.filter(call => call.method === RPC_METHODS.DAEMON_STORAGE_TRASH_EMPTY)).toHaveLength(1)); });
        if (!overview) {
            expect(calls.find(call => call.method === RPC_METHODS.DAEMON_STORAGE_TRASH_EMPTY)?.payload).toEqual({ serverId: 'srv_storage_tab', machineId: 'machine', entryIds: ['entry-a', 'entry-b'] });
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(screen.findByTestId('machine-storage-trash-entry-a')).toBeNull();
                expect(screen.findByTestId('machine-storage-trash-entry-b')).not.toBeNull();
            });
        }
        expect(modal.current!.spies.confirm).not.toHaveBeenCalled();
        await vi.waitFor(async () => {
            await act(async () => {});
            const message = modal.current!.spies.alert.mock.calls.at(-1)?.[1] ?? '';
            expect(message).toContain(t('machineStorage.pile.emptiedFreed', { count: 1, amount: '64 B' }));
            expect(message).toContain(t('machineStorage.pile.emptyRefused', {
                count: 1, reason: t('machineStorage.reasons.unauthorized'),
            }));
        });
    });

    it.each([
        ['the last item', 0, 0],
        ['one of several', 1, 64],
    ] as const)('explains a newer scan dropping %s from the pile, and the pile bar stays until Done when nothing is left', async (_case, count, freesBytes) => {
        const dropped = [{ itemId: 'vanished', path: '/logs/vanished.txt', reason: { code: 'old' as const } }];
        const pile = { count, freesBytes, droppedSinceLastView: dropped };
        const acknowledgements: unknown[] = [];
        const { screen } = await mount({ id: 'storage' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, pile };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 2,
                items: count ? [resolved({ itemId: 'kept', path: '/logs/kept' })] : [], summary: pile };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_SET) {
                acknowledgements.push(rpc.payload);
                pile.droppedSinceLastView = [];
                return { revision: 3, items: [], summary: pile };
            }
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain(t('machineStorage.pile.dropped', { count: 1 }));
        if (count) {
            expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull();
            return;
        }
        expect(screen.findByTestId('machine-storage-pile-review')).toBeNull();
        await act(async () => { screen.pressByTestId('machine-storage-pile-done'); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile')).toBeNull()); });
        expect(acknowledgements).toEqual([expect.objectContaining({ acknowledgeDropped: ['vanished'] })]);
    });
    it('asks nothing more once the person has reviewed a permanent delete in the sheet', async () => {
        const ref = resolved({ itemId: 'old-log', path: '/logs/old' });
        const calls: Rpc[] = [];
        const { screen } = await mount({ id: 'storage' }, {}, rpc => {
            calls.push(rpc);
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, pile: { count: 1, freesBytes: 64, droppedSinceLastView: [] } };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [ref], summary: { count: 1, freesBytes: 64, droppedSinceLastView: [] } };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_DELETE_NOW) return { batchId: 'delete-a', mode: 'delete', inTrashBytes: 0, freedBytes: 64, outcomes: [{ itemId: 'old-log', status: 'deleted' }] };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK) return { items: [{ ref, expect: 'checked-log', verdict: 'safe', reason: { code: 'rebuilds' }, size: size(64), absorbs: [] }],
                staying: [], countedOnceBytes: 0, totalFreesBytes: 64, trashVolumes: [{ volumeId: 'mac', trashAvailable: true }] };
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull()); });
        await act(async () => { screen.pressByTestId('machine-storage-pile-review'); });
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        const close = vi.fn();
        const Sheet = shown.component;
        const sheet = await renderScreen(<Sheet {...shown.props} onClose={close} />);
        await act(async () => { await vi.waitFor(() => expect(sheet.findByTestId('machine-storage-review-row-old-log')).not.toBeNull()); });
        await act(async () => { sheet.pressByTestId('machine-storage-review-mode:delete'); });
        modal.current!.spies.confirm.mockClear();
        await act(async () => { sheet.pressByTestId('machine-storage-review-confirm'); });
        await act(async () => { await vi.waitFor(() => expect(calls.filter(call => call.method === RPC_METHODS.DAEMON_STORAGE_DELETE_NOW)).toHaveLength(1)); });
        // The sheet's own button is the one confirmation of an irreversible delete: no second dialog follows it.
        expect(modal.current!.spies.confirm).not.toHaveBeenCalled();
        expect(sheet.getTextContent()).not.toContain(t('machineStorage.review.applyFailed'));
    });

    it.each(['web', 'ios', 'android'] as const)('announces a worktree group as none, mixed, all, then none on %s', async platform => {
        // Only the platform SDK fact changes; the group, pile controller and shared Pressable stay real.
        const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { ...originalPlatform, value: platform });
        try {
            const items: StorageItemV1[] = ['a', 'b'].map(id => ({
                itemId: `wt-${id}`, kind: 'worktree', categoryId: 'worktrees', title: id, evidence: [],
                path: `/Users/leeroy/dev/happier/.dev/worktree/${id}`, size: size(GB),
                verdict: 'safe', reason: { code: 'merged_clean' }, collectable: true,
            }));
            let pile: Array<Record<string, unknown>> = [];
            const pileResult = () => ({ revision: 2, items: pile, summary: { count: pile.length, freesBytes: pile.length * GB, droppedSinceLastView: [] } });
            const { screen } = await mount({ id: 'storage', page: 'worktrees' }, {}, ({ method, payload }) => {
                if (method === RPC_METHODS.DAEMON_STORAGE_WORKTREES_LIST) return { revision: 1, items };
                if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, pile: pileResult().summary };
                if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return pileResult();
                if (method === RPC_METHODS.DAEMON_STORAGE_PILE_SET) {
                    const remove = (payload?.remove as string[] | undefined) ?? [];
                    pile = [...pile.filter(entry => !remove.includes(String(entry.itemId))),
                        ...((payload?.add as Array<Record<string, unknown>> | undefined) ?? []).map(resolved)];
                    return pileResult();
                }
                return undefined;
            });
            const groupId = 'machine-storage-worktrees-group-happier-collect';
            const expectChecked = async (checked: boolean | 'mixed') => {
                await act(async () => { await vi.waitFor(() => {
                    const control = screen.findHostByTestId(groupId);
                    expect(control?.props.accessibilityState?.checked).toBe(checked);
                    expect(control?.props['aria-checked']).toBe(checked);
                }); });
            };
            await expectChecked(false);
            await act(async () => { screen.pressByTestId('machine-storage-worktree-wt-a-collect'); });
            await expectChecked('mixed');
            await act(async () => { screen.pressByTestId(groupId); });
            await expectChecked(true);
            await act(async () => { screen.pressByTestId(groupId); });
            await expectChecked(false);
            expect(pile).toEqual([]);
        } finally { Object.defineProperty(Platform, 'OS', originalPlatform); }
    });

    it('shows the daemon’s concrete main-checkout lifecycle limitation in Staying, with apply unavailable', async () => {
        const ref = { itemId: '/Users/leeroy/projects', path: '/Users/leeroy/projects' };
        const pile = { count: 1, freesBytes: GB, droppedSinceLastView: [] };
        const { screen } = await mount({ id: 'storage' }, {}, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, pile };
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [resolved(ref)], summary: pile };
            if (method === RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK) return { items: [], staying: [{ item: { ...ref, title: 'Projects' },
                reason: { code: 'unsupported', detail: { cause: 'main_checkout_lifecycle_unsupported', owner: 'scm', path: '/Users/leeroy/projects/happier' } } }],
                countedOnceBytes: 0, totalFreesBytes: 0, trashVolumes: [] };
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull()); });
        await act(async () => { screen.pressByTestId('machine-storage-pile-review'); });
        const shown = modal.current!.spies.show.mock.calls.at(-1)![0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        const Sheet = shown.component;
        const sheet = await renderScreen(<Sheet {...shown.props} onClose={() => {}} />);
        await act(async () => { await vi.waitFor(() => expect(sheet.findByTestId(`machine-storage-review-staying-${ref.itemId}`)).not.toBeNull()); });
        expect(sheet.getTextContent()).toContain(t('machineStorage.ownerLimitations.mainCheckout'));
        expect(sheet.findByTestId('machine-storage-review-confirm')?.props.disabled).toBe(true);
    });
    it.each([
        { threshold: { freeFraction: 0.05 }, free: 80 * GB, total: 1_000 * GB, full: false, volumeId: 'mac' },
        { threshold: { freeFraction: 0.2 }, free: 150 * GB, total: 1_000 * GB, full: true, volumeId: 'mac' },
        { threshold: { freeBytes: 100 * GB }, free: 10 * GB, total: 100 * GB, full: true, volumeId: 'work', afterCleanup: '35 GB' },
        { threshold: { freeBytes: 100 * GB }, free: 10 * GB, total: 30 * GB, full: true, volumeId: 'work', afterCleanup: '30 GB' },
        { threshold: { freeBytes: 100 * GB }, free: 150 * GB, total: 2_000 * GB, full: false, volumeId: 'mac' },
        { threshold: { freeFraction: 0.1 }, free: 80 * GB, total: 1_000 * GB, full: true, volumeId: 'mac' },
    ])('reviews the selected disk using its configured threshold $threshold and always preselects Trash', async ({ threshold, free, total, full, volumeId, afterCleanup }) => {
        const ref = { itemId: 'cache', path: volumeId === 'work' ? '/Volumes/Work/cache' : '/Users/leeroy/cache' };
        const reclaimable = volumeId === 'work' ? 25 * GB : GB;
        const pile = { count: 1, freesBytes: reclaimable, droppedSinceLastView: [] };
        const summary = { ...SUMMARY, pile, volumes: SUMMARY.volumes.map(volume => volume.volume.volumeId === volumeId
            ? { ...volume, totalBytes: total, freeBytes: free } : volume) };
        const own = machine();
        const { screen } = await mount({ id: 'storage' }, { metadata: { ...own.metadata!, resourcesPolicyV1:
            MachineResourcesPolicyV1Schema.parse({ v: 1, alerts: { disk: { enabled: false, threshold } } }) } }, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return summary;
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [resolved(ref)], summary: pile };
            if (method === RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK) return { items: [{ ref: resolved(ref), expect: 'checked', verdict: 'safe',
                reason: { code: 'rebuilds' }, size: size(reclaimable), absorbs: [] }], staying: [], countedOnceBytes: 0, totalFreesBytes: reclaimable,
                trashVolumes: [{ volumeId, trashAvailable: true }] };
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull()); });
        await act(async () => { screen.pressByTestId('machine-storage-pile-review'); });
        const shown = modal.current!.spies.show.mock.calls.at(-1)![0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        const Sheet = shown.component;
        const sheet = await renderScreen(<Sheet {...shown.props} onClose={() => {}} />);
        await act(async () => { await vi.waitFor(() => expect(sheet.findByTestId('machine-storage-review-where')).not.toBeNull()); });
        const where = sheet.root.find(node => typeof node.type !== 'string' && node.props.testID === 'machine-storage-review-where');
        const { formatStorageDay } = await import('./storageCategoryText');
        const label = summary.volumes.find(volume => volume.volume.volumeId === volumeId)!.volume.label;
        expect(where.props.title).toBe(full ? t('machineStorage.review.whereTrashOn', { volume: label }) : t('machineStorage.review.whereTrash'));
        // What moves now leaves the Trash after the machine's own number of days: a day, never "on when it empties".
        if (full) expect(where.props.subtitle).toBe(t('machineStorage.review.whereTrashFullRebuild', { volume: label, date: formatStorageDay(Date.now() + 7 * 86_400_000) }));
        expect(sheet.getTextContent()).toContain(t('machineStorage.review.moveToTrash', { count: 1 }));
        if (afterCleanup) {
            expect(sheet.findByTestId('machine-storage-volume-work-after')).not.toBeNull();
            expect(sheet.getTextContent()).toContain(t('machineStorage.volumes.afterCleanupFree', { free: afterCleanup }));
            expect(sheet.getTextContent()).not.toContain(t('machineStorage.volumes.inPile'));
        }
    });

    it('queries unfiltered Large files, optional sizes and Old whole-day ages through the real scan Action, retaining values on invalid or canceled input', async () => {
        const scan: DiskScanStateV1 = { scanId: 'custom-scan', target: { volumeId: 'mac' }, status: 'complete', startedAt: 1, finishedAt: 2,
            progress: { sizedBytes: GB, usedBytes: GB, items: 1 }, unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'happier-support', path: '/x' } } };
        const largeFiles = [
            { name: 'just-below', bytes: 1_231 * GB },
            { name: 'at-threshold', bytes: 1_234 * GB },
        ].map(({ name, bytes }) => ({
            nodeId: `/${name}`, parentId: '/', name, kind: 'file', size: size(bytes), logicalBytes: bytes,
            items: 1, changedAt: 1, childCount: 0, verdict: 'safe', collectable: true,
            flags: { happier: false, protection: 'none', atLeast: false, inUse: false },
        }));
        const { screen } = await mount({ id: 'storage', view: 'disk', files: 'large' }, {}, ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [scan] } };
            const view = payload?.view as { tab?: string; minBytes?: number } | undefined;
            if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET && view?.tab === 'large') {
                return { state: scan, nodes: largeFiles.filter(node => node.size.allocatedBytes >= (view.minBytes ?? 0)), coverage: [] };
            }
            if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: scan, nodes: (payload?.view as { olderThanDays?: number } | undefined)?.olderThanDays === 45 ? [{
                nodeId: '/Users/leeroy/notes', parentId: '/Users/leeroy', name: 'notes', kind: 'file', size: size(20), logicalBytes: 20, items: 1,
                changedAt: Date.now() - 60 * 86_400_000, childCount: 0, verdict: 'safe', collectable: true, flags: { happier: false, protection: 'none', atLeast: false, inUse: false },
            }] : [], coverage: [] };
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            return undefined;
        }, true);
        const lastView = () => (transport.rpc.mock.calls.map(call => call[0] as Rpc).filter(call => call.method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET).at(-1)?.payload?.view);
        async function expectView(view: Record<string, unknown>) {
            await vi.waitFor(async () => { await act(async () => {}); expect(lastView()).toEqual(view); });
        }
        async function custom(testId: string, raw?: string | null) {
            const prompts = modal.current!.spies.prompt.mock.calls.length;
            if (raw === undefined) {
                modal.current!.spies.prompt.mockImplementationOnce(async (_title, _body, options) => options?.defaultValue ?? null);
            } else {
                modal.current!.spies.prompt.mockResolvedValueOnce(raw);
            }
            await act(async () => { screen.pressByTestId(`${testId}.trigger`); });
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(screen.findByTestId(`${testId}:${testId.endsWith('large-min') ? '100000000' : '3'}`), JSON.stringify({ open: screen.findByTestId(testId)?.props.open, text: screen.getTextContent() })).not.toBeNull();
            });
            await act(async () => { screen.pressByTestId(`${testId}:custom`); });
            // Menu actions wait for presentation teardown before opening the OS prompt.
            await vi.waitFor(async () => { await act(async () => {}); expect(modal.current!.spies.prompt).toHaveBeenCalledTimes(prompts + 1); });
        }
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(lastView(), JSON.stringify({ methods: transport.rpc.mock.calls.map(call => (call[0] as Rpc).method), text: screen.getTextContent() }))
                .toEqual({ tab: 'large', depth: 1 });
        });
        async function chooseSize(id: string) {
            await act(async () => { screen.pressByTestId('machine-storage-disk-large-min.trigger'); });
            await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId(`machine-storage-disk-large-min:${id}`)).not.toBeNull(); });
            await act(async () => { screen.pressByTestId(`machine-storage-disk-large-min:${id}`); });
        }
        await chooseSize('10000000');
        await expectView({ tab: 'large', depth: 1, minBytes: 10_000_000 });
        await custom('machine-storage-disk-large-min', '2.5 MB');
        await expectView({ tab: 'large', depth: 1, minBytes: 2_500_000 });
        await custom('machine-storage-disk-large-min');
        await expect(modal.current!.spies.prompt.mock.results.at(-1)!.value).resolves.toBe('2.5 MB');
        await custom('machine-storage-disk-large-min', '1.234 TB');
        await expectView({ tab: 'large', depth: 1, minBytes: 1_234 * GB });
        await custom('machine-storage-disk-large-min');
        await expectView({ tab: 'large', depth: 1, minBytes: 1_234 * GB });
        expect(screen.findByTestId('machine-storage-disk-row-/at-threshold')).not.toBeNull();
        expect(screen.findByTestId('machine-storage-disk-row-/just-below')).toBeNull();
        await custom('machine-storage-disk-large-min', '1 B');
        await expectView({ tab: 'large', depth: 1, minBytes: 1 });
        await custom('machine-storage-disk-large-min', '0');
        expect(lastView()).toMatchObject({ minBytes: 1 });
        await custom('machine-storage-disk-large-min', null);
        expect(lastView()).toMatchObject({ minBytes: 1 });
        await chooseSize('all');
        await expectView({ tab: 'large', depth: 1 });
        await act(async () => { screen.pressByTestId('machine-storage-disk-files:old'); });
        await act(async () => { await vi.waitFor(() => expect(lastView()).toMatchObject({ tab: 'old', olderThanMonths: 3 })); });
        await custom('machine-storage-disk-old-months', '45 days');
        await expectView({ tab: 'old', depth: 1, olderThanDays: 45 });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineStorage.disk.ageGroups.recent'))); });
        await custom('machine-storage-disk-old-months', '1 d');
        await expectView({ tab: 'old', depth: 1, olderThanDays: 1 });
        await custom('machine-storage-disk-old-months', '2.5');
        await custom('machine-storage-disk-old-months', null);
        expect(lastView()).toMatchObject({ olderThanDays: 1 });
    });
    it.each(['large', 'old'] as const)('loads the next Whole Disk %s files only when requested', async files => {
        const scan = DiskScanStateV1Schema.parse({ scanId: 'file-scan', target: { volumeId: 'mac' }, status: 'complete',
            startedAt: 1, finishedAt: 2, progress: { sizedBytes: GB, items: 204 },
            unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'fixture', path: '/fixture' } } });
        const file = (index: number) => ({
            nodeId: '/file-' + index, parentId: '/', name: 'file-' + index, kind: 'file', size: size(GB), logicalBytes: GB,
            items: 1, changedAt: 1, childCount: 0, verdict: 'safe', collectable: true,
            flags: { happier: false, protection: 'none', atLeast: false, inUse: false },
        });
        const views: unknown[] = [];
        const newScan = { ...scan, scanId: 'refreshed-scan', startedAt: 3, finishedAt: 4 };
        const refreshedViews: unknown[] = [];
        let reportedScan = scan;
        let refuseNextPage = false;
        const { screen, serverId } = await mount({ id: 'storage', view: 'disk', files }, {}, ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [reportedScan] } };
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            if (method !== RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return undefined;
            const view = payload?.view as { tab: string; cursor?: string };
            if (payload?.scanId === newScan.scanId) {
                refreshedViews.push(view);
                return { state: newScan, nodes: [file(301)], coverage: [] };
            }
            views.push(view);
            if (view.tab === 'folders') return { state: scan, nodes: [], coverage: [] };
            if (view.cursor === 'next') {
                if (refuseNextPage) throw new RpcError('Permission denied', 'storage_permission_denied');
                return { state: scan, nodes: [file(204)], coverage: [], nextCursor: 'last' };
            }
            if (view.cursor === 'last') return { state: scan, nodes: [file(204), file(205)], coverage: [] };
            return { state: scan, nodes: [file(1)], coverage: [], nextCursor: 'next' };
        }, true);
        await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-row-/file-1')).not.toBeNull());
        const firstView = files === 'large' ? { tab: 'large', depth: 1 } : { tab: 'old', depth: 1, olderThanMonths: 3 };
        expect(views).toEqual([firstView]);
        expect(screen.findByTestId('machine-storage-disk-row-/file-204')).toBeNull();
        await act(async () => { screen.pressByTestId('machine-storage-page-more'); });
        await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-row-/file-204')).not.toBeNull());
        expect(views).toEqual([firstView, { ...firstView, cursor: 'next' }]);
        await act(async () => { screen.pressByTestId('machine-storage-page-more'); });
        await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-row-/file-205')).not.toBeNull());
        expect(views).toEqual([firstView, { ...firstView, cursor: 'next' }, { ...firstView, cursor: 'last' }]);
        expect(screen.findByTestId('machine-storage-disk-row-/file-1')).not.toBeNull();
        expect(screen.findByTestId('machine-storage-page-more')).toBeNull();
        expect(screen.findAllHostsByTestId('machine-storage-disk-row-/file-204')).toHaveLength(1);
        const fileAction = screen.findAllByProps({ testID: 'machine-storage-disk-row-/file-204' })
            .find(instance => typeof instance.props.onSecondaryAction === 'function');
        expect(fileAction).toBeDefined();
        await act(async () => { fileAction!.props.onSecondaryAction('copy-path'); });
        expect(clipboard.setStringAsync).toHaveBeenCalledWith('/file-204');

        const menu = files === 'large' ? 'machine-storage-disk-large-min' : 'machine-storage-disk-old-months';
        const choice = files === 'large' ? '10000000' : '6';
        await act(async () => { screen.pressByTestId(`${menu}.trigger`); });
        await vi.waitFor(() => expect(screen.findByTestId(`${menu}:${choice}`)).not.toBeNull());
        await act(async () => { screen.pressByTestId(`${menu}:${choice}`); });
        const filteredView = files === 'large'
            ? { tab: 'large', depth: 1, minBytes: 10_000_000 }
            : { tab: 'old', depth: 1, olderThanMonths: 6 };
        await vi.waitFor(() => expect(views.at(-1)).toEqual(filteredView));
        expect(screen.findByTestId('machine-storage-disk-row-/file-204')).toBeNull();
        await vi.waitFor(() => expect(screen.findByTestId('machine-storage-page-more')).not.toBeNull());
        refuseNextPage = files === 'large';
        await act(async () => { screen.pressByTestId('machine-storage-page-more'); });
        if (files === 'large') {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineStorage.states.permissionDeniedReason')));
            expect(screen.findByTestId('machine-storage-disk-row-/file-1')).not.toBeNull();
            refuseNextPage = false;
            await act(async () => { screen.pressByTestId('machine-storage-disk-continuation-retry'); });
        }
        await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-row-/file-204')).not.toBeNull());

        const resolution = await resolveServerCredentialAccountScope(serverId);
        if (resolution.kind !== 'bound') throw new Error('Storage Home must be bound');
        reportedScan = newScan;
        await act(async () => {
            await machineStorageStore.read({ serverId: resolution.scope.serverId, expectedAccountId: resolution.scope.accountId, machineId: 'machine' });
        });
        await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-row-/file-301')).not.toBeNull());
        expect(refreshedViews).toEqual([filteredView]);
        expect(screen.findByTestId('machine-storage-disk-row-/file-204')).toBeNull();
    });

    it('renders scan progress and completion while revision watches advance during a pending scan read', async () => {
        const folder = '/home/happier/dz3-leeroy/qa8-owned-fixtures';
        const running: DiskScanStateV1 = { scanId: 'folder-scan', target: { folderPath: folder }, status: 'running', startedAt: 3,
            progress: { sizedBytes: 0, items: 0 },
            unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'happier-support', path: '/x' } } };
        let summary = { ...SUMMARY, wholeDisk: { enabled: true, scans: [] as DiskScanStateV1[] } };
        const watches: ReturnType<typeof createDeferred<unknown>>[] = [];
        const pages: ReturnType<typeof createDeferred<unknown>>[] = [];
        const node = { nodeId: `${folder}/file`, parentId: folder, name: 'file', kind: 'file', size: size(131072), logicalBytes: 131072,
            items: 1, changedAt: 1, verdict: 'safe', collectable: true, flags: { happier: false, protection: 'none', atLeast: false, inUse: false }, childCount: 0 };
        const scanMachine = machine();
        const { screen, serverId } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...scanMachine.metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return summary;
            if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_START) {
                // The Machine lists a scan from the moment it accepts it.
                summary = { ...summary, wholeDisk: { enabled: true, scans: [running] } };
                return running;
            }
            if (method === RPC_METHODS.DAEMON_STORAGE_WATCH || method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) {
                const pending = createDeferred<unknown>();
                (method === RPC_METHODS.DAEMON_STORAGE_WATCH ? watches : pages).push(pending);
                return pending.promise;
            }
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(watches.length).toBeGreaterThan(0)); });
        const resolution = await resolveServerCredentialAccountScope(serverId);
        expect(resolution.kind).toBe('bound');
        if (resolution.kind !== 'bound') throw new Error('Storage Home must be bound');
        await act(async () => { expect(await machineStorageStore.startScan({ serverId: resolution.scope.serverId, expectedAccountId: resolution.scope.accountId, machineId: 'machine', target: running.target })).toMatchObject({ ok: true }); });
        expect(screen.findByTestId('machine-storage-disk')).not.toBeNull();
        summary = { ...summary, revision: 2, wholeDisk: { enabled: true, scans: [running] } };
        await act(async () => { watches.at(-1)!.resolve({ changed: true, summary }); await vi.waitFor(() => expect(pages).toHaveLength(1)); });
        const progress = { ...running, progress: { ...running.progress, sizedBytes: 131072, items: 1 } };
        summary = { ...summary, revision: 3, wholeDisk: { enabled: true, scans: [progress] } };
        await act(async () => { watches.at(-1)!.resolve({ changed: true, summary }); });
        await act(async () => { pages[0]!.resolve({ state: progress, nodes: [node], coverage: [], indexedAt: 4 }); await vi.waitFor(() => expect(pages).toHaveLength(2)); });
        expect(screen.findByTestId(`machine-storage-disk-row-${folder}/file`)).not.toBeNull();
        // A folder scan has no total to divide by: it stays indeterminate and never shows a made-up share.
        expect(screen.findByTestId('machine-storage-disk-progress')?.props.accessibilityValue).toBeUndefined();
        // The spinner and the running count are the whole signal: a bar here would always be drawn part-filled.
        expect(screen.findByTestId('machine-storage-disk-progress-bar')).toBeNull();
        expect(screen.getTextContent()).toContain(t('machineStorage.disk.progressMetaOpen', { sized: formatMachineBytes(131072, 'storage'), items: '1' }));
        expect(screen.getTextContent()).not.toMatch(/\d+\s?%/);
        const complete: DiskScanStateV1 = { ...running, status: 'complete', finishedAt: 5, progress: { sizedBytes: 266240, items: 3 } };
        summary = { ...summary, revision: 4, wholeDisk: { enabled: true, scans: [complete] } };
        await act(async () => { watches.at(-1)!.resolve({ changed: true, summary }); });
        await act(async () => { pages[1]!.resolve({ state: complete, nodes: [node], coverage: [], indexedAt: 5 }); await vi.waitFor(() => expect(pages).toHaveLength(3)); });
        await act(async () => { pages[2]!.resolve({ state: complete, nodes: [node], coverage: [], indexedAt: 5 }); });
        expect(screen.findByTestId(`machine-storage-disk-row-${folder}/file`)).not.toBeNull();
        expect(screen.getTextContent()).toContain('qa8-owned-fixtures holds');
        // A row reads the size it shows; its bar is drawn for the eye and adds no raw byte counts.
        await measureMountedCollections(screen, { width: 1200 });
        expect(screen.findAllByProps({ testID: `machine-storage-disk-row-${folder}/file` }).length).toBeGreaterThan(0);
        const exposed = (entry: { parent: unknown; props: Record<string, unknown> } | null): boolean => {
            for (let at = entry; at; at = at.parent as typeof entry) {
                if (at.props['aria-hidden'] === true || at.props.importantForAccessibility === 'no-hide-descendants') return false;
            }
            return true;
        };
        const rawBytes = screen.root.findAll((entry) => /\d \/ \d/.test(String(entry.props.accessibilityLabel ?? '')) && exposed(entry));
        expect(rawBytes.map((entry) => entry.props.accessibilityLabel)).toEqual([]);
    });
    it('reads a running folder scan with no folders yet as scanning, never as an empty result', async () => {
        const folder = '/home/happier/.cache';
        const running: DiskScanStateV1 = { scanId: 'folder-scan', target: { folderPath: folder }, status: 'running', startedAt: 3,
            progress: { sizedBytes: 177 * 1024 * 1024, items: 5215 },
            unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'happier-support', path: '/x' } } };
        const summary = { ...SUMMARY, wholeDisk: { enabled: true, scans: [running] as DiskScanStateV1[] } };
        const watches: ReturnType<typeof createDeferred<unknown>>[] = [];
        const pages: ReturnType<typeof createDeferred<unknown>>[] = [];
        const scanMachine = machine();
        const { screen } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...scanMachine.metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return summary;
            if (method === RPC_METHODS.DAEMON_STORAGE_WATCH || method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) {
                const pending = createDeferred<unknown>();
                (method === RPC_METHODS.DAEMON_STORAGE_WATCH ? watches : pages).push(pending);
                return pending.promise;
            }
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            return undefined;
        });
        await vi.waitFor(async () => { await act(async () => {}); expect(pages.length).toBeGreaterThan(0); });
        const root = { nodeId: folder, name: '.cache', kind: 'folder', size: size(4096), logicalBytes: 4096, items: 0, changedAt: 1,
            verdict: 'safe', collectable: true, flags: { happier: false, protection: 'none', atLeast: false, inUse: false }, childCount: 0 };
        await act(async () => { pages[0]!.resolve({ state: running, nodes: [], root, coverage: [], indexedAt: 4 }); });
        expect(screen.findByTestId('machine-storage-disk-progress')).not.toBeNull();
        expect(screen.findByTestId('machine-storage-disk-list-scanning')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain(t('machineStorage.disk.emptyLevel'));
        expect(screen.getTextContent()).not.toContain(t('machineStorage.disk.levelMeta', { size: formatMachineBytes(4096, 'storage'), count: 0 }));
    });
    it('opens weekly storage review as an ordinary scheduled Automation draft from Storage settings', async () => {
        const { screen } = await mount({ id: 'storage' });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-tidy-weekly-review')).not.toBeNull()); });
        await act(async () => { screen.pressByTestId('machine-storage-tidy-weekly-review'); });
        const route = routerPush.mock.calls.at(-1)?.[0] as { pathname: string; params: { definitionDraftSeedId: string } };
        expect(route.pathname).toBe('/workflows/new');
        const seed = peekTempData<{ seed: WorkflowDefinitionDraftSeed }>(route.params.definitionDraftSeedId)?.seed;
        expect(seed?.trigger?.kind).toBe('schedule');
        expect(seed?.definition?.blocks[0]).toMatchObject({ document: { text: expect.stringContaining('Move items to Trash') } });
    });
    it.each(['Alerts', 'Keeping it tidy'] as const)('saves the full custom disk limit from %s when confirmed untouched and accepts edits', async surface => {
        const original = { freeBytes: 12_345_000_000 };
        let policy = MachineResourcesPolicyV1Schema.parse({ v: 1, alerts: { disk: { enabled: true, threshold: original } } });
        const own = machine({ metadata: { ...machine().metadata!, resourcesPolicyV1: policy } });
        const saved: (typeof policy.alerts.disk.threshold)[] = [];
        const { screen: storageScreen, serverId } = await mount({ id: 'storage' }, own, ({ method, payload }) => {
            if (method !== RPC_METHODS.MACHINES_RESOURCES_POLICY_SET) return undefined;
            const threshold = MachineResourcesPolicyPatchV1Schema.parse(payload?.patch).alerts?.disk?.threshold;
            if (!threshold) throw new Error('Expected a disk threshold edit');
            saved.push(threshold);
            policy = { ...policy, alerts: { ...policy.alerts, disk: { ...policy.alerts.disk, threshold } } };
            return { status: 'applied', policy, revision: 1 + saved.length };
        }, false, null, undefined, 'answered', true);
        let screen = storageScreen;
        if (surface === 'Alerts') {
            await storageScreen.unmount();
            screen = await renderScreen(<ItemList><MachineAlertsPage serverId={serverId} machine={own} machineName="studio-mac" /></ItemList>);
        }
        const field = 'machine-alerts-disk-threshold';
        const prompt = modal.current!.spies.prompt;
        async function confirmCustom(reply: Parameters<typeof prompt.mockImplementationOnce>[0]) {
            const count = saved.length;
            prompt.mockImplementationOnce(reply);
            await vi.waitFor(() => expect(screen.findHostByTestId(`${field}.trigger`)?.props.disabled).toBe(false));
            await act(async () => { screen.pressByTestId(`${field}.trigger`); });
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(screen.findByTestId(`${field}:custom`), screen.getTextContent()).not.toBeNull();
            });
            await act(async () => { screen.pressByTestId(`${field}:custom`); });
            await vi.waitFor(() => expect(saved).toHaveLength(count + 1));
        }
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain('12.3 GB')); });
        await confirmCustom(async (_title, _body, options) => options?.defaultValue ?? null);
        expect(saved[0]).toEqual(original);
        await confirmCustom(async () => '12.346 GB');
        await confirmCustom(async () => '15.5%');
        expect(saved).toEqual([original, { freeBytes: 12_346_000_000 }, { freeFraction: 0.155 }]);
    });

    it('says what Happier holds, draws each disk with its share and lists kinds biggest first with what can go', async () => {
        const { screen, setParams } = await mount({ id: 'storage' });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-sentence')).not.toBeNull()); });
        const sentence = screen.getTextContent();
        expect(sentence).toContain('412 GB free. Happier uses 96 GB of Macintosh HD. About 40.8 GB of that can go.');
        expect(sentence).toContain('Nothing of Happier’s is on this disk');
        expect(sentence).toContain('Happier uses 96 GB');
        const order = ['worktrees', 'caches', 'agentHomes'].map(id => sentence.indexOf(id === 'worktrees' ? 'Worktrees' : id === 'caches' ? 'Plugin and tool caches' : 'Agent homes'));
        expect(order).toEqual([...order].sort((a, b) => a - b));
        expect(sentence).toContain('192 worktrees · 61 can be deleted');
        expect(sentence).toContain('23.8 GB can go');
        expect(sentence).toContain('Always kept');
        // Keeping it tidy reads the machine's one policy: defaults until someone changes them.
        expect(sentence).toContain('Keeping it tidy');
        expect(sentence).toContain('30 days');
        expect(sentence).toContain('After 7 days');
        await act(async () => { screen.pressByTestId('machine-storage-category-caches'); });
        expect(setParams).toHaveBeenCalledWith({ id: 'storage', page: 'category', categoryId: 'caches' });
    });

    it('opens a kind’s page in one row anatomy, biggest first, each saying why it stays or can go (R42)', async () => {
        const { screen, setParams } = await mount({ id: 'storage', page: 'category', categoryId: 'caches' });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-item-pnpm')).not.toBeNull()); });
        const text = screen.getTextContent();
        expect(text).toContain('17.6 GB of caches. Tools download or rebuild all of it when they need it. 17 GB can go.');
        expect(text.indexOf('pnpm store')).toBeLessThan(text.indexOf('System caches'));
        expect(text.indexOf('System caches')).toBeLessThan(text.indexOf('Playwright 1.56'));
        expect(text).toContain('Safe · downloads again');
        expect(text).toContain('Keep · in use');
        expect(text).toContain('Forbidden · system location');
        expect(text).toContain('~/Library/Caches/pnpm');
        expect(text).not.toMatch(/Protected/u);
        await act(async () => { screen.pressByTestId('machine-storage-page-back'); });
        expect(setParams).toHaveBeenCalledWith({ id: 'storage' });
    });

    it.each([{ id: 'storage' }, { id: 'storage', page: 'agentSessions' }] as const)(
        'shows the retained Kept review date on the offline Machine’s Storage $page',
        async params => {
            const keptDueAtMs = Date.UTC(2026, 11, 12, 12);
            const { screen } = await mount(params, {
                active: false, activeAt: Date.now(),
                daemonState: { ...machine().daemonState, keptDueAtMs },
            });
            const { formatStorageDay } = await import('./storageCategoryText');
            await vi.waitFor(() => expect(screen.findByTestId('machine-storage-kept-review-date')).not.toBeNull());
            expect(screen.getTextContent()).toContain(formatStorageDay(keptDueAtMs));
            expect(screen.findByTestId('local-history-due-review')).toBeNull();
            expect(transport.rpc.mock.calls.some(([rpc]) => rpc.method === LOCAL_HISTORY_ACTION.due)).toBe(false);
        },
    );

    it('says a pushed page’s machine is offline once it goes away after a failed read, without a Retry that cannot send', async () => {
        const { screen, serverId } = await mount({ id: 'storage', page: 'category', categoryId: 'caches' }, {}, (rpc) =>
            rpc.method === RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST ? Promise.reject(new Error('no answer')) : undefined);
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-page-error')).not.toBeNull()); });
        await act(async () => {
            await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine({ active: false, activeAt: Date.now() })]);
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-page-offline')).not.toBeNull()); });
        expect(screen.findByTestId('machine-storage-page-error')).toBeNull();
        expect(screen.getTextContent()).not.toContain('Try again');
    });

    it('says what an offline machine means for its storage in the page\'s one offline notice, never "<machine> is offline" again', async () => {
        const { screen, serverId } = await mount({ id: 'storage' }, {}, (rpc) =>
            rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET ? Promise.reject(new Error('no answer')) : undefined);
        await act(async () => {
            await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine({ active: false, activeAt: Date.now() })]);
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-offline_empty')).not.toBeNull()); });
        const { MachineOfflineNotice } = await import('@/components/machines/page/MachineOfflineNotice');
        expect(screen.findAllByType(MachineOfflineNotice)).toHaveLength(1);
        // The page header already says it is offline; the tab says only what that means here.
        expect(screen.getTextContent()).not.toContain(t('machineStorage.states.offlineTitle', { machine: 'studio-mac' }));
        expect(screen.getTextContent()).toContain(t('machineStorage.states.offlineReason'));
    });

    it('groups a kind’s page the way the machine groups it: stopped long ago first, then recent or running', async () => {
        const folder = (itemId: string, title: string, bytes: number, verdict: StorageItemV1['verdict'], code: StorageItemV1['reason']['code']): StorageItemV1 => ({
            itemId, kind: 'category-item', categoryId: 'sessionFolders', title, evidence: [], path: `/Users/leeroy/.happier/sessions/${itemId}`,
            size: size(bytes), verdict, reason: { code }, collectable: true });
        const { screen } = await mount({ id: 'storage', page: 'category', categoryId: 'sessionFolders' }, {}, (rpc) => rpc.method === RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST ? {
            revision: 1, sizedAt: SUMMARY.sizedAt, categoryId: 'sessionFolders',
            items: [folder('live', 'Live session', 3 * GB, 'keep', 'in_use'), folder('old-a', 'Old session A', 1 * GB, 'safe', 'stopped'),
                folder('old-b', 'Old session B', 2 * GB, 'safe', 'stopped'), folder('new', 'New session', 5 * GB, 'keep', 'recent')],
            groups: [{ id: 'stopped', olderThanDays: 30, itemIds: ['old-a', 'old-b'] }, { id: 'recent', itemIds: ['live', 'new'] }],
        } : undefined);
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-item-old-a')).not.toBeNull()); });
        const text = screen.getTextContent();
        const at = (value: string) => text.indexOf(value);
        expect(at('Stopped over 30 days ago')).toBeGreaterThanOrEqual(0);
        // Each group biggest first, the stopped group above the recent one.
        expect(at('Stopped over 30 days ago')).toBeLessThan(at('Old session B'));
        expect(at('Old session B')).toBeLessThan(at('Old session A'));
        expect(at('Old session A')).toBeLessThan(at('Recent or running'));
        expect(at('Recent or running')).toBeLessThan(at('New session'));
        expect(at('New session')).toBeLessThan(at('Live session'));
    });

    it('lets a Manage grantee review Machine storage', async () => {
        const { screen } = await mount({ id: 'storage' }, { isShared: true });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-breakdown')).not.toBeNull()); });
        expect(screen.findByTestId('machine-storage-recipient')).toBeNull();
    });

    it('shows a person who only uses the machine its totals, never what is inside or its settings', async () => {
        const { screen } = await mount({ id: 'storage' }, { isShared: true, access: { role: 'use', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-recipient')).not.toBeNull()); });
        const text = screen.getTextContent();
        expect(text).toContain('412 GB free. Happier uses 96 GB of Macintosh HD.');
        expect(text).not.toContain('can go');
        expect(screen.findByTestId('machine-storage-breakdown')).toBeNull();
        expect(text).not.toContain('Keeping it tidy');
    });

    it('gives a person who only uses the machine their own Session folders and Trash, and their own pile on those pages', async () => {
        const { screen, setParams } = await mount({ id: 'storage' }, { isShared: true, access: { role: 'use', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-category-sessionFolders')).not.toBeNull()); });
        expect(screen.findByTestId('machine-storage-category-trash')).not.toBeNull();
        // Everything else stays with the people who manage the machine.
        expect(screen.findByTestId('machine-storage-category-worktrees')).toBeNull();
        await act(async () => { screen.pressByTestId('machine-storage-category-trash'); });
        expect(setParams).toHaveBeenCalledWith({ id: 'storage', page: 'category', categoryId: 'trash' });
        // An open page shares its answers with the next page of the same machine.
        await screen.unmount();

        const page = await mount({ id: 'storage', page: 'category', categoryId: 'trash' }, { isShared: true,
            access: { role: 'use', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' } }, (rpc) => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, categories: [], pile: { count: 1, freesBytes: 64, droppedSinceLastView: [] } };
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(page.screen.findByTestId('machine-storage-pile-review')).not.toBeNull()); });
    });

    it('shows Worktree check progress, connection failures and the fresh verdict on the row', async () => {
        const row: StorageItemV1 = { itemId: 'stale-worktree', kind: 'worktree', categoryId: 'worktrees',
            title: 'worktree', path: '/repo/.dev/worktree/worktree', evidence: ['scm_registered_worktree'],
            size: size(GB), verdict: 'check', reason: { code: 'facts_unavailable' }, collectable: false };
        let isMissing = true;
        const pending = createDeferred<never>();
        let checks = 0;
        const { screen } = await mount({ id: 'storage', page: 'worktrees' }, {}, rpc => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_WORKTREES_LIST) return { revision: 1, items: [row] };
            if (rpc.method !== RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK) return undefined;
            if (++checks === 1) return pending.promise;
            const ref = { itemId: row.itemId, path: row.path };
            return { items: isMissing ? [] : [{ ref: resolved(ref), expect: 'current', verdict: 'safe',
                reason: { code: 'merged_clean' }, size: row.size, absorbs: [] }],
                staying: isMissing ? [{ item: ref, reason: { code: 'missing' } }] : [],
                countedOnceBytes: 0, totalFreesBytes: 0, trashVolumes: [] };
        });
        const check = 'machine-storage-worktree-stale-worktree-check';
        await vi.waitFor(() => expect(screen.findByTestId(check)).not.toBeNull());
        await act(async () => { screen.pressByTestId(check); });
        expect.soft(screen.getTextContent()).toContain(t('machineVitals.checking'));
        await act(async () => { screen.findByTestId(check)?.props.onPress?.(); });
        expect.soft(checks).toBe(1);
        await act(async () => { pending.reject(new RpcError('Disconnected', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE)); });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineDetailPage.startUnavailable.notAnswering', { machine: 'studio-mac' })));
        await screen.pressByTestIdAsync(check);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineStorage.reasons.missing')));
        isMissing = false;
        await screen.pressByTestIdAsync('machine-storage-worktree-stale-worktree-check');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Can delete · merged, clean'));
        expect(screen.findByTestId('machine-storage-worktree-stale-worktree-check')).toBeNull();
    });

    it('collects worktrees into the pile, leaves Keep unchecked in Review, and moves exactly what stays ticked to Trash', async () => {
        const worktree = (itemId: string, title: string, verdict: StorageItemV1['verdict'], code: StorageItemV1['reason']['code'], extra: Partial<StorageItemV1> = {}): StorageItemV1 => ({
            itemId, kind: 'worktree', categoryId: 'worktrees', title, evidence: ['scm_registered_worktree'], path: `/Users/leeroy/dev/happier/.dev/worktree/${title}`,
            size: size(2 * GB), verdict, reason: { code }, collectable: verdict !== 'check', ...extra });
        const ITEMS = [
            worktree('wt-a', 'issues-282', 'safe', 'merged_clean'),
            worktree('wt-b', 'dev-post-snapshot', 'safe', 'merged_clean'),
            worktree('wt-keep', 'materialized', 'keep', 'changed_files', { loses: [{ code: 'changed_files', detail: { count: 3 } }] }),
            worktree('wt-check', 'terminal-fonts', 'check', 'facts_unavailable'),
            worktree('wt-caution', 'needs-a-look', 'caution', 'not_rebuildable'),
        ];
        let pile: Array<Record<string, unknown>> = [];
        const pileResult = () => ({ revision: 2, items: pile, summary: { count: pile.length, freesBytes: pile.length * 2 * GB, droppedSinceLastView: [] } });
        const calls: Rpc[] = [];
        const { screen } = await mount({ id: 'storage', page: 'worktrees' }, {}, (rpc) => {
            calls.push(rpc);
            const input = rpc.payload ?? {};
            switch (rpc.method) {
                case RPC_METHODS.DAEMON_STORAGE_WORKTREES_LIST: return { revision: 1, items: ITEMS };
                case RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST: return { revision: 1, sizedAt: SUMMARY.sizedAt, categoryId: 'trash', items: [],
                    trashEntries: [{ entryId: 'e-a', batchId: 'batch-1', volumeId: 'mac', originalPath: ITEMS[0]!.path, title: 'issues-282', categoryId: 'worktrees',
                        size: size(2 * GB), movedAt: 1, movedBy: { accountId: 'owner', kind: 'person' }, emptiesAt: Date.UTC(2026, 9, 18), restorable: true }] };
                // The machine's summary carries its pile, as the daemon's does.
                case RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET: return { ...SUMMARY, pile: pileResult().summary };
                case RPC_METHODS.DAEMON_STORAGE_PILE_GET: return pileResult();
                case RPC_METHODS.DAEMON_STORAGE_PILE_SET: {
                    const remove = (input.remove as string[] | undefined) ?? [];
                    // The machine resolves identity and records who collected each served reference.
                    pile = [...pile.filter(entry => !remove.includes(entry.itemId as string)), ...((input.add as Array<Record<string, unknown>> | undefined) ?? []).map(resolved)];
                    return pileResult();
                }
                case RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK: return {
                    items: (input.refs as Array<Record<string, unknown>>).map(ref => {
                        const worktree = ITEMS.find(candidate => candidate.itemId === ref.itemId)!;
                        return { ref: resolved(ref), expect: `expect-${String(ref.itemId)}`, verdict: worktree.verdict,
                            reason: worktree.reason, loses: worktree.loses, size: size(2 * GB), absorbs: [] };
                    }),
                    staying: [], countedOnceBytes: 0, totalFreesBytes: 4 * GB, trashVolumes: [{ volumeId: 'mac', trashAvailable: true }] };
                case RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE: {
                    const movedIds = new Set((input.items as Array<{ ref: { itemId: string } }>).map(entry => entry.ref.itemId));
                    pile = pile.filter(entry => !movedIds.has(entry.itemId as string));
                    return { batchId: 'batch-1', mode: 'trash', inTrashBytes: 2 * GB, freedBytes: 0,
                        outcomes: [...movedIds].map(itemId => ({ itemId, status: 'moved' })) };
                }
                default: return undefined;
            }
        }, true);
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-worktree-wt-a')).not.toBeNull()); });
        const text = screen.getTextContent();
        expect(text).toContain('Can delete · merged, clean');
        expect(text).toContain('Keep · changed files');
        expect(text).toContain('Check now');
        expect(text).toContain('happier');
        await screen.pressByTestIdAsync('machine-storage-worktrees-filter:keep');
        expect.soft(Boolean(screen.findByTestId('machine-storage-worktree-wt-check'))).toBe(false);
        expect(screen.findByTestId('machine-storage-worktree-wt-keep')).not.toBeNull();
        await screen.pressByTestIdAsync('machine-storage-worktrees-filter:all');
        // The group action names the Safe sweep, leaving Caution to an explicit row tick.
        expect(text).toContain(t('machineStorage.worktrees.collectAll', { count: 2 }));
        const pileSets = () => calls.filter(call => call.method === RPC_METHODS.DAEMON_STORAGE_PILE_SET);

        // The platform has Reduce Motion off here; the person's Minimal preference still stops travel.
        await act(async () => {
            storage.getState().applySettings(settingsParse({ ...storage.getState().settings, visualEffectsLevel: 'minimal' }), 2);
        });
        const timing = vi.spyOn(Animated, 'timing');
        try {
            await act(async () => { screen.pressByTestId('machine-storage-worktree-wt-a-collect'); });
            await act(async () => { await vi.waitFor(() => expect(pileSets()).toHaveLength(1)); });
            await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull());
            expect(timing.mock.calls.some(([, config]) => config.toValue === 1 && config.duration === 240)).toBe(false);
        } finally {
            timing.mockRestore();
        }
        expect(pileSets()[0]!.payload!.add).toEqual([{ itemId: 'wt-a', path: ITEMS[0]!.path }]);

        // The Project header collects all that can go: only wt-b remains, never the Keep or unchecked one.
        await act(async () => { screen.pressByTestId('machine-storage-worktrees-group-happier-collect'); });
        await act(async () => { await vi.waitFor(() => expect(pileSets()).toHaveLength(2)); });
        expect((pileSets()[1]!.payload!.add as Array<{ itemId: string }>).map(entry => entry.itemId)).toEqual(['wt-b']);

        await act(async () => { screen.pressByTestId('machine-storage-worktree-wt-keep-collect'); });
        await act(async () => { await vi.waitFor(() => expect(pileSets()).toHaveLength(3)); });
        expect(pileSets()[2]!.payload!.add).toEqual([{ itemId: 'wt-keep', path: ITEMS[2]!.path }]);

        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain('3 items');
        await act(async () => { screen.pressByTestId('machine-storage-pile-review'); });
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        expect(shown.component).toBeTypeOf('function');
        const close = vi.fn();
        const Sheet = shown.component;
        const sheet = await renderScreen(<Sheet {...shown.props} onClose={close} />);
        await act(async () => { await vi.waitFor(() => expect(sheet.findByTestId('machine-storage-review-row-wt-b')).not.toBeNull()); });
        for (const [itemId, title] of [['wt-a', 'issues-282'], ['wt-b', 'dev-post-snapshot'], ['wt-keep', 'materialized']] as const) {
            const row = sheet.findHostByTestId(`machine-storage-review-row-${itemId}`);
            expect(row?.findAll(node => typeof node.type === 'string' && node.children.length === 1 && node.children[0] === title).length).toBeGreaterThan(0);
        }
        // Checked again by served reference only, even though the pile's own refs carry the machine's identity.
        expect(calls.find(call => call.method === RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK)?.payload?.refs).toEqual([
            { itemId: 'wt-a', path: ITEMS[0]!.path }, { itemId: 'wt-b', path: ITEMS[1]!.path }, { itemId: 'wt-keep', path: ITEMS[2]!.path }]);
        expect(sheet.getTextContent()).toContain('3 files with changes are lost.');
        expect(sheet.getTextContent()).toContain('Move 2 items to Trash');

        // Approve 1 of 2: untick wt-b, then the Trash move carries exactly wt-a with its review token.
        await act(async () => { sheet.pressByTestId('machine-storage-review-row-wt-b'); });
        expect(sheet.getTextContent()).toContain('Move 1 item to Trash');
        await act(async () => { sheet.pressByTestId('machine-storage-review-confirm'); });
        await act(async () => { await vi.waitFor(() => expect(close).toHaveBeenCalled()); });
        const moved = calls.filter(call => call.method === RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE);
        expect(moved).toHaveLength(1);
        expect(moved[0]!.payload).toMatchObject({ items: [{ ref: { itemId: 'wt-a' }, expect: 'expect-wt-a', claimedVerdict: 'safe' }] });
        expect((moved[0]!.payload!.items as unknown[]).length).toBe(1);

        // The next collection can be reviewed while the first move stays in Trash.
        await sheet.unmount();
        await act(async () => { screen.pressByTestId('machine-storage-worktree-wt-caution-collect'); });
        await vi.waitFor(() => expect(pileSets().at(-1)?.payload?.add).toEqual([{ itemId: 'wt-caution', path: ITEMS[4]!.path }]));
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull()); });
        await act(async () => { screen.pressByTestId('machine-storage-pile-review'); });
        const next = modal.current!.spies.show.mock.calls.at(-1)?.[0] as typeof shown;
        const NextSheet = next.component;
        const nextSheet = await renderScreen(<NextSheet {...next.props} onClose={close} />);
        await vi.waitFor(() => expect(nextSheet.findByTestId('machine-storage-review-row-wt-caution')).not.toBeNull());
        expect(nextSheet.findByTestId('machine-storage-review-row-wt-a')).toBeNull();
        await nextSheet.unmount();

        // On the Trash page the page is the Trash: one Empty now in the page's own action spot, the last move's Undo
        // beside it, and a dock that keeps only the pile (what is still collected), never the Trash again.
        await act(async () => { setControlledParams!({ id: 'storage', page: 'category', categoryId: 'trash' }); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-trash-empty-all')).not.toBeNull()); });
        expect(screen.findByTestId('machine-storage-pile-empty')).toBeNull();
        expect(screen.findByTestId('machine-storage-pile-undo')).toBeNull();
        expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull();
        expect(screen.findByTestId('machine-storage-trash-undo')).not.toBeNull();
    });

    it('says why Undo was refused when the original place is occupied, offers Put back beside it, and shows where it went', async () => {
        const entry = { entryId: 'e-old', batchId: 'batch-1', volumeId: 'mac', originalPath: '/Users/leeroy/logs/old.log', title: 'old.log', categoryId: 'logs',
            size: size(64), movedAt: 1, movedBy: { accountId: 'owner', kind: 'person' }, emptiesAt: null, restorable: true };
        const restores: Rpc[] = [];
        const { screen, serverId } = await mount({ id: 'storage' }, {}, (rpc) => {
            switch (rpc.method) {
                case RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST: return { revision: 1, sizedAt: SUMMARY.sizedAt, categoryId: 'trash', items: [], trashEntries: [entry] };
                case RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE: return { batchId: 'batch-1', mode: 'trash', inTrashBytes: 64, freedBytes: 0, trashEntryIds: ['e-old'],
                    outcomes: [{ itemId: 'log-1', status: 'moved' }] };
                case RPC_METHODS.DAEMON_STORAGE_TRASH_RESTORE: {
                    restores.push(rpc);
                    return rpc.payload?.beside
                        ? { outcomes: [{ entryId: 'e-old', status: 'restored', path: '/Users/leeroy/logs/old (restored).log' }] }
                        : { outcomes: [{ entryId: 'e-old', status: 'refused', reason: { code: 'destination_occupied' } }] };
                }
                default: return undefined;
            }
        });
        const resolution = await resolveServerCredentialAccountScope(serverId);
        if (resolution.kind !== 'bound') throw new Error('Storage Home must be bound');
        const scope = { serverId: resolution.scope.serverId, expectedAccountId: resolution.scope.accountId, machineId: 'machine' };
        await act(async () => { await machineStorageStore.applyPile({ ...scope, mode: 'trash',
            items: [{ ref: resolved({ itemId: 'log-1', path: '/Users/leeroy/logs/old.log' }) as never, expect: 'expect-log-1', claimedVerdict: 'safe' }] }); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile-undo')).not.toBeNull()); });
        expect(screen.findByTestId('machine-storage-restore-recovery')).toBeNull();

        await act(async () => { screen.pressByTestId('machine-storage-pile-undo'); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-restore-recovery-e-old-beside')).not.toBeNull()); });
        // The refused item is named, with the reason; the receipt still holds it in Trash.
        const refused = screen.getTextContent();
        expect(refused).toContain('old.log');
        expect(refused).toContain(t('machineStorage.page.putBackOccupied'));
        expect(refused).toContain('1 item in Trash');
        expect(restores).toHaveLength(1);
        expect(restores[0]!.payload).not.toHaveProperty('beside');

        await act(async () => { screen.pressByTestId('machine-storage-restore-recovery-e-old-beside'); });
        await act(async () => { await vi.waitFor(() => expect(restores).toHaveLength(2)); });
        expect(restores[1]!.payload).toMatchObject({ entryIds: ['e-old'], beside: true });
        // Everything is back, so the bar's line is gone; the success says where it went and waits for Done.
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineStorage.page.putBackAs', { path: '~/logs/old (restored).log' }))); });
        expect(screen.findByTestId('machine-storage-restore-recovery-e-old-beside')).toBeNull();
        expect(screen.findByTestId('machine-storage-pile-undo')).toBeNull();
        expect(screen.getTextContent()).toContain('old.log');
        await act(async () => { screen.pressByTestId('machine-storage-restore-recovery-done'); });
        expect(screen.findByTestId('machine-storage-restore-recovery')).toBeNull();
    });

    it('names a refused Put back at the top of the Trash page and offers it beside the occupant', async () => {
        const entry = { entryId: 'e-page', batchId: 'batch-9', volumeId: 'mac', originalPath: '/Users/leeroy/logs/page.log', title: 'page.log', categoryId: 'logs',
            size: size(64), movedAt: 1, movedBy: { accountId: 'owner', kind: 'person' }, emptiesAt: null, restorable: true };
        const restores: Rpc[] = [];
        const { screen } = await mount({ id: 'storage', page: 'category', categoryId: 'trash' }, {}, (rpc) => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST) return { revision: 1, sizedAt: SUMMARY.sizedAt, categoryId: 'trash', items: [], trashEntries: [entry] };
            if (rpc.method !== RPC_METHODS.DAEMON_STORAGE_TRASH_RESTORE) return undefined;
            restores.push(rpc);
            return rpc.payload?.beside
                ? { outcomes: [{ entryId: 'e-page', status: 'restored', path: '/Users/leeroy/logs/page (restored).log' }] }
                : { outcomes: [{ entryId: 'e-page', status: 'refused', reason: { code: 'destination_occupied' } }] };
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-trash-e-page-put-back')).not.toBeNull()); });
        expect(screen.findByTestId('machine-storage-restore-recovery')).toBeNull();
        await act(async () => { screen.pressByTestId('machine-storage-trash-e-page-put-back'); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-restore-recovery-e-page-beside')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain(t('machineStorage.page.putBackOccupied'));
        await act(async () => { screen.pressByTestId('machine-storage-restore-recovery-e-page-beside'); });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineStorage.page.putBackAs', { path: '~/logs/page (restored).log' }))); });
        expect(restores.map(call => Boolean(call.payload?.beside))).toEqual([false, true]);
    });

    it('rests Put back until the machine answers and says so when Put back or Empty now got no answer', async () => {
        const entry = { entryId: 'e-lost', batchId: 'batch-9', volumeId: 'mac', originalPath: '/Users/leeroy/logs/page.log', title: 'page.log', categoryId: 'logs',
            size: size(64), movedAt: 1, movedBy: { accountId: 'owner', kind: 'person' }, emptiesAt: null, restorable: true };
        const lost = createDeferred<never>();
        const { screen, serverId } = await mount({ id: 'storage', page: 'category', categoryId: 'trash' }, {}, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST) return { revision: 1, sizedAt: SUMMARY.sizedAt, categoryId: 'trash', items: [], trashEntries: [entry] };
            if (method === RPC_METHODS.DAEMON_STORAGE_TRASH_RESTORE) return lost.promise;
            if (method === RPC_METHODS.DAEMON_STORAGE_TRASH_EMPTY) throw new RpcError('Connection closed', 'rpc_unreachable');
            return undefined;
        });
        const settings = settingsParse({ actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'machines.storage.trash.empty': ['ui'] } } });
        home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: settings }, version: 2 } });
        storage.getState().applySettings(settings, 2);
        const putBack = 'machine-storage-trash-e-lost-put-back';
        const alert = modal.current!.spies.alert;
        alert.mockClear();
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(putBack)).not.toBeNull()); });
        await act(async () => { screen.pressByTestId(putBack); });
        expect(screen.findByTestId(putBack)?.props.disabled).toBe(true);
        expect(alert).not.toHaveBeenCalled();
        await act(async () => { lost.reject(new RpcError('Connection closed', 'rpc_unreachable')); });
        await vi.waitFor(() => expect(alert).toHaveBeenLastCalledWith(t('machineStorage.page.putBack'), t('machineStorage.review.applyFailed')));
        await vi.waitFor(() => expect(screen.findByTestId(putBack)?.props.disabled).toBeFalsy());

        await act(async () => { screen.pressByTestId('machine-storage-trash-empty-all'); });
        await vi.waitFor(() => expect(alert).toHaveBeenLastCalledWith(t('machineStorage.pile.emptyNow'), t('machineStorage.review.applyFailed')));
    });

    it('tells one count story when the check keeps an item where it is: title, sections and action agree', async () => {
        const pile = [resolved({ itemId: 'wt-a', path: '/Users/leeroy/dev/happier/.dev/worktree/a' }),
            resolved({ itemId: 'wt-b', path: '/Users/leeroy/dev/happier/.dev/worktree/b' }),
            resolved({ itemId: 'wt-delete', path: '/Users/leeroy/dev/happier/.dev/worktree/delete-only' })];
        const { screen } = await mount({ id: 'storage' }, {}, (rpc) => {
            switch (rpc.method) {
                case RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET: return { ...SUMMARY, pile: { count: 3, freesBytes: 3 * GB, droppedSinceLastView: [] } };
                case RPC_METHODS.DAEMON_STORAGE_PILE_GET: return { revision: 2, items: pile, summary: { count: 3, freesBytes: 3 * GB, droppedSinceLastView: [] } };
                case RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK: return {
                    items: [
                        { ref: pile[0], title: 'Merged clean worktree', expect: 'expect-a', verdict: 'safe', reason: { code: 'merged_clean' }, size: size(2 * GB), absorbs: [] },
                        { ref: pile[2], title: 'Delete-only worktree', expect: 'expect-delete', verdict: 'safe', reason: { code: 'merged_clean' }, size: size(GB), absorbs: [], trashAvailable: false },
                    ],
                    staying: [{ item: { itemId: 'wt-b', path: pile[1]!.path, title: 'Worktree with a running session' }, reason: { code: 'in_use' } }],
                    countedOnceBytes: 0, totalFreesBytes: 3 * GB, trashVolumes: [{ volumeId: 'mac', trashAvailable: true }] };
                default: return undefined;
            }
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull()); });
        await act(async () => { screen.pressByTestId('machine-storage-pile-review'); });
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        const setChrome = vi.fn();
        const Sheet = shown.component;
        const sheet = await renderScreen(<Sheet {...shown.props} onClose={vi.fn()} setChrome={setChrome} />);
        await act(async () => { await vi.waitFor(() => expect(sheet.findByTestId('machine-storage-review-row-wt-a')).not.toBeNull()); });
        const text = () => sheet.getTextContent();
        expect.soft(setChrome.mock.calls.at(-1)?.[0]).toMatchObject({ title: 'Review 1 of 3 items' });
        expect.soft(text()).toContain('Going · 1');
        expect.soft(text()).toContain('Staying where it is · 2');
        expect.soft(text()).toMatch(/Going · 1[\s\S]*Merged clean worktree[\s\S]*Staying where it is · 2[\s\S]*Delete-only worktree/);
        expect.soft(text()).toContain(t('machineStorage.review.deleteOnly'));
        expect.soft(text()).toContain('Worktree with a running session');

        await sheet.pressByTestIdAsync('machine-storage-review-row-wt-a');
        expect.soft(text()).not.toContain('Going ·');
        expect.soft(text()).toContain('Staying where it is · 3');
        expect.soft(text()).toContain(t('machineStorage.review.notSelected'));
        expect.soft(text()).not.toContain(t('machineStorage.review.whereTrashNote', { days: 7 }));

        await sheet.pressByTestIdAsync('machine-storage-review-mode:delete');
        expect.soft(text()).toContain('Going · 1');
        expect.soft(text()).toMatch(/Going · 1[\s\S]*Delete-only worktree[\s\S]*Staying where it is · 2[\s\S]*Merged clean worktree/);
        expect.soft(text()).toContain(t('machineStorage.review.whereDeleteNote'));
    });

    it('starts a Keep row unticked in Review (a Safe-collected folder found in use) and takes it only after an explicit tick', async () => {
        const pile = [resolved({ itemId: 'tmp-held', path: '/tmp/happier-1000/held' }), resolved({ itemId: 'cache', path: '/Users/leeroy/cache' }),
            resolved({ itemId: 'synced', path: '/Users/leeroy/Dropbox/cache' }), resolved({ itemId: 'system', path: '/System' }),
            resolved({ itemId: 'unknown', path: '/Users/leeroy/unknown' })];
        const moved: unknown[] = [];
        const { screen } = await mount({ id: 'storage' }, {}, (rpc) => {
            switch (rpc.method) {
                case RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET: return { ...SUMMARY, pile: { count: 2, freesBytes: 2 * GB, droppedSinceLastView: [] } };
                case RPC_METHODS.DAEMON_STORAGE_PILE_GET: return { revision: 2, items: pile, summary: { count: 2, freesBytes: 2 * GB, droppedSinceLastView: [] } };
                case RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK: return {
                    items: [{ ref: pile[0], expect: 'expect-held', verdict: 'keep', reason: { code: 'in_use', detail: { path: pile[0]!.path } },
                        loses: [{ code: 'in_use', detail: { path: pile[0]!.path } }], size: size(GB), absorbs: [] },
                    { ref: pile[1], expect: 'expect-cache', verdict: 'safe', reason: { code: 'rebuilds' }, size: size(GB), absorbs: [] },
                    { ref: pile[2], expect: 'expect-synced', verdict: 'caution', reason: { code: 'not_rebuildable', detail: { cloudSynced: true } }, size: size(GB), absorbs: [] },
                    { ref: pile[3], expect: 'expect-system', verdict: 'forbidden', reason: { code: 'system' }, size: size(GB), absorbs: [] },
                    { ref: pile[4], expect: 'expect-unknown', verdict: 'check', reason: { code: 'facts_unavailable' }, size: size(GB), absorbs: [] }],
                    staying: [], countedOnceBytes: 0, totalFreesBytes: 2 * GB, trashVolumes: [{ volumeId: 'mac', trashAvailable: true }] };
                case RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE:
                    moved.push(...((rpc.payload?.items ?? []) as Array<{ ref: { itemId: string } }>).map(entry => entry.ref.itemId));
                    return { batchId: 'batch', mode: 'trash', inTrashBytes: 2 * GB, freedBytes: 0,
                        outcomes: ((rpc.payload?.items ?? []) as Array<{ ref: { itemId: string } }>).map(entry => ({ itemId: entry.ref.itemId, status: 'moved' })) };
                default: return undefined;
            }
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull()); });
        await act(async () => { screen.pressByTestId('machine-storage-pile-review'); });
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        const close = vi.fn();
        const Sheet = shown.component;
        const sheet = await renderScreen(<Sheet {...shown.props} onClose={close} />);
        await act(async () => { await vi.waitFor(() => expect(sheet.findByTestId('machine-storage-review-row-tmp-held')).not.toBeNull()); });
        const checked = (itemId: string) => sheet.findByTestId(`machine-storage-review-row-${itemId}`)?.props.accessibilityState?.checked;
        expect(checked('tmp-held')).toBe(false);
        expect(checked('cache')).toBe(true);
        expect(checked('synced')).toBe(false);
        expect(checked('unknown')).toBe(false);
        expect(sheet.findByTestId('machine-storage-review-row-system')).toBeNull();
        expect(sheet.findByTestId('machine-storage-review-staying-system')).not.toBeNull();
        expect(sheet.getTextContent()).toContain(t('machineStorage.review.moveToTrash', { count: 1 }));
        expect(screen.getTextContent()).toContain(t('machineStorage.pile.frees', { amount: formatMachineBytes(GB, 'storage') }));
        await act(async () => { sheet.pressByTestId('machine-storage-review-row-cache'); });
        expect(sheet.findByTestId('machine-storage-review-confirm')?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain(t('machineStorage.pile.frees', { amount: formatMachineBytes(0, 'storage') }));
        await act(async () => { sheet.pressByTestId('machine-storage-review-row-tmp-held'); });
        expect(checked('tmp-held')).toBe(true);
        expect(screen.getTextContent()).toContain(t('machineStorage.pile.frees', { amount: formatMachineBytes(GB, 'storage') }));
        await act(async () => { sheet.pressByTestId('machine-storage-review-confirm'); });
        await act(async () => { await vi.waitFor(() => expect(close).toHaveBeenCalled()); });
        expect(moved).toEqual(['tmp-held']);
    });

    it.each([
        ['removes it after the one question', []],
        ['leaves it when the sheet is cancelled meanwhile', 'cancelled'],
        ['pauses Delete now when the file is replaced at the same path', 'replaced'],
        ['asks again when more would be lost than was shown', [{ code: 'changed_files', detail: { count: 3 } }]],
    ] as const)('stops the session holding an in-use worktree and %s (R42.1)', async (_name, meanwhile) => {
        const cancelled = meanwhile === 'cancelled';
        const replaced = meanwhile === 'replaced';
        const foundAfterStop = cancelled || replaced ? [] : meanwhile;
        const asksAgain = foundAfterStop.length > 0;
        const path = '/Users/leeroy/dev/happier/.dev/worktree/live';
        const pile = [resolved({ itemId: 'wt-live', path }), resolved({ itemId: 'wt-kept', path: `${path}-kept` })];
        const order: string[] = [];
        let stopped = false;
        let holderMetadata: Awaited<ReturnType<typeof holdingSession>> | undefined;
        const { screen, serverId } = await mount({ id: 'storage' }, {}, (rpc) => {
            const input = rpc.payload ?? {};
            switch (rpc.method) {
                case RPC_METHODS.STOP_SESSION:
                    expect(holderMetadata?.writes).toEqual([]);
                    order.push(`stop:${String(input.sessionId)}`);
                    stopped = true;
                    return { status: 'stopped' };
                case RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET: return { ...SUMMARY, pile: { count: 2, freesBytes: 4 * GB, droppedSinceLastView: [] } };
                case RPC_METHODS.DAEMON_STORAGE_PILE_GET: return { revision: 2, items: pile, summary: { count: 2, freesBytes: 4 * GB, droppedSinceLastView: [] } };
                case RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK:
                    if (stopped) order.push('check-stopped');
                    return {
                    items: [{ ref: stopped && replaced ? { ...pile[0], identity: { ...pile[0]!.identity, ino: 'replacement' } } : pile[0],
                        expect: stopped ? 'expect-stopped' : 'expect-live', verdict: stopped && !asksAgain ? 'safe' : 'keep',
                        reason: stopped ? foundAfterStop[0] ?? { code: 'stopped' } : { code: 'in_use', detail: { sessionId: 'sess-1' } },
                        loses: stopped ? foundAfterStop : [{ code: 'in_use', detail: { sessionId: 'sess-1' } }], size: size(2 * GB), absorbs: [] },
                        { ref: pile[1], expect: 'expect-kept', verdict: 'safe', reason: { code: 'stopped' }, size: size(2 * GB), absorbs: [] }],
                    staying: [], countedOnceBytes: 0, totalFreesBytes: 4 * GB, trashVolumes: [{ volumeId: 'mac', trashAvailable: true }] };
                case RPC_METHODS.DAEMON_STORAGE_DELETE_NOW:
                    order.push('delete');
                    return { batchId: 'batch-replaced', mode: 'delete', inTrashBytes: 0, freedBytes: 2 * GB, outcomes: [{ itemId: 'wt-live', status: 'deleted' }] };
                case RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE:
                    expect(input.items).toMatchObject([{ ref: { itemId: 'wt-live' }, expect: 'expect-stopped' }]);
                    expect(input.items).toHaveLength(1);
                    order.push('move');
                    return { batchId: 'batch-live', mode: 'trash', inTrashBytes: 2 * GB, freedBytes: 0,
                        outcomes: (input.items as Array<{ ref: { itemId: string } }>).map(entry => ({ itemId: entry.ref.itemId, status: 'moved' })) };
                default: return undefined;
            }
        });
        holderMetadata = await holdingSession(serverId);
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull()); });
        await act(async () => { screen.pressByTestId('machine-storage-pile-review'); });
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        const close = vi.fn();
        const Sheet = shown.component;
        const sheet = await renderScreen(<Sheet {...shown.props} onClose={close} />);
        await act(async () => { await vi.waitFor(() => expect(sheet.findByTestId('machine-storage-review-row-wt-live')).not.toBeNull()); });
        expect(sheet.findByTestId('machine-storage-review-row-wt-live')?.props.accessibilityLabel).toContain('Keep my release session');
        // Keep starts unticked (AGW-6); the person ticks it and unticks the Safe neighbour.
        expect(sheet.getTextContent()).not.toContain('Stop the session and remove');
        await act(async () => { sheet.pressByTestId('machine-storage-review-row-wt-live'); });
        expect(sheet.getTextContent()).toContain('Stop the session and remove');
        await act(async () => { sheet.pressByTestId('machine-storage-review-row-wt-kept'); });
        if (replaced) await act(async () => { sheet.pressByTestId('machine-storage-review-mode:delete'); });
        await act(async () => {
            sheet.pressByTestId('machine-storage-review-confirm');
            if (cancelled) sheet.pressByTestId('machine-storage-review-cancel');
        });
        if (cancelled) {
            await vi.waitFor(async () => { await act(async () => {}); expect(order).toEqual(['stop:sess-1', 'check-stopped']); });
            await act(async () => {});
            expect(order).toEqual(['stop:sess-1', 'check-stopped']);
            return;
        }
        if (replaced) {
            expect(order).toEqual(['stop:sess-1', 'check-stopped']);
            expect(close).not.toHaveBeenCalled();
            expect(sheet.findByTestId('machine-storage-review-cancel')).not.toBeNull();
            return;
        }
        if (asksAgain) {
            await vi.waitFor(async () => { await act(async () => {}); expect(sheet.getTextContent()).toContain('3 files with changes'); });
            expect(order).toEqual(['stop:sess-1', 'check-stopped']);
            expect(close).not.toHaveBeenCalled();
            await act(async () => { sheet.pressByTestId('machine-storage-review-confirm'); });
        }
        await act(async () => { await vi.waitFor(() => expect(close).toHaveBeenCalled()); });
        expect(order).toEqual(['stop:sess-1', 'check-stopped', 'move']);
        expect(resolveSessionAutoResumeAdmissionV1({ metadata: readSessionOwnerMetadataView(storage.getState().sessions['sess-1']),
            archivedAt: null, authorityAvailable: true, machineAvailable: true })).toBe('eligible');
    });

    it('keeps an in-use worktree when its session does not stop, without rewriting its resume policy', async () => {
        const path = '/Users/leeroy/dev/happier/.dev/worktree/live';
        const pile = [resolved({ itemId: 'wt-live', path })];
        const calls: Rpc[] = [];
        const { screen, serverId } = await mount({ id: 'storage' }, {}, (rpc) => {
            calls.push(rpc);
            switch (rpc.method) {
                case RPC_METHODS.STOP_SESSION: return { status: 'incomplete', reason: 'runner_exit_timeout' };
                case RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET: return { ...SUMMARY, pile: { count: 1, freesBytes: 2 * GB, droppedSinceLastView: [] } };
                case RPC_METHODS.DAEMON_STORAGE_PILE_GET: return { revision: 2, items: pile, summary: { count: 1, freesBytes: 2 * GB, droppedSinceLastView: [] } };
                case RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK: return {
                    items: [{ ref: pile[0], expect: 'expect-live', verdict: 'keep', reason: { code: 'in_use', detail: { sessionId: 'sess-1' } },
                        size: size(2 * GB), absorbs: [] }],
                    staying: [], countedOnceBytes: 0, totalFreesBytes: 2 * GB, trashVolumes: [{ volumeId: 'mac', trashAvailable: true }] };
                default: return undefined;
            }
        });
        const holderMetadata = await holdingSession(serverId);
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull()); });
        await act(async () => { screen.pressByTestId('machine-storage-pile-review'); });
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as { component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown> };
        const close = vi.fn();
        const Sheet = shown.component;
        const sheet = await renderScreen(<Sheet {...shown.props} onClose={close} />);
        await act(async () => { await vi.waitFor(() => expect(sheet.findByTestId('machine-storage-review-row-wt-live')).not.toBeNull()); });
        await act(async () => { sheet.pressByTestId('machine-storage-review-row-wt-live'); });
        await act(async () => { sheet.pressByTestId('machine-storage-review-confirm'); });
        await vi.waitFor(async () => { await act(async () => {}); expect(sheet.getTextContent()).toContain('The session didn’t stop'); });
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        expect(sheet.root.findAllByType(SurfaceStateCard).map(card => card.props.diagnosticCode)).toContain('session_stop_failed');
        expect(holderMetadata.writes).toEqual([]);
        expect(calls.filter(call => call.method === RPC_METHODS.STOP_SESSION)).toHaveLength(1);
        expect(calls.some(call => call.method === RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE)).toBe(false);
        expect(close).not.toHaveBeenCalled();
    });

    it.each(['check', 'apply'] as const)('carries the typed pile %s refusal to the review sheet', async (stage) => {
        const ref = resolved({ itemId: 'pnpm', path: CACHES.items[1]!.path });
        const pile = { count: 1, freesBytes: 2 * GB, droppedSinceLastView: [] };
        const { screen } = await mount({ id: 'storage' }, {}, (rpc) => {
            switch (rpc.method) {
                case RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET:
                    return { ...SUMMARY, pile };
                case RPC_METHODS.DAEMON_STORAGE_PILE_GET:
                    return { revision: 2, items: [ref], summary: pile };
                case RPC_METHODS.DAEMON_STORAGE_ITEMS_CHECK:
                    if (stage === 'check') throw new RpcError('Storage policy is unavailable', 'policy_unavailable');
                    return { items: [{ ref, expect: 'expect-pnpm', verdict: 'safe', reason: { code: 'downloads_again' },
                        size: size(2 * GB), absorbs: [] }], staying: [], countedOnceBytes: 0, totalFreesBytes: 2 * GB,
                        trashVolumes: [{ volumeId: 'mac', trashAvailable: true }] };
                case RPC_METHODS.DAEMON_STORAGE_TRASH_MOVE:
                    return { ok: false, errorCode: 'project_setup_step_failed', error: 'Cleanup failed',
                        details: { kind: 'finiteCommand', phase: 'teardown', step: 0, exitCode: 7, signal: null } };
                default:
                    return undefined;
            }
        });
        await vi.waitFor(() => expect(screen.findByTestId('machine-storage-pile-review')).not.toBeNull());
        await act(async () => { screen.pressByTestId('machine-storage-pile-review'); });
        const shown = modal.current!.spies.show.mock.calls.at(-1)?.[0] as {
            component: React.ComponentType<Record<string, unknown>>; props: Record<string, unknown>;
        };
        const close = vi.fn();
        const sheet = await renderScreen(<shown.component {...shown.props} onClose={close} />);
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        if (stage === 'apply') {
            await vi.waitFor(() => expect(sheet.findByTestId('machine-storage-review-confirm')).not.toBeNull());
            await act(async () => { sheet.pressByTestId('machine-storage-review-confirm'); });
        }
        expect(close).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(sheet.root.findAllByType(SurfaceStateCard)
            .map(card => card.props.diagnosticCode)).toContain(stage === 'check' ? 'policy_unavailable' : 'project_setup_step_failed'));
    });

    it('lists a scanned folder in the whole-disk table with its honest marks and draws the same level as a Map', async () => {
        const node = (nodeId: string, parentId: string, bytes: number, extra: Record<string, unknown> = {}) => ({ nodeId, parentId, name: nodeId.split('/').pop(),
            kind: 'folder', size: size(bytes), logicalBytes: bytes, items: 12, changedAt: 1, deltaSincePrevious: 0,
            verdict: 'safe', collectable: true, flags: { happier: false, protection: 'none', atLeast: false, inUse: false }, childCount: 0, ...extra });
        const scan = { scanId: 'scan-1', target: { volumeId: 'mac' }, status: 'complete', progress: { sizedBytes: 582 * GB, usedBytes: 582 * GB, items: 10 },
            startedAt: 1, finishedAt: 2, previousScanAt: Date.UTC(2026, 9, 7), unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'granted', binary: { name: 'happier-support', path: '/x' } } };
        const scanned = { ...SUMMARY, wholeDisk: { enabled: true, scans: [scan] } };
        const answer = (rpc: Rpc) => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return scanned;
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: scan, coverage: [], nodes: [
                node('/Users', '/', 318 * GB), node('/Applications', '/', 86 * GB),
                node('/System', '/', 62 * GB, { verdict: 'forbidden', collectable: false, flags: { happier: false, protection: 'forbidden', atLeast: false, inUse: false } }),
                node('/Volumes/Work', '/', 0, { kind: 'mount' }),
            ] };
            return undefined;
        };
        const { screen } = await mount({ id: 'storage', view: 'disk' }, {}, answer);
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-list')).not.toBeNull()); });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain('Applications')); });
        const text = screen.getTextContent();
        expect(text.indexOf('Users')).toBeLessThan(text.indexOf('Applications'));
        expect(text).toContain('Protected folder · you can look inside');
        expect(text).toContain('Another disk');
        expect(screen.findByTestId('machine-storage-disk-/Users-collect')).not.toBeNull();
        expect(screen.findByTestId('machine-storage-disk-/System-collect')).toBeNull();
        expect(text).toContain('Scanned');
        // Map is a picture of the same level above the list; the choice is remembered on this device.
        expect(screen.findByTestId('machine-storage-disk-map')).toBeNull();
        await act(async () => { screen.pressByTestId('machine-storage-disk-shape:map'); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-map')).not.toBeNull()); });
        expect(screen.findByTestId('machine-storage-disk-list')).not.toBeNull();
        const scanReads = transport.rpc.mock.calls.map(call => call[0] as Rpc).filter(call => call.method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET);
        expect(scanReads.at(-1)?.payload).toMatchObject({ view: { tab: 'folders', depth: 2 } });
        // Large files is a list only: the List · Map · Rings switch leaves rather than sitting disabled (lab MX).
        const large = await mount({ id: 'storage', view: 'disk', files: 'large' }, {}, answer);
        await act(async () => { await vi.waitFor(() => expect(large.screen.findByTestId('machine-storage-disk-files:large')).not.toBeNull()); });
        expect(large.screen.findByTestId('machine-storage-disk-shape:map')).toBeNull();
        // A phone keeps the list (STO-20): laid out at phone width, the view drops the switch.
        const phone = await mount({ id: 'storage', view: 'disk' }, {}, answer);
        await act(async () => { await vi.waitFor(() => expect(phone.screen.findByTestId('machine-storage-disk-shape:map')).not.toBeNull()); });
        const disk = phone.screen.root.find((entry) => entry.props.testID === 'machine-storage-disk' && typeof entry.type === 'string');
        await act(async () => { disk.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 358, height: 800 } } }); });
        expect(phone.screen.findByTestId('machine-storage-disk-shape:map')).toBeNull();
        // The phone's list row still says each folder's size, as the lab's phone rows do (lab `rs` Mp).
        await act(async () => { await vi.waitFor(() => expect(phone.screen.getTextContent()).toContain('318 GB')); });
        // Opening a part keeps the chart drawn while the next level is read, so the drill can morph (lab MU).
        const drill = await mount({ id: 'storage', view: 'disk' }, {}, (rpc) => {
            const view = (rpc.payload as { view?: { nodeId?: string } } | undefined)?.view;
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET && view?.nodeId === '/Users') return new Promise(() => {});
            return answer(rpc);
        }, true);
        await act(async () => { await vi.waitFor(() => expect(drill.screen.findByTestId('machine-storage-disk-shape:rings')).not.toBeNull()); });
        await act(async () => { drill.screen.pressByTestId('machine-storage-disk-shape:rings'); });
        await act(async () => { await vi.waitFor(() => expect(drill.screen.findByTestId('machine-storage-disk-rings')).not.toBeNull()); });
        await act(async () => { drill.screen.pressByTestId('machine-storage-disk-row-/Users'); });
        await act(async () => { await vi.waitFor(() => expect(transport.rpc.mock.calls.some(call =>
            (call[0] as Rpc).method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET
            && ((call[0] as Rpc).payload as { view?: { nodeId?: string } } | undefined)?.view?.nodeId === '/Users')).toBe(true)); });
        expect(drill.screen.findByTestId('machine-storage-disk-rings')).not.toBeNull();
    });

    it('says a lower bound once on a phone row and gives an unsized folded row no figure', async () => {
        const node = (nodeId: string, bytes: number, extra: Record<string, unknown> = {}) => ({ nodeId, parentId: '/', name: nodeId.split('/').pop(),
            kind: 'folder', size: size(bytes), logicalBytes: bytes, items: 12, changedAt: 1,
            verdict: 'safe', collectable: true, flags: { happier: false, protection: 'none', atLeast: false, inUse: false }, childCount: 0, ...extra });
        const scan = { scanId: 'scan-2', target: { volumeId: 'mac' }, status: 'complete', progress: { sizedBytes: 5 * GB, usedBytes: 5 * GB, items: 10 },
            startedAt: 1, finishedAt: 2, unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'granted', binary: { name: 'happier-support', path: '/x' } } };
        const answer = (rpc: Rpc) => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [scan] } };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: scan, coverage: [], nodes: [
                node('/yarn', 4 * GB, { verdict: 'safe', collectable: true, flags: { happier: false, protection: 'none', atLeast: true, inUse: false } }),
                node('/small', 0, { kind: 'small-items', items: 3, verdict: 'safe', collectable: true, flags: { happier: false, protection: 'none', atLeast: true, inUse: false } }),
            ] };
            return undefined;
        };
        const phone = await mount({ id: 'storage', view: 'disk' }, {}, answer);
        await act(async () => { await vi.waitFor(() => expect(phone.screen.findByTestId('machine-storage-disk-shape:map')).not.toBeNull()); });
        const disk = phone.screen.root.find((entry) => entry.props.testID === 'machine-storage-disk' && typeof entry.type === 'string');
        await act(async () => { disk.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 358, height: 800 } } }); });
        await act(async () => { await vi.waitFor(() => expect(phone.screen.getTextContent()).toContain('≥ 4')); });
        const text = phone.screen.getTextContent();
        expect(text).not.toContain('at least this much');
        expect(text).toContain('3 small items');
        expect(text).not.toContain('≥ 0');
        // The table keeps the words beside its figure.
        const table = await mount({ id: 'storage', view: 'disk' }, {}, answer);
        await act(async () => { await vi.waitFor(() => expect(table.screen.getTextContent()).toContain('at least this much')); });
    });

    it('names a folder scan’s target in the path before its first page arrives, with no whole-disk figure', async () => {
        const folder = '/Users/leeroy/.cache';
        const stopped: DiskScanStateV1 = { scanId: 'folder-scan', target: { folderPath: folder }, status: 'interrupted', startedAt: 3,
            progress: { sizedBytes: 2 * GB, items: 9 },
            unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'happier-support', path: '/x' } } };
        const pages: ReturnType<typeof createDeferred<unknown>>[] = [];
        const { screen } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...machine().metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [stopped] } };
            if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) {
                const pending = createDeferred<unknown>();
                pages.push(pending);
                return pending.promise;
            }
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            return undefined;
        });
        await vi.waitFor(async () => { await act(async () => {}); expect(pages.length).toBeGreaterThan(0); });
        const path = screen.findByTestId('machine-storage-disk-path')!;
        expect(path.findAll(node => node.children.includes('.cache'))).not.toHaveLength(0);
        expect(screen.getTextContent()).not.toContain(t('machineStorage.disk.volumeMeta', {
            used: formatMachineBytes(994 * GB - 412 * GB, 'storage'), total: formatMachineBytes(994 * GB, 'storage') }));
    });
    it('says which scan stopped and offers only Resume, never a "Scanned" age for a scan that didn’t finish', async () => {
        const stopped: DiskScanStateV1 = { scanId: 'folder-scan', target: { folderPath: '/Users/leeroy/.cache' }, status: 'interrupted', startedAt: 3, finishedAt: 4,
            progress: { sizedBytes: 2 * GB, usedBytes: 0, items: 9 },
            unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'happier-support', path: '/x' } } };
        const { screen } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...machine().metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [stopped] } };
            if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: stopped, coverage: [], nodes: [] };
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-stopped')).not.toBeNull()); });
        const text = screen.getTextContent();
        expect(text).toContain('.cache didn’t finish.');
        expect(text).not.toContain('whole-disk');
        expect(screen.findByTestId('machine-storage-scan-freshness')).toBeNull();
    });
    it('says a scanned folder could not be read, with Try again, instead of calling it empty', async () => {
        const scan: DiskScanStateV1 = { scanId: 'folder-scan', target: { folderPath: '/Users/leeroy/.cache' }, status: 'complete', startedAt: 3, finishedAt: 4,
            progress: { sizedBytes: 2 * GB, usedBytes: 0, items: 9 },
            unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'happier-support', path: '/x' } } };
        // A failed read, and a read the Machine answers without the scan the summary lists (it no longer knows it).
        for (const read of [() => Promise.reject(new Error('no answer')), () => ({ state: null, nodes: [], coverage: [] })]) {
            const { screen } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...machine().metadata!,
                resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, ({ method }) => {
                if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [scan] } };
                if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return read();
                if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
                return undefined;
            });
            await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-disk-list-unreadable')).not.toBeNull(); });
            expect(screen.getTextContent()).not.toContain(t('machineStorage.disk.emptyLevel'));
        }
    });
    it('identifies the selected scan folder and its own allocation in List, Map and Rings', async () => {
        const folder = '/Users/leeroy/Development/archive';
        const scan = { scanId: 'folder-scan', target: { folderPath: folder }, status: 'complete',
            progress: { sizedBytes: 2 * GB, usedBytes: 582 * GB, items: 2 }, startedAt: 3, finishedAt: 4,
            unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'happier-support', path: '/x' } } };
        const previousVolumeScan = { ...scan, scanId: 'previous-volume-scan', target: { volumeId: 'mac' }, startedAt: 1 };
        const diskNode = (nodeId: string, parentId: string, bytes: number) => ({ nodeId, parentId,
            name: nodeId.split('/').pop()!, kind: 'folder', size: size(bytes), logicalBytes: bytes,
            items: 2, changedAt: 1, verdict: 'safe', collectable: true, flags: { happier: false, protection: 'none', atLeast: false, inUse: false }, childCount: 1 });
        const { screen } = await mount({ id: 'storage', view: 'disk' }, {}, ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [
                previousVolumeScan, scan,
            ] } };
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET && payload?.scanId === previousVolumeScan.scanId) return { state: previousVolumeScan, coverage: [], nodes: [] };
            if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: scan, coverage: [{ path: folder, scannedAt: 4, complete: true }],
                root: diskNode(folder, '/Users/leeroy/Development', 2 * GB), nodes: [diskNode(`${folder}/build`, folder, 2 * GB)] };
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-list')).not.toBeNull()); });
        for (const shape of ['list', 'map', 'rings']) {
            await act(async () => { screen.pressByTestId(`machine-storage-disk-shape:${shape}`); });
            await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain('archive holds 2 GB')); });
            const path = screen.findByTestId('machine-storage-disk-path')!;
            expect(path.findAll(node => node.children.includes('archive'))).not.toHaveLength(0);
            expect(screen.getTextContent()).toContain('2 GB');
            expect(screen.findByTestId(`machine-storage-disk-row-${folder}`)).toBeNull();
            expect(screen.findByTestId(`machine-storage-disk-row-${folder}/build`)).not.toBeNull();
        }
    });

    it('collects a whole-disk Keep folder by served reference without a removal confirmation', async () => {
        const scan = { scanId: 'scan-1', target: { volumeId: 'mac' }, status: 'complete', progress: { sizedBytes: 582 * GB, usedBytes: 582 * GB, items: 10 },
            startedAt: 1, finishedAt: 2, unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'granted', binary: { name: 'happier-support', path: '/x' } } };
        const projects = { nodeId: '/Users/leeroy/projects', parentId: '/', name: 'projects', kind: 'folder', size: size(40 * GB), logicalBytes: 40 * GB,
            items: 12, changedAt: 1, verdict: 'keep', collectable: true, flags: { happier: false, protection: 'keep', atLeast: false, inUse: false }, childCount: 0,
            reason: { code: 'contains', detail: { what: 'main_checkout' } }, loses: [{ code: 'changed_files', detail: { count: 3 } }] };
        const sets: Rpc[] = [];
        const { screen } = await mount({ id: 'storage', view: 'disk' }, {}, (rpc) => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [scan] } };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: scan, coverage: [], nodes: [projects] };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_SET) {
                sets.push(rpc);
                return { revision: 2, items: [resolved({ itemId: projects.nodeId, path: projects.nodeId })], summary: { count: 1, freesBytes: 40 * GB, droppedSinceLastView: [] } };
            }
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-list')).not.toBeNull()); });
        await act(async () => { await vi.waitFor(() => expect(screen.getTextContent()).toContain('projects')); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-/Users/leeroy/projects-collect')).not.toBeNull()); });
        modal.current!.spies.confirm.mockClear();
        await act(async () => { screen.pressByTestId('machine-storage-disk-/Users/leeroy/projects-collect'); });
        expect(modal.current!.spies.confirm).not.toHaveBeenCalled();
        await act(async () => { await vi.waitFor(() => expect(sets).toHaveLength(1)); });
        expect(sets[0]!.payload!.add).toEqual([{ itemId: '/Users/leeroy/projects', path: '/Users/leeroy/projects' }]);
    });

    it('after a move to Trash, says what comes back when the Trash empties instead of what can go (lab RD)', async () => {
        const moved = { ...SUMMARY, trash: { count: 6, allocatedBytes: 34.5 * GB, emptiesNextAt: Date.UTC(2026, 9, 17, 12) },
            volumes: SUMMARY.volumes.map((volume, index) => index === 0 ? { ...volume, trashBytes: 34.5 * GB, trashFreesBytes: 34.5 * GB } : volume) };
        const { screen } = await mount({ id: 'storage' }, {}, (rpc) => rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET ? moved : undefined);
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-sentence')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain('34.5 GB more comes back when the Trash empties on');
        expect(screen.getTextContent()).toContain('In the Trash');
    });

    it('invites a scan of the whole disk until the machine has one', async () => {
        const { screen } = await mount({ id: 'storage', view: 'disk' });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-invite')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain('See everything on Macintosh HD');
        expect(screen.getTextContent()).toContain('Scan Macintosh HD');
        // The disk's sentence leads the Whole disk tab as it leads Happier's (lab `rs` MS 1).
        expect(screen.findByTestId('machine-storage-sentence')).not.toBeNull();
    });

    it('offers the home folder beside Choose a folder and starts the same daemon scan on it', async () => {
        const calls: Rpc[] = [];
        const base = machine();
        const { screen } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...base.metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, (rpc) => {
            calls.push(rpc);
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-shortcut-0')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain('/Users/leeroy');
        await act(async () => { screen.pressByTestId('machine-storage-disk-shortcut-0'); });
        await act(async () => { await vi.waitFor(() => expect(calls.some(call => call.method === RPC_METHODS.DAEMON_STORAGE_SCAN_START)).toBe(true)); });
        expect(calls.find(call => call.method === RPC_METHODS.DAEMON_STORAGE_SCAN_START)?.payload).toMatchObject({ target: { folderPath: '/Users/leeroy' } });
    });

    it.each(['complete', 'cancelled'] as const)('keeps Choose a folder and the shortcuts reachable on a %s scan, and starts the new target', async status => {
        const scan = DiskScanStateV1Schema.parse({ scanId: 'retained', target: { folderPath: '/Users/leeroy/old' }, status, startedAt: 1, finishedAt: 2,
            progress: { sizedBytes: 4096, items: 3 }, unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'fixture', path: '/fixture' } } });
        const starts: Rpc[] = [];
        folderChooser.open.mockResolvedValueOnce('/Users/leeroy/other');
        const base = machine();
        const { screen } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...base.metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, (rpc) => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [scan] } };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: scan, coverage: [], nodes: [] };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_START) { starts.push(rpc); return { ...scan, scanId: 'next', target: rpc.payload?.target }; }
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-folder')).not.toBeNull()); });
        // The first-scan invitation is gone; the entry points stay because the page can still start a scan.
        expect(screen.findByTestId('machine-storage-disk-invite')).toBeNull();
        await act(async () => { screen.pressByTestId('machine-storage-disk-folder'); });
        await act(async () => { await vi.waitFor(() => expect(starts).toHaveLength(1)); });
        expect(starts[0]!.payload).toMatchObject({ target: { folderPath: '/Users/leeroy/other' } });
        await act(async () => { screen.pressByTestId('machine-storage-disk-shortcut-0'); });
        await act(async () => { await vi.waitFor(() => expect(starts).toHaveLength(2)); });
        expect(starts[1]!.payload).toMatchObject({ target: { folderPath: '/Users/leeroy' } });
    });

    describe('Scan another folder follows the new scan (RV-A2-F1)', () => {
        const scanState = (extra: Record<string, unknown>) => DiskScanStateV1Schema.parse({ status: 'complete', startedAt: 1, finishedAt: 2,
            progress: { sizedBytes: 4096, items: 3 }, unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'fixture', path: '/fixture' } }, ...extra });
        const folder = (nodeId: string, parentId: string) => ({ nodeId, parentId, name: nodeId.split('/').pop(), kind: 'folder', size: size(4096), logicalBytes: 4096,
            items: 1, changedAt: 1, deltaSincePrevious: 0, verdict: 'safe', collectable: true, flags: { happier: false, protection: 'none', atLeast: false, inUse: false }, childCount: 0 });
        /** A daemon holding the scans it started: a read of a node answers only for the scan that has it. */
        function daemon(retained: DiskScanStateV1, nodesByScan: Readonly<Record<string, ReadonlyArray<ReturnType<typeof folder>>>>, refuse = false) {
            const scans = [retained];
            const reads: Array<{ scanId?: string; nodeId?: string }> = [];
            const starts: Rpc[] = [];
            const answer = (rpc: Rpc) => {
                if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans } };
                if (rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
                if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_START) {
                    starts.push(rpc);
                    if (refuse) return { ok: false, errorCode: 'storage_scan_unavailable', error: 'Scan unavailable' };
                    if (rpc.payload?.resume === true) {
                        const resumed = scanState({ ...retained, status: 'running', finishedAt: undefined });
                        scans[0] = resumed;
                        return resumed;
                    }
                    const started = scanState({ scanId: 'next', target: rpc.payload?.target, startedAt: 5, finishedAt: 6 });
                    scans.push(started);
                    return started;
                }
                if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) {
                    const payload = rpc.payload as { scanId?: string; view?: { nodeId?: string } };
                    const scanId = payload.scanId ?? '';
                    reads.push({ scanId, nodeId: payload.view?.nodeId });
                    const all = nodesByScan[scanId] ?? [];
                    const level = payload.view?.nodeId ? all.filter(node => node.parentId === payload.view?.nodeId) : all.filter(node => node.parentId === '/');
                    return { state: scans.find(scan => scan.scanId === scanId) ?? scans[0], coverage: [], nodes: level };
                }
                return undefined;
            };
            return { answer, reads, starts };
        }
        const enabled = () => ({ metadata: { ...machine().metadata!, resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } });
        const retainedFolder = scanState({ scanId: 'retained', target: { folderPath: '/Users/leeroy/old' } });


        it('offers only indexed folder-scan ancestors and reopens their children', async () => {
            const { HappierBreadcrumb } = await import('@happier-dev/plugin-ui/presentation');
            const path = '/Users/leeroy/old';
            const root = { ...folder(path, '/Users/leeroy'), childCount: 1 };
            const child = { ...folder(`${path}/docs`, path), childCount: 1 };
            const reads: Array<string | undefined> = [];
            const { screen } = await mount({ id: 'storage', view: 'disk' }, enabled(), rpc => {
                if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) {
                    return { ...SUMMARY, wholeDisk: { enabled: true, scans: [retainedFolder] } };
                }
                if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) {
                    const nodeId = (rpc.payload?.view as { nodeId?: string } | undefined)?.nodeId;
                    reads.push(nodeId);
                    return { state: retainedFolder, coverage: [], root: nodeId ? child : root, nodes: nodeId ? [] : [child] };
                }
            }, true);
            const crumbs = () => screen.findByType(HappierBreadcrumb).props.items as Array<{ label: string; onPress?: () => void }>;
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('docs'));
            expect(crumbs().map(crumb => crumb.label)).toEqual(['old']);
            expect(crumbs()[0]?.onPress).toBeUndefined();
            await screen.pressByTestIdAsync(`machine-storage-disk-row-${child.nodeId}`);
            await vi.waitFor(() => expect(crumbs().map(crumb => crumb.label)).toEqual(['old', 'docs']));
            await act(async () => { crumbs()[0]!.onPress!(); });
            await vi.waitFor(() => expect(crumbs().map(crumb => crumb.label)).toEqual(['old']));
            expect(screen.findByTestId(`machine-storage-disk-row-${child.nodeId}`)).not.toBeNull();
            expect([...new Set(reads)]).toEqual([undefined, child.nodeId]);
        });

        it.each([
            ['the folder picker', 'machine-storage-disk-folder'],
            ['a shortcut', 'machine-storage-disk-shortcut-0'],
        ])('shows the new scan\'s folders after %s starts it from a drilled folder', async (_label, control) => {
            const d = daemon(retainedFolder, {
                retained: [folder('/Users/leeroy/old/sub', '/')],
                next: [folder('/Users/leeroy/other/docs', '/')],
            });
            folderChooser.open.mockResolvedValueOnce('/Users/leeroy/other');
            const { screen } = await mount({ id: 'storage', view: 'disk', nodeId: '/Users/leeroy/old/sub' }, enabled(), d.answer, true);
            await act(async () => { await vi.waitFor(() => expect(screen.findByTestId(control)).not.toBeNull()); });
            await act(async () => { screen.pressByTestId(control); });
            await act(async () => { await vi.waitFor(() => expect(d.reads.some(read => read.scanId === 'next')).toBe(true)); });
            // The new scan is read from its own root, never from the folder the old scan was opened at.
            expect(d.reads.filter(read => read.scanId === 'next').every(read => read.nodeId === undefined)).toBe(true);
            await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-row-/Users/leeroy/other/docs')).not.toBeNull()); });
        });

        it.each([false, true])('starts a new scan for Check again (refused: %s)', async refuse => {
            const previous = scanState({ ...retainedFolder,
                unreadable: { counts: { permission: 1, os_private: 0, timeout: 0, io: 0 }, examples: [] },
                fullDiskAccess: { state: 'not_granted', binary: { name: 'fixture', path: '/fixture' } },
            });
            const d = daemon(previous, {}, refuse);
            const { screen } = await mount({ id: 'storage', view: 'disk' }, enabled(), d.answer, true);
            await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-recheck')).not.toBeNull());
            await act(async () => { screen.pressByTestId('machine-storage-disk-recheck'); });
            await vi.waitFor(() => expect(d.starts.map(start => start.payload?.target)).toEqual([previous.target]));
            await vi.waitFor(() => expect(Boolean(screen.findByTestId('machine-storage-disk-permission'))).toBe(refuse));
            if (refuse) {
                await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-start-failed')).not.toBeNull());
                expect(screen.getTextContent()).toContain(t('machineStorage.disk.startFailed.generic'));
            }
        });

        it('shows the new scan\'s folders after a folder is chosen from an explicitly selected volume', async () => {
            const volumeScan = scanState({ scanId: 'retained', target: { volumeId: 'work' } });
            const d = daemon(volumeScan, { retained: [folder('/Volumes/Work/media', '/')], next: [folder('/Users/leeroy/other/docs', '/')] });
            folderChooser.open.mockResolvedValueOnce('/Users/leeroy/other');
            const { screen } = await mount({ id: 'storage', view: 'disk', volumeId: 'work' }, enabled(), d.answer, true);
            await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-folder')).not.toBeNull()); });
            await act(async () => { screen.pressByTestId('machine-storage-disk-folder'); });
            await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-row-/Users/leeroy/other/docs')).not.toBeNull()); });
        });

        it('keeps the current address when the start is refused, and when the same scan is resumed', async () => {
            const refused = daemon(retainedFolder, { retained: [folder('/Users/leeroy/old/sub', '/')] }, true);
            folderChooser.open.mockResolvedValueOnce('/Users/leeroy/other');
            const first = await mount({ id: 'storage', view: 'disk', nodeId: '/Users/leeroy/old/sub' }, enabled(), refused.answer);
            await act(async () => { await vi.waitFor(() => expect(first.screen.findByTestId('machine-storage-disk-folder')).not.toBeNull()); });
            await act(async () => { first.screen.pressByTestId('machine-storage-disk-folder'); });
            await act(async () => { await vi.waitFor(() => expect(first.screen.findByTestId('machine-storage-disk-start-failed')).not.toBeNull()); });
            expect(first.setParams).not.toHaveBeenCalled();
            // An open page shares its answers with the next page of the same machine.
            await first.screen.unmount();
            // Resume continues the scan being looked at, so it stays where the person was.
            const stopped = scanState({ scanId: 'retained', target: { folderPath: '/Users/leeroy/old' }, status: 'cancelled' });
            const resumable = daemon(stopped, { retained: [folder('/Users/leeroy/old/sub', '/')] });
            const second = await mount({ id: 'storage', view: 'disk', nodeId: '/Users/leeroy/old/sub' }, enabled(), resumable.answer);
            await act(async () => { await vi.waitFor(() => expect(second.screen.findByTestId('machine-storage-disk-resume')).not.toBeNull()); });
            await act(async () => { second.screen.pressByTestId('machine-storage-disk-resume'); });
            await act(async () => { await vi.waitFor(() => expect(resumable.starts).toHaveLength(1)); });
            expect(resumable.starts[0]!.payload).toMatchObject({ target: stopped.target, resume: true });
            await act(async () => { await vi.waitFor(() => expect(resumable.reads.some(read => read.scanId === 'retained'
                && read.nodeId === '/Users/leeroy/old/sub')).toBe(true)); });
            expect(second.setParams).not.toHaveBeenCalled();
        });
    });

    it.each([[0, 'stoppedBodyNone'], [4096, 'stoppedBody']] as const)('says only that resuming continues when %i bytes were sized on a stopped scan (%s)', async (sizedBytes, key) => {
        const scan = DiskScanStateV1Schema.parse({ scanId: 'stopped', target: { folderPath: '/Users/leeroy/old' }, status: 'cancelled', startedAt: 1, finishedAt: 2,
            progress: { sizedBytes, items: 0 }, unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'fixture', path: '/fixture' } } });
        const base = machine();
        const { screen } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...base.metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, (rpc) => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [scan] } };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: scan, coverage: [], nodes: [] };
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-stopped')).not.toBeNull()); });
        const text = screen.getTextContent();
        expect(text).toContain(key === 'stoppedBody' ? t('machineStorage.disk.stoppedBody', { sized: formatMachineBytes(sizedBytes, 'storage') }) : t('machineStorage.disk.stoppedBodyNone'));
        // Nothing sized is no figure at all, never "The 0 B already sized".
        if (sizedBytes === 0) expect(text).not.toContain(formatMachineBytes(0, 'storage'));
    });

    it('keeps the entry points on a running scan but off: the machine scans one folder at a time', async () => {
        const scan = DiskScanStateV1Schema.parse({ scanId: 'retained', target: { folderPath: '/Users/leeroy/old' }, status: 'running', startedAt: 1,
            progress: { sizedBytes: 4096, items: 3 }, unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'fixture', path: '/fixture' } } });
        const starts: Rpc[] = [];
        const base = machine();
        const { screen } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...base.metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, (rpc) => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [scan] } };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: scan, coverage: [], nodes: [] };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_START) { starts.push(rpc); return scan; }
            return undefined;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-folder')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain(t('machineStorage.disk.scanAnotherWaiting'));
        for (const id of ['machine-storage-disk-folder', 'machine-storage-disk-shortcut-0']) {
            expect(screen.findByTestId(id)!.props.accessibilityState).toMatchObject({ disabled: true });
        }
        expect(starts).toEqual([]);
    });

    it.each(['unavailable', 'permission'] as const)('says why a scan did not start (%s) and clears the line when Try again starts it', async failure => {
        const starts: Rpc[] = [];
        const running = DiskScanStateV1Schema.parse({ scanId: 'scan', target: { folderPath: '/Users/leeroy' }, status: 'running', startedAt: 100,
            progress: { sizedBytes: 0, items: 0 }, unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'fixture', path: '/fixture' } } });
        const base = machine();
        const { screen } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...base.metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, (rpc) => {
            if (rpc.method !== RPC_METHODS.DAEMON_STORAGE_SCAN_START) return undefined;
            starts.push(rpc);
            if (starts.length === 1 && failure === 'permission') throw new RpcError('EACCES: denied /private/storage', 'storage_permission_denied', {
                phase: 'storage.owner', errorClass: 'Error', errorCode: 'EACCES', httpStatus: null,
            });
            return starts.length === 1 ? { ok: false, errorCode: 'storage_scan_unavailable', error: 'Scan unavailable' } : running;
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-shortcut-0')).not.toBeNull()); });
        expect(screen.findByTestId('machine-storage-disk-start-failed')).toBeNull();
        await act(async () => { screen.pressByTestId('machine-storage-disk-shortcut-0'); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-start-failed')).not.toBeNull()); });
        // The invitation stays: the page is still the one that can start a scan.
        expect(screen.findByTestId('machine-storage-disk-invite')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('machineStorage.disk.startFailed.title'));
        if (failure === 'permission') {
            expect(screen.getTextContent()).toContain(t('machineStorage.states.permissionDeniedReason'));
            expect(screen.getTextContent()).toContain(t('machineStorage.states.permissionDeniedRemedy'));
            expect(screen.getTextContent()).not.toContain('/private/storage');
            await act(async () => { screen.pressByTestId('machine-storage-disk-start-failed-details-toggle'); });
            expect(screen.getTextContent()).toContain('storage_permission_denied');
            expect(screen.getTextContent()).toContain('storage.owner');
            expect(screen.getTextContent()).toContain('EACCES');
        } else expect(screen.getTextContent()).toContain(t('machineStorage.disk.startFailed.generic'));
        expect(screen.findByTestId('machine-storage-disk-start-turn-on')).toBeNull();
        await act(async () => { screen.pressByTestId('machine-storage-disk-start-retry'); });
        await act(async () => { await vi.waitFor(() => expect(starts).toHaveLength(2)); });
        expect(starts[1]!.payload).toMatchObject({ target: { folderPath: '/Users/leeroy' } });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-start-failed')).toBeNull()); });
    });

    it('offers to turn whole-disk scanning on when the machine refused a scan for being opted out', async () => {
        const base = machine();
        const { screen } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...base.metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, (rpc) =>
            rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_START ? { ok: false, errorCode: 'storage_whole_disk_disabled', error: 'Whole-disk scan disabled' } : undefined);
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-shortcut-0')).not.toBeNull()); });
        await act(async () => { screen.pressByTestId('machine-storage-disk-shortcut-0'); });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-start-turn-on')).not.toBeNull()); });
        expect(screen.getTextContent()).toContain(t('machineStorage.disk.startFailed.turnOn'));
        expect(screen.findByTestId('machine-storage-disk-start-retry')).toBeNull();
    });

    it.each(['/Volumes/Personal/Downloads', '/Volumes/Cache/user', '/Users/leeroy/projects/known'])(
        'starts daemon-supplied shortcuts and known project roots through the same scan Action: %s', async path => {
        const base = machine();
        const starts: unknown[] = [];
        const scans: DiskScanStateV1[] = [];
        const { screen, serverId } = await mount({ id: 'storage', view: 'disk' }, { metadata: { ...base.metadata!,
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, storage: { wholeDiskEnabled: true } }) } }, ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return HappierStorageSummaryV1Schema.parse({ ...SUMMARY, wholeDisk: { ...SUMMARY.wholeDisk, scans },
                scanShortcuts: [{ kind: 'downloads', path: '/Volumes/Personal/Downloads' }, { kind: 'cache', path: '/Volumes/Cache/user' },
                    { kind: 'folder', path: '/Users/leeroy/projects/known' }] });
            if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_START) {
                const request = MachineStorageScanStartInputV1Schema.parse({ machineId: 'machine', ...payload });
                starts.push(request);
                const scan = DiskScanStateV1Schema.parse({ scanId: 'shortcut-scan', target: request.target, status: 'running', startedAt: 1,
                    progress: { sizedBytes: 0, items: 0 },
                    unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
                    fullDiskAccess: { state: 'not_applicable', binary: { name: 'happier-support', path: '/x' } } });
                scans.push(scan);
                return scan;
            }
            return undefined;
        });
        await act(async () => { applyProjectAccountRowsFixture(storage, { workspaceRefs: [
            { id: 'project', serverId, machineId: 'machine', rootPath: '/Users/leeroy/projects/known', createdAtMs: 1 },
            { id: 'deleted', serverId, machineId: 'machine', rootPath: '/Users/leeroy/.cache/retired-resource/project', createdAtMs: 1 },
            { id: 'other-machine', serverId, machineId: 'other', rootPath: '/other-machine/private', createdAtMs: 1 },
            { id: 'other-home', serverId: 'other-home', machineId: 'machine', rootPath: '/other-home/private', createdAtMs: 1 },
        ] }); });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-disk-shortcut-0')).not.toBeNull(); });
        expect(screen.getTextContent()).not.toContain('/other-machine/private');
        expect(screen.getTextContent()).not.toContain('/other-home/private');
        expect(screen.getTextContent()).not.toContain('~/.cache/retired-resource/project');
            const shortcut = screen.root.findAll(node => typeof node.type !== 'string'
                && node.props.testID?.startsWith('machine-storage-disk-shortcut-') && typeof node.props.onPress === 'function')
                .find(node => node.props.subtitle === (path.startsWith('/Users/leeroy') ? '~/projects/known' : path));
            expect(shortcut, `Missing shortcut ${path}`).toBeDefined();
            await act(async () => { shortcut!.props.onPress(); });
            await vi.waitFor(() => expect(starts).toContainEqual(expect.objectContaining({ target: { folderPath: path } })));
        expect(screen.findByTestId('machine-storage-disk')).not.toBeNull();
    });

    it.each([0, undefined])('renders only an observed read-only APFS snapshot count: %s', async count => {
        const scan = DiskScanStateV1Schema.parse({ scanId: 'apfs-scan', target: { volumeId: 'mac' }, status: 'complete', startedAt: 1, finishedAt: 2,
            ...(count === undefined ? {} : { apfsLocalSnapshotCount: count }),
            progress: { sizedBytes: GB, usedBytes: GB, items: 1 }, unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'happier-support', path: '/x' } } });
        const { screen } = await mount({ id: 'storage', view: 'disk' }, {}, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return HappierStorageSummaryV1Schema.parse({ ...SUMMARY, wholeDisk: { enabled: true, scans: [scan] } });
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: scan, coverage: [], nodes: [] };
            return undefined;
        });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-disk')).not.toBeNull(); });
        const note = screen.findByTestId('machine-storage-disk-apfs-snapshots');
        if (count === undefined) expect(note).toBeNull();
        else {
            expect(note).not.toBeNull();
            expect(note!.findAll(node => node.children.includes(t('machineStorage.disk.apfsLocalSnapshots', { count })))).not.toHaveLength(0);
        }
    });

    it.each(['map', 'rings'] as const)('copies the keyboard-inspected %s item after leaving the chart, including a deeper node', async shape => {
        clipboard.setStringAsync.mockClear();
        const scan: DiskScanStateV1 = { scanId: 'inspector-scan', target: { volumeId: 'mac' }, status: 'complete', startedAt: 1, finishedAt: 2,
            progress: { sizedBytes: GB, usedBytes: GB, items: 2 }, unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'not_applicable', binary: { name: 'happier-support', path: '/x' } } };
        const diskNode = (nodeId: string, parentId: string, bytes: number) => ({ nodeId, parentId, name: nodeId.split('/').pop(),
            kind: 'folder', size: size(bytes), logicalBytes: bytes, items: 1, changedAt: 1,
            verdict: 'safe', collectable: true, flags: { happier: false, protection: 'none', atLeast: false, inUse: false }, childCount: 1 });
        const { screen } = await mount({ id: 'storage', view: 'disk' }, {}, ({ method }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return HappierStorageSummaryV1Schema.parse({ ...SUMMARY, wholeDisk: { enabled: true, scans: [scan] } });
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            if (method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: scan, coverage: [], nodes: [
                diskNode('/Users', '/', GB), diskNode('/Users/leeroy', '/Users', GB),
            ] };
            return undefined;
        });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId(`machine-storage-disk-shape:${shape}`)).not.toBeNull(); });
        await act(async () => { screen.pressByTestId(`machine-storage-disk-shape:${shape}`); });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findHostByTestId(`machine-storage-disk-${shape}`)).not.toBeNull(); });
        await act(async () => { screen.findHostByTestId(`machine-storage-disk-${shape}`)!.props.onLayout({ nativeEvent: { layout: { width: 792 } } }); });
        const chart = () => screen.root.find(node => typeof node.type === 'string' && node.props.accessibilityRole === 'image' && typeof node.props.onKeyDown === 'function');
        await act(async () => { chart().props.onKeyDown({ key: 'ArrowRight' }); });
        await act(async () => { chart().props.onKeyDown({ key: shape === 'rings' ? 'ArrowUp' : 'ArrowRight' }); });
        await act(async () => { chart().props.onPointerLeave(); });
        expect(screen.findByTestId('machine-storage-disk-inspector-copy')).not.toBeNull();
        await act(async () => { screen.pressByTestId('machine-storage-disk-inspector-copy'); });
        await vi.waitFor(() => expect(clipboard.setStringAsync).toHaveBeenCalledWith('/Users/leeroy'));
    });

    it('copies a scanned item’s exact machine path from its row actions, and offers none for folded space', async () => {
        const node = (nodeId: string, parentId: string, bytes: number, extra: Record<string, unknown> = {}) => ({ nodeId, parentId, name: nodeId.split('/').pop(),
            kind: 'folder', size: size(bytes), logicalBytes: bytes, items: 12, changedAt: 1, deltaSincePrevious: 0,
            verdict: 'safe', collectable: true, flags: { happier: false, protection: 'none', atLeast: false, inUse: false }, childCount: 0, ...extra });
        const scan = { scanId: 'scan-1', target: { volumeId: 'mac' }, status: 'complete', progress: { sizedBytes: 582 * GB, usedBytes: 582 * GB, items: 10 },
            startedAt: 1, finishedAt: 2, unreadable: { counts: { permission: 0, os_private: 0, timeout: 0, io: 0 }, examples: [] },
            fullDiskAccess: { state: 'granted', binary: { name: 'happier-support', path: '/x' } } };
        const { screen } = await mount({ id: 'storage', view: 'disk' }, {}, (rpc) => {
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return { ...SUMMARY, wholeDisk: { enabled: true, scans: [scan] } };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SCAN_GET) return { state: scan, coverage: [], nodes: [
                node('/Users', '/', 318 * GB), node('/small', '/', 1 * GB, { kind: 'small-items' }),
            ] };
            return undefined;
        });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.getTextContent()).toContain('Users'); });
        const rowActions = (key: string) => screen.findAllByProps({ testID: `machine-storage-disk-row-${key}` })
            .find(instance => typeof instance.props.onSecondaryAction === 'function');
        expect(rowActions('/small')).toBeUndefined();
        const users = rowActions('/Users');
        expect(users?.props.secondaryActions).toEqual([expect.objectContaining({ id: 'copy-path' })]);
        await act(async () => { users!.props.onSecondaryAction('copy-path'); });
        await act(async () => { await vi.waitFor(() => expect(clipboard.setStringAsync).toHaveBeenCalledWith('/Users')); });
    });

    it('says the machine is offline on an unscanned whole disk instead of an invite it cannot start', async () => {
        const { screen, serverId } = await mount({ id: 'storage', view: 'disk' });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-invite')).not.toBeNull()); });
        await act(async () => {
            await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine({ active: false, activeAt: Date.now() })]);
        });
        await act(async () => { await vi.waitFor(() => expect(screen.findByTestId('machine-storage-disk-offline')).not.toBeNull()); });
        expect(screen.findByTestId('machine-storage-disk-invite')).toBeNull();
        expect(screen.getTextContent()).not.toContain('Other disks are scanned on their own');
    });

    it('empties the Trash from its row after one confirmation that says it can’t be undone', async () => {
        // Load the real review card before the press so the wait measures presentation, not module loading.
        await import('@/components/approvals/ActionConfirmationReview');
        const withTrash = { ...SUMMARY, categories: [...SUMMARY.categories,
            { categoryId: 'trash' as const, size: size(34.5 * GB), canGoBytes: 0, count: 6, detailFacts: {} }],
            trash: { count: 6, allocatedBytes: 34.5 * GB, emptiesNextAt: Date.UTC(2026, 9, 17) } };
        const calls: Rpc[] = [];
        const { ModalProvider } = modal.current!.module;
        const { screen } = await mount({ id: 'storage' }, {}, (rpc) => {
            calls.push(rpc);
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_SUMMARY_GET) return withTrash;
            if (rpc.method === RPC_METHODS.DAEMON_STORAGE_TRASH_EMPTY) return { outcomes: [], freedBytes: 34.5 * GB };
            return undefined;
        }, false, null, page => <ModalProvider>{page}</ModalProvider>, 'answered', true);
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.findByTestId('machine-storage-category-trash-empty')).not.toBeNull(); });
        const emptyRequests = () => calls.filter(call => call.method === RPC_METHODS.DAEMON_STORAGE_TRASH_EMPTY);
        await act(async () => { screen.pressByTestId('machine-storage-category-trash-empty'); });
        await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-reject')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('approvals.irreversibleNote'));
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-reject');
        expect(emptyRequests()).toHaveLength(0);
        await act(async () => { screen.pressByTestId('machine-storage-category-trash-empty'); });
        await vi.waitFor(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
        expect(emptyRequests()).toHaveLength(0);
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');
        await vi.waitFor(() => expect(emptyRequests()).toHaveLength(1));
    });

    it('counts only Safe suggestions in Collect all and lets Caution be collected individually', async () => {
        const safe = item('safe-cache', 'Safe cache', GB, 'safe', 'downloads_again');
        const caution = item('caution-cache', 'Caution cache', GB, 'caution', 'not_rebuildable');
        const addRequests: unknown[] = [];
        const { screen } = await mount({ id: 'storage', page: 'suggestions' }, {}, ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUGGESTIONS_LIST) {
                return { revision: 1, items: payload?.group === 'can-be-rebuilt' ? [safe, caution] : [] };
            }
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) {
                return { revision: 1, items: [], summary: SUMMARY.pile };
            }
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_SET) {
                addRequests.push(payload?.add);
                const items = [safe, caution].slice(0, addRequests.length).map(resolved);
                return { revision: 1 + addRequests.length, items, summary: { ...SUMMARY.pile, count: items.length } };
            }
            return undefined;
        });
        const all = 'machine-storage-suggestions-rebuilt-all';
        const cautionToggle = 'machine-storage-suggestion-caution-cache-collect';
        await vi.waitFor(() => expect(screen.findByTestId(all)).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('machineStorage.suggestions.collectAll', { count: 1 }));
        await screen.pressByTestIdAsync(all);
        await vi.waitFor(() => expect(addRequests).toEqual([[{ itemId: safe.itemId, path: safe.path }]]));
        await vi.waitFor(() => expect(screen.findByTestId(all)).toBeNull());
        await screen.pressByTestIdAsync(cautionToggle);
        await vi.waitFor(() => expect(addRequests.at(-1)).toEqual([{ itemId: caution.itemId, path: caution.path }]));
    });

    it('lists a few thousand suggestions through one recycler: a window of rows is mounted, every row stays reachable', async () => {
        const TOTAL = 3_000;
        const everything = Array.from({ length: TOTAL }, (_, index) => ({
            ...item(`s${String(index).padStart(4, '0')}`, `Cache ${String(index).padStart(4, '0')}`, (TOTAL - index) * 1_000_000, 'safe', 'downloads_again'), evidence: ['managed_cache_root'],
        }));
        const { screen } = await mount({ id: 'storage', page: 'suggestions' }, {}, ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUGGESTIONS_LIST) return { revision: 1, items: payload?.group === 'can-be-rebuilt' ? everything : [] };
            return undefined;
        });
        const mountedRows = () => collectRenderedTestIds(screen.tree.toJSON())
            .filter(testID => /^machine-storage-suggestion-s\d{4}$/.test(testID)).length;
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.getTextContent()).toContain('Cache 0000'); });
        // The first window: a handful of rows are on screen, not the inventory.
        expect(mountedRows()).toBeGreaterThan(0);
        expect(mountedRows()).toBeLessThanOrEqual(64);
        expect(screen.getTextContent()).not.toContain('Cache 2999');
        // Scrolled to the end, the last row is there and the window is still a window.
        const entries = Number(screen.findHostByTestId('machine-storage-suggestions-list')?.props['data-entries']);
        expect(entries).toBeGreaterThan(1);
        await act(async () => { viewport.scrollTo(entries - 3); });
        expect(screen.getTextContent()).toContain('Cache 2999');
        expect(mountedRows()).toBeLessThanOrEqual(64);
    });

    it('lists thousands of session folders through one recycler: a window is mounted, a Shift range crosses rows that are not, the last row is reachable', async () => {
        const TOTAL = 5_000;
        const name = (index: number) => `f${String(index).padStart(4, '0')}`;
        const folders = Array.from({ length: TOTAL }, (_, index): StorageItemV1 => ({
            ...item(name(index), `Folder ${name(index)}`, (TOTAL - index) * 1_000_000, 'safe', 'stopped'), categoryId: 'sessionFolders' }));
        const ids = folders.map(folder => folder.itemId);
        const added: string[][] = [];
        const { screen } = await mount({ id: 'storage', page: 'category', categoryId: 'sessionFolders' }, {}, ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_CATEGORY_LIST) return { revision: 1, sizedAt: SUMMARY.sizedAt, categoryId: 'sessionFolders',
                // Served in another order: the page sorts, biggest first inside each group.
                items: folders.slice().reverse(),
                groups: [{ id: 'stopped', olderThanDays: 30, itemIds: ids.slice(0, 4_000).reverse() }, { id: 'recent', itemIds: ids.slice(4_000) }] };
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_GET) return { revision: 1, items: [], summary: SUMMARY.pile };
            if (method === RPC_METHODS.DAEMON_STORAGE_PILE_SET) {
                const refs = payload?.add as Record<string, unknown>[];
                added.push(refs.map(ref => String(ref.itemId)));
                return { revision: 1 + added.length, items: refs.map(resolved), summary: { ...SUMMARY.pile, count: refs.length } };
            }
            return undefined;
        });
        const mountedRows = () => collectRenderedTestIds(screen.tree.toJSON()).filter(testID => /^machine-storage-item-f\d{4}$/.test(testID)).length;
        const box = (index: number) => screen.findByTestId(`machine-storage-item-${name(index)}-collect`)!.props as {
            accessibilityState?: { checked?: unknown }; onPress: (event: unknown) => void };
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.getTextContent()).toContain('Folder f0000'); });
        expect(screen.getTextContent()).toContain('Stopped over 30 days ago');
        expect(mountedRows()).toBeGreaterThan(0);
        expect(mountedRows()).toBeLessThanOrEqual(64);
        expect(screen.getTextContent()).not.toContain('Folder f3999');

        await act(async () => { box(1).onPress({}); });
        await vi.waitFor(() => expect(added).toEqual([['f0001']]));
        // Scrolled to where the second group starts: the row the range began at is long gone from the screen.
        const entries = Number(screen.findHostByTestId('machine-storage-page-list')?.props['data-entries']);
        await act(async () => { viewport.scrollTo(Math.ceil(4_000 / 12) - 1); });
        expect(screen.findByTestId('machine-storage-item-f0001')).toBeNull();
        expect(screen.getTextContent()).toContain('Recent or running');
        await act(async () => { box(3_999).onPress({ shiftKey: true }); });
        await vi.waitFor(() => expect(added).toHaveLength(2));
        expect(added[1]).toEqual(ids.slice(2, 4_000));
        await vi.waitFor(async () => { await act(async () => {}); expect(box(3_999).accessibilityState?.checked).toBe(true); });

        await act(async () => { viewport.scrollTo(entries - 3); });
        expect(screen.getTextContent()).toContain('Folder f4999');
        expect(mountedRows()).toBeLessThanOrEqual(64);
        // Shift with an arrow goes on from the row before, as a press does.
        await act(async () => { box(4_990).onPress({}); });
        await vi.waitFor(() => expect(added).toHaveLength(3));
        await act(async () => {
            const [pressable] = screen.findAll(node => node.props.testID === `machine-storage-item-${name(4_990)}-collect` && typeof node.props.onKeyDown === 'function');
            (pressable!.props.onKeyDown as (key: string, event: unknown) => boolean)('ArrowDown', { shiftKey: true });
        });
        await vi.waitFor(() => expect(added).toHaveLength(4));
        expect(added.slice(2)).toEqual([['f4990'], ['f4991']]);
    });

    it('lets the Suggestions list shade the pane header as it scrolls and be the scroller popovers follow, as every page list is', async () => {
        const { View, StyleSheet } = await import('react-native');
        const { PaneHeader } = await import('@/components/appShell/panes/PaneHeader');
        const { PaneHeaderScrollScope } = await import('@/components/appShell/panes/paneHeaderScroll');
        const { usePopoverScrollSourceRef } = await import('@/components/ui/popover/PopoverScrollSource');
        let scrollSource: React.RefObject<unknown> | null = null;
        function ScrollSourceProbe() {
            scrollSource = usePopoverScrollSourceRef();
            return <View testID="machine-page-chrome" />;
        }
        const { screen } = await mount({ id: 'storage', page: 'suggestions' }, {}, ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUGGESTIONS_LIST) return { revision: 1, items: payload?.group === 'can-be-rebuilt' ? [item('only', 'Only cache', GB, 'safe', 'downloads_again')] : [] };
            return undefined;
        }, false, { chrome: <ScrollSourceProbe />, refreshControl: <View /> },
        (page) => <PaneHeaderScrollScope><PaneHeader testID="pane-header" title="studio-mac" />{page}</PaneHeaderScrollScope>);
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.getTextContent()).toContain('Only cache'); });
        const shade = () => {
            const opacity = StyleSheet.flatten(screen.findHostByTestId('pane-header-shade')?.props.style)?.opacity as unknown;
            return typeof opacity === 'number' ? opacity : (opacity as { __getValue(): number } | undefined)?.__getValue();
        };
        expect(shade()).toBe(0);
        await act(async () => { viewport.props?.onScroll?.({ nativeEvent: { contentOffset: { x: 0, y: 40 } } }); });
        expect(shade()).toBe(1);
        // A popover opened from a row follows the list's own scroll element.
        const source = (scrollSource as React.RefObject<unknown> | null)?.current as { getScrollableNode?: () => unknown } | null | undefined;
        expect(source?.getScrollableNode?.()).toBe(viewport.scrollNode);
    });

    it.each([
        ['Suggestions', { id: 'storage', page: 'suggestions' }, 'machine-storage-suggestions-list', 'Only cache'],
        ['a kind\u2019s page', { id: 'storage', page: 'category', categoryId: 'caches' }, 'machine-storage-page-list', 'pnpm store'],
    ] as const)('leads %s with the machine page\u2019s own header and tabs, so the page keeps one scroller and one set of tabs', async (_name, params, list, row) => {
        const { View } = await import('react-native');
        const { screen } = await mount(params, {}, ({ method, payload }) => {
            if (method === RPC_METHODS.DAEMON_STORAGE_SUGGESTIONS_LIST) return { revision: 1, items: payload?.group === 'can-be-rebuilt' ? [item('only', 'Only cache', GB, 'safe', 'downloads_again')] : [] };
            return undefined;
        }, false, { chrome: <View testID="machine-page-chrome" />, refreshControl: <View testID="machine-page-refresh" /> });
        await vi.waitFor(async () => { await act(async () => {}); expect(screen.getTextContent()).toContain(row); });
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids.filter(id => id === 'machine-page-chrome')).toHaveLength(1);
        // The machine page gives its scroll to exactly the pages that draw this list.
        const { resolveMachinePageTab } = await import('@/components/machines/page/machinePageTabs');
        const { ownsScroll } = resolveMachinePageTab({ tab: 'storage' }).entry;
        expect(ownsScroll?.(params)).toBe(true);
        expect(ownsScroll?.({ id: 'storage', page: 'category', categoryId: 'agentSessions' })).toBe(false);
        // The chrome is inside the list the page scrolls, ahead of the page's own head.
        expect(ids.indexOf('machine-page-chrome')).toBeGreaterThan(ids.indexOf(list));
        expect(ids.indexOf('machine-page-chrome')).toBeLessThan(ids.indexOf('machine-storage-page-back'));
    });
});
