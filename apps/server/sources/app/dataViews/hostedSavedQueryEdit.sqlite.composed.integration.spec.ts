import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import { DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1 } from '@happier-dev/database-protocol';
import { encodeAnalyticsViewArtifact, SAVED_DATABASE_QUERY_READ_ACTION_V1, SavedDatabaseQueryReadResultV1Schema } from '@happier-dev/database-protocol/v1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, type JsonValue } from '@happier-dev/protocol';
import { HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HostedDataViewPublishInputV1Schema, HostedDataViewPublishSuccessV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { plugin as analyticsViewsPlugin } from '@happier-dev/plugins-analytics-views/manifest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/plugin-sdk/manifest';
import { PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, PrivateBrokerDataViewRunV1Schema } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { normalizePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { preparePluginCollectionLogicalMutationRequestV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { plugin } from '../../../../../packages/plugins/database-workbench/src/manifest';
import { SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1, SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1 } from '../../../../../packages/plugins/database-workbench/src/actionIdsSavedQueries';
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

it('replays signed Analytics Views consent after a Workbench edit and stops the superseded next hosted run', async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: 'hosted-saved-query-edit-', initEncrypt: true, initAuth: true, env,
        observeSetup: phase => console.info('P19-1 fixture', phase),
    });
    let worker: ReturnType<typeof startGrowthWorker> | undefined;
    let kit: Awaited<ReturnType<typeof createPluginTestkit>> | undefined;
    let analyticsKit: Awaited<ReturnType<typeof createPluginTestkit>> | undefined;
    let app: ReturnType<typeof createAuthenticatedTestApp> | undefined;
    try {
        console.info('P19-1 fixture', 'sqlite_ready');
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
        kit = activeKit;
        console.info('P19-1 fixture', 'workbench_ready');
        const ownerCall = { requesterAccount: { accountId }, authority: 'present_user', agentCaller: false } as const;
        type SavedQueryRef = { ownerAccountId: string; rowId: string; revision: number };
        const queryRef = ({ ownerAccountId, rowId, revision }: SavedQueryRef) => ({ ownerAccountId, rowId, revision });
        async function save(sql: string, previous?: SavedQueryRef, label = 'Orders') {
            return SavedDatabaseQueryReadResultV1Schema.parse(await activeKit.invokeAction(SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1,
                { ...(previous ? { previous: queryRef(previous) } : {}),
                    sql, label, connectionRef, parameters: [] }, ownerCall));
        }
        async function verify(saved: SavedQueryRef) {
            expect(await activeKit.invokeAction(SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1, queryRef(saved), ownerCall))
                .toMatchObject({ status: 'verified' });
            return saved;
        }
        const historical = await verify(await save('SELECT 1'));
        const current = await verify(await save('SELECT 2', historical));
        const retained = await verify(await save('SELECT 9'));
        const due = new Date(Date.now() - 1_000);
        const viewKit = await createPluginTestkit({ manifest: analyticsViewsPlugin.manifest, module: analyticsViewsPlugin });
        analyticsKit = viewKit;
        const signedApp = createAuthenticatedTestApp({ authentication: 'real' });
        app = signedApp;
        registerHostedDataViewRoutes(signedApp, env);
        const headers = { authorization: `Bearer ${await auth.createToken(accountId, undefined, {
            signIn: 'new', kind: 'account', authority: 'present_user',
        })}` };
        function publish(payload: ReturnType<typeof HostedDataViewPublishInputV1Schema.parse>) {
            return signedApp.inject({ method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1, headers, payload });
        }
        async function schedule(saved: Awaited<ReturnType<typeof save>>) {
            const id = randomUUID();
            const authored = encodeAnalyticsViewArtifact({
                title: 'Orders', hostedDataViewId: id,
                source: { kind: 'database-query', savedQuery: queryRef(saved) },
                presentation: { kind: 'table' },
            });
            const artifact = await db.artifact.create({ data: {
                id: randomUUID(), accountId, kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, headerVersion: 1, bodyVersion: 1,
                header: decodeBase64(encodePlainArtifactStoredContent(authored.header)),
                body: decodeBase64(encodePlainArtifactStoredContent(authored.body)),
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
            const published = await publish(publication);
            expect(published.statusCode, published.body).toBe(200);
            const result = HostedDataViewPublishSuccessV1Schema.parse(published.json());
            const automation = await db.automation.create({ data: {
                accountId, name: 'Hosted orders', cloudJobKind: 'data_view_run',
                cloudDataViewId: result.id, cloudDataViewRevision: result.revision,
                templateCiphertext: 'opaque-fixture', templateVersion: 1,
                triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'once', scheduledAt: due, nextRunAt: due } },
            } });
            return { publication, result, viewId: result.id, automationId: automation.id };
        }
        const editedView = await schedule(current);
        const historicalView = await schedule(historical);
        const metadataOnlyView = await schedule(retained);
        await save('SELECT 9', retained, 'Renamed orders');
        const saved = await save('SELECT 3', current);
        expect(saved).toMatchObject({ revision: 3, status: 'draft' });
        console.info('P19-1 fixture', 'query_edit_saved_and_draft');
        const replay = await publish(editedView.publication);
        expect.soft(replay.statusCode, replay.body).toBe(200);
        expect.soft(replay.json()).toEqual(editedView.result);

        const historicalReplay = await publish(historicalView.publication);
        expect(historicalReplay.statusCode, historicalReplay.body).toBe(200);
        expect(historicalReplay.json()).toEqual(historicalView.result);

        const submitted: string[] = [];
        vi.stubGlobal('fetch', async (input: URL | RequestInfo, init?: RequestInit) => {
            const url = new URL(String(input));
            expect(url.href).toBe(new URL(PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, brokerOrigin).href);
            const request = PrivateBrokerDataViewRunV1Schema.parse(JSON.parse(String(init?.body)));
            submitted.push(request.dataViewId);
            return Response.json({ ok: true, result: { kind: 'database_query', rowCount: 0, projection: { columns: [], rows: [], completeness: { complete: true } } } });
        });
        expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
        console.info('P19-1 fixture', 'due_pass_completed');
        worker = startGrowthWorker({ env });
        async function settled(automationId: string) {
            return vi.waitFor(async () => {
                const run = await db.automationRun.findFirstOrThrow({ where: { automationId },
                    select: { state: true, errorCode: true, finishedAt: true } });
                expect(run.finishedAt).not.toBeNull();
                return { state: run.state, errorCode: run.errorCode };
            }, { timeout: 30_000 });
        }
        expect(await settled(historicalView.automationId)).toEqual({ state: 'succeeded', errorCode: null });
        console.info('P19-1 fixture', 'historical_pin_succeeded');
        expect(await settled(metadataOnlyView.automationId)).toEqual({ state: 'succeeded', errorCode: null });
        expect(await settled(editedView.automationId)).toEqual({ state: 'failed', errorCode: 'data_view_revision_invalidated' });
        expect(submitted.toSorted()).toEqual([historicalView.viewId, metadataOnlyView.viewId].toSorted());
        const revoked = await db.dataView.findUniqueOrThrow({ where: { id: editedView.viewId }, select: { invalidatedAt: true } });
        expect(revoked.invalidatedAt).toBeInstanceOf(Date);
        const invalidated = await publish(editedView.publication);
        expect(invalidated.statusCode).toBe(409);
        expect(invalidated.json()).toEqual({ ok: false, code: 'data_view_revision_conflict' });
    } finally {
        await worker?.stop();
        vi.unstubAllGlobals();
        await app?.close();
        await analyticsKit?.dispose();
        await kit?.dispose();
        await harness.close();
    }
// A cold SQLite migration and the first source imports on linux1 exhausted the
// previous 120-second runner budget before either outcome was emitted.
}, 240_000);
