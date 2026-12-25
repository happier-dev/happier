import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installConnectedServicesCommonModuleMocks } from '@/components/settings/connectedServices/connectedServicesTestHelpers';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { ConnectedAccountCatalogRecordV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { WebhookNotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { DEFAULT_NOTIFICATION_CHANNEL_TOPICS_V1 } from '@happier-dev/protocol/account/settings/notificationChannels';

installConnectedServicesCommonModuleMocks();
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await import('@/sync/domains/state/storageStore');
await import('@/sync/store/hooks');
await import('@/sync/ops/actions/defaultActionExecutor');
const { readProviderCatalog } = await import('@/sync/api/account/apiProviderCatalog');
const { readConnectedAccountCatalog } = await import('@/sync/api/account/apiConnectedAccountCatalog');
const { readNotificationChannelCatalogProjection } = await import('@/sync/api/account/apiNotificationChannelCatalog');
const { readConnectedMetadataCatalogProjection } = await import('@/sync/api/account/apiConnectedMetadataCatalog');
const { readMcpServerCatalog } = await import('@/sync/api/account/apiMcpServerCatalog');
const { readAcpCatalog } = await import('@/sync/api/account/apiAcpCatalog');
const { applyProviderCatalogSnapshot, getProviderCatalogSnapshot, resetProviderCatalogSnapshotsForTests } = await import('@/sync/store/settings/providerCatalogSnapshot');
const { applyConnectedAccountCatalogSnapshot, getConnectedAccountCatalogValue, resetConnectedAccountCatalogSnapshotsForTests } = await import('@/sync/store/settings/connectedAccountCatalogSnapshot');
const { applyNotificationChannelCatalogSnapshot, getNotificationChannelCatalogValue, resetNotificationChannelCatalogSnapshotsForTests } = await import('@/sync/store/settings/notificationChannelCatalogSnapshot');
const { applyConnectedMetadataCatalogSnapshot, getConnectedMetadataCatalog } = await import('@/sync/store/settings/connectedMetadataCatalogSnapshot');

beforeEach(async () => {
    await home.reset();
    installHomeGovernanceBoundaries(home);
    setRuntimeFetch(home.request);
});
afterEach(async () => {
    resetProviderCatalogSnapshotsForTests();
    resetConnectedAccountCatalogSnapshotsForTests();
    resetNotificationChannelCatalogSnapshotsForTests();
    await home.reset();
    resetRuntimeFetch();
});

describe('private catalog Account admission', () => {

    it.each([401, 403])('preserves currentness HTTP %s admission for the adjacent MCP and ACP readers', async status => {
        const accountId = `adjacent-mode-denial-${status}`;
        const serverId = await home.addHome({ name: 'Adjacent catalog admission', serverUrl: `https://adjacent-mode-denial-${status}.example.test`,
            accountId, currentAccount: true, accountEncryptionMode: 'plain', active: false });
        const scope = { serverId, accountId };
        home.answer(serverId, 'GET /v1/account/encryption/currentness', { select: () => { throw new TypeError('Network request failed'); } });
        expect(await readMcpServerCatalog(scope)).toMatchObject({ status: 'unavailable', reason: 'unreachable' });
        expect(await readAcpCatalog(scope)).toMatchObject({ catalog: { status: 'unavailable', reason: 'unreachable' } });
        home.answer(serverId, 'GET /v1/account/encryption/currentness', { status, body: { error: 'denied' } });
        // A refused sign-in ends the Account scope the first read held; the next read finds nobody signed in.
        expect(await readMcpServerCatalog(scope)).toMatchObject({ status: 'unavailable', reason: status === 401 ? 'scope-retired' : 'forbidden' });
        expect(await readAcpCatalog(scope)).toMatchObject({ catalog: { status: 'unavailable', reason: status === 401 ? 'unauthorized' : 'forbidden' } });
    });

    it.each([
        { status: 401, reason: 'unauthorized', body: { error: 'denied' } },
        { status: 403, reason: 'forbidden', body: { error: 'denied' } },
        { status: 400, reason: 'encryption-material-unavailable', body: { error: 'migration-required',
            recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } } },
    ])('withdraws every loaded projection on currentness HTTP $status but retains it on network failure', async ({ status, reason, body }) => {
        const accountId = `catalog-mode-denial-${status}`;
        const serverId = await home.addHome({ name: 'Catalog admission', serverUrl: `https://catalog-mode-denial-${status}.example.test`,
            accountId, currentAccount: true, accountEncryptionMode: 'plain', active: false });
        const scope = { serverId, accountId };
        home.answer(serverId, 'GET /v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });

        const provider = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: 'pc_private', source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
                role: 'named', displayName: 'Private provider', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }] });
        const service = { pluginId: 'custom.catalog-admission', localId: 'service' };
        const configurations = ConnectedAccountCatalogRecordV1Schema.parse({ key: 'configurations', value: { v: 1,
            entries: [{ service, modeId: 'api', revision: '1', values: { endpoint: 'https://private.example.test' }, secretRefs: {} }] } });
        const purposes = ConnectedAccountCatalogRecordV1Schema.parse({ key: 'purposes', value: { v: 1,
            bindings: [{ purpose: { consumer: service, purpose: 'coding' }, target: { kind: 'account', account: { service, accountId: 'private-account' } } }] } });
        const channel = WebhookNotificationChannelRecordV1Schema.parse({ v: 1, id: 'private-webhook', kind: 'webhook',
            url: 'https://private.example.test/hook', topics: DEFAULT_NOTIFICATION_CHANNEL_TOPICS_V1, signingSecretRef: null });
        applyProviderCatalogSnapshot(scope, { status: 'ready', revision: 3, catalog: provider }, true);
        applyConnectedAccountCatalogSnapshot(scope, 'configurations', { status: 'ready', revision: 3, record: configurations }, true);
        applyConnectedAccountCatalogSnapshot(scope, 'purposes', { status: 'ready', revision: 3, record: purposes }, true);
        applyNotificationChannelCatalogSnapshot(scope, { catalog: { status: 'ready', revision: 3, channels: [channel], diagnostics: [] }, rawSettings: {}, sourceSettingsVersion: 0 }, true);
        applyConnectedMetadataCatalogSnapshot(scope, {
            presentation: { status: 'ready', revision: 3, entries: [{ v: 1, subject: { kind: 'account', account: { service, accountId: 'private-account' } }, label: 'Private label' }], diagnostics: [] },
            acknowledgements: { status: 'ready', revision: 3, entries: [{ v: 1, subject: { kind: 'warning', warningId: 'private-warning', scope: { kind: 'account' } }, acknowledged: true }], diagnostics: [] },         }, true);
        const readPrivateData = () => ({ provider: getProviderCatalogSnapshot(scope)?.data,
            configurations: getConnectedAccountCatalogValue(scope, 'configurations').value,
            purposes: getConnectedAccountCatalogValue(scope, 'purposes').value,
            channels: getNotificationChannelCatalogValue(scope).channels,
            labels: getConnectedMetadataCatalog(scope).labelsByKey,
            acknowledgements: getConnectedMetadataCatalog(scope).acknowledgementsByKey });
        const healthy = readPrivateData();
        expect(healthy.channels).toHaveLength(1);
        expect(Object.values(healthy.labels)).toEqual(['Private label']);
        const refresh = async () => {
            applyProviderCatalogSnapshot(scope, await readProviderCatalog(scope), true);
            applyConnectedAccountCatalogSnapshot(scope, 'configurations', await readConnectedAccountCatalog(scope, 'configurations'), true);
            applyConnectedAccountCatalogSnapshot(scope, 'purposes', await readConnectedAccountCatalog(scope, 'purposes'), true);
            applyNotificationChannelCatalogSnapshot(scope, await readNotificationChannelCatalogProjection(scope), true);
            applyConnectedMetadataCatalogSnapshot(scope, await readConnectedMetadataCatalogProjection(scope), true);
        };
        home.answer(serverId, 'GET /v1/account/encryption/currentness', { select: () => { throw new TypeError('Network request failed'); } });
        await refresh();
        expect(readPrivateData()).toEqual(healthy);

        home.answer(serverId, 'GET /v1/account/encryption/currentness', { status, body });
        await refresh();
        // The read whose sign-in was refused ends with its Account scope; the next one finds nobody signed in.
        if (status === 401) await refresh();
        expect(getProviderCatalogSnapshot(scope)?.catalog).toMatchObject({ status: 'unavailable', reason });
        expect(getConnectedAccountCatalogValue(scope, 'configurations')).toMatchObject({ status: 'unavailable', reason });
        expect(getConnectedAccountCatalogValue(scope, 'purposes')).toMatchObject({ status: 'unavailable', reason });
        expect(getNotificationChannelCatalogValue(scope)).toMatchObject({ status: 'unavailable', reason });
        expect(getConnectedMetadataCatalog(scope)).toMatchObject({ presentation: { status: 'unavailable', reason }, acknowledgements: { status: 'unavailable', reason } });
        expect(readPrivateData()).toEqual({ provider: null, configurations: null, purposes: null, channels: [], labels: {}, acknowledgements: {} });
        expect(home.requests.filter(request => request.path.includes('/entity-rows/'))).toEqual([]);
    });
});
