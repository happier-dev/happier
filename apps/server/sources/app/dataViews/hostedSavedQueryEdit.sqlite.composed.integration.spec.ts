import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1 } from '@happier-dev/database-protocol';
import { encodeAnalyticsViewArtifact, SAVED_DATABASE_QUERY_READ_ACTION_V1, SavedDatabaseQueryReadResultV1Schema } from '@happier-dev/database-protocol/v1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, type JsonValue } from '@happier-dev/protocol';
import { HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HOSTED_DATA_VIEW_RESULT_PATH_V1, HostedDataViewPublishInputV1Schema, HostedDataViewPublishSuccessV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { plugin as analyticsViewsPlugin } from '@happier-dev/plugins-analytics-views/manifest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/plugin-sdk/manifest';
import { PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, PrivateBrokerDataViewRunV1Schema } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { normalizePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { preparePluginCollectionLogicalMutationRequestV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { plugin } from '../../../../../packages/plugins/database-workbench/src/manifest';
import { SAVED_DATABASE_QUERY_DELETE_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1 } from '../../../../../packages/plugins/database-workbench/src/actionIdsSavedQueries';
import { savedDatabaseQueries } from '../../../../../packages/plugins/database-workbench/src/savedQueries';
import { databaseConnections } from '../../../../../packages/plugins/database-workbench/src/databaseConnections';
import { createWorkbenchAccountCollectionFixture, resolveWorkbenchAccountCollectionFixture } from '../../../../../packages/plugins/database-workbench/src/accountCollections.testkit';
import { createMemoryDaemonStorageFixture } from '../../../../../packages/plugins/database-workbench/src/daemonStorage.testkit';
import type { PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import type { PluginCollectionMutation } from '@happier-dev/plugin-sdk/collections';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { readPluginsFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { materializePluginCollectionContractsFromManifestTx, preparePluginCollectionWritableContractsTx } from '@/app/plugins/data/collections/contracts';
import { mutatePluginCollectionInTx } from '@/app/plugins/data/collections/mutation';
import { backfillPluginCollectionUsageTotalsInTx } from '@/app/plugins/data/collections/usageTotals';
import { startGrowthWorker } from '@/app/workers/growthWorker';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerHostedDataViewRoutes } from '@/app/api/routes/automations/registerHostedDataViewRoutes';
import { auth } from '@/app/auth/auth';

const brokerOrigin = 'https://private-broker.invalid';
const env = {
    AUTH_REQUIRED_LOGIN_PROVIDERS: '',
    HAPPIER_CANONICAL_SERVER_URL: 'https://self-hosted.example.test',
    HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
    HAPPIER_FEATURE_PLUGINS__ENABLED: '1',
    HAPPIER_SERVER_IDENTITY_ID: `srv_${'b'.repeat(32)}`,
    HAPPIER_GROWTH_WORKER_CONCURRENCY: '1',
    HAPPIER_HOSTED_SQL_CONCURRENCY: '2',
    HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: brokerOrigin,
    HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: 'fixture-only',
};

it('settles signed hosted query consent after Workbench edits and deletion', async () => {
    const admissionReads: string[] = [];
    let measuringAdmission = false;
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'hosted-saved-query-edit-', initEncrypt: true, initAuth: true, env,
        onSqliteStatementAttempt: sql => {
            if (measuringAdmission && /^\s*(?:SELECT|WITH)\b/i.test(sql)) admissionReads.push(sql);
        },
        observeSetup: phase => console.info('P19-1 fixture', phase),
    });
    let worker: ReturnType<typeof startGrowthWorker> | undefined;
    const workbenchKits: Awaited<ReturnType<typeof createPluginTestkit>>[] = [];
    let analyticsKit: Awaited<ReturnType<typeof createPluginTestkit>> | undefined;
    let app: ReturnType<typeof createAuthenticatedTestApp> | undefined;
    try {
        console.info('P19-1 fixture', 'sqlite_ready');
        type SavedQueryRef = { ownerAccountId: string; rowId: string; revision: number };
        const queryRef = ({ ownerAccountId, rowId, revision }: SavedQueryRef) => ({ ownerAccountId, rowId, revision });
        async function createWorkbenchOwner() {
            const { id: accountId } = await db.account.create({ data: {
                publicKey: randomUUID(), encryptionMode: 'plain',
            } });
            const contribution = plugin.manifest.contributes.accountCollections?.find(row => row.id === savedDatabaseQueries.id);
            if (!contribution) throw new Error('Workbench declaration missing');
            const contract = normalizePluginAccountCollectionContractV1({ pluginId: plugin.manifest.id, contribution });
            const refs = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest: plugin.manifest }));
            await db.accountPluginIntent.create({ data: {
                accountId, pluginId: plugin.manifest.id, enabled: true, offlineUiHosting: 'disabled', writableCollections: [...refs],
            } });
            await db.accountPluginRelease.create({ data: {
                accountId, pluginId: plugin.manifest.id, version: plugin.manifest.version,
                archiveDigestSha256: `sha256:${'c'.repeat(64)}`, normalizedManifest: plugin.manifest,
                collectionContracts: [...refs], uiSlots: [],
            } });
            await inTx(async tx => {
                await preparePluginCollectionWritableContractsTx({ tx, accountId, pluginId: plugin.manifest.id, contracts: refs });
                await backfillPluginCollectionUsageTotalsInTx({ tx, accountId });
            });
            const validator = compilePluginJsonSchema(contribution.schema);
            const { collection } = createWorkbenchAccountCollectionFixture({ definition: savedDatabaseQueries, pluginId: plugin.manifest.id });
            type QueryValue = Parameters<typeof collection.put>[0];
            async function writeRows(operations: readonly PluginCollectionMutation<QueryValue>[]) {
                const prepared = preparePluginCollectionLogicalMutationRequestV1({
                    contract, encryptionMode: 'plain', material: null, writePolicy: null,
                    randomBytes, absenceEpoch: 0,
                    isValidLogicalValue: (input): input is QueryValue => isValidPluginJsonSchemaValue(validator, input),
                    operations,
                });
                if (prepared.status !== 'prepared') throw new Error(prepared.reason);
                const result = await inTx(tx => mutatePluginCollectionInTx({
                    tx, accountId, request: prepared.request, authentication: undefined,
                    deployment: readPluginsFeatureEnv(process.env).collectionLimits,
                }));
                if (result.status !== 'updated') throw new Error(result.status);
            }
            const realWrites: typeof collection = {
                ...collection,
                async delete(rowId, options) {
                    await writeRows([{ kind: 'delete', rowId, expectedRevision: options.expectedRevision }]);
                    return collection.delete(rowId, options);
                },
                async put(value, options) {
                    await writeRows([{ kind: 'put', expectedRevision: options.expectedRevision, value }]);
                    return collection.put(value, options);
                },
                async batch(operations, options) {
                    await writeRows(operations);
                    return collection.batch(operations, options);
                },
            };
            const connectionRef = { ownerAccountId: accountId, connectionId: 'orders-database' };
            const { collection: connections } = createWorkbenchAccountCollectionFixture({
                definition: databaseConnections, pluginId: plugin.manifest.id,
            });
            await connections.put({
                ...connectionRef, engine: 'postgresql', label: 'Orders', savedSecretRef: 'fixture-only',
                placement: 'machine', agentAccess: 'read',
            }, { expectedRevision: 'absent' });
            const account: PluginAccountStorageScope = {
                get kv(): never { throw new Error('Unexpected Account KV access'); },
                collection(declared) {
                    if (Object.is(declared, databaseConnections)) {
                        // The memory adapter holds one owner's rows, so this connection is shared with nobody.
                        return resolveWorkbenchAccountCollectionFixture(declared, databaseConnections, { ...connections,
                            sharing: { ...connections.sharing, listGrants: async () => ({ ownerAccountId: accountId, access: 'owner', grants: [] }) } });
                    }
                    return resolveWorkbenchAccountCollectionFixture(declared, savedDatabaseQueries, realWrites);
                },
            };
            const activeKit = await createPluginTestkit({
                manifest: plugin.manifest, module: plugin,
                services: { storage: { ...createMemoryDaemonStorageFixture().storage, account } },
            });
            workbenchKits.push(activeKit);
            console.info('P19-1 fixture', 'workbench_ready');
            const ownerCall = { requesterAccount: { accountId }, authority: 'present_user', agentCaller: false } as const;
            async function save(sql: string, previous?: SavedQueryRef, label = 'Orders', parameters: QueryValue['body']['parameters'] = []) {
                return SavedDatabaseQueryReadResultV1Schema.parse(await activeKit.invokeAction(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1,
                    { ...(previous ? { previous: queryRef(previous) } : {}),
                        sql, label, connectionRef, parameters }, ownerCall));
            }
            async function verify(saved: SavedQueryRef) {
                expect(await activeKit.invokeAction(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, queryRef(saved), ownerCall))
                    .toMatchObject({ status: 'verified' });
                return saved;
            }
            async function remove(saved: SavedQueryRef) {
                await expect(activeKit.invokeAction(SAVED_DATABASE_QUERY_DELETE_ACTION_LOCAL_ID_V1, queryRef(saved), ownerCall))
                    .resolves.toEqual({ ok: true });
            }
            return { accountId, activeKit, ownerCall, save, verify, remove };
        }
        const owner = await createWorkbenchOwner();
        const other = await createWorkbenchOwner();
        const { save, verify, remove } = owner;
        const historical = await verify(await save('SELECT 1'));
        const current = await verify(await save('SELECT 2', historical));
        const retained = await verify(await save('SELECT 9'));
        const defaulted = await verify(await save('SELECT $1', undefined, 'Defaults', [{ name: 'city', defaultValue: { type: 'text', value: 'Paris' } }]));
        const deletedHistorical = await verify(await save('SELECT 10'));
        const deletedCurrent = await verify(await save('SELECT 11', deletedHistorical));
        const otherQuery = await other.verify(await other.save('SELECT 11'));
        const due = new Date(Date.now() - 61_000);
        const historicalDue = new Date(due.getTime() + 60_000);
        const viewKit = await createPluginTestkit({ manifest: analyticsViewsPlugin.manifest, module: analyticsViewsPlugin });
        analyticsKit = viewKit;
        const signedApp = createAuthenticatedTestApp({ authentication: 'real' });
        app = signedApp;
        registerHostedDataViewRoutes(signedApp, env);
        async function publish(payload: ReturnType<typeof HostedDataViewPublishInputV1Schema.parse>, accountId = owner.accountId) {
            const headers = { authorization: `Bearer ${await auth.createToken(accountId, undefined, {
                signIn: 'new', kind: 'account', authority: 'present_user',
            })}` };
            return signedApp.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers, payload });
        }
        async function schedule(saved: Awaited<ReturnType<typeof save>>, options?: {
            owner?: typeof owner;
            scheduledAt?: Date;
            renew?: { viewId: string; artifactId: string };
        }) {
            const { accountId, activeKit, ownerCall } = options?.owner ?? owner;
            const scheduledAt = options?.scheduledAt ?? due;
            const id = options?.renew?.viewId ?? randomUUID();
            const authored = encodeAnalyticsViewArtifact({
                title: 'Orders', hostedDataViewId: id,
                source: { kind: 'database-query', savedQuery: queryRef(saved) },
                presentation: { kind: 'table' },
            });
            const content = {
                header: decodeBase64(encodePlainArtifactStoredContent(authored.header)),
                body: decodeBase64(encodePlainArtifactStoredContent(authored.body)),
            };
            const artifact = options?.renew
                ? await db.artifact.update({ where: { id: options.renew.artifactId }, data: {
                    ...content, headerVersion: { increment: 1 }, bodyVersion: { increment: 1 },
                } })
                : await db.artifact.create({ data: {
                    ...content, id: randomUUID(), accountId, kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, headerVersion: 1, bodyVersion: 1,
                    dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                } });
            const revision = { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion };
            const unavailable = () => { throw new Error('Unexercised Actions service boundary'); };
            const execute = async (action: string | { pluginId: string; localId: string }, input: JsonValue): Promise<unknown> => {
                if (action === 'artifact.get') {
                    expect(input).toMatchObject({ artifactId: artifact.id });
                    return { artifact: { ...authored, artifactId: artifact.id, revision,
                        ownerAccountId: accountId, access: 'owner', publicAudience: 'none', seq: artifact.seq,
                        createdAt: artifact.createdAt.getTime(), updatedAt: artifact.updatedAt.getTime() } };
                }
                if (typeof action === 'object' && action.pluginId === plugin.manifest.id
                    && (action.localId === SAVED_DATABASE_QUERY_READ_ACTION_V1.localId
                        || action.localId === DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1.localId)) {
                    return activeKit.invokeAction(action.localId, input, ownerCall);
                }
                return unavailable();
            };
            const prepared = await viewKit.invokeAction(ANALYTICS_VIEW_ACTION_IDS.hostedConsent, {
                viewRef: { artifactId: artifact.id, revision },
                consent: { cloudMayReadSource: true, cloudMayReadDatabaseLogin: true },
                brokerPublication: { id, credential: { resourceId: 'fixture-login', revision: 1 } },
            }, { ...ownerCall, surface: 'ui', services: { actions: {
                execute: execute as ActionsService['execute'], observe: unavailable,
                executeAdmittedTargetedOperation: unavailable, observeAdmittedTargetedOperation: unavailable,
                executeWithExecutionOrigin: unavailable, executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
            } } });
            const publication = HostedDataViewPublishInputV1Schema.parse(
                typeof prepared === 'object' && prepared !== null ? Reflect.get(prepared, 'publication') : undefined,
            );
            expect(publication).toMatchObject({ id, viewArtifactId: artifact.id, viewRevision: revision.bodyVersion });
            const published = await publish(publication, accountId);
            expect(published.statusCode, published.body).toBe(200);
            const result = HostedDataViewPublishSuccessV1Schema.parse(published.json());
            const automation = await db.automation.create({ data: {
                accountId, name: 'Hosted orders', cloudJobKind: 'data_view_run',
                cloudDataViewId: result.id, cloudDataViewRevision: result.revision,
                templateCiphertext: 'opaque-fixture', templateVersion: 1,
                triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once', scheduledAt, nextRunAt: scheduledAt } },
            } });
            return { publication, result, viewId: result.id, artifactId: artifact.id, automationId: automation.id };
        }
        const editedView = await schedule(current);
        const directEditQuery = await verify(await save('SELECT 20'));
        const directEditView = await schedule(directEditQuery);
        const historicalView = await schedule(historical, { scheduledAt: historicalDue });
        const metadataOnlyView = await schedule(retained);
        const defaultedView = await schedule(defaulted);
        const deletedView = await schedule(deletedCurrent);
        const deletedHistoricalView = await schedule(deletedHistorical, { scheduledAt: historicalDue });
        const otherView = await schedule(otherQuery, { owner: other });
        const renamedRetained = await save('SELECT 9', retained, 'Renamed orders');
        const renamed = await save('SELECT 2', current, 'Renamed orders');
        const saved = await save('SELECT 3', renamed, 'Renamed orders');
        expect(saved.status).toBe('draft');
        const renamedDefaults = await save('SELECT $1', defaulted, 'Renamed defaults', defaulted.parameters);
        const changedDefaults = await save('SELECT $1', renamedDefaults, 'Renamed defaults',
            [{ name: 'city', defaultValue: { type: 'text', value: 'Berlin' } }]);
        expect(changedDefaults.status).toBe('draft');
        const directEdit = await save('SELECT 21', directEditQuery);
        await remove(deletedCurrent);
        const restored = await verify(await save('SELECT 2', saved, 'Renamed orders'));
        const restoredView = await schedule(restored);

        const replay = await publish(editedView.publication);
        expect(replay.statusCode, replay.body).toBe(200);
        expect(replay.json()).toEqual(editedView.result);

        const historicalReplay = await publish(historicalView.publication);
        expect(historicalReplay.statusCode, historicalReplay.body).toBe(200);
        expect(historicalReplay.json()).toEqual(historicalView.result);

        const submitted: string[] = [];
        vi.stubGlobal('fetch', async (input: URL | RequestInfo, init?: RequestInit) => {
            const url = new URL(String(input));
            expect(url.href).toBe(new URL(PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, brokerOrigin).href);
            const request = PrivateBrokerDataViewRunV1Schema.parse(JSON.parse(String(init?.body)));
            submitted.push(request.dataViewId);
            return Response.json({ ok: true, result: {
                kind: 'database_query', rowCount: 0, projection: { columns: [], rows: [], completeness: { complete: true } },
                ...(request.dataViewId === metadataOnlyView.viewId ? { sourceRevision: retained.revision } : {}),
            } });
        });
        async function admit(now: Date, label: string, expected: { lifecycle: number; tombstones: number }) {
            admissionReads.length = 0;
            measuringAdmission = true;
            try {
                expect(await runAutomationScheduleWorkerPass({ now })).toMatchObject({ failed: false, progressed: true });
            } finally {
                measuringAdmission = false;
            }
            const lifecycleReads = admissionReads.filter(sql => /["`](?:DataView|PluginCollectionProjection|PluginCollectionRow)["`]/.test(sql)).length;
            const tombstoneReads = admissionReads.filter(sql => /\bFROM\s+(?:["`]main["`]\.)?["`]PluginCollectionRow["`]/i.test(sql)).length;
            const reads = { lifecycle: lifecycleReads, tombstones: tombstoneReads };
            console.info('QUERYLIFE admission reads', label, { total: admissionReads.length, ...reads });
            expect(reads).toEqual(expected);
        }
        // The schedule worker admits one batch per Account.
        await admit(due, 'ordinary', { lifecycle: 6, tombstones: 2 });
        await admit(historicalDue, 'historical only', { lifecycle: 2, tombstones: 1 });

        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.accountId, metadata: '{}', active: true, lastActiveAt: historicalDue,
        } });
        const machineSchedule = await db.automation.create({ data: {
            accountId: owner.accountId, name: 'Machine schedule', templateVersion: 1,
            templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({
                templateVersion: 1, directory: '/repo', prompt: 'Check',
            })),
            assignments: { create: { machineId: machine.id, enabled: true } },
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'interval', everyMs: 60_000, nextRunAt: historicalDue } },
        } });
        await admit(historicalDue, 'no database views', { lifecycle: 0, tombstones: 0 });
        expect(await db.automationRun.count({ where: { automationId: machineSchedule.id } })).toBe(1);
        worker = startGrowthWorker({ env });
        async function settled(automationId: string) {
            return vi.waitFor(async () => {
                const run = await db.automationRun.findFirstOrThrow({ where: { automationId },
                    select: { state: true, errorCode: true, finishedAt: true } });
                expect(run.finishedAt).not.toBeNull();
                return { state: run.state, errorCode: run.errorCode };
            }, { timeout: 30_000 });
        }
        const valid = [historicalView, metadataOnlyView, otherView, restoredView];
        for (const { automationId } of valid) {
            expect(await settled(automationId)).toEqual({ state: 'succeeded', errorCode: null });
        }
        for (const [label, { automationId, viewId }] of [
            ['direct edit', directEditView],
            ['rename then SQL edit', editedView],
            ['rename then default edit', defaultedView],
            ['delete current pin', deletedView],
            ['delete re-consented historical pin', deletedHistoricalView],
        ] as const) {
            expect.soft(await settled(automationId), label).toEqual({ state: 'failed', errorCode: 'data_view_revision_invalidated' });
            expect.soft(submitted, label).not.toContain(viewId);
        }

        const editedAfterRun = await save('SELECT 90', renamedRetained, 'Orders edited after the Run');
        expect(editedAfterRun.revision).toBeGreaterThan(retained.revision);
        const headers = { authorization: `Bearer ${await auth.createToken(owner.accountId, undefined, {
            signIn: 'new', kind: 'account', authority: 'present_user',
        })}` };
        async function readResult(automationId: string) {
            const run = await db.automationRun.findFirstOrThrow({ where: { automationId }, select: { id: true } });
            const response = await signedApp.inject({
                method: 'GET', url: HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', run.id), headers,
            });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        }
        expect(await readResult(metadataOnlyView.automationId)).toMatchObject({ ok: true, sourceRevision: retained.revision });
        const legacyResult = await readResult(historicalView.automationId);
        expect(legacyResult).toMatchObject({ ok: true, rowCount: 0 });
        expect(legacyResult).not.toHaveProperty('sourceRevision');

        const invalidated = await publish(directEditView.publication);
        expect(invalidated.statusCode).toBe(409);
        expect(invalidated.json()).toEqual({ ok: false, code: 'data_view_revision_conflict' });
        const renewed = await schedule(await verify(directEdit), { renew: directEditView });
        expect(renewed.result.revision).toBe(directEditView.result.revision + 1);
        expect(await runAutomationScheduleWorkerPass({ now: historicalDue })).toMatchObject({ failed: false, progressed: true });
        expect(await settled(renewed.automationId)).toEqual({ state: 'succeeded', errorCode: null });
        expect(submitted).toContain(renewed.viewId);
    } finally {
        await worker?.stop();
        vi.unstubAllGlobals();
        await app?.close();
        await analyticsKit?.dispose();
        for (const workbenchKit of workbenchKits) await workbenchKit.dispose();
        await harness.close();
    }
// A cold SQLite migration and the first source imports on linux1 exhausted the
// previous 120-second runner budget before either outcome was emitted.
}, 240_000);
