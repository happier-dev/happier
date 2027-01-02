import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createConnection, createServer as createTcpServer } from 'node:net';
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { act, createElement, Fragment } from 'react';
import {
    DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1, SAVED_DATABASE_QUERY_READ_ACTION_V1,
    computeSavedDatabaseQueryContentDigestV1, encodeAnalyticsViewArtifact, openAnalyticsViewArtifact,
} from '@happier-dev/database-protocol/v1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { WORKFLOW_TRIGGER_UPDATE_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { PLUGIN_MANIFEST as channelsManifest } from '@happier-dev/plugins-channels/manifest';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { normalizePluginAccountCollectionContractsV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import {
    SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1, SHARED_SAVED_SECRET_ACTION_PATHS_V1, SharedSavedSecretCreateInputV1Schema,
    type SharedSavedSecretCreateInputV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ConversationNotificationDestinationV1Schema } from '@happier-dev/channels-protocol/v1';
import { Platform } from 'react-native';
import { expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { AutomationDefinitionCreateRequestSchema, AutomationDefinitionDetailSchema, AutomationDefinitionReconcileRequestSchema, AutomationTriggerPatchRequestSchema, type AutomationCloudDataViewTarget, type AutomationDefinitionDetail } from '@happier-dev/protocol/automations/automationApiV3';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1, BROKER_WITHDRAW_ENTRY_PATH_V1,
    HOME_BROKER_ENTRIES_PATH_V1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_PERMISSIONS_PATH_V1, BROKER_WITHDRAW_PERMISSION_PATH_V1, HOME_BROKER_PERMISSIONS_PATH_V1,
    HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, BrokerPermissionEnrollmentV1Schema,
    SignedBrokerPermissionWithdrawalV1Schema, type BrokerPermissionRefV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HostedDataViewBrokerPublishInputV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';

import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';

import { createBrokerTestDatabase } from '../../../../../server/sources/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker } from '../../../../../server/sources/app/deployments/privateBroker/privateDeploymentBroker';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createWorkflowAutomationHttpBoundary, selectWorkflowAutomationDetailsFixture, selectWorkflowAutomationListFixture } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { answerSourceDeclaredAccountPluginForHome } from '@/dev/testkit/harness/portableAccountPlugin';
import { installBundledPluginUiDeclarationsForTest } from '@/dev/testkit/mocks/bundledPluginUiAssets';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const home = createHomeGovernanceHarness();
vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => import('@/dev/testkit/mocks/bundledPluginUiAssets'));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true, confirmResult: true }).module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/components/ui/popover/Popover', async (importOriginal) => (await import('@/dev/testkit/mocks/popover'))
    .createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 350, placement: 'bottom', presentation: 'sheet' }));
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();

const databaseBoundary = vi.hoisted(() => ({ port: 0 }));
vi.mock('node:net', async importOriginal => {
    const net = await importOriginal<typeof import('node:net')>();
    return { ...net, createConnection: (options: import('node:net').NetConnectOpts) => {
        if ('port' in options && options.host === '127.0.0.1' && options.port === 5432 && databaseBoundary.port) {
            return net.createConnection({ ...options, port: databaseBoundary.port });
        }
        return net.createConnection(options);
    } };
});

