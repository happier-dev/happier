import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DatabaseStatementResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { PLUGIN_MANIFEST as CHANNELS_MANIFEST } from '@happier-dev/plugins-channels';
import { TELEGRAM_CHANNEL_PLUGIN_ID } from '@happier-dev/plugins-channel-telegram/hosted';
import { BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, AccountNoticeArtifactHeaderV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import {
    preparePluginCollectionLogicalMutationRequestV1,
    type PluginCollectionLogicalValueV1,
} from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';

import { createSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { openArtifactStoredContentBytes } from '@/app/artifacts/artifactStoredContent';
import { openHostedDataViewRunProjection } from '@/app/dataViews/hostedDataViewRunProjection';
import { readPluginsFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import {
    materializePluginCollectionContractsFromManifestTx,
    preparePluginCollectionWritableContractsTx,
    readMaterializedPluginCollectionContract,
} from '@/app/plugins/data/collections/contracts';
import { createPluginCollectionContractValidators, mutatePluginCollectionInTx } from '@/app/plugins/data/collections/mutation';
import { backfillPluginCollectionUsageTotalsInTx } from '@/app/plugins/data/collections/usageTotals';
import { encryptString } from '@/modules/encrypt';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { ensurePublicProfileRenderer } from '@/testkit/publicProfileRenderer';

import { startGrowthWorker } from './growthWorker';

type ObservedQuery = Readonly<{
    attempt: number;
    model?: string;
    action: string;
    args: unknown;
    transactionId?: string;
}>;

type ObservedSql = Readonly<{
    attempt: number;
    sql: string;
}>;

type ObservedCryptoCall = Readonly<{
    attempt: number;
    path: readonly string[];
}>;

const SERVER_ID = `srv_${'b'.repeat(32)}`;
const BROKER_ORIGIN = 'https://private-broker.invalid';
const BROKER_TOKEN = 'test-broker-submit-token';

const BASE_ENV: NodeJS.ProcessEnv = {
    HAPPIER_CANONICAL_SERVER_URL: 'https://self-hosted.example.test',
    HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
    HAPPIER_FEATURE_PLUGINS__ENABLED: '1',
    HAPPIER_GROWTH_WORKER_CONCURRENCY: '1',
    HAPPIER_HOSTED_SQL_CONCURRENCY: '2',
    HAPPIER_SERVER_IDENTITY_ID: SERVER_ID,
    HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: BROKER_ORIGIN,
    HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: BROKER_TOKEN,
};

function readRecordField(value: unknown, key: string): unknown {
    if (typeof value !== 'object' || value === null || !(key in value)) return undefined;
    return (value as Record<string, unknown>)[key];
}

function isResultProjectionKeyPath(path: readonly string[], accountId: string, viewId: string): boolean {
    return path.length === 5
        && path[0] === 'storage'
        && path[1] === 'dataViews'
        && path[2] === accountId
        && path[3] === viewId
        && path[4] === 'result';
}

function isDataViewSelectSql(sql: string): boolean {
    return /\bSELECT\b/i.test(sql) && /\bFROM\b/i.test(sql) && /["`]DataView["`]/i.test(sql);
}

describe('W6-3 — Hosted DataView worker lean select & single-pass digest seal (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;
    let worker: ReturnType<typeof startGrowthWorker> | undefined;
    let currentAttempt = 0;
    let recordedSql: ObservedSql[] = [];

    beforeAll(async () => {
        await ensurePublicProfileRenderer();
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w6-growth-dataview-lean-',
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
            env: BASE_ENV,
            onSqliteStatementAttempt: (sql) => {
                recordedSql.push({ attempt: currentAttempt, sql });
            },
        });
    }, 600_000);

    afterEach(async () => {
        if (worker) {
            await worker.stop();
            worker = undefined;
        }
        currentAttempt = 0;
        recordedSql = [];
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        harness?.resetEnv(BASE_ENV);
        await harness?.resetDbTables([
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.dataView.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    async function seedPlainDigestFixture(params?: Readonly<{
        outputBytesLimit?: number;
        dueAt?: Date;
        granularity?: 'hour' | 'day';
    }>) {
        const account = await db.account.create({
            data: { publicKey: randomBytes(32).toString('hex'), encryptionMode: 'plain' },
            select: { id: true },
        });
        const accountId = account.id;
        const resourceId = `tg-${randomUUID()}`;
        const secret = await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId,
            resourceId,
            displayName: 'Fixture Telegram login',
            kind: 'token',
            encryptionMode: 'plain',
            storedContent: {
                t: 'plain',
                v: {
                    v: 1,
                    name: 'Fixture Telegram login',
                    kind: 'token',
                    value: 'test-only-telegram-token',
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'telegram_automation_result' }],
                },
            },
        }));
        if (!secret.ok) throw new Error(`Failed to seed SavedSecretResource: ${secret.error}`);

        const connectionId = 'digest-connection';
        const destination = { connectionId, endpoint: { kind: 'direct', audience: 'direct', id: '54321' } } as const;
        const destinationDigest = computeSha256HexDigest(createCanonicalJsonSigningInput(destination));

        const refs = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest: CHANNELS_MANIFEST }));
        await db.accountPluginIntent.create({
            data: {
                accountId,
                pluginId: CHANNELS_MANIFEST.id,
                desiredVersion: CHANNELS_MANIFEST.version,
                enabled: true,
                offlineUiHosting: 'disabled',
                writableCollections: [...refs],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId,
                pluginId: CHANNELS_MANIFEST.id,
                version: CHANNELS_MANIFEST.version,
                archiveDigestSha256: `sha256:${'c'.repeat(64)}`,
                normalizedManifest: CHANNELS_MANIFEST,
                collectionContracts: [...refs],
                uiSlots: [],
            },
        });
        await inTx(async tx => {
            await preparePluginCollectionWritableContractsTx({ tx, accountId, pluginId: CHANNELS_MANIFEST.id, contracts: refs });
            await backfillPluginCollectionUsageTotalsInTx({ tx, accountId });
        });
        const contract = await db.pluginCollectionContract.findFirstOrThrow({
            where: { pluginId: CHANNELS_MANIFEST.id, collectionId: 'channel-state' },
        });
        const materialized = readMaterializedPluginCollectionContract(contract);
        const validate = createPluginCollectionContractValidators(materialized).logicalRowValidator();
        const routingIdentityKey = encodeBase64(randomBytes(32), 'base64url');
        const prepared = preparePluginCollectionLogicalMutationRequestV1({
            contract: materialized,
            encryptionMode: 'plain',
            material: null,
            writePolicy: null,
            randomBytes,
            absenceEpoch: 0,
            isValidLogicalValue: (value: PluginCollectionLogicalValueV1): value is PluginCollectionLogicalValueV1 =>
                isValidPluginJsonSchemaValue(validate, value),
            operations: [{
                kind: 'put',
                expectedRevision: 'absent',
                value: {
                    id: connectionId,
                    'connection-id': connectionId,
                    'record-kind': 'connection',
                    v: 1,
                    'created-at': 1,
                    'updated-at': 1,
                    payload: {
                        providerConnectionKey: 'telegram-bot:987',
                        providerConfigVersion: 1,
                        providerConfig: { botUsername: 'DigestBot', canReadAllGroupMessages: false },
                        credentialRef: {
                            service: { pluginId: TELEGRAM_CHANNEL_PLUGIN_ID, localId: 'telegram-bot' },
                            accountId: 'bot:987',
                        },
                        providerPluginId: TELEGRAM_CHANNEL_PLUGIN_ID,
                        providerContributionSelection: { contributionId: 'bot' },
                        providerSetupInput: {},
                        configurationRevision: 1,
                        transportOrigin: { serverIdentityId: SERVER_ID, machineId: randomUUID() },
                        transport: { kind: 'checkpointedPull' },
                        overlapSafety: 'safe',
                        replayContinuity: 'checkpointed',
                        outboundTextLimit: { maximum: 4096, unit: 'unicodeCodePoints' },
                        routingIdentityKey,
                        integrationPrincipal: { id: 'telegram:digest-fixture' },
                        authorityEpoch: 1,
                        enabled: true,
                        deletionState: 'none',
                        pendingOldTransportStop: null,
                        historyGap: null,
                        providerReadiness: null,
                        pollFailure: null,
                    },
                },
            }],
        });
        if (prepared.status !== 'prepared') throw new Error(`Invalid Channels fixture: ${prepared.reason}`);
        const mutated = await inTx(tx => mutatePluginCollectionInTx({
            tx,
            accountId,
            request: prepared.request,
            authentication: undefined,
            deployment: readPluginsFeatureEnv(process.env).collectionLimits,
        }));
        expect(mutated.status).toBe('updated');
        const connectionRow = await db.pluginCollectionRow.findFirstOrThrow({
            where: { accountId, contractId: contract.id, rowId: connectionId },
        });

        const series = { periodColumn: 'period', measureColumn: 'amount', granularity: params?.granularity ?? 'day' };
        const viewId = randomUUID();
        const definition = {
            statement: { sql: 'SELECT period, amount, customer_identifier FROM sales', parameters: [] },
            connectionRef: { ownerAccountId: accountId, connectionId: 'sales-db' },
            parameters: [],
            series,
        };
        const view = await db.dataView.create({
            data: {
                id: viewId,
                accountId,
                viewArtifactId: randomUUID(),
                sourceKind: 'database_query',
                sourceRef: {
                    kind: 'saved_database_query',
                    ownerAccountId: accountId,
                    rowId: randomUUID(),
                    revision: 1,
                    deliveryIntent: 'digest',
                    deliveryBinding: {
                        connectionId,
                        connectionRevision: connectionRow.revision,
                        destinationDigest,
                        credentialResourceId: resourceId,
                        credentialRevision: secret.value.revision,
                    },
                    padding: 'p'.repeat(2048),
                },
                revision: 1,
                hostedSourceCiphertext: encryptString(
                    ['storage', 'dataViews', accountId, viewId],
                    JSON.stringify(definition),
                ),
                rowLimit: 1000,
                outputBytesLimit: params?.outputBytesLimit ?? 65536,
                engine: 'postgresql',
                credentialResourceId: resourceId,
                credentialRevision: secret.value.revision,
            },
        });

        const dueAt = params?.dueAt ?? new Date(Date.now() - 1_000);
        const automation = await db.automation.create({
            data: {
                accountId,
                name: 'Hosted SQL digest',
                templateCiphertext: JSON.stringify({
                    kind: 'observationOnly',
                    templateVersion: 1,
                    hostedDataViewDigest: { destination },
                }),
                templateVersion: 1,
                cloudJobKind: 'data_view_run',
                cloudDataViewId: view.id,
                cloudDataViewRevision: view.revision,
                triggers: {
                    create: {
                        kind: 'schedule',
                        enabled: true,
                        scheduleKind: 'once',
                        scheduledAt: dueAt,
                        nextRunAt: dueAt,
                    },
                },
            },
            include: { triggers: true },
        });
        const trigger = automation.triggers[0]!;
        const run = await db.automationRun.create({
            data: {
                accountId,
                automationId: automation.id,
                cloudJobKind: 'data_view_run',
                cloudDataViewId: view.id,
                cloudDataViewRevision: view.revision,
                triggerId: trigger.id,
                causeKind: 'trigger',
                causeTriggerKind: 'schedule',
                causeTriggerRevision: trigger.revision,
                causeOccurredAt: dueAt,
                causeScheduledFor: dueAt,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId: trigger.id,
                    evidence: { v: 1, kind: 'schedule', scheduledFor: dueAt.getTime() },
                }),
                scheduledAt: dueAt,
                dueAt,
            },
        });

        return { accountId, view, automation, trigger, run, dueAt, series, destination };
    }

    const sampleProjection = DatabaseStatementResultV1Schema.parse({
        columns: [
            { name: 'period', nativeType: 'timestamp', semanticType: 'temporal' },
            { name: 'amount', nativeType: 'INT', semanticType: 'integer' },
            { name: 'customer_identifier', nativeType: 'TEXT', semanticType: 'text' },
        ],
        rows: [{
            cells: [
                { type: 'temporal', nativeType: 'timestamp', value: '2026-12-11T00:00:00.000Z' },
                { type: 'integer', value: '42' },
                { type: 'text', value: 'undisplayed-secret-canary' },
            ],
        }],
        completeness: { complete: true },
    });

    it.each(['available', 'missing', 'both-refused'] as const)('settles a Broker look (availability: %s)', async availability => {
        const missingUpdate = availability !== 'available';
        const refused = availability === 'both-refused';
        const fixture = await seedPlainDigestFixture();
        const brokerDelivery = {
            brokerId: 'schedule-broker',
            permission: { permissionId: randomUUID(), permissionDigest: Buffer.alloc(32, 0xaa).toString('base64url') },
            input: { sealedOperand: { keyId: 'broker-key', ciphertext: 'YQ' } },
        };
        const missingUpdatesSince = fixture.dueAt.getTime() - 86_400_000;
        const observation = {
            conditionFingerprint: 'alert-condition',
            signal: 'active',
            lastDeliveredAt: refused ? null : missingUpdatesSince,
            lastObservedPeriodTo: missingUpdatesSince,
            ...(missingUpdate ? { missingUpdatesSince } : {}),
        };
        await db.dataView.update({
            where: { id: fixture.view.id },
            data: { sourceKind: 'broker_delivery', sourceRef: {}, hostedSourceCiphertext: new Uint8Array() },
        });
        await db.automation.update({
            where: { id: fixture.automation.id },
            data: { templateCiphertext: JSON.stringify({ kind: 'observationOnly', templateVersion: 1, brokerDelivery }) },
        });

        const notices = () => db.artifact.findMany({
            where: { accountId: fixture.accountId, kind: deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }) },
        });
        const sent: { pathname: string; body: unknown }[] = [];
        vi.stubGlobal('fetch', async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
            sent.push({ pathname: new URL(String(url)).pathname, body: JSON.parse(String(init?.body)) });
            if (missingUpdate) {
                return Response.json({ ok: true, result: {
                    decision: refused ? 'deliver' : 'recordAvailability',
                    observation,
                    ...(refused || sent.length === 1 ? { missingUpdatesSince } : {}),
                    reading: refused ? { at: fixture.dueAt.getTime(), outcome: 'crossed' }
                        : { at: fixture.dueAt.getTime(), outcome: 'failed', reason: 'missing_updates' },
                } });
            }
            return sent.length === 1
                ? Response.json({ ok: true, result: {
                    decision: 'cooldown',
                    observation,
                    runProjection: { rowCount: 1, projection: { sourceKind: 'database_query', projection: sampleProjection } },
                } })
                : Response.json({ ok: false, errorCode: 'broker_credential_withdrawn', error: 'broker_credential_withdrawn' }, { status: 403 });
        });

        if (refused) vi.stubEnv('HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES', '1');
        worker = startGrowthWorker({ env: BASE_ENV });
        const first = await vi.waitFor(async () => {
            const row = await db.automationRun.findUniqueOrThrow({ where: { id: fixture.run.id } });
            expect(row.finishedAt).not.toBeNull();
            return row;
        });
        await worker.stop();
        worker = undefined;
        if (refused) {
            vi.unstubAllEnvs();
            expect(first).toMatchObject({ state: 'failed', errorCode: 'hosted_data_view_alert_inbox_not_delivered' });
            expect(await notices()).toHaveLength(0);
        } else {
            expect(first.state).toBe('succeeded');
        }
        if (availability === 'missing') {
            const published = await notices();
            expect(published).toHaveLength(1);
            const [artifact] = published;
            const header = openArtifactStoredContentBytes({
                accountId: fixture.accountId, artifactId: artifact.id, field: 'header',
                mode: 'plain', content: artifact.header, dataEncryptionKey: artifact.dataEncryptionKey,
            })!;
            expect(AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(header))).toMatchObject({
                type: 'update', source: { kind: 'host', topic: 'notify_me',
                    open: { kind: 'data_view', artifactId: fixture.view.viewArtifactId, revision: fixture.view.revision } },
            });
            expect(first.dataViewResultCiphertext).toBeNull();
        } else if (availability === 'available') {
            expect(await notices()).toHaveLength(0);
            expect(first.dataViewResultRowCount).toBe(1);
            expect(openHostedDataViewRunProjection(
                { accountId: fixture.accountId, viewId: fixture.view.id },
                new Uint8Array(first.dataViewResultCiphertext!),
            )).toEqual({ sourceKind: 'database_query', projection: sampleProjection });
        }
        expect(sent).toHaveLength(1);
        expect(sent[0]).toMatchObject({
            pathname: BROKER_JOBS_PATH_V1,
            body: {
                occurrence: {
                    brokerId: brokerDelivery.brokerId,
                    homeId: SERVER_ID,
                    ownerAccountId: fixture.accountId,
                    permission: brokerDelivery.permission,
                    scheduledFor: fixture.dueAt.getTime(),
                },
                input: brokerDelivery.input,
            },
        });
        expect(sent[0]?.body).not.toHaveProperty('runtime');
        const dueAt = new Date(fixture.dueAt.getTime() + 1);
        const secondRun = await db.automationRun.create({
            data: {
                accountId: fixture.accountId,
                automationId: fixture.automation.id,
                cloudJobKind: 'data_view_run',
                cloudDataViewId: fixture.view.id,
                cloudDataViewRevision: fixture.view.revision,
                triggerId: fixture.trigger.id,
                causeKind: 'trigger',
                causeTriggerKind: 'schedule',
                causeTriggerRevision: fixture.trigger.revision,
                causeOccurredAt: dueAt,
                causeScheduledFor: dueAt,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId: fixture.trigger.id,
                    evidence: { v: 1, kind: 'schedule', scheduledFor: dueAt.getTime() },
                }),
                scheduledAt: dueAt,
                dueAt,
            },
        });
        worker = startGrowthWorker({ env: BASE_ENV });
        const second = await vi.waitFor(async () => {
            const row = await db.automationRun.findUniqueOrThrow({ where: { id: secondRun.id } });
            expect(row.finishedAt).not.toBeNull();
            return row;
        });
        if (missingUpdate) {
            expect(second.state).toBe('succeeded');
            expect(await notices()).toHaveLength(refused ? 2 : 1);
        } else {
            expect(second).toMatchObject({ state: 'failed', errorCode: 'broker_credential_withdrawn' });
        }
        expect(sent).toHaveLength(2);
        expect(sent[1]).toMatchObject({
            pathname: BROKER_JOBS_PATH_V1,
            body: { input: brokerDelivery.input, runtime: { previousObservation: observation } },
        });
    });

    it('omits hostedSourceCiphertext and sourceRef when growthWorker skips an invalidated DataView', async () => {
        const fixture = await seedPlainDigestFixture();
        let brokerCalls = 0;
        vi.stubGlobal('fetch', async () => {
            brokerCalls += 1;
            throw new Error('Broker must not be called for an invalidated DataView');
        });

        let invalidated = false;
        const observedQueries: ObservedQuery[] = [];
        const stopObserving = observeSqliteRequests({
            before: ({ model, action, args, transactionId }) => {
                if (model === 'AutomationRun' && action === 'updateMany') {
                    const data = readRecordField(args, 'data');
                    if (readRecordField(data, 'state') === 'running') currentAttempt = 1;
                }
                observedQueries.push({ attempt: currentAttempt, model, action, args, transactionId });
            },
            after: async ({ model, action, args }) => {
                if (!invalidated && model === 'AutomationRun' && action === 'updateMany') {
                    const data = readRecordField(args, 'data');
                    if (readRecordField(data, 'state') === 'running') {
                        invalidated = true;
                        await db.dataView.updateMany({
                            where: { id: fixture.view.id },
                            data: { invalidatedAt: new Date() },
                        });
                    }
                }
            },
        });

        try {
            worker = startGrowthWorker({ env: BASE_ENV });

            await vi.waitFor(async () => {
                const current = await db.automationRun.findUniqueOrThrow({
                    where: { id: fixture.run.id },
                    select: { state: true, errorCode: true },
                });
                expect(current).toEqual({ state: 'failed', errorCode: 'data_view_revision_invalidated' });
            }, { timeout: 10_000 });

            expect(brokerCalls).toBe(0);

            const standaloneViewReads = observedQueries.filter(
                (q) => q.model === 'DataView' && q.action === 'findFirst' && q.transactionId === undefined,
            );
            expect(standaloneViewReads).toHaveLength(1);
            const select = readRecordField(standaloneViewReads[0]!.args, 'select') as Record<string, unknown> | undefined;
            expect(select, 'Invalidated DataView check must use explicit lean select').toBeDefined();
            expect(select?.hostedSourceCiphertext).toBeUndefined();
            expect(select?.sourceRef).toBeUndefined();

            // Verify actual SQLite SQL emitted for the worker's DataView check omits both heavy columns.
            const workerDataViewSqls = recordedSql.filter((entry) => entry.attempt === 1 && isDataViewSelectSql(entry.sql));
            const nonDeliveryViewSqls = workerDataViewSqls.filter((entry) => !/["`]consentedAt["`]/i.test(entry.sql));
            expect(nonDeliveryViewSqls).toHaveLength(1);
            expect(nonDeliveryViewSqls[0]!.sql).not.toMatch(/["`]hostedSourceCiphertext["`]/i);
            expect(nonDeliveryViewSqls[0]!.sql).not.toMatch(/["`]sourceRef["`]/i);
        } finally {
            stopObserving();
        }
    });
});
