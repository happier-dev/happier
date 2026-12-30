import { randomBytes, randomUUID } from 'node:crypto';
import { KeyTree } from 'privacy-kit';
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
import { HOSTED_DATA_VIEW_RESULT_PATH_V1, HostedDataViewReadResultSuccessV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1 } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import {
    preparePluginCollectionLogicalMutationRequestV1,
    type PluginCollectionLogicalValueV1,
} from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';

import { createSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { registerHostedDataViewRoutes } from '@/app/api/routes/automations/registerHostedDataViewRoutes';
import { openArtifactStoredContentBytes } from '@/app/artifacts/artifactStoredContent';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { HOSTED_DATA_VIEW_LIMITS, hostedDataViewProjectionBytes } from '@/app/dataViews/hostedDataViewEffect';
import { freezeHostedDataViewReport, readHostedDataViewReport } from '@/app/dataViews/hostedDataViewReport';
import { openHostedDataViewRunProjection, sealHostedDataViewRunProjection } from '@/app/dataViews/hostedDataViewRunProjection';
import { runPrivateHostedDataView } from '@/app/dataViews/runPrivateHostedDataView';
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

    function hourlyProjection(until: Date, fullTimestamps = false) {
        const hour = 60 * 60 * 1000;
        return DatabaseStatementResultV1Schema.parse({
            columns: [
                { name: 'period', nativeType: 'TEXT', semanticType: 'text' },
                { name: 'amount', nativeType: 'DOUBLE PRECISION', semanticType: 'float' },
            ],
            rows: Array.from({ length: 720 }, (_, index) => {
                const timestamp = new Date(until.getTime() - (720 - index) * hour).toISOString();
                return { cells: [
                    { type: 'text', value: fullTimestamps ? timestamp : timestamp.slice(0, 19) },
                    { type: 'float', value: index },
                ] };
            }),
            completeness: { complete: true },
        });
    }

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
            body: { input: brokerDelivery.input, ...(refused ? {} : { runtime: { previousObservation: observation } }) },
        });
        if (refused) expect(sent[1]?.body).not.toHaveProperty('runtime');
    });

    it('delivers and reopens every point of an hourly chart after a retry', async () => {
        const dueAt = new Date(Date.UTC(2026, 11, 12));
        const fixture = await seedPlainDigestFixture({ dueAt, granularity: 'hour' });
        const projection = hourlyProjection(dueAt);
        expect(hostedDataViewProjectionBytes({ sourceKind: 'database_query', projection })).toBeLessThan(HOSTED_DATA_VIEW_LIMITS.outputBytesLimit);

        let brokerCalls = 0;
        let sendDocumentCalls = 0;
        const deliveredForms: FormData[] = [];
        vi.stubGlobal('fetch', async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
            const address = new URL(String(url));
            if (address.origin === BROKER_ORIGIN && address.pathname === PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1) {
                brokerCalls += 1;
                return Response.json({
                    ok: true,
                    result: {
                        kind: 'database_query',
                        rowCount: projection.rows.length,
                        projection,
                    },
                });
            }
            if (address.origin === 'https://api.telegram.org') {
                const method = address.pathname.split('/').at(-1) ?? '';
                if (method === 'getMe') {
                    return Response.json({
                        ok: true,
                        result: { id: 987, is_bot: true, first_name: 'Digest bot', username: 'DigestBot' },
                    });
                }
                if (method === 'sendDocument') {
                    sendDocumentCalls += 1;
                    deliveredForms.push(await new Response(init?.body, { headers: init?.headers }).formData());
                    if (sendDocumentCalls === 1) {
                        return Response.json(
                            { ok: false, error_code: 429, parameters: { retry_after: 1 } },
                            { status: 429 },
                        );
                    }
                    return Response.json({ ok: true, result: { message_id: 777 } });
                }
            }
            throw new Error(`Unexpected outbound fetch: ${address.toString()}`);
        });

        const encryptCalls: ObservedCryptoCall[] = [];
        const decryptCalls: ObservedCryptoCall[] = [];
        const origEncrypt = KeyTree.prototype.symmetricEncrypt;
        const origDecrypt = KeyTree.prototype.symmetricDecryptString;
        vi.spyOn(KeyTree.prototype, 'symmetricEncrypt').mockImplementation(function (this: KeyTree, ...args) {
            if (Array.isArray(args[0])) encryptCalls.push({ attempt: currentAttempt, path: [...args[0]] });
            return origEncrypt.apply(this, args);
        });
        vi.spyOn(KeyTree.prototype, 'symmetricDecryptString').mockImplementation(function (this: KeyTree, ...args) {
            if (Array.isArray(args[0])) decryptCalls.push({ attempt: currentAttempt, path: [...args[0]] });
            return origDecrypt.apply(this, args);
        });

        const observedQueries: ObservedQuery[] = [];
        const stopObserving = observeSqliteRequests({
            before: ({ model, action, args, transactionId }) => {
                if (model === 'AutomationRun' && action === 'updateMany') {
                    const data = readRecordField(args, 'data');
                    const where = readRecordField(args, 'where');
                    if (readRecordField(data, 'state') === 'running') {
                        const attempt = readRecordField(where, 'attempt');
                        if (typeof attempt === 'number') currentAttempt = attempt;
                    }
                }
                observedQueries.push({ attempt: currentAttempt, model, action, args, transactionId });
            },
        });

        try {
            worker = startGrowthWorker({ env: BASE_ENV });

            // Wait for Attempt 1 (fresh digest -> Telegram 429 -> deferred for retry) AND Attempt 2 (retry -> delivered).
            const settled = await vi.waitFor(async () => {
                const current = await db.automationRun.findUniqueOrThrow({
                    where: { id: fixture.run.id },
                    select: {
                        state: true,
                        attempt: true,
                        errorCode: true,
                        finishedAt: true,
                        hostedDataViewDeliveryOutcome: true,
                        dataViewResultCiphertext: true,
                        dataViewResultRowCount: true,
                    },
                });
                expect(current.finishedAt).not.toBeNull();
                return current;
            }, { timeout: 30_000 });

            expect(settled).toMatchObject({
                state: 'succeeded',
                attempt: 2,
                errorCode: null,
                hostedDataViewDeliveryOutcome: 'delivered',
                dataViewResultRowCount: 720,
            });
            expect(brokerCalls).toBe(1);
            expect(sendDocumentCalls).toBe(2);

            // The first attempt seals the retained result once. The retry opens that result.
            const attempt1ResultEncrypts = encryptCalls.filter(
                (c) => c.attempt === 1 && isResultProjectionKeyPath(c.path, fixture.accountId, fixture.view.id),
            );
            const attempt1ResultDecrypts = decryptCalls.filter(
                (c) => c.attempt === 1 && isResultProjectionKeyPath(c.path, fixture.accountId, fixture.view.id),
            );
            expect(attempt1ResultEncrypts).toHaveLength(1);
            expect(attempt1ResultDecrypts).toHaveLength(0);

            // Standalone growthWorker DataView.findFirst queries NEVER select sourceRef on Attempt 1 or Attempt 2,
            // and NEVER select hostedSourceCiphertext on Attempt 2 (delivery retry).
            const standaloneViewReads = observedQueries.filter(
                (q) => q.model === 'DataView' && q.action === 'findFirst' && q.transactionId === undefined,
            );
            expect(standaloneViewReads.length).toBeGreaterThanOrEqual(2);
            for (const read of standaloneViewReads) {
                const select = readRecordField(read.args, 'select') as Record<string, unknown> | undefined;
                expect(select, 'growthWorker DataView.findFirst must use explicit narrow select').toBeDefined();
                expect(select?.sourceRef).toBeUndefined();
            }

            const attempt2StandaloneReads = standaloneViewReads.filter((q) => q.attempt === 2);
            expect(attempt2StandaloneReads).toHaveLength(1);
            const attempt2Select = readRecordField(attempt2StandaloneReads[0]!.args, 'select') as Record<string, unknown>;
            expect(attempt2Select.hostedSourceCiphertext).toBeUndefined();
            expect(attempt2Select.sourceRef).toBeUndefined();

            // Verify actual SQLite SQL on Attempt 2 omits hostedSourceCiphertext from every DataView SELECT.
            const attempt2DataViewSqls = recordedSql.filter((entry) => entry.attempt === 2 && isDataViewSelectSql(entry.sql));
            expect(attempt2DataViewSqls.length).toBeGreaterThanOrEqual(1);
            for (const entry of attempt2DataViewSqls) {
                expect(entry.sql).not.toMatch(/["`]hostedSourceCiphertext["`]/i);
            }

            expect(settled.dataViewResultCiphertext!.byteLength).toBeGreaterThan(HOSTED_DATA_VIEW_LIMITS.outputBytesLimit);
            await withAuthenticatedTestApp(app => registerHostedDataViewRoutes(app, BASE_ENV), async app => {
                const response = await app.inject({
                    url: HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', fixture.run.id),
                    headers: { 'x-test-user-id': fixture.accountId },
                });
                expect(response.statusCode).toBe(200);
                expect(HostedDataViewReadResultSuccessV1Schema.parse(response.json()))
                    .toMatchObject({ ok: true, sourceKind: 'database_query', projection, rowCount: 720 });
            });

            const opened = openHostedDataViewRunProjection(
                { accountId: fixture.accountId, viewId: fixture.view.id },
                new Uint8Array(settled.dataViewResultCiphertext!),
            );
            const readReport = readHostedDataViewReport(fixture.view, new Uint8Array(settled.dataViewResultCiphertext!));
            const rawSealed = sealHostedDataViewRunProjection(
                { accountId: fixture.accountId, viewId: fixture.view.id },
                { sourceKind: 'database_query', projection },
            );
            const reference = freezeHostedDataViewReport(
                fixture.view,
                dueAt.getTime(),
                rawSealed,
                { kind: 'chart', series: fixture.series },
            );
            expect(reference).not.toBeNull();
            expect(readReport).toEqual(reference!.snapshot);
            expect(readReport?.preview.document.root).toMatchObject({
                kind: 'chart', data: { kind: 'value', value: projection.rows.map((_, index) => ({
                    x: new Date(dueAt.getTime() - (720 - index) * 3_600_000).toISOString(), y: index, partial: false,
                })) },
            });
            expect(opened).toEqual({
                sourceKind: 'database_query',
                projection,
                reportSnapshot: { projection: 'displayed', snapshot: reference!.snapshot },
            });

            const doc = deliveredForms[1]?.get('document');
            expect(doc).toBeInstanceOf(Blob);
            const html = await (doc as Blob).text();
            expect(html).toContain('data:image/png;base64,');
        } finally {
            stopObserving();
        }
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

    it('preserves runPrivateHostedDataView non-digest single-seal behavior and output-limit refusal semantics', async () => {
        const fixture = await seedPlainDigestFixture({ granularity: 'hour' });
        let projection = sampleProjection;
        vi.stubGlobal('fetch', async (url: Parameters<typeof fetch>[0]) => {
            const address = new URL(String(url));
            if (address.origin === BROKER_ORIGIN && address.pathname === PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1) {
                return Response.json({
                    ok: true,
                    result: {
                        kind: 'database_query',
                        rowCount: projection.rows.length,
                        projection,
                    },
                });
            }
            throw new Error(`Unexpected fetch: ${address.toString()}`);
        });

        const claim = {
            runId: fixture.run.id,
            automationId: fixture.automation.id,
            requesterAccountId: fixture.accountId,
            attempt: 1,
            leaseExpiresAt: new Date(Date.now() + 60_000),
            triggerId: fixture.trigger.id,
            causeTriggerRevision: fixture.trigger.revision,
            causeScheduledFor: fixture.dueAt.getTime(),
            occurrenceKey: fixture.run.occurrenceKey!,
            jobKind: 'data_view_run' as const,
            dataViewId: fixture.view.id,
            dataViewRevision: fixture.view.revision,
        };

        const nonDigest = await runPrivateHostedDataView(fixture.view, claim, BASE_ENV, new AbortController().signal, false);
        expect(nonDigest.ok).toBe(true);
        if (!nonDigest.ok) throw new Error('Expected non-digest run to succeed');
        expect(
            openHostedDataViewRunProjection(
                { accountId: fixture.accountId, viewId: fixture.view.id },
                new Uint8Array(nonDigest.projectionCiphertext),
            ),
        ).toEqual({ sourceKind: 'database_query', projection: sampleProjection });

        // The query no longer returns the charted column: there is no report to send, so nothing is kept.
        projection = { ...sampleProjection, columns: sampleProjection.columns.map(column => ({ ...column, name: `renamed_${column.name}` })) };
        expect(await runPrivateHostedDataView(fixture.view, claim, BASE_ENV, new AbortController().signal, true))
            .toEqual({ ok: false, code: 'data_view_result_unavailable', cleanupCode: undefined });

        projection = hourlyProjection(fixture.dueAt, true);
        expect(hostedDataViewProjectionBytes({ sourceKind: 'database_query', projection })).toBeGreaterThan(HOSTED_DATA_VIEW_LIMITS.outputBytesLimit);
        const oversized = await runPrivateHostedDataView(fixture.view, claim, BASE_ENV, new AbortController().signal, true);
        expect(oversized).toEqual({ ok: false, code: 'data_view_output_limit_exceeded', cleanupCode: undefined });
    });

    it('delivers a table that is too large shortened and marked as incomplete', async () => {
        const fixture = await seedPlainDigestFixture();
        const limit = fixture.view.outputBytesLimit;
        const rows = Array.from({ length: 900 }, (_, index) => ({
            cells: sampleProjection.columns.map(() => ({ type: 'text', value: `row-${index}-${'x'.repeat(40)}` })),
        }));
        vi.stubGlobal('fetch', async () => Response.json({ ok: true, result: { kind: 'database_query', rowCount: rows.length,
            projection: { ...sampleProjection, rows, completeness: { complete: true } } } }));
        const claim = {
            runId: fixture.run.id, automationId: fixture.automation.id, requesterAccountId: fixture.accountId, attempt: 1,
            leaseExpiresAt: new Date(Date.now() + 60_000), triggerId: fixture.trigger.id,
            causeTriggerRevision: fixture.trigger.revision, causeScheduledFor: fixture.dueAt.getTime(),
            occurrenceKey: fixture.run.occurrenceKey!, jobKind: 'data_view_run' as const,
            dataViewId: fixture.view.id, dataViewRevision: fixture.view.revision,
        };
        const view = { ...fixture.view, hostedSourceCiphertext: encryptString(['storage', 'dataViews', fixture.accountId, fixture.view.id],
            JSON.stringify({ statement: { sql: 'SELECT 1', parameters: [] }, parameters: [], reportTable: true,
                connectionRef: { ownerAccountId: fixture.accountId, connectionId: 'orders' } })) };
        // A chart needs every period, so it is still refused.
        expect(await runPrivateHostedDataView(fixture.view, claim, BASE_ENV, new AbortController().signal, true))
            .toMatchObject({ ok: false, code: 'data_view_output_limit_exceeded' });
        for (const digest of [true, false]) {
            const result = await runPrivateHostedDataView(view, claim, BASE_ENV, new AbortController().signal, digest);
            if (!result.ok) throw new Error(result.code);
            expect(result.rowCount).toBeGreaterThan(100);
            expect(result.rowCount).toBeLessThan(rows.length);
            const stored = openHostedDataViewRunProjection({ accountId: fixture.accountId, viewId: fixture.view.id },
                new Uint8Array(result.projectionCiphertext));
            if (!stored) throw new Error('Expected retained result');
            expect(stored.projection).toMatchObject({ rows: rows.slice(0, result.rowCount), completeness: { complete: false } });
            const { sourceKind, projection, reportSnapshot } = stored;
            const sourceBytes = hostedDataViewProjectionBytes({ sourceKind, projection });
            expect(sourceBytes).toBeLessThanOrEqual(limit);
            expect(sourceBytes).toBeGreaterThan(64_000);
            if (digest) {
                expect(result.reportSnapshot?.preview.document.root).toMatchObject({ kind: 'table', label: `Only the first ${result.rowCount} rows` });
                expect(Buffer.byteLength(JSON.stringify(reportSnapshot))).toBeLessThanOrEqual(limit);
            } else {
                expect(result.projectionCiphertext.byteLength).toBeLessThanOrEqual(limit);
            }
        }
    });

    it('says in the chat message how many rows a shortened digest has', async () => {
        const fixture = await seedPlainDigestFixture({ dueAt: new Date(Date.UTC(2026, 11, 14)) });
        await db.dataView.update({ where: { id: fixture.view.id }, data: {
            hostedSourceCiphertext: encryptString(['storage', 'dataViews', fixture.accountId, fixture.view.id], JSON.stringify({
                statement: { sql: 'SELECT 1', parameters: [] }, parameters: [], reportTable: true,
                connectionRef: { ownerAccountId: fixture.accountId, connectionId: 'orders' } })) } });
        const rows = Array.from({ length: 900 }, (_, index) => ({
            cells: sampleProjection.columns.map(() => ({ type: 'text', value: `row-${index}-${'x'.repeat(40)}` })),
        }));
        const sent: FormData[] = [];
        vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
            const address = new URL(String(url));
            if (address.origin === BROKER_ORIGIN) return Response.json({ ok: true, result: { kind: 'database_query', rowCount: rows.length,
                projection: { ...sampleProjection, rows, completeness: { complete: true } } } });
            if (address.pathname.endsWith('/getMe')) return Response.json({ ok: true,
                result: { id: 987, is_bot: true, first_name: 'Digest bot', username: 'DigestBot' } });
            if (!address.pathname.endsWith('/sendDocument')) throw new Error(`Unexpected outbound fetch: ${address.toString()}`);
            sent.push(await new Response(init?.body, { headers: init?.headers }).formData());
            return Response.json({ ok: true, result: { message_id: 777 } });
        });
        worker = startGrowthWorker({ env: BASE_ENV });
        const settled = await vi.waitFor(async () => {
            const current = await db.automationRun.findUniqueOrThrow({ where: { id: fixture.run.id } });
            expect(current.finishedAt).not.toBeNull();
            return current;
        }, { timeout: 30_000 });
        expect(settled).toMatchObject({ state: 'succeeded', hostedDataViewDeliveryOutcome: 'delivered' });
        expect(sent).toHaveLength(1);
        expect(sent[0]!.get('caption')).toContain(`Only the first ${settled.dataViewResultRowCount} rows`);
        expect(await (sent[0]!.get('document') as File).text()).toContain(`Only the first ${settled.dataViewResultRowCount} rows`);
    });
});