it.each([
    { name: 'preserves report approvals through replacements', companionCheck: null },
    { name: 'saves and runs the default report on a single-Home Broker', companionCheck: 'readSingle' },
    { name: 'resumes a paused database check after turning it on first', companionCheck: 'resumeDatabaseCheck', allowFirst: false },
    { name: 'resumes a paused database check after allowing it first', companionCheck: 'resumeDatabaseCheck', allowFirst: true },
    { name: 'refuses a shared-Broker Analytics report when saving', companionCheck: 'readShared' },
    { name: 'saves a separate broker-held login for each report schedule', companionCheck: 'databaseLogin' },
    { name: 'saves and reopens a Home check experiment, then changes to Tell me', companionCheck: 'experiment' },
    { name: 'keeps a Home Look step time limit cleared when the sheet reopens', companionCheck: 'deadline' },
    { name: 'saves a Home check with a Project script and changes only its limit', companionCheck: 'ownScript' },
    { name: 'saves a Home check with a saved prompt and Agent and changes only its limit', companionCheck: 'ownPrompt' },
    { name: 'saves a Home check with a saved Automation and changes only its limit', companionCheck: 'ownAutomation' },
    { name: 'Monitoring Stop removes the Home check and its armed companion Workflow', companionCheck: 'stop' },
    { name: 'Monitoring Undo restores the companion Workflow for the restored Home check', companionCheck: 'undo' },
] as const)('$name', async (scenario) => {
    const { companionCheck } = scenario;
    const ownResponse = companionCheck === 'ownScript' || companionCheck === 'ownPrompt' || companionCheck === 'ownAutomation';
    if (companionCheck === 'experiment' || companionCheck === 'deadline' || ownResponse) {
        const { createProviderSettingsHarness, installBundledProviderDeclarationsRpcBoundary, installProviderSettingsRpcBoundary } =
            await import('@/dev/testkit/harness/providerSettingsHarness');
        const daemon = createProviderSettingsHarness({ machines: [] });
        installBundledProviderDeclarationsRpcBoundary(daemon);
        installProviderSettingsRpcBoundary(daemon);
    } else {
        installDisconnectedServerSocketBoundary();
    }
    const accountId = 'installed-account';
    const homeId = `srv_${'d'.repeat(32)}`;
    const serverUrl = 'https://data-view-authoring.test';
    const artifactId = randomUUID();
    const environmentId = 'analytics-prod';
    const projectId = 'project-source';
    const schedule = { kind: 'interval', everyMs: 900_000, scheduleExpr: null, timezone: null } as const;
    await home.reset();
    const manifest = PluginPortableReleaseManifestV1Schema.parse(channelsManifest);
    const contracts = normalizePluginAccountCollectionContractsV1({ pluginId: manifest.id, contributions: manifest.contributes.accountCollections });
    installBundledPluginUiDeclarationsForTest([{ pluginId: manifest.id, pluginVersion: manifest.version, displayName: resolvePluginLocalizedStringV2Text(manifest.displayName),
        packageName: '@happier-dev/plugins-channels', entriesById: {}, normalizedManifest: manifest, artifactGraphs: [],
        collectionContracts: contracts.map(({ pluginId, collectionId, schemaVersion, contractDigest }) =>
            ({ pluginId, collectionId, schemaVersion, contractDigest })),
    }]);
    await loadSyncSingletonForTests();
    const serverId = await home.addHome({ name: 'Data View Home', serverUrl, accountId, serverIdentityId: homeId, currentAccount: true });
    const features = createRootLayoutFeaturesResponse();
    tryWriteServerEnabledBitInPlace(features, 'workflows', true);
    tryWriteServerEnabledBitInPlace(features, 'plugins', true);
    answerSourceDeclaredAccountPluginForHome(home, serverId, manifest.id);
    tryWriteServerEnabledBitInPlace(features, 'automations', true);
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    home.answer(serverId, 'GET /v1/account/encryption', { body: { mode: 'plain', updatedAt: 0 } });
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    await home.setActionPolicy(serverId, ['workflow.trigger.add'], 'ui', 'allowed');
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });

    // The setup Action emits the real create request. The Home boundary retains its reviewed cursor.
    let startsAt = Date.now() + schedule.everyMs;
    let askedView: AutomationCloudDataViewTarget | undefined;
    const automations = createWorkflowAutomationHttpBoundary();
    // Only the exact schedule review includes the Broker delivery review.
    const listRows = () => [...automations.rows.values()].map(({ hostedDataViewDeliveryReview: _review, ...row }) => row);
    home.answer(serverId, 'POST /v3/automations/query', { select: async (raw, { url, init }) => {
        if (typeof raw === 'object' && raw !== null && 'proposedSchedule' in raw) {
            return { body: { status: 'ready', nextRunAt: startsAt } };
        }
        if (typeof raw === 'object' && raw !== null && 'details' in raw && raw.details === true) {
            return { body: selectWorkflowAutomationDetailsFixture(listRows(), raw) };
        }
        if (typeof raw === 'object' && raw !== null && 'triggerEventDeclarations' in raw) {
            const response = await automations.handle(new URL(url), init);
            if (!response?.ok) throw new Error('Expected the Home to answer event declarations');
            return { body: await response.json() };
        }
        return { body: selectWorkflowAutomationListFixture(listRows(), raw) };
    } });
    home.answer(serverId, 'GET /v3/automations', { select: (_raw, { url }) => ({
        body: selectWorkflowAutomationListFixture(listRows(), Object.fromEntries(new URL(url).searchParams)),
    }) });
    home.answer(serverId, 'POST /v3/automations', { select: async (raw, request) => {
        const create = AutomationDefinitionCreateRequestSchema.parse(raw);
        if (!create.cloudDataView) {
            const response = await automations.handle(new URL(request.url), request.init);
            if (!response?.ok) throw new Error('Expected the Home to create the companion trigger');
            const path = `/v3/automations/${create.automationId}`;
            for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
                home.answer(serverId, `${method} ${path}`, { select: async (_input, detail) => {
                    const reply = await automations.handle(new URL(detail.url), detail.init);
                    if (!reply) throw new Error('Expected the companion trigger storage');
                    return { status: reply.status, body: await reply.json() };
                } });
            }
            return { body: await response.json() };
        }
        askedView = create.cloudDataView;
        const reviewedStart = create.triggers[0]?.intervalStartsAt;
        expect(reviewedStart).toBe(startsAt);
        const response = await automations.handle(new URL(request.url), request.init);
        if (!response?.ok) throw new Error('Expected the Home to create the schedule');
        const row = AutomationDefinitionDetailSchema.parse(await response.json());
        const body = AutomationDefinitionDetailSchema.parse({ ...row, hostedDataViewArtifactId: artifactId,
            triggers: row.triggers.map(trigger => ({ ...trigger, revision: 0, nextRunAt: reviewedStart })) });
        return { body };
    } });

    const os = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    let storage: Awaited<ReturnType<typeof createBrokerTestDatabase>> | undefined;
    let sourceDatabase: Awaited<ReturnType<typeof createBrokerTestDatabase>> | undefined;
    let sourceTls: Awaited<ReturnType<typeof createEphemeralTlsServerFixture>> | undefined;
    let sourceListener: ReturnType<typeof createTcpServer> | undefined;
    let sourceUrl: string | undefined;
    const certificates = getCACertificates('default');
    let broker: Awaited<ReturnType<typeof createPrivateDeploymentBroker>> | undefined;
    const sends: string[] = [];
    const replacementToken = '123456789:BBBBBBB_123456789012345678901234';
    const initialToken = '123456789:AAAAAAA_123456789012345678901234';
    const clickhouse = createServer(async (request, response) => {
        const url = new URL(request.url!, 'http://localhost');
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const sql = (url.searchParams.get('query') ?? Buffer.concat(chunks).toString()).trim();
        if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return response.end();
        if (sql.includes('grouping(bucket)')) {
            return response.end([
                { isTotal: 1, bucket: 0, events: 40, actors: 12 },
                { isTotal: 0, bucket: Number(url.searchParams.get('param_since')), events: 40, actors: 12 },
            ].map(row => JSON.stringify(row)).join('\n'));
        }
        response.statusCode = 400;
        return response.end('Unexpected ClickHouse query');
    });
    let releaseDatabaseProjection: (() => void) | undefined;
    try {
        const databaseActionBoundary = companionCheck === 'databaseLogin'
            ? await prepareDatabaseActionBoundary(serverId, homeId) : undefined;
        releaseDatabaseProjection = databaseActionBoundary?.release;
        connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId,
            credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: home.request,
            configureSocket: databaseActionBoundary?.configureSocket });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the installed Account scope');
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(new Uint8Array(32).fill(71));
        const key = { keyId: 'schedule-broker-fixture', publicKey, privateKey };
        const brokerId = 'schedule-broker';
        const wrappingKey = { keyId: key.keyId, publicKey: encodeBase64(publicKey, 'base64url') };
        const proofLifetimeMs = 30_000;
        storage = await createBrokerTestDatabase();
        if (companionCheck === 'resumeDatabaseCheck') {
            sourceDatabase = await createBrokerTestDatabase();
            sourceTls = await createEphemeralTlsServerFixture();
            const { secureContext } = sourceTls;
            setDefaultCACertificates([...certificates, await readFile(sourceTls.caCertificatePath, 'utf8')]);
            const upstream = new URL(sourceDatabase.url);
            const target = new URL(upstream);
            target.port = '5432';
            target.searchParams.delete('sslmode');
            sourceUrl = target.href;
            // Negotiate TLS at the fixture boundary, then forward to the separate SQL engine.
            const listener = createTcpServer(socket => {
                socket.once('data', request => {
                    if (typeof request === 'string' || request.length !== 8 || request.readUInt32BE(4) !== 80877103) {
                        socket.destroy();
                        return;
                    }
                    socket.write('S');
                    const encrypted = new TLSSocket(socket, { isServer: true, secureContext });
                    const postgres = createConnection({ host: upstream.hostname, port: Number(upstream.port) });
                    encrypted.on('error', () => postgres.destroy());
                    postgres.on('error', () => encrypted.destroy());
                    encrypted.on('close', () => postgres.destroy());
                    postgres.on('close', () => encrypted.destroy());
                    encrypted.pipe(postgres).pipe(encrypted);
                });
            });
            sourceListener = listener;
            await new Promise<void>((ready, reject) => {
                listener.once('error', reject);
                listener.listen(0, '127.0.0.1', ready);
            });
            const endpoint = listener.address();
            if (!endpoint || typeof endpoint === 'string') throw new Error('Expected the database TLS listener');
            databaseBoundary.port = endpoint.port;
        }
        const token = randomUUID();
        await new Promise<void>((ready, reject) => {
            clickhouse.once('error', reject);
            clickhouse.listen(0, '127.0.0.1', ready);
        });
        const address = clickhouse.address();
        if (!address || typeof address === 'string') throw new Error('Expected the ClickHouse listener');
        const listener = await createPrivateDeploymentBroker({
            databaseUrl: storage.url, brokerId: brokerId, key,
            submissionTokens: [{ homeId, token }, ...(companionCheck === 'readShared'
                ? [{ homeId: `srv_${'e'.repeat(32)}`, token: randomUUID() }] : [])],
            proofLifetimeMs: proofLifetimeMs,
            ...(companionCheck === 'resumeDatabaseCheck' ? {
                databaseEnv: { NODE_ENV: 'test', HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST: '{"hostnames":["127.0.0.1"],"cidrs":["127.0.0.0/8"]}' },
            } : {}),
            analyticsEnv: { NODE_ENV: 'test', HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: `http://127.0.0.1:${address.port}` },
            resolveProviderAddresses: async () => ['1.1.1.1'],
            fetchProvider: async (target, init) => {
                const [bot, method] = new URL(String(target)).pathname.slice(1).split('/');
                if (method === 'getMe') return Response.json({ ok: true, result: {
                    id: 123, is_bot: true, first_name: 'Report', username: 'HappierBot',
                } });
                if (method !== 'sendDocument') throw new Error(`Unexpected Telegram effect ${method}`);
                expect(await new Response(init?.body).text()).toMatch(/name="chat_id"\r?\n\r?\n456/);
                sends.push(bot.slice(3));
                return Response.json({ ok: true, result: { message_id: sends.length } });
            },
        });
        broker = listener;
        const { newHostedDataViewAutomationDraft, renewHostedDataViewAutomation, saveHostedDataViewAutomation } =
            await import('./hostedDataViewAutomation');
        const target = { dataViewId: randomUUID(), revision: 1 };
        const source = { kind: 'analytics_view' as const, definition: { operation: 'trend' as const,
            input: { serverId: homeId, environmentId, since: 0, until: 60_000, bucketMs: 60_000 }, measure: 'uniqueActors' as const } };
        const trigger = { kind: 'schedule', enabled: true, schedule } as const;
        startsAt = Date.now() + schedule.everyMs;
        const config = await import('@/sync/runtime/appConfig');
        const installedBroker = vi.spyOn(config, 'loadAppConfig').mockReturnValue({ happierCloudBrokerPin: {
            v: 1, homeId, homeOrigin: serverUrl, brokerId: brokerId, wrappingKey: wrappingKey,
            callbackUrl: 'https://broker.test/v1/broker/oauth/callback', appCallbackUrl: 'https://app.test/oauth/connected-account/callback',
            proofLifetimeMs: proofLifetimeMs,
        } });
        try {
            const delivery = {
                kind: 'digest' as const,
                destination: ConversationNotificationDestinationV1Schema.parse({
                    connectionId: 'telegram-fixture', endpoint: { kind: 'direct', audience: 'direct', id: '456' },
                }),
                credential: { resourceId: 'telegram-secret', resourceRevision: 1 },
            };
            const report = newHostedDataViewAutomationDraft(artifactId, delivery);
            await home.setActionPolicy(serverId, ['workflow.trigger.add', 'artifact.get'], 'ui', 'allowed');
            await expect(saveHostedDataViewAutomation(report, trigger, accountLifetime)).rejects.toMatchObject({ rawCode: 'source_unavailable' });
            expect(automations.creates).toHaveLength(0);

            await home.setActionPolicy(serverId, ['workflow.trigger.add', 'workflow.trigger.update', 'workflow.trigger.list'], 'ui', 'allowed');
            const relay = (url: string, input: unknown) => listener.app.inject({
                method: 'POST', url, payload: JSON.stringify(input),
                headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            });
            let interruptedPredecessor: BrokerPermissionRefV1 | undefined;
            let beforeBrokerWithdrawal: ((permission: BrokerPermissionRefV1) => Promise<void>) | undefined;
            let lostSuccessor: BrokerPermissionRefV1 | undefined;
            const lostBrokerAnswers: number[] = [];
            for (const [homePath, brokerPath] of [
                [HOME_BROKER_PERMISSIONS_PATH_V1, BROKER_PERMISSIONS_PATH_V1],
                [HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, BROKER_WITHDRAW_PERMISSION_PATH_V1],
            ]) {
                home.answer(serverId, `POST ${homePath}`, { select: async input => {
                    if (brokerPath === BROKER_WITHDRAW_PERMISSION_PATH_V1 && interruptedPredecessor
                        && (input as { request?: BrokerPermissionRefV1 }).request?.permissionId === interruptedPredecessor.permissionId) {
                        return { status: 503, body: { error: 'unavailable' } };
                    }
                    if (brokerPath === BROKER_WITHDRAW_PERMISSION_PATH_V1 && beforeBrokerWithdrawal) {
                        await beforeBrokerWithdrawal(SignedBrokerPermissionWithdrawalV1Schema.parse(input).request);
                    }
                    const response = await relay(brokerPath, input);
                    if (lostSuccessor && (brokerPath === BROKER_PERMISSIONS_PATH_V1
                        ? BrokerPermissionEnrollmentV1Schema.parse(input).permission.permissionId
                        : SignedBrokerPermissionWithdrawalV1Schema.parse(input).request.permissionId) === lostSuccessor.permissionId) {
                        lostBrokerAnswers.push(response.statusCode);
                        return { status: 409, body: { ok: false, error: 'outcome_unknown', errorCode: 'outcome_unknown' } };
                    }
                    return { status: response.statusCode, body: response.json() };
                } });
            }
            home.answer(serverId, `POST ${HOSTED_DATA_VIEW_PUBLISH_PATH_V1}`, { select: input => {
                const { id, viewRevision } = HostedDataViewBrokerPublishInputV1Schema.parse(input);
                return { body: { ok: true, id, revision: viewRevision } };
            } });
            const { deriveWorkflowObservationTriggerIdentityV1 } = await import('@happier-dev/protocol/workflows/workflowInvocationIdentityV1');
            const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
            const { prepareInstalledBrokerEntry, prepareInstalledBrokerWithdrawal, verifyInstalledBrokerWithdrawalReceipt } = await import('@/sync/ops/actions/actionAccountAutomationArming');
            const { bindUiBrokerAccount } = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
            const { enrollHostedDataViewBrokerDelivery, prepareHostedDataViewBrokerDelivery, readHostedDataViewBrokerReview } = await import('./hostedDataViewDeliveryBroker');
            const signal = new AbortController().signal;
            const operation = { accountLifetime, signal };
            if (companionCheck === 'databaseLogin') {
                const { Modal } = await import('@/modal');
                const { readHostedDataViewBrokerSource } = await import('./hostedDataViewBrokerSource');
                const savedQuery = { ownerAccountId: accountId, rowId: 'schedule-query', revision: 1 };
                const connectionRef = { ownerAccountId: accountId, connectionId: 'reporting-db' };
                const exact = { connectionRef, sql: 'SELECT 13 AS count', parameters: [] };
                const series = { periodColumn: 'period', measureColumn: 'count', granularity: 'hour' } as const;
                const openDatabaseView = (
                    presentation: { kind: 'table'; series: typeof series } | { kind: 'chart'; series: typeof series },
                ) => openAnalyticsViewArtifact({
                    ...encodeAnalyticsViewArtifact({ title: 'Row count', source: { kind: 'database-query', savedQuery }, presentation }),
                    artifactId, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
                    revision: { headerVersion: 1, bodyVersion: 1 },
                });
                const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
                const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
                const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
                const machine = await answerExternalActionAccountForHome(home, serverId, {
                    machineId: 'db-workbench', tokenEpoch: 0, actionId: ACTION_INVOKE_ACTION_ID_V1,
                    execute: value => {
                        const { action, input } = ActionInvokeInputSchema.parse(value);
                        if ('localId' in action && action.localId === SAVED_DATABASE_QUERY_READ_ACTION_V1.localId) {
                            expect(input).toEqual(savedQuery);
                            return { ...savedQuery, ...exact, contentDigest: computeSavedDatabaseQueryContentDigestV1(exact),
                                queryId: 'count', label: 'Count rows', status: 'verified', visibility: 'private', access: 'owner' };
                        }
                        expect(action).toEqual(DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1);
                        expect(input).toEqual(connectionRef);
                        return { label: 'Reporting', engine: 'postgresql', secretId: 'workbench-login', teamIds: [] };
                    },
                });
                await publishMachineInventoryForTest(accountLifetime.scope, [createHydratedPlainMachineFixture({ id: machine.machine.id, accountId,
                    machine: { activeAt: Date.now(), access: machine.machine.access, installationId: machine.machine.installationId,
                        installationMlDsa65PublicKey: machine.machine.installationMlDsa65PublicKey },
                })]);
                await home.setActionPolicy(serverId, [ACTION_INVOKE_ACTION_ID_V1, 'secrets.shared.create',
                    formatQualifiedPluginActionId(SAVED_DATABASE_QUERY_READ_ACTION_V1),
                    formatQualifiedPluginActionId(DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1),
                ], 'ui', 'allowed');
                const entryRequestPath = HOME_BROKER_ENTRIES_PATH_V1;
                home.answer(serverId, `POST ${entryRequestPath}`, { select: async input => {
                    const response = await relay(BROKER_ENTRIES_PATH_V1, input);
                    return { status: response.statusCode, body: response.json() };
                } });
                const creates: SharedSavedSecretCreateInputV1[] = [];
                const createPath = SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'];
                home.answer(serverId, `POST ${createPath}`, { select: input => {
                    const created = SharedSavedSecretCreateInputV1Schema.parse(input);
                    creates.push(created);
                    return { body: { resourceId: created.resourceId, revision: 1 } };
                } });
                home.answer(serverId, `GET ${SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1}`, { select: () => ({ body: {
                    resources: creates.map(({ resourceId, storedContent }) => ({
                        resourceId, storedContent, encryptionMode: 'plain', recipientEnvelope: null,
                        entry: { ref: formatSharedSavedSecretRefV1(resourceId), source: 'shared_resource', relationship: 'owner',
                            ownerAccountId: accountId, name: 'Reporting schedule', kind: 'password', revision: 1, materialStatus: 'ready',
                            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
                    })),
                } }) });
                const uri = 'postgresql://schedule:never-a-home-value@db.test/reporting';
                const prompt = vi.mocked(Modal.prompt);
                prompt.mockResolvedValueOnce(uri).mockResolvedValueOnce(uri);
                const account = await captureLazyActionAccountContext(serverId, signal, undefined, accountLifetime.scope);
                try {
                    const compileSource = (
                        view: ReturnType<typeof openDatabaseView>, draft: { saved?: { resourceId: string; resourceRevision: number } },
                    ) => readHostedDataViewBrokerSource(view, 'read', homeId, account, operation, () => ({
                            surface: 'ui', authority: 'present_user', expectedAccountId: accountId,
                            externalActionTarget: { kind: 'machine', machineId: 'db-workbench' },
                        }), draft);
                    const first = await compileSource(openDatabaseView({ kind: 'chart', series }), {});
                    expect(creates).toHaveLength(1);
                    const second = await compileSource(openDatabaseView({ kind: 'table', series }), {});
                    expect(creates).toHaveLength(2);
                    expect(prompt).toHaveBeenCalledTimes(2);
                    expect(first?.scheduleCredential?.resourceId).toBe(creates[0]!.resourceId);
                    expect(second?.scheduleCredential?.resourceId).toBe(creates[1]!.resourceId);
                    expect(creates[0]!.resourceId).not.toBe(creates[1]!.resourceId);
                    for (const [result, created] of [[first, creates[0]!], [second, creates[1]!]] as const) {
                        expect(created).toMatchObject({ accountGrants: [], teamGrants: [], groupGrants: [] });
                        expect(result).toMatchObject({
                            source: { kind: 'database_query', entryDigest: result?.entries[0]?.entryDigest },
                            entries: [{ signedEntry: { entry: { ref: { savedSecret: created.resourceId, revision: 1, purpose: 'data_view_query' } } } }],
                        });
                    }
                    expect(second?.source.definition).not.toHaveProperty('series');
                    expect(first?.source.definition).toMatchObject({ series });
                    expect(JSON.stringify([...creates, ...home.requestsFor(entryRequestPath)])).not.toContain(uri);
                } finally {
                    account.dispose();
                    prompt.mockReset();
                }
                return;
            }
            if (companionCheck === 'readSingle' || companionCheck === 'readShared') {
                const artifact = encodeAnalyticsViewArtifact({ title: 'Audience', source: { kind: 'product-analytics',
                    query: { operation: 'trend', input: { serverId, environmentId, since: 0, until: 60_000, bucketMs: 60_000 } } },
                    presentation: { kind: 'chart', measure: 'uniqueActors' } });
                home.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture({
                    id: artifactId, isDecrypted: true, title: artifact.header.title, header: artifact.header, body: artifact.body,
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
                }, accountId));
                await home.setActionPolicy(serverId, ['artifact.get', DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, 'workflow.trigger.add'], 'ui', 'allowed');
                home.answer(serverId, `GET /v1/deployments/environments/${environmentId}`, { body: { ok: true, targetLinks: [],
                    environment: createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: homeId, projectSourceId: projectId,
                        owner: { kind: 'account', accountId } }),
                } });

                if (companionCheck === 'readSingle') {
                    const { readDataViewCheckAdmission } = await import('./hostedDataViewAutomation');
                    // This Home has no Analytics View action projection for the chosen Machine.
                    await expect(readDataViewCheckAdmission({
                        artifactId, revision: { headerVersion: 1, bodyVersion: 1 },
                    }, operation, 'unlisted-machine')).rejects.toMatchObject({
                        code: 'plugin_surface_action_projection_unavailable',
                    });
                    const { readHostedDataViewBrokerSource } = await import('./hostedDataViewBrokerSource');
                    const pages = encodeAnalyticsViewArtifact({ title: 'Pages', source: { kind: 'product-analytics',
                        query: { operation: 'breakdown', input: { serverId, environmentId, since: 0, until: 60_000, dimension: { kind: 'path' }, limit: 10 } } },
                        presentation: { kind: 'chart', measure: 'uniqueActors' } });
                    const view = openAnalyticsViewArtifact({ artifactId, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
                        revision: { headerVersion: 1, bodyVersion: 1 }, ...pages });
                    const account = await captureLazyActionAccountContext(serverId, signal, undefined, accountLifetime.scope);
                    try {
                        for (const kind of ['read', 'digest'] as const) {
                            const signed = await readHostedDataViewBrokerSource(view, kind, homeId, account, operation, () => ({ surface: 'ui', authority: 'present_user' }));
                            expect.soft(signed?.source, kind).toMatchObject({ kind: 'analytics_view', definition: { operation: 'breakdown', measure: 'uniqueActors' } });
                        }
                    } finally {
                        account.dispose();
                    }
                }

                const draft = newHostedDataViewAutomationDraft(artifactId);
                const { ModalProvider } = await import('@/modal');
                const screen = await renderScreen(createElement(ModalProvider, null, null));
                try {
                    const saved = saveHostedDataViewAutomation(draft, trigger, accountLifetime).then(
                        saved => ({ saved }), (error: unknown) => ({ error }),
                    );
                    await vi.waitFor(() => expect(screen.findByTestId('hosted-terms-accept')).not.toBeNull());
                    await screen.pressByTestIdAsync('hosted-terms-accept');
                    await screen.pressByTestIdAsync('hosted-terms-continue');
                    if (companionCheck === 'readShared') {
                        const result = await saved;
                        expect(result).toHaveProperty('error.rawCode', 'broker_operation_unavailable');
                        if (!('error' in result)) throw new Error('Expected the Broker to refuse the schedule');
                        expect(resolveWorkflowProblemPresentation(result.error, 'schedule')).toMatchObject({
                            code: 'broker_operation_unavailable', repair: 'none',
                        });
                        expect(automations.rows.size).toBe(0);
                        return;
                    }
                    const result = await saved;
                    expect(result, 'error' in result && result.error instanceof Error ? result.error.stack : undefined).toEqual({ saved: true });
                } finally {
                    await screen.unmount();
                }
                const { automationId } = deriveWorkflowObservationTriggerIdentityV1(accountId, draft.actionRequestId);
                const pin = automations.rows.get(automationId)?.observationOnly?.brokerDelivery;
                if (!pin) throw new Error('Expected the App to save the enrolled report');
                vi.useFakeTimers({ toFake: ['Date'] });
                try {
                    vi.setSystemTime(startsAt);
                    const reply = await relay(BROKER_JOBS_PATH_V1, {
                        occurrence: { v: 1, kind: 'schedule', brokerId, homeId, ownerAccountId: accountId,
                            permission: pin.permission, actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1, scheduledFor: startsAt },
                        input: pin.input,
                    });
                    expect(reply.json(), reply.body).toMatchObject({ ok: true, result: { kind: 'read', rowCount: 1,
                        projection: { sourceKind: 'analytics_view', projection: { buckets: [{ events: 40, uniqueActors: 12 }] },
                            reportSnapshot: { snapshot: { preview: { document: { root: { kind: 'chart', label: 'Unique actors',
                                data: { kind: 'value', value: [{ y: 12 }] } } } } } } },
                    } });
                } finally {
                    vi.useRealTimers();
                }
                return;
            }
            const initial = newHostedDataViewAutomationDraft(artifactId, delivery);
            const derivedIdentity = deriveWorkflowObservationTriggerIdentityV1(accountId, initial.actionRequestId);
            const identity = { ...derivedIdentity, triggerId: AutomationTriggerIdSchema.parse(derivedIdentity.triggerId) };
            const { automationId } = identity;
            const account = await captureLazyActionAccountContext(serverId, signal, undefined, accountLifetime.scope);
            try {
                const custody = bindUiBrokerAccount(account, signal);
                if (custody.kind !== 'bound') throw new Error('Expected the installed Broker pin');
                const signBot = async (revision: number, secret: string) => prepareInstalledBrokerEntry(await custody.broker.authority(), {
                    brokerId: brokerId, wrappingKey: wrappingKey,
                    entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1,
                        destination: null, settings: {}, ref: { savedSecret: delivery.credential.resourceId, revision,
                            purpose: 'telegram_automation_result' } },
                    secret,
                });
                const database = await prepareInstalledBrokerEntry(await custody.broker.authority(), {
                    brokerId: brokerId, wrappingKey: wrappingKey,
                    entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1,
                        destination: null, settings: {}, ref: { savedSecret: randomUUID(), revision: 1, purpose: 'data_view_query' } },
                    secret: sourceUrl ?? 'postgresql://localhost/private-check-fixture',
                });
                if (!database) throw new Error('Expected a signed database credential');
                const registeredDatabase = await relay(BROKER_ENTRIES_PATH_V1, database.enrollment);
                expect(registeredDatabase.statusCode, registeredDatabase.body).toBe(201);
                const databaseSource = {
                    kind: 'database_query', engine: 'postgresql',
                    savedQuery: { rowId: randomUUID(), ownerAccountId: accountId, revision: 1 },
                    definition: {
                        connectionRef: { ownerAccountId: accountId, connectionId: randomUUID() },
                        statement: { sql: sourceUrl
                            ? `SELECT TIMESTAMPTZ '${new Date(Math.floor(startsAt / 3_600_000) * 3_600_000 - 3_600_000).toISOString()}' AS period, 13 AS amount`
                            : 'SELECT CURRENT_TIMESTAMP AS period, 13 AS amount', parameters: [] },
                        parameters: [], series: { periodColumn: 'period', measureColumn: 'amount', granularity: 'hour' },
                    },
                    entryDigest: database.entryDigest,
                } satisfies Parameters<typeof prepareHostedDataViewBrokerDelivery>[1]['source'];
                const name = 'Check daily activity';
                const privateDelivery = {
                    kind: 'alert',
                    condition: { kind: 'threshold', seasonality: 'none', direction: 'above', threshold: 10,
                        cooldownMs: 900_000, series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] } },
                } satisfies NonNullable<Parameters<typeof newHostedDataViewAutomationDraft>[1]>;
                const privateDraft = newHostedDataViewAutomationDraft(artifactId, privateDelivery);
                const privateIdentity = deriveWorkflowObservationTriggerIdentityV1(accountId, privateDraft.actionRequestId);
                const privateApproval = await prepareHostedDataViewBrokerDelivery(custody.broker, {
                    ...privateIdentity, artifactId, target, triggerRevision: 0, delivery: privateDelivery, startsAt, schedule, name,
                    source: databaseSource, entries: [database],
                });
                privateDraft.brokerAttempt = { reviewed: { startsAt, schedule }, target, prepared: privateApproval };
                await expect(saveHostedDataViewAutomation(privateDraft, trigger, accountLifetime, name)).resolves.toBe(true);
                expect(automations.rows.get(privateIdentity.automationId)).toMatchObject({
                    name, observationOnly: { brokerDelivery: privateApproval.brokerDelivery },
                });

                if (companionCheck === 'resumeDatabaseCheck') {
                    const { allowPausedBrokerPermissions, prepareBrokerSignerChange } = await import('@/sync/ops/account/brokerSignerChange');
                    const { withInstalledBrokerJobSigningSeed } = await import('@/sync/ops/actions/actionAccountAutomationArming');
                    const { plainInstalledBrokerSignerKey } = await import('@/sync/ops/actions/plainInstalledBrokerSigner');
                    const { writeDeviceLocalStorageString } = await import('@/auth/storage/deviceLocalStorage');
                    const { ModalProvider } = await import('@/modal');
                    const pin = privateApproval.brokerDelivery;
                    const keptDraft = newHostedDataViewAutomationDraft(artifactId, privateDelivery);
                    const keptIdentity = deriveWorkflowObservationTriggerIdentityV1(accountId, keptDraft.actionRequestId);
                    const keptApproval = await prepareHostedDataViewBrokerDelivery(custody.broker, {
                        ...keptIdentity, artifactId, target, triggerRevision: 0, delivery: privateDelivery, startsAt, schedule, name,
                        source: databaseSource, entries: [database],
                    });
                    keptDraft.brokerAttempt = { reviewed: { startsAt, schedule }, target, prepared: keptApproval };
                    await expect(saveHostedDataViewAutomation(keptDraft, trigger, accountLifetime, name)).resolves.toBe(true);
                    const publication = target;
                    const { automationId } = privateIdentity;
                    home.answer(serverId, `POST ${HOME_BROKER_ENTRIES_PATH_V1}`, { select: async input => {
                        const reply = await relay(BROKER_ENTRIES_PATH_V1, input);
                        return { status: reply.statusCode, body: reply.json() };
                    } });
                    const account = await captureLazyActionAccountContext(serverId, signal, undefined, accountLifetime.scope);
                    try {
                        const binding = bindUiBrokerAccount(account, signal);
                        if (binding.kind !== 'bound') throw new Error('Expected the installed Broker');
                        const { broker: bound } = binding;
                        const nextSeed = new Uint8Array(32).fill(83);
                        const saved = automations.rows.get(automationId)!;
                        const former = await bound.authority();
                        const { buildAccountEncryptionMigrationAutomations } = await import('@/sync/ops/account/buildAccountEncryptionMigrationAutomations');
                        const { createE2eeAccountScopedStorageFixture, PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE } =
                            await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
                        const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
                        const { parseAutomationObservationOnlyDefinitionV1 } = await import('@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2');
                        const encryptedCredentials = { token: account.credentials.token, secret: encodeBase64(nextSeed, 'base64url') };
                        const encrypted = await buildAccountEncryptionMigrationAutomations({
                            accountId, fromMode: 'plain', toMode: 'e2ee', plainBrokerReviewAuthority: former,
                            sourceStorage: PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE, targetCredentials: encryptedCredentials,
                            targetWritePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                            inventory: { templates: [{ automationId, expectedTemplateVersion: saved.templateVersion,
                                templateCiphertext: JSON.stringify(saved.observationOnly), triggerDefinitionEnvelopes: [] }], runs: [] },
                        });
                        if (encrypted.action !== 'migrate') throw new Error('Expected the encrypted review');
                        const signed = await withInstalledBrokerJobSigningSeed(await bound.authority(), false, async (_homeId, seed) => {
                            const signerChange = await prepareBrokerSignerChange(bound, { accountId, seed, nextSeed, choose: async held => {
                                expect(held).toEqual(expect.arrayContaining([expect.objectContaining({
                                    permissionDigest: pin.permission.permissionDigest, confirmable: true,
                                })]));
                                return [keptApproval.brokerDelivery.permission.permissionDigest];
                            } });
                            if (!signerChange) throw new Error('Expected a new signer');
                            return relay(BROKER_ENTRIES_PATH_V1, { signerChange });
                        });
                        expect(signed?.statusCode, signed?.body).toBe(200);
                        await writeDeviceLocalStorageString(await plainInstalledBrokerSignerKey(homeId, accountId), encodeBase64(nextSeed, 'base64url'));
                        const restored = await buildAccountEncryptionMigrationAutomations({
                            accountId, fromMode: 'e2ee', toMode: 'plain', plainBrokerReviewAuthority: await bound.authority(),
                            sourceStorage: createE2eeAccountScopedStorageFixture(encryptedCredentials), targetCredentials: null,
                            inventory: { templates: [{ ...encrypted.templates[0]!,
                                expectedTemplateVersion: saved.templateVersion + 1 }], runs: [] },
                        });
                        if (restored.action !== 'migrate') throw new Error('Expected the restored review');
                        const observationOnly = parseAutomationObservationOnlyDefinitionV1(restored.templates[0]!.templateCiphertext);
                        if (!observationOnly?.brokerDelivery?.input || !observationOnly.brokerDeliveryReview) throw new Error('Expected the retained input');
                        const triggerId = saved.triggers[0]!.id;
                        const target = { automationId, triggerId, artifactId };
                        function detail(row: AutomationDefinitionDetail) {
                            const { brokerDelivery, brokerDeliveryReview } = row.observationOnly!;
                            return AutomationDefinitionDetailSchema.parse({ ...row, hostedDataViewArtifactId: artifactId,
                                hostedDataViewDeliveryReview: { kind: 'broker_delivery', target: publication, brokerDelivery, brokerDeliveryReview } });
                        }
                        automations.rows.set(automationId, detail({ ...saved, enabled: false, observationOnly,
                            templateVersion: observationOnly.templateVersion,
                            triggers: saved.triggers.map(item => ({ ...item, revision: 0, nextRunAt: null })) }));
                        home.answer(serverId, `GET /v3/automations/${automationId}`, {
                            select: () => ({ body: detail(automations.rows.get(automationId)!) }),
                        });
                        home.answer(serverId, `PUT /v3/automations/${automationId}`, {
                            select: async (raw, request) => {
                                const proposed = AutomationDefinitionReconcileRequestSchema.parse(raw);
                                expect(proposed.cloudDataView).toEqual(publication);
                                expect(proposed.triggers[0]).toMatchObject({ intervalStartsAt: startsAt });
                                const response = await automations.handle(new URL(request.url), request.init);
                                if (!response?.ok) throw new Error('Expected the Home to save the check');
                                const committed = AutomationDefinitionDetailSchema.parse(await response.json());
                                const written = detail({ ...committed,
                                    triggers: committed.triggers.map(item => ({ ...item, nextRunAt: startsAt })) });
                                automations.rows.set(automationId, written);
                                return { body: written };
                            },
                        });
                        const run = async (delivery: typeof pin, scheduledFor: number) => {
                            vi.useFakeTimers({ toFake: ['Date'] });
                            try {
                                vi.setSystemTime(scheduledFor);
                                return (await relay(BROKER_JOBS_PATH_V1, {
                                    occurrence: { v: 1, kind: 'schedule', brokerId, homeId, ownerAccountId: accountId,
                                        permission: delivery.permission, actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1, scheduledFor },
                                    input: delivery.input,
                                })).json();
                            } finally {
                                vi.useRealTimers();
                            }
                        };
                        expect(await run(pin, startsAt)).toMatchObject({ ok: false, errorCode: 'broker_permission_unconfirmed' });
                        const keptResult = await run(keptApproval.brokerDelivery, startsAt);
                        expect(keptResult.errorCode, JSON.stringify(keptResult)).toBeUndefined();
                        expect(keptResult).toMatchObject({ ok: true, result: { reading: { at: startsAt } } });
                        const allow = () => expect(allowPausedBrokerPermissions(account, [pin.permission.permissionDigest], signal))
                            .resolves.toEqual([pin.permission.permissionDigest]);
                        if (scenario.allowFirst) await allow();
                        const screen = await renderScreen(createElement(ModalProvider, null, null));
                        try {
                            await expect(renewHostedDataViewAutomation(target, newHostedDataViewAutomationDraft(artifactId), operation, true))
                                .resolves.toBe(true);
                            expect(screen.findByTestId('hosted-terms-accept')).toBeNull();
                        } finally {
                            await screen.unmount();
                        }
                        const resumed = automations.rows.get(automationId)!;
                        expect(resumed).toMatchObject({ enabled: true, triggers: [{ id: triggerId, enabled: true, schedule,
                            nextRunAt: startsAt }], observationOnly: { brokerDelivery: pin } });
                        if (!scenario.allowFirst) {
                            expect(await run(pin, startsAt)).toMatchObject({ ok: false, errorCode: 'broker_permission_unconfirmed' });
                            await allow();
                        }
                        expect(await run(pin, startsAt)).toMatchObject({ ok: true });
                    } finally {
                        account.dispose();
                    }
                    return;
                }

                const privateRow = automations.rows.get(privateIdentity.automationId)!;
                automations.rows.set(privateIdentity.automationId, reportDetail(privateRow, privateRow.observationOnly));
                const privatePath = `/v3/automations/${privateIdentity.automationId}`;
                home.answer(serverId, `GET ${privatePath}`, {
                    select: () => ({ body: automations.rows.get(privateIdentity.automationId) }),
                });
                home.answer(serverId, `PUT ${privatePath}`, { select: async (raw, request) => {
                    const input = AutomationDefinitionReconcileRequestSchema.parse(raw);
                    const response = await automations.handle(new URL(request.url), request.init);
                    if (!response?.ok) throw new Error('Expected the Home to update the private check');
                    const committed = AutomationDefinitionDetailSchema.parse(await response.json());
                    const saved = reportDetail(committed, input.observationOnly ?? committed.observationOnly);
                    automations.rows.set(privateIdentity.automationId, saved);
                    return { body: saved };
                } });
                home.answer(serverId, `DELETE ${privatePath}`, { select: () => {
                    const removed = automations.rows.get(privateIdentity.automationId);
                    if (!removed) return { status: 404, body: { error: 'automation_not_found' } };
                    automations.rows.delete(privateIdentity.automationId);
                    return { body: { ok: true, removedRevision: removed.templateVersion } };
                } });
                const newName = 'Check weekly activity';
                const nextPrivateSchedule = { ...schedule, everyMs: 2 * schedule.everyMs };
                const nextPrivateStart = startsAt + nextPrivateSchedule.everyMs;
                const revisedDelivery = { ...privateDelivery, condition: { ...privateDelivery.condition, threshold: 12 } };
                const revisionDraft = newHostedDataViewAutomationDraft(artifactId, revisedDelivery);
                const previous = await readHostedDataViewBrokerReview(custody.broker,
                    privateApproval.brokerDelivery, privateApproval.brokerDeliveryReview, { ...privateIdentity, artifactId, target });
                const revisedApproval = await prepareHostedDataViewBrokerDelivery(custody.broker, {
                    ...privateIdentity, artifactId, target, triggerRevision: privateRow.triggers[0]!.revision + 1,
                    delivery: revisedDelivery, startsAt: nextPrivateStart, schedule: nextPrivateSchedule, name: newName,
                    source: databaseSource, entries: [database], predecessor: previous.stop,
                });
                revisionDraft.brokerAttempt = { reviewed: { startsAt: nextPrivateStart, schedule: nextPrivateSchedule }, target,
                    prepared: revisedApproval, predecessor: privateApproval };
                await expect(renewHostedDataViewAutomation({ ...privateIdentity, artifactId }, revisionDraft, operation, false,
                    { expectedRevision: privateRow.templateVersion, name: newName, schedule: nextPrivateSchedule })).resolves.toBe(true);
                expect(automations.rows.get(privateIdentity.automationId)).toMatchObject({
                    name: newName, observationOnly: { brokerDelivery: revisedApproval.brokerDelivery },
                    triggers: [{ schedule: nextPrivateSchedule }],
                });

                const { buildAccountEncryptionMigrationAutomations } = await import('@/sync/ops/account/buildAccountEncryptionMigrationAutomations');
                const { createE2eeAccountScopedStorageFixture, PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
                const { admitAccountWritePolicy } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
                const encryptedCredentials = { token: account.credentials.token, secret: encodeBase64(new Uint8Array(32).fill(83), 'base64url') };
                const savedPrivate = automations.rows.get(privateIdentity.automationId)!;
                const plainBrokerReviewAuthority = await custody.broker.authority();
                const migrateToEncrypted = (authority = plainBrokerReviewAuthority) => buildAccountEncryptionMigrationAutomations({
                    plainBrokerReviewAuthority: authority,
                    accountId, fromMode: 'plain', toMode: 'e2ee', sourceStorage: PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE,
                    targetCredentials: encryptedCredentials, targetWritePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    inventory: { templates: [{ automationId: privateIdentity.automationId, expectedTemplateVersion: savedPrivate.templateVersion,
                        templateCiphertext: JSON.stringify({ ...savedPrivate.observationOnly, templateVersion: savedPrivate.templateVersion }),
                        triggerDefinitionEnvelopes: [] }], runs: [] },
                });
                const migrated = await migrateToEncrypted();
                if (migrated.action !== 'migrate') throw new Error('Expected the schedule to be migrated');
                const { parseAutomationObservationOnlyDefinitionV1 } = await import('@happier-dev/protocol/automations/automationWorkflowRecipeSchemaV2');
                const migratedPrivate = parseAutomationObservationOnlyDefinitionV1(migrated.templates[0]!.templateCiphertext);
                if (!migratedPrivate?.brokerDeliveryReview) throw new Error('Expected the migrated Broker review');
                expect(JSON.parse(migratedPrivate.brokerDeliveryReview).t).toBe('encrypted');
                expect(Object.keys(JSON.parse(migratedPrivate.brokerDeliveryReview)).sort()).toEqual(['c', 't']);
                const migrateToPlain = () => buildAccountEncryptionMigrationAutomations({
                    accountId, fromMode: 'e2ee', toMode: 'plain', plainBrokerReviewAuthority,
                    sourceStorage: createE2eeAccountScopedStorageFixture(encryptedCredentials), targetCredentials: null,
                    inventory: { templates: [{ ...migrated.templates[0]!, expectedTemplateVersion: savedPrivate.templateVersion + 1 }], runs: [] },
                });
                const migratedBack = await migrateToPlain();
                if (migratedBack.action !== 'migrate') throw new Error('Expected the schedule to be migrated');
                const restored = parseAutomationObservationOnlyDefinitionV1(migratedBack.templates[0]!.templateCiphertext);
                if (!restored?.brokerDelivery?.input || !restored.brokerDeliveryReview) throw new Error('Expected the restored Broker review');
                const restoredApproval = { brokerDelivery: { ...restored.brokerDelivery, input: restored.brokerDelivery.input },
                    brokerDeliveryReview: restored.brokerDeliveryReview };
                const restoredReview = await readHostedDataViewBrokerReview(custody.broker,
                    restoredApproval.brokerDelivery, restoredApproval.brokerDeliveryReview, { ...privateIdentity, artifactId, target });
                expect(restoredReview.delivery).toEqual(revisedDelivery);
                expect(restoredReview.stop.permission).toEqual(revisedApproval.brokerDelivery.permission);
                expect(restoredReview.stop.predecessor?.permission).toEqual(privateApproval.brokerDelivery.permission);

                const { plainInstalledBrokerSignerKey } = await import('@/sync/ops/actions/plainInstalledBrokerSigner');
                const { readDeviceLocalStorageString, removeDeviceLocalStorageString, writeDeviceLocalStorageString }
                    = await import('@/auth/storage/deviceLocalStorage');
                const signerKey = await plainInstalledBrokerSignerKey(homeId, accountId);
                const installedSigner = await readDeviceLocalStorageString(signerKey);
                if (!installedSigner) throw new Error('Expected the original device signer');
                const { brokerDeliveryReview: _review, ...savedObservation } = savedPrivate.observationOnly!;
                const expectedSanitized = { ...savedObservation, templateVersion: savedPrivate.templateVersion + 1 };
                const assertReviewDropped = async (authority = plainBrokerReviewAuthority) => {
                    const converted = await migrateToEncrypted(authority);
                    if (converted.action !== 'migrate') throw new Error('Expected the schedule to be migrated');
                    const sanitized = parseAutomationObservationOnlyDefinitionV1(converted.templates[0]!.templateCiphertext);
                    expect(sanitized).toEqual(expectedSanitized);
                    return expectedSanitized;
                };
                await expect(migrateToEncrypted({ ...plainBrokerReviewAuthority, isCurrent: () => false }))
                    .rejects.toMatchObject({ rawCode: 'action_account_scope_changed' });
                const cancelled = new AbortController();
                const reason = new Error('Conversion cancelled');
                cancelled.abort(reason);
                await expect(migrateToEncrypted({ ...plainBrokerReviewAuthority, signal: cancelled.signal })).rejects.toBe(reason);
                await assertReviewDropped({ ...plainBrokerReviewAuthority, homeId: '' });

                const withoutReview = await (async () => {
                    await removeDeviceLocalStorageString(signerKey);
                    try {
                        return await assertReviewDropped();
                    } finally {
                        await writeDeviceLocalStorageString(signerKey, installedSigner);
                    }
                })();
                await removeDeviceLocalStorageString(signerKey);
                try {
                    const newDevicePlain = await migrateToPlain();
                    if (newDevicePlain.action !== 'migrate') throw new Error('Expected the schedule to be migrated');
                    const newDeviceReview = parseAutomationObservationOnlyDefinitionV1(newDevicePlain.templates[0]!.templateCiphertext);
                    expect(newDeviceReview?.brokerDelivery).toEqual(revisedApproval.brokerDelivery);
                    await expect(readHostedDataViewBrokerReview(custody.broker,
                        newDeviceReview!.brokerDelivery!, newDeviceReview!.brokerDeliveryReview!,
                        { ...privateIdentity, artifactId, target })).resolves.toMatchObject({ delivery: revisedDelivery });

                    // The newly enrolled device can sign the downgraded review, but cannot open the original device's review.
                    await assertReviewDropped();
                } finally {
                    await writeDeviceLocalStorageString(signerKey, installedSigner);
                }

                const bot = await signBot(1, initialToken);
                if (!bot) throw new Error('Expected a signed Telegram credential');
                const { entryDigest } = bot;
                const registered = await relay(BROKER_ENTRIES_PATH_V1, bot.enrollment);
                expect(registered.statusCode, registered.body).toBe(201);

                // Start at the already-reviewed App draft, then use the real signer, write action and Broker.
                const reviewed = { startsAt, schedule };
                type Prepared = Awaited<ReturnType<typeof prepareHostedDataViewBrokerDelivery>>;
                const reviews = new Map<string, Prepared>();
                const prepare = async (attempt: typeof initial, triggerRevision: number, replaces?: BrokerPermissionRefV1) => {
                    if (custody.kind !== 'bound') throw new Error('Expected the installed Broker pin');
                    const previous = replaces && reviews.get(replaces.permissionId);
                    const predecessor = previous && (await readHostedDataViewBrokerReview(custody.broker,
                        previous.brokerDelivery, previous.brokerDeliveryReview, { ...identity, artifactId, target })).stop;
                    const prepared = await prepareHostedDataViewBrokerDelivery(custody.broker, {
                        ...identity, artifactId, target, triggerRevision, delivery, ...reviewed, entries: [bot], predecessor,
                        source: { ...source, projectId, environmentId },
                        telegram: { destination: { connection: { v: 1, connectionId: delivery.destination.connectionId,
                            providerConnectionKey: 'telegram-bot:123', providerConfigVersion: 1,
                            providerConfig: { botUsername: 'HappierBot', canReadAllGroupMessages: false },
                            credentialRef: { service: { pluginId: 'happier.channel.telegram', localId: 'telegram-bot' }, accountId: 'bot:123' },
                        }, endpoint: delivery.destination.endpoint }, entryDigest },
                    });
                    attempt.brokerAttempt = { reviewed, target, prepared };
                    reviews.set(prepared.brokerDelivery.permission.permissionId, prepared);
                    return prepared.brokerDelivery.permission;
                };
                const seed = await prepare(initial, 0);
                await expect(saveHostedDataViewAutomation(initial, trigger, accountLifetime)).resolves.toBe(true);

                function reportDetail(row: unknown, observation: unknown) {
                    const saved = AutomationDefinitionDetailSchema.parse(row);
                    const stored = AutomationDefinitionDetailSchema.shape.observationOnly.parse(observation);
                    if (!stored?.brokerDelivery) throw new Error('Expected a stored Broker delivery');
                    return AutomationDefinitionDetailSchema.parse({ ...saved, observationOnly: stored, hostedDataViewArtifactId: artifactId,
                        hostedDataViewDeliveryReview: stored.brokerDeliveryReview !== undefined && stored.brokerDelivery.input !== undefined
                            ? { kind: 'broker_delivery', target, brokerDelivery: stored.brokerDelivery, brokerDeliveryReview: stored.brokerDeliveryReview }
                            : undefined,
                        triggers: saved.triggers.map(item => ({ ...item, nextRunAt: startsAt })) });
                }
                const created = automations.rows.get(automationId)!;
                automations.rows.set(automationId, reportDetail({ ...created,
                    triggers: created.triggers.map(item => ({ ...item, revision: 0 })) }, created.observationOnly));
                let mode: 'refuse' | 'concurrent' | 'lost' | 'unreadable' | 'normal' = 'refuse';
                let readLost = false;
                const winnerCommitted = createDeferred<void>();
                let losingPermission: BrokerPermissionRefV1 | undefined;
                const path = `/v3/automations/${automationId}`;
                let heldRead: Promise<void> | undefined;
                home.answer(serverId, `GET ${path}`, { select: async () => {
                    await heldRead;
                    return readLost ? { status: 503, body: { error: 'unavailable' } } : { body: automations.rows.get(automationId) };
                } });
                home.answer(serverId, `PUT ${path}`, { select: async (raw, request) => {
                    const input = AutomationDefinitionReconcileRequestSchema.parse(raw);
                    if (mode === 'refuse') return { status: 409, body: { error: 'automation_template_version_conflict' } };
                    if (mode === 'concurrent' && input.observationOnly?.brokerDelivery?.permission.permissionId === losingPermission?.permissionId) {
                        await winnerCommitted.promise;
                    }
                    const response = await automations.handle(new URL(request.url), request.init);
                    if (response?.status === 409) return { status: 409, body: { error: 'automation_template_version_conflict' } };
                    if (!response?.ok) throw new Error('Expected the Home to reconcile the schedule');
                    const saved = reportDetail(await response.json(), input.observationOnly);
                    automations.rows.set(automationId, saved);
                    if (mode === 'concurrent') winnerCommitted.resolve();
                    if (mode === 'unreadable') readLost = true;
                    return mode === 'lost' || mode === 'unreadable' ? { dispatchThenFail: true } : { body: saved };
                } });
                const renew = (attempt: typeof initial) => renewHostedDataViewAutomation({ ...identity, artifactId }, attempt, operation);
                async function withdrawn(ref: BrokerPermissionRefV1) {
                    const { rows } = await storage!.database.query<{ withdrawn: boolean }>(
                        "SELECT withdrawn FROM broker_credential_binding WHERE target->'permission'->>'permissionId' = $1", [ref.permissionId],
                    );
                    return rows[0]?.withdrawn;
                }
                const runDue = async (delivery: Prepared['brokerDelivery'], scheduledFor: number) => {
                    vi.useFakeTimers({ toFake: ['Date'] });
                    try {
                        vi.setSystemTime(scheduledFor);
                        return await relay(BROKER_JOBS_PATH_V1, {
                            occurrence: { v: 1, kind: 'schedule', brokerId: brokerId, homeId, ownerAccountId: accountId,
                                permission: delivery.permission, actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1, scheduledFor },
                            input: delivery.input,
                        });
                    } finally {
                        vi.useRealTimers();
                    }
                };
                const refused = newHostedDataViewAutomationDraft(artifactId);
                const rejectedPin = await prepare(refused, 1, seed);
                const refusal = await renew(refused).catch((error: unknown) => error);
                expect(refusal, refusal instanceof Error ? refusal.stack : undefined).toMatchObject({ rawCode: 'currentness_conflict' });
                expect(await withdrawn(seed)).toBe(false);
                expect(await withdrawn(rejectedPin)).toBe(true);
                expect.soft(automations.rows.get(automationId)?.observationOnly?.brokerDelivery?.permission).toEqual(seed);

                mode = 'normal';
                const interruptedEnrollment = newHostedDataViewAutomationDraft(artifactId);
                lostSuccessor = await prepare(interruptedEnrollment, 1, seed);
                await expect(renew(interruptedEnrollment)).rejects.toMatchObject({ rawCode: 'outcome_unknown' });
                expect(automations.rows.get(automationId)?.observationOnly?.brokerDelivery?.permission).toEqual(seed);
                const stillActive = await runDue(reviews.get(seed.permissionId)!.brokerDelivery, startsAt);
                expect(stillActive.json(), stillActive.body).toMatchObject({ ok: true });
                expect(sends).toEqual([initialToken]);

                interruptedPredecessor = seed;
                mode = 'concurrent';
                const firstEdit = newHostedDataViewAutomationDraft(artifactId);
                const secondEdit = newHostedDataViewAutomationDraft(artifactId);
                const winner = await prepare(firstEdit, 1, seed);
                losingPermission = await prepare(secondEdit, 1, seed);
                const [first, second] = await Promise.allSettled([renew(firstEdit), renew(secondEdit)]);
                expect(first).toMatchObject({ status: 'fulfilled', value: true });
                expect(second.status).toBe('rejected');
                expect.soft(automations.rows.get(automationId)?.observationOnly?.brokerDelivery?.permission).toEqual(winner);
                expect.soft(await withdrawn(seed)).toBe(false);
                expect.soft(await withdrawn(winner)).toBe(false);
                expect.soft(await withdrawn(losingPermission)).toBe(true);

                mode = 'lost';
                const lost = newHostedDataViewAutomationDraft(artifactId);
                const committed = await prepare(lost, 2, winner);
                await expect.soft(renew(lost)).resolves.toBe(true);
                expect.soft(automations.rows.get(automationId)?.observationOnly?.brokerDelivery?.permission).toEqual(committed);
                expect.soft(await withdrawn(winner)).toBe(true);
                expect.soft(await withdrawn(committed)).toBe(false);

                mode = 'unreadable';
                const interrupted = newHostedDataViewAutomationDraft(artifactId);
                const retained = await prepare(interrupted, 3, committed);
                await expect(renew(interrupted)).rejects.toMatchObject({ rawCode: expect.any(String) });
                expect(automations.rows.get(automationId)?.observationOnly?.brokerDelivery?.permission).toEqual(retained);
                expect.soft(await withdrawn(retained)).toBe(false);

                mode = 'normal';
                readLost = false;
                const restarted = newHostedDataViewAutomationDraft(artifactId);
                const afterRestart = await prepare(restarted, 4, retained);
                await expect(renew(restarted)).resolves.toBe(true);
                expect(automations.rows.get(automationId)?.observationOnly?.brokerDelivery?.permission).toEqual(afterRestart);
                expect.soft(await withdrawn(retained)).toBe(true);
                expect(await withdrawn(afterRestart)).toBe(false);
                expect(await withdrawn(seed)).toBe(false);

                const replacementBot = await signBot(2, replacementToken);
                if (!replacementBot) throw new Error('Expected the rotated Telegram credential');
                const rotated = await relay(BROKER_ENTRIES_PATH_V1, replacementBot.enrollment);
                expect(rotated.statusCode, rotated.body).toBe(201);
                const authority = await custody.broker.authority();
                const withdrawBot = await prepareInstalledBrokerWithdrawal(authority, {
                    ...custody.broker.pin, entry: bot, replacementEntryDigest: replacementBot.entryDigest,
                });
                if (!withdrawBot) throw new Error('Expected the signed withdrawal for the old Telegram credential');
                const ended = await relay(BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawBot);
                expect(ended.statusCode, ended.body).toBe(200);
                expect(await verifyInstalledBrokerWithdrawalReceipt(authority, withdrawBot, ended.json())).toBe(true);
                const replay = await relay(BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawBot);
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toEqual(ended.json());
                const failedDue = await runDue(reviews.get(afterRestart.permissionId)!.brokerDelivery, startsAt + schedule.everyMs);
                expect(failedDue.json(), failedDue.body).toMatchObject({ ok: false, errorCode: 'broker_credential_replaced' });
                expect(sends).toEqual([initialToken]);

                // The new App draft can only recover the destination, View, and token from their real Home reads.
                const { resourceId } = delivery.credential;
                const storedContent = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content: {
                    v: 4, name: 'Report bot', kind: 'token',
                    brokerEntry: { signedEntry: replacementBot.signedEntry, entryDigest: replacementBot.entryDigest },
                } });
                home.answer(serverId, `GET ${SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1}`, { body: { resources: [{
                    resourceId, encryptionMode: 'plain', storedContent, recipientEnvelope: null,
                    entry: { ref: formatSharedSavedSecretRefV1(resourceId), source: 'shared_resource', relationship: 'owner', name: 'Report bot',
                        kind: 'token', ownerAccountId: accountId, revision: 2, materialStatus: 'ready',
                        capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
                }] } });
                const artifact = encodeAnalyticsViewArtifact({ title: 'Audience', source: { kind: 'product-analytics',
                    query: { operation: 'trend', input: { serverId, environmentId, since: 0, until: 60_000, bucketMs: 60_000 } } },
                    presentation: { kind: 'chart', measure: 'uniqueActors' } });
                home.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture({
                    id: artifactId, isDecrypted: true, title: artifact.header.title, header: artifact.header, body: artifact.body,
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
                }, accountId));
                await home.setActionPolicy(serverId, ['artifact.get', DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, 'workflow.trigger.update', 'workflow.trigger.list'], 'ui', 'allowed');
                home.answer(serverId, `GET /v1/deployments/environments/${environmentId}`, { body: { ok: true, targetLinks: [],
                    environment: createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: homeId, projectSourceId: projectId,
                        owner: { kind: 'account', accountId } }),
                } });
                const { CHANNEL_STATE_COLLECTION_ID } = await import('../../../../../../packages/plugins/channels/src/collectionMigrations');
                const contract = contracts.find(item => item.collectionId === CHANNEL_STATE_COLLECTION_ID);
                if (!contract) throw new Error('Expected the Channels collection declaration');
                const { ensureActivePluginAccountCollectionContract } = await import('@/sync/api/plugins/availability/ensureActivePluginAccountCollectionContract');
                const { readPluginAccountAvailability } = await import('@/sync/domains/plugins/availability/projection');
                const readAvailability = () => readPluginAccountAvailability(accountLifetime.scope);
                const ref = { pluginId: contract.pluginId, collectionId: contract.collectionId,
                    schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
                home.answer(serverId, 'POST /v1/plugins/data/contract', { body: { access: 'writable', contract } });
                const connectionId = delivery.destination.connectionId;
                const { createCurrentConversationConnectionFixture } = await import('../../../../../../packages/plugins/channels/src/testkit/currentConnectionFixture');
                const connected = createCurrentConversationConnectionFixture({ connectionId, authority: {
                    providerPluginId: 'happier.channel.telegram', providerContributionSelection: { contributionId: 'telegram' }, providerSetupInput: {},
                    credentialRef: { service: { pluginId: 'happier.channel.telegram', localId: 'telegram-bot' }, accountId: 'bot:123' },
                    transportOrigin: { serverIdentityId: homeId, machineId: 'machine-1' },
                    providerConnectionKey: 'telegram-bot:123', providerConfig: { botUsername: 'HappierBot', canReadAllGroupMessages: false },
                    routingIdentityKey: 'r'.repeat(43), integrationPrincipal: { id: 'bot:123' }, authorityEpoch: 1,
                } });
                const validate = compilePluginJsonSchema(contract.schema);
                const encoded = encodePluginCollectionLogicalValueV1({ contract, value: connected, encryptionMode: 'plain',
                    isValidLogicalValue: value => isValidPluginJsonSchemaValue(validate, value),
                    material: null, writePolicy: null, randomBytes,
                });
                if (encoded.status !== 'encoded') throw new Error('Expected the saved Telegram destination row');
                const { rowId, content, projection } = encoded;
                home.answer(serverId, 'POST /v1/plugins/data/get', {
                    body: { row: { rowId, revision: 1, content, projection }, absenceEpoch: 0 },
                });
                expect(await ensureActivePluginAccountCollectionContract({ pluginId: manifest.id, ref, accountLifetime, readAvailability })).toBe(true);
                const nextDue = startsAt + 2 * schedule.everyMs;
                const beforeRenewal = automations.rows.get(automationId)!;
                automations.rows.set(automationId, { ...beforeRenewal, triggers: beforeRenewal.triggers.map(item => ({ ...item, nextRunAt: nextDue })) });
                const { HostedDataViewRunResult } = await import('@/components/workflows/run/HostedDataViewRunResult');
                const { Modal, ModalProvider } = await import('@/modal');
                const screen = await renderScreen(createElement(Fragment, null,
                    createElement(HostedDataViewRunResult, { runId: 'failed-report-run', focused: true, accountLifetime,
                        renewal: { automationId, artifactId, triggerId: identity.triggerId, runCreatedAt: startsAt + schedule.everyMs,
                            reason: 'Broker credential replaced' },
                    }), createElement(ModalProvider, null, null)));
                try {
                    await screen.pressByTestIdAsync('hosted-data-view-result-renew');
                    await vi.waitFor(() => expect(screen.findByTestId('hosted-terms-accept')).not.toBeNull());
                    await screen.pressByTestIdAsync('hosted-terms-accept');
                    await screen.pressByTestIdAsync('hosted-terms-continue');
                    await vi.waitFor(() => expect(screen.findByTestId('hosted-data-view-result-renewed'),
                        screen.findByTestId('hosted-data-view-result-renew')?.props.subtitle).not.toBeNull());
                } finally {
                    await screen.unmount();
                }
                const renewed = automations.rows.get(automationId)!.hostedDataViewDeliveryReview;
                if (renewed?.kind !== 'broker_delivery' || !renewed.brokerDeliveryReview) throw new Error('Expected the renewed report');
                const review = await readHostedDataViewBrokerReview(custody.broker, renewed.brokerDelivery, renewed.brokerDeliveryReview,
                    { ...identity, artifactId, target });
                expect(review.delivery.credential?.resourceRevision).toBe(2);
                const next = await runDue(renewed.brokerDelivery, nextDue);
                expect(next.json(), next.body).toMatchObject({ ok: true });
                expect(sends).toEqual([initialToken, replacementToken]);

                await import('@/components/workflows/triggers/AccountTriggersSection');
                const { FieldValueItem } = await import('@/components/ui/forms/FieldValueItem');
                const { useAccountWorkflowEditor } = await import('@/components/workflows/triggers/useAccountWorkflowEditor');
                const { Pressable } = await import('react-native');
                const { useRef } = await import('react');
                function OpenSavedReport() {
                    const anchor = useRef(null);
                    const editor = useAccountWorkflowEditor({
                        accountLifetime, read: { sets: listed ? [listed] : [], retry: () => undefined, attachedPage: undefined },
                    });
                    return createElement(Fragment, null,
                        createElement(Pressable, { testID: 'open-saved-report', onPress: () => editor.open({
                            automationId, triggerId: AutomationTriggerIdSchema.parse(identity.triggerId),
                        }, anchor) }),
                        editor.popover);
                }
                const { act } = await import('react');
                const { listWorkflowTriggerSets } = await import('./workflowTriggerActions');
                const [listed] = await listWorkflowTriggerSets({ automationId }, { accountLifetime });
                const beforeEdit = automations.rows.get(automationId)!;
                const editedSchedule = { ...schedule, everyMs: schedule.everyMs * 2 };
                const originalStart = startsAt;
                startsAt = Date.now() + editedSchedule.everyMs;
                const editorScreen = await renderScreen(createElement(Fragment, null,
                    createElement(OpenSavedReport), createElement(ModalProvider, null, null)));
                const readPeriod = () => editorScreen.findAllByType(FieldValueItem)
                    .find(node => node.props.testID === 'workflows-column-trigger-popover-period');
                const reviewRead = createDeferred<void>();
                try {
                    // The saved cadence can be changed while what it sends is still being read, and that read keeps the change.
                    heldRead = reviewRead.promise;
                    await editorScreen.pressByTestIdAsync('open-saved-report');
                    const openedPeriod = readPeriod();
                    expect(openedPeriod?.props.value, editorScreen.getTextContent()).toBe('15');
                    expect(editorScreen.findByTestId('workflows-column-new-trigger-destination')).toBeNull();
                    await act(async () => { openedPeriod?.props.onCommit('30'); });
                    reviewRead.resolve();
                    heldRead = undefined;
                    await vi.waitFor(() => {
                        expect(editorScreen.findByTestId('workflows-column-new-trigger-destination'),
                            editorScreen.getTextContent()).not.toBeNull();
                        expect(editorScreen.getTextContent()).toContain(delivery.destination.endpoint.id);
                    });
                    expect(readPeriod()?.props.value).toBe('30');
                    await act(async () => { editorScreen.pressByTestId('workflows-column-trigger-popover-submit'); });
                    await vi.waitFor(() => expect(editorScreen.findByTestId('hosted-terms-accept'),
                        editorScreen.getTextContent()).not.toBeNull());
                    await editorScreen.pressByTestIdAsync('hosted-terms-accept');
                    await editorScreen.pressByTestIdAsync('hosted-terms-continue');
                    await vi.waitFor(() => expect(automations.rows.get(automationId)?.triggers).toMatchObject([
                        { id: identity.triggerId, schedule: editedSchedule, nextRunAt: startsAt },
                    ]));
                    await vi.waitFor(() => expect(editorScreen.findByTestId('workflows-column-trigger-popover-submit')).toBeNull());
                } finally {
                    await editorScreen.unmount();
                    startsAt = originalStart;
                }
                expect(await withdrawn(renewed.brokerDelivery.permission)).toBe(true);
                await expect(renewHostedDataViewAutomation(
                    { automationId, artifactId, triggerId: identity.triggerId },
                    newHostedDataViewAutomationDraft(artifactId, review.delivery),
                    { accountLifetime, signal: new AbortController().signal }, false,
                    { expectedRevision: beforeEdit.templateVersion, schedule: editedSchedule },
                )).rejects.toMatchObject({ rawCode: 'currentness_conflict' });

                interruptedPredecessor = undefined;

                // "Tell me when…" lets the Home look by itself: started, changed, paused, resumed, stopped and taken back.
                const { canHomeCheckDataView } = await import('./hostedDataViewAutomation');
                expect(await canHomeCheckDataView(artifactId, operation)).toBe(true);
                const withService = config.loadAppConfig();
                installedBroker.mockReturnValue({});
                expect(await canHomeCheckDataView(artifactId, operation)).toBe(false);
                const rowsBeforeRefusal = automations.rows.size;
                const nativeOS = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
                try {
                    const withoutBroker = newHostedDataViewAutomationDraft(artifactId);
                    await expect(saveHostedDataViewAutomation(withoutBroker, trigger, accountLifetime))
                        .rejects.toMatchObject({ rawCode: 'broker_operation_unavailable' });
                    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
                    await expect(saveHostedDataViewAutomation(withoutBroker, trigger, accountLifetime))
                        .rejects.toMatchObject({ rawCode: 'broker_signer_unavailable' });
                    expect(automations.rows.size).toBe(rowsBeforeRefusal);
                } finally {
                    Object.defineProperty(Platform, 'OS', nativeOS);
                    installedBroker.mockReturnValue(withService);
                }
                const { CheckForm } = await import('@/components/workflows/checks/ViewCheckSheet');
                const { readViewChecks } = await import('@/components/workflows/checks/viewCheck');
                const { readListedHostedDataViewDelivery } = await import('./hostedDataViewDeliveryBroker');
                const { useState } = await import('react');
                await home.setActionPolicy(serverId, ['artifact.get', DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, 'workflow.trigger.add', 'workflow.trigger.update',
                    'workflow.trigger.list', 'workflow.trigger.remove'], 'ui', 'allowed');
                const day = 86_400_000;
                const reportStart = startsAt;
                startsAt = Math.ceil(Date.now() / day) * day + 9 * 3_600_000;
                const numbers = [60, 62, 61, 64, 63, 47, 62].map((value, index) => ({ value, period: { from: index * day, to: (index + 1) * day } }));
                const windowRead = { kind: 'ready', source: { viewRef: { artifactId, revision: { headerVersion: 1, bodyVersion: 1 } }, granularity: 'day' }, machineId: null,
                    homeCanLook: true, preview: { previewRange: { from: 0, to: 7 * day }, series: { periods: numbers, missingPeriods: [],
                        provenance: { queryRef: { rowId: 'audience' }, completeness: { complete: true } } } } } satisfies React.ComponentProps<typeof CheckForm>['read'];
                const onClose = vi.fn();
                const { AppPresentationPlatformProvider } = await import('@/components/ui/presentation/AppPresentationPlatformProvider');
                const { useHomeCheckLook } = await import('@/components/workflows/checks/homeCheckLook');
                const experimentMachine = 'audience-computer';
                function CheckWindow({ record }: Pick<React.ComponentProps<typeof CheckForm>, 'record'>) {
                    const [chrome, setChrome] = useState<Parameters<NonNullable<React.ComponentProps<typeof CheckForm>['setChrome']>>[0] | null>(null);
                    const experiment = companionCheck === 'experiment';
                    const readsCompanion = experiment || companionCheck === 'deadline' || companionCheck === 'undo' || ownResponse;
                    const look = useHomeCheckLook(readsCompanion && record?.looker === 'home'
                        ? { automationId: record.set.automationId, triggerId: record.triggerId } : null, accountLifetime);
                    if (look.kind === 'loading') return null;
                    return createElement(Fragment, null, createElement(CheckForm, { artifactId, name: 'Audience', record, lifetime: accountLifetime, onNew: () => {}, onClose, setChrome,
                        read: experiment || ownResponse ? { ...windowRead, machineId: experimentMachine } : windowRead, retry: () => {}, sealed: false, canApprove: true,
                        homeLook: readsCompanion && look.kind === 'ready' ? look.look : undefined }), chrome && 'title' in chrome ? chrome.title : null, chrome && 'footer' in chrome ? chrome.footer : null);
                }
                const readSaved = async (id: string) => {
                    const [set] = await listWorkflowTriggerSets({ automationId: id }, { accountLifetime });
                    const [record] = readViewChecks(set ? [set] : [], artifactId, readListedHostedDataViewDelivery);
                    if (record?.kind !== 'window' || record.looker !== 'home') throw new Error('Expected a check of the Home');
                    return record;
                };
                const useWindow = async (record: Awaited<ReturnType<typeof readSaved>> | null, act: (screen: Awaited<ReturnType<typeof renderScreen>>) => Promise<void>) => {
                    onClose.mockClear();
                    const content = createElement(AppPresentationPlatformProvider, null, createElement(CheckWindow, { record }), createElement(ModalProvider, null, null));
                    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
                    const window = await renderScreen(companionCheck === 'ownPrompt'
                        ? createElement(InjectedAuthProvider, { credentials: account.credentials, children: content })
                        : content);
                    try { await act(window); } finally { await window.unmount(); }
                };
                const approve = async (window: Awaited<ReturnType<typeof renderScreen>>) => {
                    await vi.waitFor(() => expect(window.findByTestId('hosted-terms-accept'), window.getTextContent()).not.toBeNull());
                    await window.pressByTestIdAsync('hosted-terms-accept');
                    await window.pressByTestIdAsync('hosted-terms-continue');
                };
                const closed = (window: Awaited<ReturnType<typeof renderScreen>>) => vi.waitFor(() => expect(onClose, window.getTextContent()).toHaveBeenCalledOnce());
                const answerCheck = (id: string) => {
                    const path = `/v3/automations/${id}`;
                    const row = automations.rows.get(id)!;
                    const view = askedView!;
                    const ofView = (detail: ReturnType<typeof reportDetail>) => detail.hostedDataViewDeliveryReview?.kind === 'broker_delivery'
                        ? { ...detail, hostedDataViewDeliveryReview: { ...detail.hostedDataViewDeliveryReview, target: view } } : detail;
                    automations.rows.set(id, ofView(reportDetail(row, row.observationOnly)));
                    home.answer(serverId, `GET ${path}`, { select: () => automations.rows.has(id) ? { body: automations.rows.get(id) } : { status: 404, body: { error: 'not_found' } } });
                    home.answer(serverId, `PUT ${path}`, { select: async (raw, request) => {
                        const input = AutomationDefinitionReconcileRequestSchema.parse(raw);
                        const response = await automations.handle(new URL(request.url), request.init);
                        if (!response?.ok) throw new Error('Expected the Home to update the check');
                        const next = ofView(reportDetail(await response.json(), input.observationOnly ?? automations.rows.get(id)!.observationOnly));
                        automations.rows.set(id, next);
                        return { body: next };
                    } });
                    home.answer(serverId, `PATCH ${path}/triggers`, { select: raw => {
                        const { triggerId, expectedRevision, pausedUntil } = AutomationTriggerPatchRequestSchema.parse(raw);
                        const current = automations.rows.get(id)!;
                        const trigger = current.triggers.find(saved => saved.id === triggerId);
                        if (trigger?.kind !== 'schedule' || trigger.revision !== expectedRevision || pausedUntil === undefined) {
                            throw new Error('Expected to update a timed pause on the current schedule');
                        }
                        const next = AutomationDefinitionDetailSchema.parse({ ...current,
                            triggers: current.triggers.map(saved => saved === trigger ? { ...saved, pausedUntil: pausedUntil ?? undefined } : saved) });
                        automations.rows.set(id, next);
                        return { body: next };
                    } });
                    home.answer(serverId, `DELETE ${path}`, { select: async (_raw, request) => {
                        const response = await automations.handle(new URL(request.url), request.init);
                        return { status: response!.status, body: await response!.json() };
                    } });
                };
                const newCheck = (known: readonly string[]) => [...automations.rows.keys()].find(id => !known.includes(id))!;
                const permissionOf = (id: string) => automations.rows.get(id)!.observationOnly!.brokerDelivery!.permission;
                if (ownResponse) {
                    const { findHomeCheckLookCompanion } = await import('@/components/workflows/checks/homeCheckLook');
                    const { addWorkflowTrigger } = await import('./workflowTriggerActions');
                    const { getWorkflowDefinition } = await import('./workflowDefinitionActions');
                    const { storage } = await import('@/sync/domains/state/storage');
                    const { ACP_CATALOG_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
                    const { refreshAcpCatalog } = await import('@/sync/engine/settings/acpCatalogEngine');
                    const { MachineAgentInventoryItemSchema } = await import('@happier-dev/protocol/capabilities/machineAgentInventory');
                    const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
                    const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
                    const { BUNDLED_CANONICAL_AGENT_DECLARATIONS } = await import('@/agents/registry/generatedBundledPluginEntries');
                    const { applyProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
                    const { deriveAutomationDefinitionDisplayV1 } = await import('@happier-dev/protocol/automations/automationDefinitionDisplayV1');
                    const agentTarget = { kind: 'agent' as const, identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude!.identity };
                    await home.setActionPolicy(serverId, ['workflow.definition.create', 'workflow.definition.get', 'workflow.definition.update',
                        'workflow.definition.list'], 'ui', 'allowed');
                    const machine = await answerExternalActionAccountForHome(home, serverId, {
                        actionId: 'action.invoke', machineId: experimentMachine, tokenEpoch: 0,
                        execute: () => { throw new Error('Editing must never run the saved response'); },
                    });
                    home.answer(serverId, 'GET /v1/machines', { body: [machine.projectMachineRow()] });
                    storage.getState().applyMachines([machine.machineProjection], true);
                    home.answer(serverId, `GET ${ACP_CATALOG_ROWS_ROUTE_V1}`, { body: { status: 'absent' } });
                    await refreshAcpCatalog(accountLifetime.scope);
                    machineAgentInventoryStore.publish(serverAccountScopedResourceKey(accountLifetime.scope, 'machine-agents', experimentMachine), {
                        status: 'ready', lastCheckedAt: 1, items: [MachineAgentInventoryItemSchema.parse({
                            agentId: 'claude', title: 'Claude', installed: true, version: '1', latestVersion: null,
                            update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'login_terminal' },
                            platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
                        })],
                    });

                    const directory = '/work/audience';
                    const scriptName = 'audience:report';
                    const promptId = randomUUID();
                    const promptTitle = 'Explain the change in audience';
                    const automationTitle = 'Morning digest';
                    let savedAutomationId: string | undefined;
                    if (companionCheck === 'ownScript') {
                        const { ProjectDefinitionInspectOutputSchema } = await import('@happier-dev/protocol/actions/projectDefinitionActionFamily');
                        applyProjectAccountRowsFixture(storage, { workspaceRefs: [{ id: 'audience', serverId, machineId: experimentMachine,
                            rootPath: directory, createdAtMs: 1, lastOpenedAtMs: 1 }] });
                        await answerExternalActionAccountForHome(home, serverId, {
                            actionId: 'projects.inspect', machineId: experimentMachine, tokenEpoch: 0, requesterInvocation: 'none',
                            execute: () => {
                                const projectManifest = { version: 1, scripts: {
                                    [scriptName]: { execution: 'portable', source: { kind: 'command', command: './report' } },
                                } };
                                return ProjectDefinitionInspectOutputSchema.parse({ revision: 'one', importCandidates: [],
                                    detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
                                    definition: { basis: { kind: 'present', hash: 'a'.repeat(64) }, document: { status: 'valid', diagnostics: [], manifest: projectManifest } },
                                    effectiveDefinition: { effectiveManifest: projectManifest, origins: [] } });
                            },
                        });
                    } else if (companionCheck === 'ownPrompt') {
                        home.artifacts(serverId).replaceStoredRow(createPlainArtifactHttpFixture({ id: promptId, title: promptTitle,
                            sourceServerId: serverId, header: { kind: 'prompt_doc.v2', title: promptTitle }, body: JSON.stringify({ v: 1, markdown: promptTitle }),
                            isDecrypted: true, ownerAccountId: accountId, access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1,
                            seq: 1, createdAt: 1, updatedAt: 1 }, accountId));
                    } else {
                        const result = await addWorkflowTrigger({ target: { kind: 'inline', definition: { version: 1,
                            defaults: { agentTarget }, inputs: [],
                            blocks: [{ id: 'digest', kind: 'step', document: { text: 'Write the digest.', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
                        } }, project: { machineId: experimentMachine, directory }, executionTarget: { kind: 'session' },
                        trigger: { kind: 'schedule', schedule, enabled: true }, display: deriveAutomationDefinitionDisplayV1({ title: automationTitle }) }, { accountLifetime });
                        savedAutomationId = result.set.automationId;
                    }
                    const press = async (window: Awaited<ReturnType<typeof renderScreen>>, id: string) => {
                        await vi.waitFor(() => expect(window.findByTestId(id), window.getTextContent()).not.toBeNull());
                        await window.pressByTestIdAsync(id);
                    };
                    const ownPicker = 'view-check.own.workflow';
                    const limitField = 'view-check.limit-field';
                    const editLimit = (window: Awaited<ReturnType<typeof renderScreen>>, value: string) => act(async () => {
                        const field = window.findByTestId(limitField);
                        expect(field).not.toBeNull();
                        field!.props.onChangeText(value);
                    });
                    const submit = async (window: Awaited<ReturnType<typeof renderScreen>>) => {
                        await vi.waitFor(() => expect(window.findByTestId('view-check.submit')?.props.disabled, window.getTextContent()).toBe(false));
                        await window.pressByTestIdAsync('view-check.submit');
                        await approve(window);
                        await closed(window);
                    };
                    const existing = [...automations.rows.keys()];
                    await useWindow(null, async window => {
                        await editLimit(window, '50');
                        await press(window, 'view-check.then:run_own');
                        await press(window, `${ownPicker}.trigger`);
                        if (companionCheck === 'ownScript') {
                            await press(window, `${ownPicker}:script`);
                            const checkout = 'view-check.own.project-checkout';
                            await press(window, `${checkout}.trigger`);
                            const projectId = () => window.findAll(node => typeof node.props.testID === 'string'
                                && node.props.testID.startsWith(`${checkout}:`) && node.props.testID.endsWith(':audience'))[0]?.props.testID;
                            await vi.waitFor(() => expect(projectId(), window.getTextContent()).toBeTruthy());
                            const id = projectId();
                            if (typeof id !== 'string') throw new Error('Expected the Audience project');
                            await press(window, id);
                            await press(window, 'view-check.own.script-script.trigger');
                            await press(window, `view-check.own.script-script:script:${scriptName}`);
                        } else {
                            await press(window, companionCheck === 'ownPrompt' ? `${ownPicker}:prompt:${promptId}` : `${ownPicker}:automation:${savedAutomationId}`);
                            if (companionCheck === 'ownPrompt') {
                                const { AgentInputChipPickerPanel } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPanel');
                                await press(window, 'view-check-look-step-investigate-engine-agentTarget');
                                const option = await vi.waitFor(() => {
                                    const options: Parameters<typeof AgentInputChipPickerPanel>[0]['options'] =
                                        window.root.findAllByType(AgentInputChipPickerPanel).flatMap(panel => panel.props.options);
                                    const claude = options.find(candidate => candidate.label === 'Claude' && !candidate.disabled);
                                    if (!claude) throw new Error(`Expected Claude among the Agents: ${JSON.stringify(options.map(candidate => candidate.label))}`);
                                    return claude;
                                });
                                await press(window, `agent-input-chip-picker.option:${option.id}`);
                            }
                        }
                        await submit(window);
                    });

                    const checkIds = [...automations.rows.values()].filter(row => !existing.includes(row.id) && row.observationOnly).map(row => row.id);
                    expect(checkIds).toHaveLength(1);
                    const checkId = checkIds[0]!;
                    answerCheck(checkId);
                    const record = await readSaved(checkId);
                    const check = { automationId: checkId, triggerId: record.triggerId };
                    const readCompanion = async () => {
                        const sets = await listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime });
                        const companion = findHomeCheckLookCompanion(sets, check);
                        if (companion?.set.target?.kind !== 'workflow') throw new Error('Expected the Home companion Workflow');
                        expect(sets.flatMap(set => set.triggers).filter(trigger => trigger.kind === 'pluginEvent'
                            && trigger.homeViewCheck?.automationId === checkId)).toHaveLength(1);
                        const { definition } = await getWorkflowDefinition({ definitionId: companion.set.target.ref, accountLifetime });
                        expect(definition.blocks).toHaveLength(1);
                        const block = definition.blocks[0];
                        if (block?.kind !== 'action' && block?.kind !== 'step') throw new Error('Expected the chosen Home response');
                        if (!block.metricReaction || !('homeThreshold' in block.metricReaction)) throw new Error('Expected a Home threshold');
                        return { destination: companion.set.target.ref, triggerId: companion.triggerId, block, reaction: block.metricReaction };
                    };
                    const picked = await readCompanion();
                    const crossingInputs = { value: 'value', limit: 'limit', period: 'period', view: 'view' };
                    expect(picked.block).toMatchObject({
                        metricReaction: { homeThreshold: { threshold: 50 }, ...(savedAutomationId ? {} : { crossingInputs }) },
                        ...(companionCheck === 'ownScript' ? { kind: 'action', input: {
                            workspace: { kind: 'literal', value: { serverId, rootPath: directory, machineId: experimentMachine } },
                            selection: { kind: 'literal', value: { kind: 'named', name: scriptName } },
                        } } : companionCheck === 'ownPrompt' ? { kind: 'step', promptArtifactId: promptId, execution: { agentTarget, permissionMode: 'read-only' } }
                            : { kind: 'action', input: { automationId: { kind: 'literal', value: savedAutomationId } } }),
                    });
                    expect(record.value.limit).toBe(50);
                    await useWindow(record, async window => {
                        await vi.waitFor(() => expect(window.getTextContent()).toContain(companionCheck === 'ownScript' ? scriptName
                            : companionCheck === 'ownPrompt' ? promptTitle : automationTitle));
                        if (companionCheck === 'ownPrompt') expect(window.getTextContent()).toContain('Claude');
                        await editLimit(window, '42');
                        await submit(window);
                    });
                    const updated = await readCompanion();
                    const reaction = { ...picked.reaction, homeThreshold: { ...picked.reaction.homeThreshold, threshold: 42 } };
                    expect(updated).toEqual({ destination: picked.destination, triggerId: picked.triggerId,
                        block: { ...picked.block, metricReaction: reaction }, reaction });
                    expect((await readSaved(checkId)).value.limit).toBe(42);
                    return;
                }

                const before = [...automations.rows.keys()];
                await useWindow(null, async window => {
                    expect(window.getTextContent()).toMatch(/your\sHome\slooks/);
                    await window.pressByTestIdAsync('view-check.submit');
                    // Saying no leaves the window as it was, with nothing saved.
                    await vi.waitFor(() => expect(window.findByTestId('hosted-terms-cancel')).not.toBeNull());
                    await window.pressByTestIdAsync('hosted-terms-cancel');
                    expect(window.findByTestId('view-check.status')).toBeNull();
                    expect(automations.rows.size).toBe(before.length);
                    await window.pressByTestIdAsync('view-check.submit');
                    await approve(window);
                    await closed(window);
                });
                const checkId = newCheck(before);
                expect(automations.rows.get(checkId)).toMatchObject({ name: 'Audience', enabled: true, assignments: [] });
                answerCheck(checkId);

                if (companionCheck === 'experiment') {
                    const { findHomeCheckLookSet, saveHomeCheckLook } = await import('@/components/workflows/checks/homeCheckLook');
                    const { EMPTY_EXPERIMENT_START_DRAFT } = await import('@/components/experiments/experimentStartDraft');
                    const { writeExperimentStartInputs } = await import('@/components/experiments/experimentStartInputs');
                    const { WorkflowResolvedInputsV1Schema } = await import('@happier-dev/protocol/workflows/workflowReferenceV1');
                    const { createPromptLibraryCatalogBoundary } = await import('@/dev/testkit/harness/promptLibraryCatalogBoundary');
                    const { getWorkflowDefinition } = await import('./workflowDefinitionActions');
                    const { readSavedExperimentCommandsV1 } = await import('@happier-dev/protocol/workflows/builtins/improveThroughExperiments');
                    const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
                    const { MachineAgentInventoryItemSchema } = await import('@happier-dev/protocol/capabilities/machineAgentInventory');
                    const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
                    const { BUNDLED_CANONICAL_AGENT_DECLARATIONS } = await import('@/agents/registry/generatedBundledPluginEntries');
                    const { buildBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
                    const { storage } = await import('@/sync/domains/state/storage');
                    const { ACP_CATALOG_ROWS_ROUTE_V1 } = await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
                    const { refreshAcpCatalog } = await import('@/sync/engine/settings/acpCatalogEngine');
                    await home.setActionPolicy(serverId, ['workflow.definition.create', 'workflow.definition.get', 'workflow.definition.delete'], 'ui', 'allowed');
                    const boundary = await answerExternalActionAccountForHome(home, serverId, { actionId: 'action.invoke', machineId: experimentMachine, tokenEpoch: 0,
                        execute: () => { throw new Error('Editing must never start the experiment'); } });
                    const machine = boundary.projectMachineRow();
                    home.answer(serverId, 'GET /v1/machines', { body: [machine] });
                    storage.getState().applyMachines([boundary.machineProjection], true);
                    home.answer(serverId, `GET ${ACP_CATALOG_ROWS_ROUTE_V1}`, { body: { status: 'absent' } });
                    await refreshAcpCatalog(accountLifetime.scope);
                    machineAgentInventoryStore.publish(serverAccountScopedResourceKey(accountLifetime.scope, 'machine-agents', experimentMachine), { status: 'ready', lastCheckedAt: 1,
                        items: [MachineAgentInventoryItemSchema.parse({ agentId: 'claude', title: 'Claude', installed: true, version: '1', latestVersion: null,
                            update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'login_terminal' }, platform: { supported: true },
                            install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] })] });

                    const promptLibrary = createPromptLibraryCatalogBoundary();
                    for (const path of ['/v2/account/settings', '/v1/account/entity-rows/prompt-library', '/v1/account/entity-rows/prompt-library/role-overrides']) {
                        home.answer(serverId, 'GET ' + path, { select: async (_body, request) => {
                            const response = await promptLibrary.handle(path, request.init);
                            return { status: response!.status, body: await response!.json() };
                        } });
                    }
                    const record = await readSaved(checkId);
                    const check = { automationId: checkId, triggerId: record.triggerId };
                    const list = () => listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime });
                    const inputs = WorkflowResolvedInputsV1Schema.parse(writeExperimentStartInputs({ heading: null, now: null, versions: [] }, {
                        ...EMPTY_EXPERIMENT_START_DRAFT, objective: 'Audience', comparator: 'gte', goodEnough: '50',
                        unit: 'visitors', measurement: './measure-audience', afterRound: 'ask_me',
                    }, { measurementFiles: ['checks/audience.json'] }, undefined, 'crossing'));
                    await saveHomeCheckLook(check, { stored: null, step: null, name: 'Audience', machineId: experimentMachine,
                        source: { viewRef: windowRead.source.viewRef, granularity: 'day' }, improve: {
                            project: { machineId: experimentMachine, directory: '/work/audience' }, inputs,
                            roles: ['builder', 'second_opinion'].map(roleId => ({ roleId,
                                engine: { agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude!.identity }) } })),
                        } }, accountLifetime);
                    const companion = findHomeCheckLookSet(await list(), check);
                    if (companion?.target?.kind !== 'workflow') throw new Error('Expected the Home experiment companion');
                    const definitionId = companion.target.ref;
                    const saved = await getWorkflowDefinition({ definitionId, accountLifetime });
                    expect(readSavedExperimentCommandsV1(saved.definition)).toEqual({ measurement: './measure-audience' });
                    expect(companion.context?.inputs).toMatchObject({ measurementFiles: ['checks/audience.json'] });

                    await useWindow(await readSaved(checkId), async window => {
                        await vi.waitFor(() => expect(window.findByTestId('view-check.improve.enough')).not.toBeNull());
                        expect(window.getTextContent()).toMatch(/50\s+visitors/);
                        await window.pressByTestIdAsync('view-check.then:tell');
                        await window.pressByTestIdAsync('view-check.submit');
                        await vi.waitFor(() => expect(onClose.mock.calls.length > 0 || window.findByTestId('hosted-terms-accept')).toBeTruthy());
                        if (window.findByTestId('hosted-terms-accept')) await approve(window);
                        await closed(window);
                    });
                    expect(findHomeCheckLookSet(await list(), check)).toBeUndefined();
                    expect(home.artifacts(serverId).read(definitionId)).toBeNull();
                    return;
                }

                if (companionCheck) {
                    const { findHomeCheckLookSet, saveHomeCheckLook } = await import('@/components/workflows/checks/homeCheckLook');
                    const { stopMonitoringMetricCheck } = await import('@/components/workflows/checks/monitoringMetricChecks');
                    const { createCheckLookStep } = await import('@/components/workflows/checks/useCheckEdit');
                    const { BUNDLED_CANONICAL_AGENT_DECLARATIONS } = await import('@/agents/registry/generatedBundledPluginEntries');
                    const { getWorkflowDefinition } = await import('./workflowDefinitionActions');
                    await home.setActionPolicy(serverId, ['workflow.definition.create', 'workflow.definition.get', 'workflow.definition.update', 'workflow.definition.delete'], 'ui', 'allowed');
                    const record = await readSaved(checkId);
                    const check = { automationId: checkId, triggerId: record.triggerId };
                    const { source } = windowRead;
                    const granularity = 'day';
                    const machineId = 'analysis-computer';
                    const machine = await answerExternalActionAccountForHome(home, serverId, { actionId: 'action.invoke', machineId, tokenEpoch: 0,
                        execute: () => { throw new Error('Managing a companion must not start its Agent'); } });
                    home.answer(serverId, 'GET /v1/machines', { body: [machine.projectMachineRow()] });
                    const step = {
                        ...createCheckLookStep('Audience', true),
                        ...(companionCheck === 'deadline' ? { timeoutMs: 90_000 } : {}),
                        execution: { permissionMode: 'read-only', agentTarget: { kind: 'agent', identity: BUNDLED_CANONICAL_AGENT_DECLARATIONS.claude!.identity } },
                        document: { text: 'Find the cause of the audience drop.', references: [], attachments: [] },
                    } satisfies ReturnType<typeof createCheckLookStep>;
                    await saveHomeCheckLook(check, { stored: null, step, name: 'Audience', machineId,
                        source: { viewRef: source.viewRef, granularity } }, accountLifetime);
                    const list = () => listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime });
                    const companion = findHomeCheckLookSet(await list(), check);
                    if (companion?.target?.kind !== 'workflow') throw new Error('Expected the saved companion Workflow');
                    expect(companion).toMatchObject({ enabled: true, triggers: [{ kind: 'pluginEvent', enabled: true }] });
                    const saved = await getWorkflowDefinition({ definitionId: companion.target.ref, accountLifetime });
                    expect(saved.definition).toMatchObject({ blocks: [{ document: step.document }] });

                    if (companionCheck === 'deadline') {
                        const timeoutField = 'view-check-look-options-timeout';
                        const openOptions = async (window: Awaited<ReturnType<typeof renderScreen>>) => {
                            const button = `view-check-look-step-${step.id}-customize`;
                            await vi.waitFor(() => expect(window.findByTestId(button), window.getTextContent()).not.toBeNull());
                            await window.pressByTestIdAsync(button);
                            await vi.waitFor(() => expect(window.findByTestId(`${timeoutField}-switch`)).not.toBeNull());
                        };
                        await useWindow(record, async window => {
                            await openOptions(window);
                            expect(window.findByTestId(timeoutField)?.props.value).toBeTruthy();
                            await act(async () => { window.findByTestId(`${timeoutField}-switch`)!.props.onValueChange(false); });
                            await act(async () => vi.mocked(Modal.show).mock.lastCall?.[0].onRequestClose?.());
                            await window.pressByTestIdAsync('view-check.submit');
                            await closed(window);
                        });
                        await useWindow(await readSaved(checkId), async window => {
                            await openOptions(window);
                            expect(window.findByTestId(`${timeoutField}-switch`)?.props.value).toBe(false);
                            expect(window.findByTestId(timeoutField)).toBeNull();
                        });
                        return;
                    }

                    home.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { select: raw => {
                        expect(raw).toMatchObject({ operation: 'readings', triggerIds: [check.triggerId] });
                        return { body: { readingsByTriggerId: { [check.triggerId]: [] } } };
                    } });
                    const stopped = await stopMonitoringMetricCheck(check, accountLifetime);
                    if (stopped.kind !== 'removed') throw new Error('Expected Stop to remove the check without history');
                    expect(automations.rows.get(checkId)?.triggers ?? []).toHaveLength(0);

                    if (companionCheck === 'stop') {
                        expect.soft(findHomeCheckLookSet(await list(), check), 'Stop must remove the companion trigger').toBeUndefined();
                        expect(home.artifacts(serverId).read(saved.definitionId), 'Stop must remove the companion Workflow').toBeNull();
                        return;
                    }

                    const remaining = [...automations.rows.keys()];
                    const approvalWindow = await renderScreen(createElement(ModalProvider, null, null));
                    try {
                        const kept = expect(stopped.undo(), 'canceling the approval is no failure').resolves.toBe(false);
                        await vi.waitFor(() => expect(approvalWindow.findByTestId('hosted-terms-cancel')).not.toBeNull());
                        await approvalWindow.pressByTestIdAsync('hosted-terms-cancel');
                        await kept;
                        expect([...automations.rows.keys()]).toEqual(remaining);
                        const undone = stopped.undo();
                        await approve(approvalWindow);
                        await undone;
                    } finally {
                        await approvalWindow.unmount();
                    }
                    const restored = [...automations.rows.values()].find(item => !remaining.includes(item.id) && item.observationOnly);
                    if (!restored) throw new Error('Expected Undo to restore the Home check');
                    answerCheck(restored.id);
                    const back = await readSaved(restored.id);
                    expect(back.value).toEqual(record.value);
                    expect(back.set.triggers[0]).toMatchObject({ chartRef: windowRead.source.viewRef });
                    const restoredCheck = { automationId: restored.id, triggerId: back.triggerId };
                    const armed = findHomeCheckLookSet(await list(), restoredCheck);
                    expect(armed, 'Undo must arm the companion for the restored Home check').toMatchObject({
                        enabled: true, triggers: [{ enabled: true, homeViewCheck: { ...restoredCheck, viewId: artifactId, viewRevision: 1 } }],
                    });
                    if (armed?.target?.kind !== 'workflow') throw new Error('Expected a restored companion Workflow');
                    const reopened = await getWorkflowDefinition({ definitionId: armed.target.ref, accountLifetime });
                    expect(reopened.definition).toEqual({ ...saved.definition,
                        homeViewCheck: { ...restoredCheck, viewRef: source.viewRef, granularity } });
                    await useWindow(back, async window => {
                        await vi.waitFor(() => expect(window.findByTestId(`view-check-look-step-${step.id}-customize`), window.getTextContent()).not.toBeNull());
                    });
                    return;
                }

                const firstCheck = permissionOf(checkId);
                const started = await readSaved(checkId);
                await useWindow(started, async window => {
                    await act(async () => { window.findByTestId('view-check.limit-field')?.props.onChangeText('30'); });
                    expect(window.findByTestId('view-check.asks')).not.toBeNull();
                    await window.pressByTestIdAsync('view-check.submit');
                    await approve(window);
                    await closed(window);
                });
                const limited = await readSaved(checkId);
                expect(limited.value).toEqual({ ...started.value, limit: 30 });
                expect([await withdrawn(firstCheck), await withdrawn(permissionOf(checkId))]).toEqual([true, false]);

                const toggle = async (window: Awaited<ReturnType<typeof renderScreen>>, on: boolean) => {
                    await window.pressByTestIdAsync('view-check.when');
                    await act(async () => { window.findByTestId('view-check.on.switch')?.props.onValueChange(on); });
                    await window.pressByTestIdAsync('view-check.submit');
                };
                await useWindow(limited, async window => { await toggle(window, false); await closed(window); });
                expect(automations.rows.get(checkId)?.triggers).toMatchObject([{ enabled: false }]);
                expect(await withdrawn(permissionOf(checkId))).toBe(true);
                await useWindow(await readSaved(checkId), async window => { await toggle(window, true); await approve(window); await closed(window); });
                expect(automations.rows.get(checkId)?.triggers).toMatchObject([{ enabled: true }]);
                expect(await withdrawn(permissionOf(checkId))).toBe(false);

                const { pauseMonitoringMetricCheck, projectMonitoringMetricChecks, resumeMonitoringMetricCheck, stopMonitoringMetricCheck } =
                    await import('@/components/workflows/checks/monitoringMetricChecks');
                const monitored = await readSaved(checkId);
                const unavailable = { kind: 'unavailable' } as const;
                const monitoringRow = {
                    automationId: checkId, triggerId: monitored.triggerId, key: JSON.stringify([checkId, monitored.triggerId]),
                    name: monitored.set.name ?? null, projectId: null, sourceKind: 'data_view', lastValue: unavailable,
                    unit: unavailable, limits: unavailable, lastReadingAt: null, state: unavailable, canChange: true, setUpBy: null,
                    trigger: monitored.set.triggers[0]!, destination: { kind: 'data_view', artifactId },
                } satisfies Parameters<typeof pauseMonitoringMetricCheck>[0];
                const beforeMonitoringPause = permissionOf(checkId);
                const until = Date.now() + day;
                await pauseMonitoringMetricCheck(monitoringRow, until, accountLifetime);
                const paused = (await readSaved(checkId)).set;
                expect(paused).toMatchObject({ enabled: true, triggers: [{ enabled: true, pausedUntil: until }] });
                expect(projectMonitoringMetricChecks([paused])).toMatchObject([{ state: { kind: 'paused', until } }]);
                expect(permissionOf(checkId)).toEqual(beforeMonitoringPause);
                expect(await withdrawn(beforeMonitoringPause)).toBe(false);

                await resumeMonitoringMetricCheck(monitoringRow, accountLifetime);
                const resumedEarly = (await readSaved(checkId)).set;
                expect(resumedEarly.triggers[0]?.kind === 'schedule' && resumedEarly.triggers[0].pausedUntil).toBeUndefined();
                expect(permissionOf(checkId)).toEqual(beforeMonitoringPause);
                expect(await withdrawn(beforeMonitoringPause)).toBe(false);

                home.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { select: raw => {
                    expect(raw).toMatchObject({ operation: 'readings', triggerIds: [monitoringRow.triggerId] });
                    return { body: { readingsByTriggerId: { [monitoringRow.triggerId]: [
                        { runId: 'earlier-look', reading: { at: startsAt, outcome: 'good', value: 31, limits: [30] } },
                    ] } } };
                } });
                await expect(stopMonitoringMetricCheck(monitoringRow, accountLifetime)).resolves.toMatchObject({ kind: 'stopped' });
                expect(await withdrawn(beforeMonitoringPause)).toBe(true);
                const approvalWindow = await renderScreen(createElement(ModalProvider, null, null));
                try {
                    const declined = resumeMonitoringMetricCheck(monitoringRow, accountLifetime);
                    const canceled = expect(declined, 'canceling the approval is no failure').resolves.toBeUndefined();
                    await vi.waitFor(() => expect(approvalWindow.findByTestId('hosted-terms-cancel')).not.toBeNull());
                    await approvalWindow.pressByTestIdAsync('hosted-terms-cancel');
                    await canceled;
                    expect(projectMonitoringMetricChecks([(await readSaved(checkId)).set])).toMatchObject([{ state: { kind: 'stopped' } }]);
                    const resume = resumeMonitoringMetricCheck(monitoringRow, accountLifetime);
                    const resumed = expect(resume).resolves.toBeUndefined();
                    await approve(approvalWindow);
                    await resumed;
                } finally {
                    await approvalWindow.unmount();
                }
                expect((await readSaved(checkId)).set.triggers).toMatchObject([{ enabled: true }]);
                expect([await withdrawn(beforeMonitoringPause), await withdrawn(permissionOf(checkId))]).toEqual([true, false]);

                const running = permissionOf(checkId);
                await useWindow(await readSaved(checkId), async window => {
                    await window.pressByTestIdAsync('view-check.stop');
                    await closed(window);
                    expect(window.findByTestId('view-check.undo')).toBeNull();
                });
                expect(await withdrawn(running)).toBe(true);
                const kept = await readSaved(checkId);
                expect(kept.set.triggers).toMatchObject([{ id: monitoringRow.triggerId, enabled: false }]);
                expect(kept.value).toEqual(limited.value);
                startsAt = reportStart;

                const saved = automations.rows.get(automationId)!;
                const editedPermission = saved.observationOnly?.brokerDelivery?.permission;
                if (!editedPermission) throw new Error('Expected the edited schedule approval');
                const { disarmHostedDataViewTriggers } = await import('./hostedDataViewDeliveryBroker');
                await connection.dispose();
                expect(accountLifetime.isCurrent()).toBe(false);
                connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId,
                    credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) }, request: home.request });
                const newLifetime = captureActiveServerAccountScopeLifetime();
                if (!newLifetime) throw new Error('Expected the reopened Account scope');
                await disarmHostedDataViewTriggers(saved, id => id === identity.triggerId,
                    { accountLifetime: newLifetime, signal: new AbortController().signal });
                expect(await withdrawn(renewed.brokerDelivery.permission)).toBe(true);
                expect(await withdrawn(editedPermission)).toBe(true);
                expect(await withdrawn(afterRestart)).toBe(true);
                const due = await runDue(reviews.get(seed.permissionId)!.brokerDelivery, startsAt + 3 * schedule.everyMs);
                expect(due.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                expect(await withdrawn(seed)).toBe(true);
                expect(await withdrawn(lostSuccessor)).toBe(true);
                const abandoned = await runDue(reviews.get(lostSuccessor.permissionId)!.brokerDelivery, startsAt + 3 * schedule.everyMs);
                expect(abandoned.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                expect(lostBrokerAnswers).toEqual([201, 200]);
                expect(sends).toEqual([initialToken, replacementToken]);

                const { createAccountEncryptionCurrentnessFixtureForCredentials } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
                const { readHostedDataViewScheduleEdit } = await import('./hostedDataViewAutomation');
                const privateTarget = { ...privateIdentity, artifactId };
                const plainCredentials = { token: encryptedCredentials.token };
                const reopen = async (credentials: typeof plainCredentials | typeof encryptedCredentials, mode: 'plain' | 'e2ee') => {
                    await connection?.dispose();
                    home.answer(serverId, 'GET /v1/account/encryption', { body: { mode, updatedAt: 0 } });
                    home.answer(serverId, '/v1/account/encryption/currentness', {
                        body: createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
                    });
                    connection = await restoreServerAccountForTest({ serverUrl, serverIdentityId: homeId, accountId,
                        credentials, request: home.request });
                    const lifetime = captureActiveServerAccountScopeLifetime();
                    if (!lifetime) throw new Error('Expected the reopened Account scope');
                    return { accountLifetime: lifetime, signal: new AbortController().signal };
                };
                const storeMigratedPrivate = (recipe: typeof restored) => {
                    const detail = reportDetail({ ...savedPrivate, templateVersion: recipe.templateVersion }, recipe);
                    automations.rows.set(privateIdentity.automationId, detail);
                    return detail;
                };
                const encryptedOperation = await reopen(encryptedCredentials, 'e2ee');
                const encryptedWithoutReview = storeMigratedPrivate(withoutReview);
                await expect(readHostedDataViewScheduleEdit(privateTarget, encryptedOperation))
                    .resolves.toMatchObject({ kind: 'rearm_required' });
                const encryptedAccount = await captureLazyActionAccountContext(
                    serverId, encryptedOperation.signal, undefined, encryptedOperation.accountLifetime.scope,
                );
                try {
                    const newCustody = bindUiBrokerAccount(encryptedAccount, encryptedOperation.signal);
                    if (newCustody.kind !== 'bound') throw new Error('Expected the installed Broker pin on the second device');
                    const newDatabase = await prepareInstalledBrokerEntry(await newCustody.broker.authority(), {
                        brokerId: brokerId, wrappingKey: wrappingKey,
                        entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: BROKER_SAVED_SECRET_AUTHENTICATION_MODE_V1,
                            destination: null, settings: {}, ref: { savedSecret: randomUUID(), revision: 1, purpose: 'data_view_query' } },
                        secret: 'postgresql://localhost/private-check-fixture',
                    });
                    if (!newDatabase) throw new Error('Expected the newly connected database login');
                    const registeredLogin = await relay(BROKER_ENTRIES_PATH_V1, newDatabase.enrollment);
                    expect(registeredLogin.statusCode, registeredLogin.body).toBe(201);
                    const approvalWith = (login: typeof newDatabase) => prepareHostedDataViewBrokerDelivery(newCustody.broker, {
                        ...privateIdentity, artifactId, target, triggerRevision: encryptedWithoutReview.triggers[0]!.revision + 1,
                        delivery: revisedDelivery, startsAt: nextPrivateStart, schedule: nextPrivateSchedule, name: newName,
                        source: { ...databaseSource, entryDigest: login.entryDigest }, entries: [login],
                    });
                    // Nothing handed the login connected before the switch to the new key, so the service refuses the approval.
                    await expect(approvalWith(database).then(approval =>
                        enrollHostedDataViewBrokerDelivery(newCustody.broker, approval))).rejects.toMatchObject({ rawCode: 'broker_signer_unavailable', rawDetails: { databaseLogin: true } });
                    const newApproval = await approvalWith(newDatabase);
                    const rearmDraft = newHostedDataViewAutomationDraft(artifactId, revisedDelivery);
                    rearmDraft.brokerAttempt = { reviewed: { schedule: nextPrivateSchedule, startsAt: nextPrivateStart }, target, prepared: newApproval };
                    const edit = { expectedRevision: encryptedWithoutReview.templateVersion, schedule: nextPrivateSchedule, name: newName };
                    const rearmReceipt = { saved: true, brokerPermissionWithdrawal: 'not_withdrawn' };
                    await expect(renewHostedDataViewAutomation(privateTarget, rearmDraft, encryptedOperation, false, edit))
                        .resolves.toEqual(rearmReceipt);
                    await expect(renewHostedDataViewAutomation(privateTarget, rearmDraft, encryptedOperation, false, edit))
                        .resolves.toEqual(rearmReceipt);
                    const rearmedRow = automations.rows.get(privateIdentity.automationId);
                    expect(rearmedRow?.observationOnly?.brokerDelivery?.permission).toEqual(newApproval.brokerDelivery.permission);
                    expect(rearmedRow?.observationOnly?.brokerDeliveryReview).toBeDefined();
                    expect(rearmedRow?.triggers[0]?.id).toBe(privateIdentity.triggerId);
                    await expect(readHostedDataViewScheduleEdit(privateTarget, encryptedOperation))
                        .resolves.toMatchObject({ kind: 'ready', delivery: revisedDelivery });
                    expect(await withdrawn(revisedApproval.brokerDelivery.permission)).toBe(false);
                    expect(await withdrawn(newApproval.brokerDelivery.permission)).toBe(false);

                    const { createAccountEncryptionFirstKeyFixture } = await import('@/dev/testkit/fixtures/accountEncryptionFirstKey');
                    const { runAccountEncryptionModeMigration } = await import('@/sync/ops/account/runAccountEncryptionModeMigration');
                    const { request: { keyProof: _keyProof, ...request } } = await createAccountEncryptionFirstKeyFixture({
                        accountId, token: encryptedCredentials.token,
                    });
                    if (!rearmedRow?.observationOnly) throw new Error('Expected the saved encrypted check');
                    const templates = [{ automationId: rearmedRow.id, expectedTemplateVersion: rearmedRow.templateVersion,
                        templateCiphertext: JSON.stringify({ ...rearmedRow.observationOnly, templateVersion: rearmedRow.templateVersion }),
                        triggerDefinitionEnvelopes: [] }];
                    const storage = createE2eeAccountScopedStorageFixture(encryptedCredentials);
                    const converted = await buildAccountEncryptionMigrationAutomations({
                        accountId, fromMode: 'e2ee', toMode: 'plain', plainBrokerReviewAuthority: await newCustody.broker.authority(),
                        sourceStorage: storage, targetCredentials: null, inventory: { templates, runs: [] },
                    });
                    const off = { accountId, serverId, endpointUrl: serverUrl, token: encryptedCredentials.token, source: { storage, templates } };
                    const oldGrant = newApproval.brokerDelivery.permission;
                    const releaseWithdrawal = createDeferred<void>();
                    let withdrawalStarted = false;
                    beforeBrokerWithdrawal = permission => {
                        if (permission.permissionId !== oldGrant.permissionId) return Promise.resolve();
                        withdrawalStarted = true;
                        return releaseWithdrawal.promise;
                    };
                    let persisted = false;
                    let activated = false;
                    const switchMode = runAccountEncryptionModeMigration({
                        request: { ...request, toMode: 'plain', settingsContent: { t: 'plain', v: {} }, automations: converted },
                        ...{ brokerWithdrawal: off },
                        migrate: async () => {
                            expect(await withdrawn(oldGrant)).toBe(false);
                            return { success: true, mode: 'plain', accountVersion: 9, settingsVersion: 4 };
                        },
                        settleCommitted: async () => { persisted = true; },
                        activateTargetMode: () => { activated = true; },
                    });
                    const committed = expect(switchMode).resolves.toMatchObject({ success: true, mode: 'plain' });
                    try {
                        await vi.waitFor(() => {
                            expect(withdrawalStarted).toBe(true);
                            expect(persisted).toBe(true);
                            expect(activated).toBe(true);
                        });
                        await committed;
                        expect(await withdrawn(oldGrant)).toBe(false);
                    } finally {
                        beforeBrokerWithdrawal = undefined;
                        releaseWithdrawal.resolve();
                    }
                    await vi.waitFor(async () => expect(await withdrawn(oldGrant)).toBe(true));

                    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
                    await getServerFeaturesSnapshot({ serverId, force: true });
                    const { createUiWorkflowAction } = await import('@/sync/ops/actions/workflowActionDeps');
                    const execute = createUiWorkflowAction({ account: encryptedAccount });
                    const context = {
                        surface: 'ui', serverId: encryptedAccount.serverId, runtimeAccountId: encryptedAccount.accountId,
                        authority: 'present_user', actionCaller: { kind: 'host' },
                    } as const;

                    storeMigratedPrivate(withoutReview);
                    const switchOff = (expectedRevision: number) => execute({
                        actionId: WORKFLOW_TRIGGER_UPDATE_ACTION_ID, context, input: {
                            automationId: privateIdentity.automationId, triggerId: AutomationTriggerIdSchema.parse(privateIdentity.triggerId),
                            expectedRevision, patch: { enabled: false },
                        },
                    });
                    await expect(switchOff(encryptedWithoutReview.templateVersion))
                        .resolves.toMatchObject({ brokerPermissionWithdrawal: 'not_withdrawn' });
                    expect(automations.rows.get(privateIdentity.automationId)?.triggers[0]?.enabled).toBe(false);

                    const stop = () => execute({ actionId: 'workflow.trigger.remove', context, input: {
                        automationId: privateIdentity.automationId,
                    } });
                    await expect(stop()).resolves.toMatchObject({ deleted: true, brokerPermissionWithdrawal: 'not_withdrawn' });
                    expect(automations.rows.has(privateIdentity.automationId)).toBe(false);

                    storeMigratedPrivate(withoutReview);
                    await expect(stop()).resolves.toMatchObject({ deleted: true, brokerPermissionWithdrawal: 'not_withdrawn' });
                    expect(automations.rows.has(privateIdentity.automationId)).toBe(false);
                    expect(await withdrawn(revisedApproval.brokerDelivery.permission)).toBe(false);

                    const encrypted = storeMigratedPrivate(migratedPrivate);
                    await expect(readHostedDataViewScheduleEdit(privateTarget, encryptedOperation)).resolves.toMatchObject({ delivery: revisedDelivery });
                    if (!encrypted.observationOnly?.brokerDelivery) throw new Error('Expected the prior number check');
                    const { input: _withdrawnOrder, ...retiredPermission } = encrypted.observationOnly.brokerDelivery;
                    const retired = {
                        ...encrypted,
                        enabled: false,
                        hostedDataViewDeliveryReview: undefined,
                        observationOnly: { ...encrypted.observationOnly, brokerDelivery: retiredPermission },
                        triggers: encrypted.triggers.map(trigger => ({ ...trigger, revision: trigger.revision + 1, nextRunAt: null })),
                    };
                    let retiredResponse: typeof retired | undefined = retired;
                    home.answer(serverId, `GET ${privatePath}`, {
                        select: () => ({ body: retiredResponse ?? automations.rows.get(privateIdentity.automationId) }),
                    });
                    await expect(readHostedDataViewScheduleEdit(privateTarget, encryptedOperation))
                        .resolves.toMatchObject({ kind: 'rearm_required', enabled: false, delivery: revisedDelivery });
                    retiredResponse = { ...retired, observationOnly: { ...retired.observationOnly, brokerDeliveryReview: 'unreadable saved review' } };
                    await expect(readHostedDataViewScheduleEdit(privateTarget, encryptedOperation))
                        .resolves.toMatchObject({ kind: 'rearm_required', delivery: undefined });
                    const unreadableRetired = AutomationDefinitionDetailSchema.parse(retiredResponse);
                    retiredResponse = undefined;
                    const saveRetired = () => automations.rows.set(privateIdentity.automationId, AutomationDefinitionDetailSchema.parse(retired));
                    saveRetired();
                    const installedConfig = config.loadAppConfig();
                    const browserStorage = installLocalStorageMock();
                    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
                    installedBroker.mockReturnValue({ ...installedConfig, happierCloudBrokerPin: undefined });
                    try {
                        const browserCredential = await TokenStorage.setCredentialsForServerUrlWithRollback(
                            serverUrl, { serverId: homeId }, encryptedCredentials,
                        );
                        if (!browserCredential) throw new Error('Expected the signed-in browser Account');
                        await expect(stop()).resolves.toMatchObject({ deleted: true, brokerPermissionWithdrawal: 'not_withdrawn' });
                        expect(automations.rows.has(privateIdentity.automationId)).toBe(false);

                        saveRetired();
                        await expect(switchOff(retired.templateVersion))
                            .resolves.toMatchObject({ brokerPermissionWithdrawal: 'not_withdrawn' });
                        expect(automations.rows.get(privateIdentity.automationId)?.triggers[0]?.enabled).toBe(false);
                    } finally {
                        installedBroker.mockReturnValue(installedConfig);
                        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
                        browserStorage.restore();
                    }

                    automations.rows.set(privateIdentity.automationId, unreadableRetired);
                    await expect(stop()).resolves.toMatchObject({ deleted: true, brokerPermissionWithdrawal: 'not_withdrawn' });
                    expect(automations.rows.has(privateIdentity.automationId)).toBe(false);
                    expect(await withdrawn(revisedApproval.brokerDelivery.permission)).toBe(false);

                    saveRetired();
                    await expect(stop()).resolves.toMatchObject({ deleted: true });
                    expect(automations.rows.has(privateIdentity.automationId)).toBe(false);
                    expect(await withdrawn(revisedApproval.brokerDelivery.permission)).toBe(true);
                    automations.rows.set(privateIdentity.automationId, unreadableRetired);

                    await expect(renewHostedDataViewAutomation(privateTarget, newHostedDataViewAutomationDraft(artifactId),
                        encryptedOperation, true)).rejects.toMatchObject({ rawCode: 'data_view_rearm_required' });

                    // Save the same rule and cadence again after withdrawal, when the Home no longer has a next run.
                    const freshApproval = await prepareHostedDataViewBrokerDelivery(newCustody.broker, {
                        ...privateIdentity, artifactId, target, triggerRevision: retired.triggers[0]!.revision + 1,
                        delivery: revisedDelivery, startsAt: nextPrivateStart, schedule: nextPrivateSchedule, name: newName,
                        source: { ...databaseSource, entryDigest: newDatabase.entryDigest }, entries: [newDatabase],
                    });
                    const freshDraft = newHostedDataViewAutomationDraft(artifactId, revisedDelivery);
                    freshDraft.brokerAttempt = { reviewed: { schedule: nextPrivateSchedule, startsAt: nextPrivateStart }, target, prepared: freshApproval };
                    const restoredPublications: AutomationCloudDataViewTarget[] = [];
                    home.answer(serverId, `POST ${HOSTED_DATA_VIEW_PUBLISH_PATH_V1}`, { select: raw => {
                        const { id, viewRevision, viewArtifactId } = HostedDataViewBrokerPublishInputV1Schema.parse(raw);
                        expect(viewArtifactId).toBe(artifactId);
                        restoredPublications.push({ dataViewId: id, revision: viewRevision });
                        return { body: { ok: true, id, revision: viewRevision } };
                    } });
                    const saveAgain = () => renewHostedDataViewAutomation(privateTarget, freshDraft, encryptedOperation, true,
                        { expectedRevision: retired.templateVersion, schedule: nextPrivateSchedule, name: newName });
                    await expect(saveAgain()).resolves.toBe(true);
                    expect(restoredPublications).toEqual([target]);
                    await expect(saveAgain()).resolves.toBe(true);
                    expect(automations.reconciles.at(-1)?.input).toMatchObject({
                        triggers: [{ triggerId: privateIdentity.triggerId, intervalStartsAt: nextPrivateStart }],
                        observationOnly: { brokerDelivery: freshApproval.brokerDelivery },
                    });
                    await expect(readHostedDataViewScheduleEdit(privateTarget, encryptedOperation)).resolves.toMatchObject({
                        kind: 'ready', enabled: true, delivery: revisedDelivery, trigger: { id: privateIdentity.triggerId, schedule: nextPrivateSchedule },
                    });
                    expect(await withdrawn(freshApproval.brokerDelivery.permission)).toBe(false);
                    await disarmHostedDataViewTriggers(automations.rows.get(privateIdentity.automationId)!, id => id === privateIdentity.triggerId, encryptedOperation);
                } finally {
                    encryptedAccount.dispose();
                }

                const plain = storeMigratedPrivate(restored);
                const plainOperation = await reopen(plainCredentials, 'plain');
                const plainAccount = await captureLazyActionAccountContext(serverId, plainOperation.signal, undefined, plainOperation.accountLifetime.scope);
                try {
                    const plainCustody = bindUiBrokerAccount(plainAccount, plainOperation.signal);
                    if (plainCustody.kind !== 'bound') throw new Error('Expected the installed Broker pin');
                    const nextApproval = await prepareHostedDataViewBrokerDelivery(plainCustody.broker, {
                        ...privateIdentity, artifactId, target, triggerRevision: plain.triggers[0]!.revision + 1,
                        delivery: revisedDelivery, startsAt: nextPrivateStart, schedule: nextPrivateSchedule, name: newName,
                        source: databaseSource, entries: [database], predecessor: restoredReview.stop,
                    });
                    const retry = newHostedDataViewAutomationDraft(artifactId, revisedDelivery);
                    retry.brokerAttempt = { reviewed: { startsAt: nextPrivateStart, schedule: nextPrivateSchedule }, target,
                        prepared: nextApproval, predecessor: restoredApproval };
                    await expect(renewHostedDataViewAutomation(privateTarget, retry, plainOperation, false,
                        { expectedRevision: plain.templateVersion, name: newName, schedule: nextPrivateSchedule })).resolves.toBe(true);
                    const { createAccountEncryptionFirstKeyFixture } = await import('@/dev/testkit/fixtures/accountEncryptionFirstKey');
                    const { runAccountEncryptionModeMigration } = await import('@/sync/ops/account/runAccountEncryptionModeMigration');
                    const { request, proposedCredentials } = await createAccountEncryptionFirstKeyFixture({ accountId, token: plainCredentials.token });
                    const current = automations.rows.get(privateIdentity.automationId)!;
                    const automationsForMigration = await buildAccountEncryptionMigrationAutomations({
                        plainBrokerReviewAuthority: await plainCustody.broker.authority(),
                        accountId, fromMode: 'plain', toMode: 'e2ee', sourceStorage: PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE,
                        targetCredentials: proposedCredentials, targetWritePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        inventory: { templates: [{ automationId: current.id, expectedTemplateVersion: current.templateVersion,
                            templateCiphertext: JSON.stringify({ ...current.observationOnly, templateVersion: current.templateVersion }),
                            triggerDefinitionEnvelopes: [] }], runs: [] },
                    });
                    const permission = nextApproval.brokerDelivery.permission;
                    const brokerWithdrawal = { accountId, serverId, endpointUrl: serverUrl, token: plainCredentials.token,
                        targetCredentials: proposedCredentials };
                    interruptedPredecessor = restoredApproval.brokerDelivery.permission;
                    try {
                        await expect(runAccountEncryptionModeMigration({
                            request: { ...request, automations: automationsForMigration },
                            ...{ brokerWithdrawal },
                            migrate: async () => {
                                expect(await withdrawn(permission)).toBe(false);
                                return { success: true, mode: 'e2ee', accountVersion: 9, settingsVersion: 4 };
                            },
                            activateTargetMode: () => undefined,
                        })).resolves.toMatchObject({ success: true, mode: 'e2ee' });
                        await vi.waitFor(async () => expect(await withdrawn(permission)).toBe(true));
                    } finally {
                        interruptedPredecessor = undefined;
                    }
                    await disarmHostedDataViewTriggers(automations.rows.get(privateIdentity.automationId)!,
                        id => id === privateIdentity.triggerId, plainOperation);
                    expect(await withdrawn(nextApproval.brokerDelivery.permission)).toBe(true);
                } finally {
                    plainAccount.dispose();
                }
            } finally {
                account.dispose();
            }
        } finally {
            installedBroker.mockRestore();
        }
    } finally {
        Object.defineProperty(Platform, 'OS', os);
        releaseDatabaseProjection?.();
        try {
            await connection?.dispose();
        } finally {
            try { await broker?.close(); } finally {
                clickhouse.closeAllConnections();
                await new Promise<void>(resolve => clickhouse.close(() => resolve()));
                databaseBoundary.port = 0;
                if (sourceTls) setDefaultCACertificates(certificates);
                try {
                    if (sourceListener?.listening) await new Promise<void>((done, reject) => {
                        sourceListener!.close(error => error ? reject(error) : done());
                    });
                } finally {
                    try {
                        await sourceTls?.cleanup();
                    } finally {
                        try {
                            await sourceDatabase?.close();
                        } finally {
                            await storage?.close();
                        }
                    }
                }
            }
        }
    }
});

