import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import {
    CONNECTED_ACCOUNT_CATALOG_RETAINED_ROOTS_V1,
    CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1,
    emptyConnectedAccountCatalogRecordV1,
} from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import {
    CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1,
    CONNECTED_PRESENTATION_ROWS_ROUTE_V1,
    CONNECTED_PRESENTATION_SOURCE_ROOTS_V1,
} from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import {
    DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1,
    PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
} from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { PROVIDER_CONNECTIONS_SOURCE_ROOTS_V1 } from '@happier-dev/protocol/providers/connections/providerConnectionsCatalogV1';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import {
    configureConnectedServerSocketBoundary,
    installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import {
    isHomeAdministrationAccountChange,
    subscribeHomeAccountChange,
    type HomeAccountChangeEvent,
} from '@/sync/runtime/orchestration/homeAccountChange';
import {
    homeAccountChangeAffectsProfileCatalog,
    homeAccountChangeAffectsSavedSecretCatalog,
} from '@/sync/runtime/orchestration/changesPlanner';
import { storage } from '@/sync/domains/state/storage';
import { resetAccountSettingsRawSnapshotsForTests } from '@/sync/engine/settings/accountSettingsRawSnapshot';
import { observeAcpCatalog, refreshAcpCatalog } from '@/sync/engine/settings/acpCatalogEngine';
import { observeConnectedAccountCatalog, refreshConnectedAccountCatalog } from '@/sync/engine/settings/connectedAccountCatalogEngine';
import { observeConnectedMetadataCatalog, readConnectedMetadataCatalogSnapshot } from '@/sync/engine/settings/connectedMetadataCatalogEngine';
import { observeProviderCatalog, refreshProviderCatalog } from '@/sync/engine/settings/providerCatalogEngine';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { getAcpCatalogSnapshot } from '@/sync/store/settings/acpCatalogSnapshot';
import { getConnectedAccountCatalogValue } from '@/sync/store/settings/connectedAccountCatalogSnapshot';
import { getConnectedMetadataCatalog } from '@/sync/store/settings/connectedMetadataCatalogSnapshot';
import { getProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const disposers: Array<() => Promise<void>> = [];
afterEach(async () => {
    vi.restoreAllMocks();
    while (disposers.length > 0) {
        const dispose = disposers.pop();
        await dispose?.();
    }
    resetAccountSettingsRawSnapshotsForTests();
});

type SettingsWakeRuntime = {
    handleUpdate: (update: unknown) => Promise<void>;
    changesCursor: string | null;
    resumeInFlight: Promise<unknown> | null;
    settingsSync: {
        invalidateAndAwait: () => Promise<void>;
        awaitQueue: (options?: { timeoutMs?: number }) => Promise<unknown>;
    };
    applySettings: (
        delta: Record<string, unknown>,
        options: { expectedSettingsScope: ReturnType<typeof storage.getState>['settingsScope'] },
    ) => void;
};

type RecordedRequest = Readonly<{
    method: string;
    pathname: string;
    search: string;
}>;

async function setupAccountHome(params: Readonly<{
    serverUrl: string;
    accountId: string;
    initialCursor: number;
    initialSettingsVersion: number;
    initialRawSettings: Record<string, unknown>;
    activation?: 'switch';
    onPostSettings?: (body: unknown) => { version: number; raw: Record<string, unknown> };
    readCatalogRow?: (path: string) => Response | undefined;
    onGetChanges?: (after: string | null) => { changes: unknown[]; nextCursor: number };
}>) {
    const requests: RecordedRequest[] = [];
    let bootstrapComplete = false;
    let currentSettingsVersion = params.initialSettingsVersion;
    let currentRawSettings: Record<string, unknown> = { ...params.initialRawSettings };
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');

    const restored = await restoreServerAccountForTest({
        serverUrl: params.serverUrl,
        accountId: params.accountId,
        activation: params.activation,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const url = new URL(String(input));
            const method = (init?.method ?? 'GET').toUpperCase();
            requests.push({ method, pathname: url.pathname, search: url.search });

            if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse());
            }
            if (url.pathname === '/v1/account/encryption') {
                return Response.json({ mode: 'plain', updatedAt: 0 });
            }
            if (url.pathname === '/v1/account/encryption/currentness') {
                return Response.json(
                    createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: currentSettingsVersion }),
                );
            }
            if (url.pathname === '/v2/account/settings' && method === 'GET') {
                return Response.json({
                    content: { t: 'plain', v: currentRawSettings },
                    version: currentSettingsVersion,
                });
            }
            if (url.pathname === '/v2/account/settings' && method === 'POST') {
                const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
                if (params.onPostSettings) {
                    const updated = params.onPostSettings(parsedBody);
                    currentSettingsVersion = updated.version;
                    currentRawSettings = updated.raw;
                } else {
                    currentSettingsVersion += 1;
                    if (parsedBody?.content?.t === 'plain' && parsedBody.content.v && typeof parsedBody.content.v === 'object') {
                        currentRawSettings = parsedBody.content.v as Record<string, unknown>;
                    }
                }
                return Response.json({ success: true, version: currentSettingsVersion });
            }
            if (url.pathname === '/v1/account/profile') {
                return Response.json({ ...profileDefaults, id: params.accountId });
            }
            if (url.pathname === '/v2/cursor') {
                return Response.json({ cursor: params.initialCursor, changesFloor: 0 });
            }
            if (url.pathname === '/v2/changes') {
                const after = url.searchParams.get('after');
                if (bootstrapComplete && params.onGetChanges) {
                    return Response.json(params.onGetChanges(after));
                }
                return Response.json({ changes: [], nextCursor: params.initialCursor });
            }
            return params.readCatalogRow?.(url.pathname) ?? createEmptyAccountBootstrapHttpResponse(url.pathname, init);
        },
    });
    disposers.push(restored.dispose);

    const { sync } = await import('./syncEngine');
    await sync.awaitBootstrapForegroundAcquisition();
    const runtime = sync as unknown as SettingsWakeRuntime;
    await runtime.settingsSync.awaitQueue({ timeoutMs: 2_000 });
    for (let i = 0; i < 4; i += 1) {
        if (runtime.resumeInFlight) await runtime.resumeInFlight;
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(runtime.changesCursor).toBe(String(params.initialCursor));
    bootstrapComplete = true;
    requests.length = 0;

    return {
        restored,
        runtime,
        requests,
        setRemoteSettings: (version: number, raw: Record<string, unknown>) => {
            currentSettingsVersion = version;
            currentRawSettings = raw;
            return { t: 'plain' as const, v: raw };
        },
        changesRequests: () => requests.filter(r => r.pathname === '/v2/changes'),
        settingsGetRequests: () => requests.filter(r => r.method === 'GET' && r.pathname === '/v2/account/settings'),
        settingsPostRequests: () => requests.filter(r => r.method === 'POST' && r.pathname === '/v2/account/settings'),
    };
}

