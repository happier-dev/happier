import { describe, expect, it, vi } from 'vitest';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { NOTIFICATION_CHANNELS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1, CONNECTED_PRESENTATION_ROWS_ROUTE_V1, CONNECTED_PRESENTATION_ACCOUNT_KV_KEY_V1, CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_KV_KEY_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { buildConnectedAccountCatalogPhysicalKeyV1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { SavedSecretCatalogEntryV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { REMOTE_HOST_ROWS_ROUTE_V1, RemoteHostRecordV1Schema } from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';

installDisconnectedServerSocketBoundary();
const { getMcpServerCatalogSnapshot } = await import('@/sync/store/settings/mcpServerCatalogSnapshot');
const { getProviderCatalogSnapshot } = await import('@/sync/store/settings/providerCatalogSnapshot');
const { getAcpCatalogSnapshot } = await import('@/sync/store/settings/acpCatalogSnapshot');
const { getConnectedAccountCatalogValue } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
const { getNotificationChannelCatalogValue } = await import('@/sync/store/settings/notificationChannelCatalogSnapshot');
const { getConnectedMetadataCatalog } = await import('@/sync/store/settings/connectedMetadataCatalogSnapshot');
const { applySavedSecretCatalogPage, getSavedSecretCatalogSnapshot } = await import('@/sync/store/settings/savedSecretCatalogSnapshot');
const { getRemoteHostCatalogSnapshot } = await import('@/sync/store/settings/remoteHostCatalogSnapshot');

describe('catalog mutation acknowledgement', () => {
    it('serves a presentation observer without reading acknowledgements, then supplies a full observer', async () => {
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const reads: string[] = [];
        const account = await restoreServerAccountForTest({ serverUrl: 'https://catalog-labels.example.test',
            accountId: 'account-catalog-labels', request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: 'account-catalog-labels' });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 || path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1) {
                    reads.push(path);
                    return Response.json({ status: 'present', revision: 4, content: { t: 'plain', v: { v: 1, entries: [] } } });
                }
                return createEmptyAccountBootstrapHttpResponse(path, init) ?? Response.json({ error: 'not_found' }, { status: 404 });
            } });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { retainAccountSettingsRawSnapshot } = await import('@/sync/engine/settings/accountSettingsRawSnapshot');
        const { observeConnectedMetadataCatalog } = await import('@/sync/engine/settings/connectedMetadataCatalogEngine');
        const context = await captureLazyActionAccountContext(account.home.id);
        const scope = context.accountLifetime.scope;
        let stopLabels: (() => void) | undefined;
        let stopFull: (() => void) | undefined;
        try {
            await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true));
            retainAccountSettingsRawSnapshot(scope, 7, {});
            stopLabels = observeConnectedMetadataCatalog(scope, 'presentation');
            await vi.waitFor(() => expect(getConnectedMetadataCatalog(scope).presentationRevision).toBe(4));
            expect(reads).toEqual([CONNECTED_PRESENTATION_ROWS_ROUTE_V1]);
            stopFull = observeConnectedMetadataCatalog(scope);
            await vi.waitFor(() => expect(getConnectedMetadataCatalog(scope).acknowledgementsRevision).toBe(4));
            expect(reads.filter(route => route === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1)).toHaveLength(1);
        } finally { stopFull?.(); stopLabels?.(); context.dispose(); await account.dispose(); }
    });

    it('shares the observed presentation row with finite presentation demand and refreshes once on revision change', async () => {
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { retainAccountSettingsRawSnapshot } = await import('@/sync/engine/settings/accountSettingsRawSnapshot');
        const { observeConnectedMetadataCatalog, readConnectedMetadataCatalogSnapshot } = await import('@/sync/engine/settings/connectedMetadataCatalogEngine');
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const accountId = 'account-catalog-presentation';
        const reads: string[] = [];
        let revision = 4;
        const account = await restoreServerAccountForTest({ serverUrl: 'https://catalog-presentation.example.test',
            accountId, request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 || path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1) {
                    reads.push(path);
                    return Response.json({ status: 'present', revision, content: { t: 'plain', v: { v: 1, entries: [] } } });
                }
                return createEmptyAccountBootstrapHttpResponse(path, init) ?? Response.json({ error: 'not_found' }, { status: 404 });
            } });
        const context = await captureLazyActionAccountContext(account.home.id);
        const scope = context.accountLifetime.scope;
        let stop: (() => void) | undefined;
        try {
            await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true));
            retainAccountSettingsRawSnapshot(scope, 7, {});
            stop = observeConnectedMetadataCatalog(scope, 'presentation');
            await vi.waitFor(() => expect(getConnectedMetadataCatalog(scope).presentationRevision).toBe(4));
            const readPresentation = () => readConnectedMetadataCatalogSnapshot(scope, undefined, 'presentation');
            await expect(readPresentation()).resolves.toMatchObject({ presentationRevision: 4 });
            expect.soft(reads).toEqual([CONNECTED_PRESENTATION_ROWS_ROUTE_V1]);

            const beforeChange = reads.length;
            revision++;
            publishHomeAccountChange(scope.serverId, [CONNECTED_PRESENTATION_ACCOUNT_KV_KEY_V1], {
                changeKinds: ['account'], entityRevisions: { [CONNECTED_PRESENTATION_ACCOUNT_KV_KEY_V1]: revision }, feedPageConsumed: true,
            });
            await vi.waitFor(() => expect(getConnectedMetadataCatalog(scope).presentationRevision).toBe(5));
            await expect(readPresentation()).resolves.toMatchObject({ presentationRevision: 5 });
            expect(reads.slice(beforeChange)).toEqual([CONNECTED_PRESENTATION_ROWS_ROUTE_V1]);
        } finally { stop?.(); context.dispose(); await account.dispose(); }
    });

    it('serves a finite metadata read and leaves legacy Settings maintenance to the first observer', async () => {
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const rawSettings = { dismissedCLIWarnings: { global: { 'known-warning': true } } };
        let countReads = false;
        let settingsReads = 0;
        let settingsWrites = 0;
        let catalogReads = 0;
        const account = await restoreServerAccountForTest({ serverUrl: 'https://catalog-retained-warning.example.test',
            accountId: 'account-catalog-retained-warning', request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/health' || path === '/v1/features' || path === '/v1/features/authenticated') {
                    return Response.json(createRootLayoutFeaturesResponse());
                }
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (path === '/v2/account/settings') {
                    if (countReads) {
                        if (init?.method === 'POST' || init?.method === 'PUT') settingsWrites++;
                        else settingsReads++;
                    }
                    return Response.json({ version: 7, content: { t: 'plain', v: rawSettings } });
                }
                if (path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 || path === CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1) {
                    catalogReads++;
                    return Response.json({ status: 'present', revision: 4, content: { t: 'plain', v: { v: 1, entries: [] } } });
                }
                if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: 'account-catalog-retained-warning' });
                return createEmptyAccountBootstrapHttpResponse(path, init) ?? Response.json({ error: 'not_found' }, { status: 404 });
            } });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { retainAccountSettingsRawSnapshot } = await import('@/sync/engine/settings/accountSettingsRawSnapshot');
        const { observeConnectedMetadataCatalog, readConnectedMetadataCatalogSnapshot } = await import('@/sync/engine/settings/connectedMetadataCatalogEngine');
        const context = await captureLazyActionAccountContext(account.home.id);
        const scope = context.accountLifetime.scope;
        let stopObserving: (() => void) | undefined;
        try {
            await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true));
            retainAccountSettingsRawSnapshot(scope, 7, rawSettings);
            countReads = true;
            const first = await readConnectedMetadataCatalogSnapshot(scope);
            expect(first.presentation.status).toBe('ready');
            await expect(readConnectedMetadataCatalogSnapshot(scope)).resolves.toBe(first);
            expect({ catalogReads, settingsReads, settingsWrites }).toEqual({ catalogReads: 2, settingsReads: 0, settingsWrites: 0 });
            stopObserving = observeConnectedMetadataCatalog(scope);
            await vi.waitFor(() => expect(settingsReads).toBeGreaterThan(0));
        } finally { stopObserving?.(); context.dispose(); await account.dispose(); }
    });

    it.each(['database_transaction_conflict_exhausted', 'database_transaction_timeout'] as const)(
        'keeps Provider server transaction refusal %s retryable with its typed cause and no automatic replay', async errorCode => {
        let writes = 0;
        const account = await restoreServerAccountForTest({ serverUrl: 'https://provider-rollback.example.test',
            accountId: 'account-provider-rollback', request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/health') return Response.json({});
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (path === '/v2/account/settings') return Response.json({ version: 7, content: { t: 'plain', v: {} } });
                if (path === '/v1/artifacts') return Response.json([]);
                if (path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 && init?.method === 'POST') {
                    writes += 1;
                    return Response.json({ error: errorCode, statusCode: 503 }, { status: 503 });
                }
                return Response.json({ error: 'not_found' }, { status: 404 });
            } });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { writeProviderCatalogInContext } = await import('./apiProviderCatalog');
        const context = await captureLazyActionAccountContext(account.home.id);
        try {
            await expect(writeProviderCatalogInContext(context, { catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
                expectedRevision: 7 })).rejects.toMatchObject({ code: 'provider_catalog_unavailable', retryable: true, action: 'retry',
                    failureCause: { phase: 'providers.connections.save', errorCode, httpStatus: 503 } });
            expect(writes).toBe(1);
        } finally { context.dispose(); await account.dispose(); }
    });

    it.each(['mcp', 'providers', 'acp', 'configurations', 'purposes', 'notifications', 'acknowledgements', 'saved-secrets', 'remote-hosts'] as const)(
        'settles %s and publishes its acknowledged row independently of revalidation', async domain => {
            const route = domain === 'configurations' || domain === 'purposes'
                ? `/v1/account/entity-rows/connected-accounts/${domain}` : domain === 'providers'
                    ? PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 : domain === 'notifications' ? NOTIFICATION_CHANNELS_ROUTE_V1
                        : domain === 'acknowledgements' ? CONNECTED_ACKNOWLEDGEMENTS_ROWS_ROUTE_V1
                            : domain === 'saved-secrets' ? '/v1/account/saved-secrets/resources'
                                : domain === 'remote-hosts' ? REMOTE_HOST_ROWS_ROUTE_V1 : `/v1/account/entity-rows/${domain}`;
            const host = RemoteHostRecordV1Schema.parse({ id: 'saved-host', name: 'Saved host', ssh: { target: 'owner@example.test', authMode: 'agent' },
                createdAt: 1, updatedAt: 1, lastUsedAt: null });
            const record = domain === 'mcp' ? { v: 1, servers: [], bindings: [] }
                : domain === 'providers' ? DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1
                : domain === 'acp' ? { v: 1, definitions: [] }
                : domain === 'notifications' ? { v: 1, channels: [] }
                : domain === 'acknowledgements' ? { v: 1, entries: [] }
                : domain === 'remote-hosts' ? { v: 1, hosts: [] }
                : domain === 'configurations' ? { key: domain, value: { v: 1, entries: [] } }
                    : { key: domain, value: { v: 1, bindings: [] } };
            let committed = false;
            let refreshStarted = false;
            let postWriteReadCount = 0;
            let nextRevision = 5;
            const retainsAcknowledgedWrite = domain === 'mcp' || domain === 'acp' || domain === 'notifications' || domain === 'remote-hosts';
            const retainsAcknowledgedRow = retainsAcknowledgedWrite || domain === 'providers' || domain === 'configurations' || domain === 'purposes' || domain === 'acknowledgements';
            let releaseRead!: () => void;
            const heldRead = new Promise<void>(resolve => { releaseRead = resolve; });
            const account = await restoreServerAccountForTest({ serverUrl: `https://ack-${domain}.example.test`,
                accountId: `ack-${domain}`, request: async (url, init) => {
                    const path = new URL(String(url)).pathname;
                    if (path === '/health') return Response.json({});
                    if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                    if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                    if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                    if (path === '/v2/account/settings') return Response.json({ version: 7, content: { t: 'plain', v: {} } });
                    if (path === '/v2/account/settings/history') {
                        if (committed) { refreshStarted = true; await heldRead; }
                        return Response.json({ snapshots: [] });
                    }
                    if (path === '/v1/artifacts') return Response.json([]);
                    if (domain === 'acknowledgements' && path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1) {
                        if (committed) { postWriteReadCount += 1; }
                        return Response.json({ status: 'present', revision: 4, content: { t: 'plain', v: { v: 1, entries: [] } } });
                    }
                    if (path === route) {
                        if (init?.method === 'POST') {
                            committed = true;
                            return Response.json({ status: 'updated', revision: 5, cursor: 5 });
                        }
                        if (retainsAcknowledgedRow) {
                            if (committed) postWriteReadCount += 1;
                            const value = domain === 'remote-hosts' && committed ? { v: 1, hosts: [host] } : record;
                            return Response.json({ status: 'present', revision: committed ? nextRevision : 4, content: { t: 'plain', v: value } });
                        }
                        if (committed) { refreshStarted = true; await heldRead; }
                        if (domain === 'saved-secrets') return Response.json({ resources: [] });
                        return Response.json({ status: 'present', revision: committed ? 5 : 4, content: { t: 'plain', v: record } });
                    }
                    return Response.json({ error: 'not_found' }, { status: 404 });
                } });
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const context = await captureLazyActionAccountContext(account.home.id);
            const scope = context.accountLifetime.scope;
            let result: unknown;
            let writing: Promise<unknown> | undefined;
            try {
                if (domain === 'mcp') {
                    const { writeMcpServerCatalogAndPublishInContext } = await import('./apiMcpServerCatalog');
                    writing = writeMcpServerCatalogAndPublishInContext(context, { catalog: { v: 1, servers: [], bindings: [] }, expectedRevision: 4 });
                } else if (domain === 'providers') {
                    const { writeProviderCatalogAndPublishInContext } = await import('./apiProviderCatalog');
                    writing = writeProviderCatalogAndPublishInContext(context, { catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, expectedRevision: 4 });
                } else if (domain === 'acp') {
                    const { writeAcpCatalogRecordAndPublishInContext } = await import('./apiAcpCatalog');
                    writing = writeAcpCatalogRecordAndPublishInContext(context, { record: { v: 1, definitions: [] }, expectedRevision: 4 });
                } else if (domain === 'notifications') {
                    const { writeNotificationChannelCatalogInContext, publishAcknowledgedNotificationChannelCatalog } = await import('./apiNotificationChannelCatalog');
                    writing = writeNotificationChannelCatalogInContext(context, { record: { v: 1, channels: [] }, expectedRevision: 4 })
                        .then(async receipt => { await publishAcknowledgedNotificationChannelCatalog(context); return receipt; });
                } else if (domain === 'acknowledgements') {
                    const { setConnectedAcknowledgementInContext } = await import('./apiConnectedMetadataCatalog');
                    writing = setConnectedAcknowledgementInContext(context, { subject: { kind: 'warning', warningId: 'acknowledged-warning',
                        scope: { kind: 'account' } }, acknowledged: true }).then(() => ({ status: 'updated', revision: 5 }));
                } else if (domain === 'saved-secrets') {
                    applySavedSecretCatalogPage({ scope, observedAt: 1, entries: [SavedSecretCatalogEntryV1Schema.parse({ ref: 'happier:shared-secret:v1:removed-secret',
                        source: 'shared_resource', relationship: 'owner', ownerAccountId: scope.accountId, name: 'Removed', kind: 'token', revision: 4,
                        materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } })] });
                    const { applySavedSecretCatalogDeletion } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
                    committed = true;
                    writing = applySavedSecretCatalogDeletion(scope, 'removed-secret').then(() => ({ status: 'updated', revision: 5 }));
                } else if (domain === 'remote-hosts') {
                    const { saveRemoteHostInContext } = await import('./apiRemoteHostCatalog');
                    writing = saveRemoteHostInContext(context, { host, expectedRevision: 4 }).then(receipt => {
                        if (!receipt.ok) throw new Error(`Unexpected remote-host refusal: ${receipt.reason}`);
                        return { status: 'updated', revision: receipt.revision };
                    });
                } else {
                    const { writeConnectedAccountCatalogRecordAndPublishInContext } = await import('./apiConnectedAccountCatalog');
                    writing = writeConnectedAccountCatalogRecordAndPublishInContext(context, { record: domain === 'configurations'
                        ? { key: 'configurations', value: { v: 1, entries: [] } } : { key: 'purposes', value: { v: 1, bindings: [] } }, expectedRevision: 4 });
                }
                void writing.then(value => { result = value; });
                if (retainsAcknowledgedWrite) {
                    await writing;
                    expect(postWriteReadCount).toBe(0);
                    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                    const observation = domain === 'mcp'
                        ? { observe: (await import('@/sync/engine/settings/mcpServerCatalogEngine')).observeMcpServerCatalog,
                            key: (await import('@happier-dev/protocol/mcp/servers/serverRowsV1')).MCP_SERVER_CATALOG_ACCOUNT_KEY_V1,
                            get: () => getMcpServerCatalogSnapshot(scope) }
                        : domain === 'acp'
                            ? { observe: (await import('@/sync/engine/settings/acpCatalogEngine')).observeAcpCatalog,
                                key: (await import('@happier-dev/protocol/acp/catalog/catalogRowsV1')).ACP_CATALOG_ACCOUNT_ROW_KEY_V1,
                                get: () => getAcpCatalogSnapshot(scope) }
                            : domain === 'notifications'
                                ? { observe: (await import('@/sync/engine/settings/notificationChannelCatalogEngine')).observeNotificationChannelCatalog,
                                    key: (await import('@happier-dev/protocol/account/settings/notificationChannelRecordV1')).NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1,
                                    get: () => getNotificationChannelCatalogValue(scope) }
                                : { observe: (await import('@/sync/engine/settings/remoteHostCatalogEngine')).observeRemoteHostCatalog,
                                    key: (await import('@happier-dev/protocol/remoteHosts/remoteHostRecordV1')).REMOTE_HOST_ACCOUNT_KV_KEY_V1,
                                    get: () => getRemoteHostCatalogSnapshot(scope) };
                    expect(observation.get()).toMatchObject({ revision: 5, stale: false });
                    const release = observation.observe(scope);
                    try {
                        publishHomeAccountChange(scope.serverId, [observation.key], {
                            entityRevisions: { [observation.key]: 5 }, feedPageConsumed: true,
                        });
                        expect(observation.get()).toMatchObject({ revision: 5, stale: false });
                        expect(postWriteReadCount).toBe(0);
                        nextRevision = 6;
                        publishHomeAccountChange(scope.serverId, [observation.key], {
                            entityRevisions: { [observation.key]: 6 }, feedPageConsumed: true,
                        });
                        await expect.poll(() => observation.get()).toMatchObject({ revision: 6, stale: false });
                        expect(postWriteReadCount).toBe(1);
                    } finally { release(); }
                } else if (domain === 'providers') {
                    await writing;
                    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                    const { readProviderCatalogForAction } = await import('@/sync/engine/settings/providerCatalogEngine');
                    await expect(readProviderCatalogForAction(scope)).resolves.toMatchObject({ status: 'ready', revision: 5 });
                    expect(postWriteReadCount).toBe(0);
                    expect(getProviderCatalogSnapshot(scope)?.catalog).toMatchObject({ status: 'ready', revision: 5 });
                    nextRevision = 6;
                    publishHomeAccountChange(scope.serverId, [PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1]);
                    await expect(readProviderCatalogForAction(scope)).resolves.toMatchObject({ status: 'ready', revision: 6 });
                    expect(postWriteReadCount).toBe(1);
                } else if (domain === 'configurations' || domain === 'purposes') {
                    await writing;
                    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                    const { observeConnectedAccountCatalog } = await import('@/sync/engine/settings/connectedAccountCatalogEngine');
                    expect(postWriteReadCount).toBe(0);
                    expect(getConnectedAccountCatalogValue(scope, domain)).toMatchObject({ status: 'ready', revision: 5, stale: false });
                    const unobserve = observeConnectedAccountCatalog(scope, domain);
                    try {
                        expect(postWriteReadCount).toBe(0);
                        nextRevision = 6;
                        publishHomeAccountChange(scope.serverId, [buildConnectedAccountCatalogPhysicalKeyV1(domain)]);
                        await expect.poll(() => getConnectedAccountCatalogValue(scope, domain).revision).toBe(6);
                        expect(postWriteReadCount).toBe(1);
                    } finally { unobserve(); }
                } else if (domain === 'acknowledgements') {
                    await writing;
                    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
                    const { observeConnectedMetadataCatalog } = await import('@/sync/engine/settings/connectedMetadataCatalogEngine');
                    expect(postWriteReadCount).toBe(0);
                    expect(getConnectedMetadataCatalog(scope)).toMatchObject({ acknowledgementsRevision: 5, acknowledgementsStale: false });
                    const unobserve = observeConnectedMetadataCatalog(scope);
                    try {
                        nextRevision = 6;
                        publishHomeAccountChange(scope.serverId, [CONNECTED_ACKNOWLEDGEMENTS_ACCOUNT_KV_KEY_V1]);
                        await expect.poll(() => getConnectedMetadataCatalog(scope).acknowledgementsRevision).toBe(6);
                        expect(postWriteReadCount).toBeGreaterThanOrEqual(1);
                    } finally { unobserve(); }
                } else {
                    await expect.poll(() => refreshStarted).toBe(true);
                }
                expect(result).toMatchObject({ status: 'updated', revision: 5 });
                const projectedRevision = domain === 'mcp' ? getMcpServerCatalogSnapshot(scope).revision
                    : domain === 'providers' ? getProviderCatalogSnapshot(scope)?.revision
                    : domain === 'notifications' ? getNotificationChannelCatalogValue(scope).revision
                    : domain === 'acp' || domain === 'acknowledgements' || domain === 'saved-secrets' || domain === 'remote-hosts'
                        ? undefined : getConnectedAccountCatalogValue(scope, domain).revision;
                if (domain === 'acp') expect(getAcpCatalogSnapshot(scope)?.data).toEqual({ v: 1, definitions: [] });
                else if (domain === 'acknowledgements') expect(getConnectedMetadataCatalog(scope).acknowledgementsRevision).toBe(6);
                else if (domain === 'saved-secrets') expect(getSavedSecretCatalogSnapshot(scope)?.data).toEqual([]);
                else if (domain === 'remote-hosts') expect(getRemoteHostCatalogSnapshot(scope)?.data).toEqual([host]);
                else expect(projectedRevision).toBe(retainsAcknowledgedRow ? 6 : 5);
            } finally {
                releaseRead();
                await writing;
                context.dispose();
                await account.dispose();
            }
        });
});