async function prepareDatabaseActionBoundary(serverId: string, homeId: string) {
    const { PLUGIN_MANIFEST } = await import('@happier-dev/plugins-database-workbench/manifest');
    const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest');
    const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');
    const { PluginProjectionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { PluginMachineExecutionOriginV1Schema } = await import('@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1');
    const { normalizePluginUiProjection } = await import('@/sync/domains/plugins/ui/projection');
    const { unionPluginUiProjections } = await import('@/sync/domains/plugins/ui/projectionUnion');
    const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    const { configureConnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const { RPC_ERROR_CODES, RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/socketRpc');
    const manifest = ingestPluginManifestV2(PLUGIN_MANIFEST);
    if (!manifest.ok) throw new Error('Expected the Database Workbench declarations');
    const machineId = 'db-workbench';
    const pluginId = manifest.manifest.id;
    const actions = [SAVED_DATABASE_QUERY_READ_ACTION_V1, DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1].map(identity => {
        const declaration = manifest.manifest.contributes.actions.find(action => action.id === identity.localId);
        if (!declaration) throw new Error('Expected the Database Workbench action definition');
        return [buildQualifiedPluginContributionKey(identity), declaration] as const;
    });
    const executionOrigin = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId: homeId,
        sourceRef: { machineId, pluginId, sourceCustody: { kind: 'development', registeredRootId: 'db-workbench-fixture' } },
    });
    const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        actionsById: Object.fromEntries(actions.map(([key, declaration]) => [key, {
            id: declaration.id, pluginId, occurrenceId: 'database-current', available: true, title: declaration.title,
            scopes: declaration.scopes, surfaces: declaration.surfaces, execution: declaration.execution, dangerLevel: declaration.dangerLevel,
            personOnly: declaration.personOnly, confirmation: declaration.confirmation, executionOrigin,
        }])),
        installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Database Workbench', version: manifest.manifest.version,
            enabled: true, source: { kind: 'localPath', locator: pluginId } } },
    });
    const committed = unionPluginUiProjections([{ machineId, serverId, serverIdentityId: homeId, phase: 'current',
        interactionEnabled: true, projection: normalizePluginUiProjection(projection, 'ios') }],
        new Map([[pluginId, executionOrigin]])).pluginUiProjection;
    const configureSocket: NonNullable<Parameters<typeof restoreServerAccountForTest>[0]['configureSocket']> = socket => {
        configureConnectedServerSocketBoundary(socket);
        socket.emitWithAck = async (event, request) => {
            if (event === SOCKET_RPC_EVENTS.CALL && request?.method === machineId + ':' + RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                return { ok: true, result: { protocolVersion: 1, projection } };
            }
            if (event === SOCKET_RPC_EVENTS.CALL && request?.method === machineId + ':' + RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
                const definition = actions.find(([, action]) => request && JSON.stringify(request).includes(action.id))?.[1];
                if (definition) return { ok: true, result: { ok: true, inputSchema: definition.inputSchema, outputSchema: definition.resultSchema } };
            }
            return { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
        };
    };
    return { configureSocket, release: publishCommittedAppShellPluginUiProjection(() => committed) };
}