function buildUpdateAccountSettingsFrame(params: Readonly<{
    id: string;
    seq: number;
    accountId: string;
    version: number;
    content: unknown;
}>) {
    return {
        id: params.id,
        seq: params.seq,
        createdAt: params.seq * 1000,
        body: {
            t: 'update-account',
            id: params.accountId,
            settingsV2: {
                content: params.content,
                version: params.version,
            },
        },
    };
}

function buildAccountSettingsChangedFrame(params: Readonly<{
    id: string;
    seq: number;
    settingsVersion: number;
}>) {
    return {
        id: params.id,
        seq: params.seq,
        createdAt: params.seq * 1000,
        body: {
            t: 'account-settings-changed',
            settingsVersion: params.settingsVersion,
        },
    };
}

describe('syncEngine account-settings pushed wake suppression (PDH-OWN-WRITE-SETTINGS-ECHO)', () => {
    it('1. suppresses redundant GET /v2/changes and catalog refetches on own settings save followed by update-account + account-settings-changed', async () => {
        const accountId = 'own-save-account';
        const home = await setupAccountHome({
            serverUrl: 'https://own-save-settings-echo.test',
            accountId,
            initialCursor: 10,
            initialSettingsVersion: 5,
            initialRawSettings: { favoriteMachines: [], theme: 'dark' },
        });

        const feedEvents: HomeAccountChangeEvent[] = [];
        const unsubscribe = subscribeHomeAccountChange(event => feedEvents.push(event));

        try {
            const scope = storage.getState().settingsScope;
            expect(scope).not.toBeNull();

            // Perform real local settings save -> POST /v2/account/settings (v5 -> v6)
            home.runtime.applySettings(
                { favoriteMachines: ['machine-1'] },
                { expectedSettingsScope: scope },
            );
            await home.runtime.settingsSync.invalidateAndAwait();
            expect(home.settingsPostRequests()).toHaveLength(1);
            expect(home.settingsGetRequests()).toHaveLength(0);

            // Frame 1: update-account (seq: 11, settingsV2 v6)
            await home.runtime.handleUpdate(buildUpdateAccountSettingsFrame({
                id: 'own-save-u1',
                seq: 11,
                accountId,
                version: 6,
                content: { t: 'plain', v: { favoriteMachines: ['machine-1'], theme: 'dark' } },
            }));
            // Frame 2: account-settings-changed (seq: 11, settingsVersion: 6)
            await home.runtime.handleUpdate(buildAccountSettingsChangedFrame({
                id: 'own-save-u2',
                seq: 11,
                settingsVersion: 6,
            }));

            await new Promise(resolve => setTimeout(resolve, 60));

            expect(home.changesRequests()).toEqual([]);
            expect(home.settingsGetRequests()).toEqual([]);
            expect(home.runtime.changesCursor).toBe('11');
            expect(feedEvents).toHaveLength(1);
            const event = feedEvents[0]!;
            expect(event).toMatchObject({
                feedPageConsumed: true,
                settingsDocumentChange: 'only',
                changedAccountSettingsKeys: ['favoriteMachines'],
                profileCatalogAffects: false,
                workflowTriggersAffect: false,
                workflowDefinitionsAffect: false,
                workflowPluginSourcesAffect: false,
                publicProfileAffects: false,
                connectedAccountProfileAffects: false,
                machineResourcesAffect: false,
                teamSharedResourcesAffect: false,
                managedMachineInventoryAffect: false,
                sessionListQueryAffects: false,
                usageAccountingAffects: false,
            });
            expect(homeAccountChangeAffectsProfileCatalog(event)).toBe(false);
            expect(homeAccountChangeAffectsSavedSecretCatalog(event)).toBe(false);
            expect(isHomeAdministrationAccountChange(event)).toBe(false);
        } finally {
            unsubscribe();
        }
    });

    it('2. applies remote preference change from another device, advances cursor, and suppresses GET /v2/changes and unrelated catalog refetches', async () => {
        const accountId = 'remote-pref-account';
        const home = await setupAccountHome({
            serverUrl: 'https://remote-pref-settings-echo.test',
            accountId,
            initialCursor: 10,
            initialSettingsVersion: 5,
            initialRawSettings: { favoriteMachines: [], hideInactiveSessions: false },
        });

        const feedEvents: HomeAccountChangeEvent[] = [];
        const unsubscribe = subscribeHomeAccountChange(event => feedEvents.push(event));

        try {
            await home.runtime.handleUpdate(buildUpdateAccountSettingsFrame({
                id: 'remote-pref-u1',
                seq: 11,
                accountId,
                version: 6,
                content: { t: 'plain', v: { favoriteMachines: [], hideInactiveSessions: true } },
            }));
            await home.runtime.handleUpdate(buildAccountSettingsChangedFrame({
                id: 'remote-pref-u2',
                seq: 11,
                settingsVersion: 6,
            }));

            await new Promise(resolve => setTimeout(resolve, 60));

            expect(storage.getState().settings.hideInactiveSessions).toBe(true);
            expect(storage.getState().settingsVersion).toBe(6);
            expect(home.runtime.changesCursor).toBe('11');
            expect(home.changesRequests()).toEqual([]);
            expect(home.settingsGetRequests()).toEqual([]);
            expect(feedEvents).toHaveLength(1);
            expect(feedEvents[0]).toMatchObject({
                feedPageConsumed: true,
                settingsDocumentChange: 'only',
                changedAccountSettingsKeys: ['hideInactiveSessions'],
                profileCatalogAffects: false,
                workflowTriggersAffect: false,
                workflowPluginSourcesAffect: false,
            });
            expect(homeAccountChangeAffectsProfileCatalog(feedEvents[0]!)).toBe(false);
            expect(homeAccountChangeAffectsSavedSecretCatalog(feedEvents[0]!)).toBe(false);
        } finally {
            unsubscribe();
        }
    });

    it('applies five Library column saves from another device without re-reading warm catalogs', async () => {
        const accountId = 'remote-library-settings-account';
        const purposesRoute = `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`;
        const observedCatalogRoutes: ReadonlySet<string> = new Set([
            ACP_CATALOG_ROWS_ROUTE_V1, purposesRoute, CONNECTED_PRESENTATION_ROWS_ROUTE_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
        ]);
        let providerRevision = 1;
        let feedAfter: number | undefined;
        const home = await setupAccountHome({
            serverUrl: 'https://remote-library-settings.test',
            accountId,
            initialCursor: 10,
            initialSettingsVersion: 5,
            initialRawSettings: { collectionColumnPreferencesV1: {}, theme: 'dark' },
            readCatalogRow: path => {
                if (path === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json({ status: 'deleted', revision: 1 });
                if (path === purposesRoute) return Response.json({ status: 'present', revision: 1,
                    content: { t: 'plain', v: emptyConnectedAccountCatalogRecordV1('purposes') } });
                if (path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 || path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1) return Response.json({ status: 'present', revision: 1,
                    content: { t: 'plain', v: { v: 1, entries: [] } } });
                if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) return Response.json({ status: 'present', revision: providerRevision,
                    content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } });
                return undefined;
            },
            onGetChanges: after => {
                if (feedAfter === undefined) return { changes: [], nextCursor: Number(after) };
                const cursor = feedAfter + 1;
                return { changes: after === String(feedAfter) ? [{
                    kind: 'account', entityId: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, cursor, changedAt: cursor,
                    hint: { providerConnections: true, revision: providerRevision },
                }] : [], nextCursor: cursor };
            },
        });
        const catalogScope = { serverId: home.restored.serverId, accountId };
        const releaseCatalogs = [
            observeAcpCatalog(catalogScope), observeConnectedAccountCatalog(catalogScope, 'purposes'),
            observeConnectedMetadataCatalog(catalogScope, 'presentation'), observeProviderCatalog(catalogScope),
        ];

        const feedEvents: HomeAccountChangeEvent[] = [];
        const unsubscribe = subscribeHomeAccountChange(event => feedEvents.push(event));

        try {
            await Promise.all([
                refreshAcpCatalog(catalogScope), refreshConnectedAccountCatalog(catalogScope, 'purposes'),
                readConnectedMetadataCatalogSnapshot(catalogScope, undefined, 'presentation'), refreshProviderCatalog(catalogScope),
            ]);
            expect(getAcpCatalogSnapshot(catalogScope)?.catalog).toMatchObject({ status: 'ready', revision: 1 });
            expect(getConnectedAccountCatalogValue(catalogScope, 'purposes')).toMatchObject({ status: 'ready', revision: 1 });
            expect(getConnectedMetadataCatalog(catalogScope)).toMatchObject({
                presentation: { status: 'ready', revision: 1 }, acknowledgements: { status: 'loading' },
            });
            expect(getProviderCatalogSnapshot(catalogScope)).toMatchObject({ status: 'ready', revision: 1 });
            home.requests.length = 0;
            feedEvents.length = 0;

            const placements: Record<string, 'pinned' | 'hidden'> = {};
            const columnSettings = () => ({
                theme: 'dark',
                collectionColumnPreferencesV1: {
                    'sessions-library': { placements: { ...placements }, orderedIds: [] },
                },
            });
            const pushSettings = async (version: number, raw: Record<string, unknown>) => {
                const seq = Number(home.runtime.changesCursor) + 1;
                const content = home.setRemoteSettings(version, raw);
                await home.runtime.handleUpdate(buildUpdateAccountSettingsFrame({
                    id: `remote-library-settings-${seq}`, seq, accountId, version, content,
                }));
                await home.runtime.handleUpdate(buildAccountSettingsChangedFrame({
                    id: `remote-library-wake-${seq}`, seq, settingsVersion: version,
                }));
                await new Promise<void>(resolve => setImmediate(resolve));
            };
            let version = 5;
            for (const [field, placement] of [
                ['cpu', 'pinned'], ['memory', 'pinned'], ['project', 'hidden'], ['startedBy', 'hidden'], ['updated', 'hidden'],
            ] as const) {
                placements[field] = placement;
                await pushSettings(++version, columnSettings());
            }

            expect(storage.getState().settings.collectionColumnPreferencesV1['sessions-library']).toEqual({ placements, orderedIds: [] });
            expect(storage.getState().settingsVersion).toBe(10);
            expect(home.settingsPostRequests()).toEqual([]);
            expect(home.changesRequests()).toEqual([]);
            expect(home.settingsGetRequests()).toEqual([]);
            expect(home.runtime.changesCursor).toBe('15');
            expect(feedEvents).toHaveLength(5);
            for (const event of feedEvents) {
                expect(event).toMatchObject({
                    feedPageConsumed: true,
                    entityIds: [],
                    settingsDocumentChange: 'only',
                    changedAccountSettingsKeys: ['collectionColumnPreferencesV1'],
                });
            }
            const catalogReads = () => home.requests.filter(request => request.method === 'GET' && observedCatalogRoutes.has(request.pathname))
                .map(request => request.pathname);
            expect.soft(catalogReads(), 'five incoming Library column saves leave all four admitted rows current').toEqual([]);
            home.requests.length = 0;

            providerRevision = 2;
            feedAfter = Number(home.runtime.changesCursor);
            const { sync } = await import('./syncEngine');
            await sync.resumeSync('changes-catch-up');
            await vi.waitFor(() => expect(getProviderCatalogSnapshot(catalogScope)).toMatchObject({ status: 'ready', revision: 2 }));
            expect(catalogReads(), 'one addressed row change reads only the newer row').toEqual([PROVIDER_CONNECTIONS_ROWS_ROUTE_V1]);
            home.requests.length = 0;

            const retainedSources = {
                acpCatalogSettingsV1: { v: 2, backends: [] },
                [CONNECTED_ACCOUNT_CATALOG_RETAINED_ROOTS_V1.purposes]: emptyConnectedAccountCatalogRecordV1('purposes').value,
                [CONNECTED_PRESENTATION_SOURCE_ROOTS_V1[0]]: {},
                [PROVIDER_CONNECTIONS_SOURCE_ROOTS_V1[0]]: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            };
            await pushSettings(++version, { ...columnSettings(), ...retainedSources });
            expect(feedEvents.at(-1)).toMatchObject({
                feedPageConsumed: true,
                entityIds: [],
                settingsDocumentChange: 'only',
                changedAccountSettingsKeys: Object.keys(retainedSources).sort(),
            });
            expect(catalogReads().sort(), 'newly retained source wakes each catalog at its existing row revision')
                .toEqual([...observedCatalogRoutes].sort());
        } finally {
            unsubscribe();
            for (const release of releaseCatalogs) release();
        }
    });

    it('3. suppresses GET /v2/changes for remote catalog-affecting settings while waking only the exact affected catalog observer', async () => {
        const accountId = 'remote-catalog-account';
        const home = await setupAccountHome({
            serverUrl: 'https://remote-catalog-settings-echo.test',
            accountId,
            initialCursor: 10,
            initialSettingsVersion: 5,
            initialRawSettings: { profiles: [], featureToggles: {}, secrets: [] },
        });

        let profileCatalogRefreshes = 0;
        let workflowTriggerRefreshes = 0;
        let savedSecretRefreshes = 0;
        const events: HomeAccountChangeEvent[] = [];

        const unsubObserver = subscribeHomeAccountChange(event => {
            events.push(event);
            if (homeAccountChangeAffectsProfileCatalog(event)) profileCatalogRefreshes += 1;
            if (event.workflowTriggersAffect !== false) workflowTriggerRefreshes += 1;
            if (homeAccountChangeAffectsSavedSecretCatalog(event)) savedSecretRefreshes += 1;
        });

        try {
            // 3a. Remote change to `profiles` -> wakes Profile catalog observer ONLY, 0 GET /v2/changes.
            await home.runtime.handleUpdate(buildUpdateAccountSettingsFrame({
                id: 'catalog-profiles-u1',
                seq: 11,
                accountId,
                version: 6,
                content: { t: 'plain', v: { profiles: [{ id: 'p1', name: 'Work' }], featureToggles: {}, secrets: [] } },
            }));
            await home.runtime.handleUpdate(buildAccountSettingsChangedFrame({
                id: 'catalog-profiles-u2',
                seq: 11,
                settingsVersion: 6,
            }));

            await new Promise(resolve => setTimeout(resolve, 60));

            expect(home.changesRequests()).toEqual([]);
            expect(home.runtime.changesCursor).toBe('11');
            expect(events).toHaveLength(1);
            expect(events[0]).toMatchObject({
                feedPageConsumed: true,
                settingsDocumentChange: 'only',
                changedAccountSettingsKeys: ['profiles'],
                profileCatalogAffects: true,
                workflowTriggersAffect: false,
            });
            expect(profileCatalogRefreshes).toBe(1);
            expect(workflowTriggerRefreshes).toBe(0);
            expect(savedSecretRefreshes).toBe(0);

            // 3b. Remote change to `featureToggles` -> wakes workflow triggers observer ONLY, 0 GET /v2/changes.
            await home.runtime.handleUpdate(buildUpdateAccountSettingsFrame({
                id: 'catalog-toggles-u1',
                seq: 12,
                accountId,
                version: 7,
                content: {
                    t: 'plain',
                    v: {
                        profiles: [{ id: 'p1', name: 'Work' }],
                        featureToggles: { automations: true },
                        secrets: [],
                    },
                },
            }));
            await home.runtime.handleUpdate(buildAccountSettingsChangedFrame({
                id: 'catalog-toggles-u2',
                seq: 12,
                settingsVersion: 7,
            }));

            await new Promise(resolve => setTimeout(resolve, 60));

            expect(home.changesRequests()).toEqual([]);
            expect(home.runtime.changesCursor).toBe('12');
            expect(profileCatalogRefreshes).toBe(1);
            expect(workflowTriggerRefreshes).toBe(1);
            expect(savedSecretRefreshes).toBe(0);

            // 3c. Remote change to `secrets` -> wakes saved-secret observer (and legacy profile/workflow), 0 GET /v2/changes.
            await home.runtime.handleUpdate(buildUpdateAccountSettingsFrame({
                id: 'catalog-secrets-u1',
                seq: 13,
                accountId,
                version: 8,
                content: {
                    t: 'plain',
                    v: {
                        profiles: [{ id: 'p1', name: 'Work' }],
                        featureToggles: { automations: true },
                        secrets: [{ id: 's1', name: 'API_KEY', kind: 'apiKey' }],
                    },
                },
            }));
            await home.runtime.handleUpdate(buildAccountSettingsChangedFrame({
                id: 'catalog-secrets-u2',
                seq: 13,
                settingsVersion: 8,
            }));

            await new Promise(resolve => setTimeout(resolve, 60));

            expect(home.changesRequests()).toEqual([]);
            expect(home.runtime.changesCursor).toBe('13');
            expect(savedSecretRefreshes).toBe(1);
        } finally {
            unsubObserver();
        }
    });

    it('4. falls back cleanly to GET /v2/changes catch-up when account-settings-changed arrives BEFORE update-account', async () => {
        const accountId = 'reverse-order-account';
        const home = await setupAccountHome({
            serverUrl: 'https://reverse-order-settings-echo.test',
            accountId,
            initialCursor: 10,
            initialSettingsVersion: 5,
            initialRawSettings: { favoriteMachines: [] },
            onGetChanges: () => ({
                changes: [{
                    cursor: 11,
                    kind: 'account',
                    entityId: 'self',
                    changedAt: 11000,
                    hint: { settingsVersion: 6 },
                }],
                nextCursor: 11,
            }),
        });

        // Frame 2 arrives FIRST (no prior update-account pushed cursor!)
        await home.runtime.handleUpdate(buildAccountSettingsChangedFrame({
            id: 'reverse-u2',
            seq: 11,
            settingsVersion: 6,
        }));

        await waitForHomeGovernance(() => expect(home.changesRequests()).toHaveLength(1));
        expect(home.changesRequests()[0]?.search).toContain('after=10');

        // Frame 1 arrives afterwards and applies cleanly without losing data.
        await home.runtime.handleUpdate(buildUpdateAccountSettingsFrame({
            id: 'reverse-u1',
            seq: 11,
            accountId,
            version: 6,
            content: { t: 'plain', v: { favoriteMachines: ['machine-rev'] } },
        }));

        await waitForHomeGovernance(() => expect(home.runtime.changesCursor).toBe('11'));
        expect(storage.getState().settings.favoriteMachines).toEqual(['machine-rev']);
    });

    it('5. refuses to advance past a cursor gap (seq > currentCursor + 1) and falls through to GET /v2/changes?after=10', async () => {
        const accountId = 'gap-safety-account';
        const home = await setupAccountHome({
            serverUrl: 'https://gap-safety-settings-echo.test',
            accountId,
            initialCursor: 10,
            initialSettingsVersion: 5,
            initialRawSettings: { favoriteMachines: [] },
            onGetChanges: () => ({
                changes: [
                    { cursor: 11, kind: 'account', entityId: 'self', changedAt: 11000, hint: null },
                    { cursor: 12, kind: 'account', entityId: 'self', changedAt: 12000, hint: { settingsVersion: 6 } },
                ],
                nextCursor: 12,
            }),
        });

        // Current cursor is 10, but both frames carry seq = 12 (missing seq = 11!).
        await home.runtime.handleUpdate(buildUpdateAccountSettingsFrame({
            id: 'gap-u1',
            seq: 12,
            accountId,
            version: 6,
            content: { t: 'plain', v: { favoriteMachines: ['machine-gap'] } },
        }));
        await home.runtime.handleUpdate(buildAccountSettingsChangedFrame({
            id: 'gap-u2',
            seq: 12,
            settingsVersion: 6,
        }));

        await waitForHomeGovernance(() => expect(home.changesRequests()).toHaveLength(1));
        expect(home.changesRequests()[0]?.search).toContain('after=10');
        await waitForHomeGovernance(() => expect(home.runtime.changesCursor).toBe('12'));
    });

    it('6. isolates and clears Account A pushed settings cursor on Account switch before Account B receives account-settings-changed', async () => {
        const serverUrl = 'https://account-switch-settings-echo.test';
        const homeA = await setupAccountHome({
            serverUrl,
            accountId: 'account-alpha',
            initialCursor: 10,
            initialSettingsVersion: 5,
            initialRawSettings: { favoriteMachines: [] },
        });

        // Account A receives Frame 1 (update-account at seq: 11, version: 6).
        await homeA.runtime.handleUpdate(buildUpdateAccountSettingsFrame({
            id: 'switch-alpha-u1',
            seq: 11,
            accountId: 'account-alpha',
            version: 6,
            content: { t: 'plain', v: { favoriteMachines: ['alpha-machine'] } },
        }));

        // Switch active Account to Account B (same Home, warm switch -> triggers accountLeft + credential change).
        const homeB = await setupAccountHome({
            serverUrl,
            accountId: 'account-beta',
            activation: 'switch',
            initialCursor: 10,
            initialSettingsVersion: 5,
            initialRawSettings: { favoriteMachines: [] },
            onGetChanges: () => ({
                changes: [{
                    cursor: 11,
                    kind: 'account',
                    entityId: 'self',
                    changedAt: 11000,
                    hint: { settingsVersion: 6 },
                }],
                nextCursor: 11,
            }),
        });

        // Account B receives Frame 2 (account-settings-changed at seq: 11, settingsVersion: 6) WITHOUT its own Frame 1.
        await homeB.runtime.handleUpdate(buildAccountSettingsChangedFrame({
            id: 'switch-beta-u2',
            seq: 11,
            settingsVersion: 6,
        }));

        // Account A's pushed cursor MUST NOT suppress or advance Account B's cursor!
        await waitForHomeGovernance(() => expect(homeB.changesRequests()).toHaveLength(1));
        expect(homeB.changesRequests()[0]?.search).toContain('after=10');
    });

    it('7. falls back cleanly to GET /v2/changes on failed settings decrypt or failed checkpoint storage write', async () => {
        // 7a. Failed decrypt / unreadable envelope on Frame 1 -> never records pushed cursor -> Frame 2 falls back to GET /v2/changes.
        const homeDecryptFail = await setupAccountHome({
            serverUrl: 'https://decrypt-fail-settings-echo.test',
            accountId: 'decrypt-fail-account',
            initialCursor: 10,
            initialSettingsVersion: 5,
            initialRawSettings: { favoriteMachines: [] },
            onGetChanges: () => ({
                changes: [{
                    cursor: 11,
                    kind: 'account',
                    entityId: 'self',
                    changedAt: 11000,
                    hint: { settingsVersion: 6 },
                }],
                nextCursor: 11,
            }),
        });

        await homeDecryptFail.runtime.handleUpdate(buildUpdateAccountSettingsFrame({
            id: 'decrypt-fail-u1',
            seq: 11,
            accountId: 'decrypt-fail-account',
            version: 6,
            // Encrypted envelope on a plain Account with no encryption key fails openAccountSettingsStoredContent.
            content: { t: 'encrypted', c: 'corrupt-unreadable-ciphertext' },
        }));
        await homeDecryptFail.runtime.handleUpdate(buildAccountSettingsChangedFrame({
            id: 'decrypt-fail-u2',
            seq: 11,
            settingsVersion: 6,
        }));

        await waitForHomeGovernance(() => expect(homeDecryptFail.changesRequests()).toHaveLength(1));
        expect(homeDecryptFail.changesRequests()[0]?.search).toContain('after=10');

        // 7b. Failed checkpoint storage write -> does not advance cursor, falls back to GET /v2/changes.
        const homeCheckpointFail = await setupAccountHome({
            serverUrl: 'https://checkpoint-fail-settings-echo.test',
            accountId: 'checkpoint-fail-account',
            initialCursor: 10,
            initialSettingsVersion: 5,
            initialRawSettings: { favoriteMachines: [] },
            onGetChanges: () => ({
                changes: [{
                    cursor: 11,
                    kind: 'account',
                    entityId: 'self',
                    changedAt: 11000,
                    hint: { settingsVersion: 6 },
                }],
                nextCursor: 11,
            }),
        });

        await homeCheckpointFail.runtime.handleUpdate(buildUpdateAccountSettingsFrame({
            id: 'checkpoint-fail-u1',
            seq: 11,
            accountId: 'checkpoint-fail-account',
            version: 6,
            content: { t: 'plain', v: { favoriteMachines: ['machine-cp'] } },
        }));

        const mmkv = getPersistenceStorage();
        const originalSet = mmkv.set.bind(mmkv);
        let failedOnce = false;
        vi.spyOn(mmkv, 'set').mockImplementation((key: string, value: string | number | boolean | Uint8Array) => {
            if (!failedOnce && key.includes('changes-cursor')) {
                failedOnce = true;
                throw new Error('simulated checkpoint storage failure');
            }
            return originalSet(key, value as never);
        });

        await homeCheckpointFail.runtime.handleUpdate(buildAccountSettingsChangedFrame({
            id: 'checkpoint-fail-u2',
            seq: 11,
            settingsVersion: 6,
        }));

        expect(failedOnce).toBe(true);
        expect(homeCheckpointFail.runtime.changesCursor).toBe('10');
        await waitForHomeGovernance(() => expect(homeCheckpointFail.changesRequests()).toHaveLength(1));
        expect(homeCheckpointFail.changesRequests()[0]?.search).toContain('after=10');
    });
});
