import { startMetricsServer } from '@/app/monitoring/metrics';
import { enableDatabaseRecordCountsOnScrape, setSocketAdapterModeInfo } from '@/app/monitoring/metrics/index';
import { initEncrypt } from '@/modules/encrypt';
import { readServerKeyrings } from '@/modules/serverKeyring';
import {
    assertSampleMasterSecretHasAccounts,
    SERVER_SAMPLE_MASTER_SECRET_CODE,
    usesPublishedSampleMasterSecret,
} from '@/modules/serverMasterSecretSetup';
import { isHappierCloudDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { loadFiles, initFilesLocalFromEnv, initFilesS3FromEnv } from '@/storage/blob/files';
import {
    applySqliteRuntimePragmas,
    createDbSqliteMaintenanceClient,
    db,
    disconnectDbReadinessProbe,
    getDbProviderFromEnv,
    initDbMysql,
    initDbPostgres,
    initDbPglite,
    initDbSqlite,
    shutdownDbClient,
    shutdownDbPglite,
    type SqliteMaintenanceClient,
} from '@/storage/db';
import { resolveSqliteStartupDiagnosticsFromEnv } from '@/storage/prisma';
import { importGeneratedPrismaClientModule } from '@/storage/prismaClientConstruction';
import type { HomeOwnerClaimRequestV1 } from '@/app/home/governance/claimHomeOwnerCommand';
import { initializeSessionSystemRecordsProtocolV1Activation } from '@/app/session/systemRecords/sessionSystemRecordProtocolContract';
import type { startSqliteWalCheckpointWorker } from '@/storage/sqliteWalCheckpoint';
import { initializeServerLogging, log } from '@/utils/logging/log';
import { awaitShutdown, onShutdown, shutdownSignal } from '@/utils/process/shutdown';
import { setHappyHomeReleaseRing } from '@happier-dev/cli-common/firstPartyRuntime/resolveManagedCliReleaseChannel';
import { readServerGuestCliChannel } from '@/app/runtime/serverRelease';
import { isPersonalHomeRuntimePurpose } from '@/app/runtime/personalHomeRuntimePurpose';
import {
    applyLightDefaultEnv,
    applyPackagedLightRuntimeSqliteDefaults,
    ensureHandyMasterSecret,
    ensureAuthSigningKeyring,
    ensureStorageSealingKeyring,
    resolveLightSqliteDatabaseUrl,
} from '@/flavors/light/env';
import {
    getFilesBackendFromEnv,
    getHostedWorkerRolesFromEnv,
    getServerRoleFromEnv,
    resolveDefaultFilesBackend,
    resolveDefaultSocketAdapter,
    shouldApplyLightDefaultEnv,
} from '@/config/backends';
import { readSocketAdapterRuntimeConfigFromEnv } from '@/config/socketAdapter';
import { resolveDefaultDbProvider } from '@/config/databaseProvider';
import { shouldConsumePresenceFromRedis } from '@/app/presence/presenceMode';
import { initializeServerSentry } from '@/app/monitoring/sentry';
import { isCloudPlansCatalog } from '@/app/plans/plansConfig';
import { expandHomeDirPath } from '@happier-dev/cli-common/path';
import { readPresenceRedisWorkerConfigFromEnv } from '@/config/presence';
import { initializeServerIdentityCache } from '@/app/serverIdentity/serverIdentity';
import { stat } from 'node:fs/promises';
import { resolveBoundServerListener, writeStartupReceiptFromEnvironment } from '@/app/runtime/startupReceipt';
import { readPluginsFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { readStoredHomeSettingsForStartup } from '@/app/home/settings/startupHomeSettingsRead';
import { applyStartupHomeEnvToProcess, clearRuntimeHomeBaseEnv, freezeRuntimeHomeBaseEnv, loadStartupHomeEnv } from '@/app/home/settings/startupHomeEnv';


export type ServerFlavor = 'full' | 'light';
export { getServerRoleFromEnv } from '@/config/backends';
export type { ServerRole } from '@/config/backends';

function resolveServerLightDataDir(env: NodeJS.ProcessEnv): string {
    return expandHomeDirPath(
        (env.HAPPIER_SERVER_LIGHT_DATA_DIR ?? env.HAPPY_SERVER_LIGHT_DATA_DIR ?? '').trim(),
        env,
    );
}

function shouldEnableRedisAdapterFromEnv(env: NodeJS.ProcessEnv, flavor: ServerFlavor): boolean {
    return readSocketAdapterRuntimeConfigFromEnv(env, resolveDefaultSocketAdapter(flavor)).redisStreamsEnabled;
}

function resolveSqliteSizeWarnBytes(env: NodeJS.ProcessEnv): number | null {
    const raw = String(env.HAPPIER_SERVER_DB_SIZE_WARN_BYTES ?? '').trim();
    if (!raw) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

async function warnIfSqliteFileExceedsThreshold(params: Readonly<{
    path: string;
    label: string;
    thresholdBytes: number;
}>): Promise<void> {
    const fileStat = await stat(params.path).catch((error: any) => {
        if (error?.code === 'ENOENT') return null;
        throw error;
    });
    if (!fileStat || !fileStat.isFile() || fileStat.size <= params.thresholdBytes) return;

    log(
        {
            module: 'sqlite',
            level: 'warn',
            path: params.path,
            sizeBytes: fileStat.size,
            thresholdBytes: params.thresholdBytes,
        },
        `SQLite ${params.label} file is larger than the configured warning threshold`,
    );
}

async function warnIfSqliteDatabaseFilesExceedThreshold(env: NodeJS.ProcessEnv): Promise<void> {
    const thresholdBytes = resolveSqliteSizeWarnBytes(env);
    if (thresholdBytes === null) return;

    const { resolveSqliteDatabaseFilePath } = await import('@/flavors/light/sqliteMigrations');
    const dbPath = resolveSqliteDatabaseFilePath(String(env.DATABASE_URL ?? '').trim());
    if (!dbPath) return;

    await warnIfSqliteFileExceedsThreshold({
        path: dbPath,
        label: 'database',
        thresholdBytes,
    });
    await warnIfSqliteFileExceedsThreshold({
        path: `${dbPath}-wal`,
        label: 'WAL',
        thresholdBytes,
    });
}

/**
 * The one-shot operator work `startServer` may perform instead of serving.
 *
 * This is deliberately one named command rather than a command registry: the
 * Home owner claim needs the resolved database and nothing more, and a general
 * dispatcher would invite unrelated operator surface into the boot path.
 */
export type StartServerOptions = Readonly<{
    claimHomeOwner?: HomeOwnerClaimRequestV1;
    /** `--print-home-claim-code`: mint the one-time code the app redeems for the same claim. */
    printHomeClaimCode?: true;
}>;

const importApiModules = () => Promise.all([
    import('@/app/api/api'),
    import('@/app/integrations/publicUrl/publicServerUrlInference'),
    import('@/app/iroh/startup'),
    import('@/app/features/homeConnectionDescriptorContinuity'),
    import('@/app/home/settings/homeSettings'),
    import('@/app/home/settings/authDiagnosticsFlag'),
]);

const importRuntimeWorkerModules = () => Promise.all([
    import('@/app/billing/billingReconciliationWorker'),
    import('@/app/workers/hostedPresetWorker'),
    import('@/app/teams/directory/runtime/worker'),
    import('@/app/voice/providerIdentityBackfill/worker'),
    import('@/app/retention/runtime/startRetentionWorker'),
    import('@/app/session/messages/sessionMessageContentByteUpgrade'),
    import('@/app/monitoring/instanceHeartbeat'),
    import('@/app/home/settings/homeSettings'),
]);

/**
 * The graphs an all-in-one Home imports while it starts, the large ones in the order it imports them.
 * A graph missing here loads during the start. In a development reload the replaced Home is already
 * stopped then, so an edit that breaks that graph leaves nobody answering.
 */
export async function loadAllInOneServerModules(flavor: ServerFlavor): Promise<void> {
    const dbProvider = getDbProviderFromEnv(process.env, resolveDefaultDbProvider(flavor));
    if (dbProvider === 'sqlite' || dbProvider === 'mysql') {
        await importGeneratedPrismaClientModule(dbProvider);
    }
    await import('@/app/presence/timeout');
    await import('@/app/auth/auth');
    await import('@/app/workers/serverRoleWork');
    await importApiModules();
    await importRuntimeWorkerModules();
    await import('@/app/plugins/webhooks/homeDiscordGateway');
    await import('@/app/workers/homeMonitorWorker');
    await import('@/app/workers/growthWorker');
    await import('@/app/workers/deploymentWorker');
}

export async function startServer(flavor: ServerFlavor, options?: StartServerOptions): Promise<void> {
    setHappyHomeReleaseRing(readServerGuestCliChannel());
    // The environment the deployment gave this process, before startup composition writes resolved
    // defaults or applied Home settings into `process.env`: explicit values here are the lock (D-1).
    const deploymentEnv: Readonly<NodeJS.ProcessEnv> = Object.freeze({ ...process.env });
    process.env.HAPPY_SERVER_FLAVOR = flavor;
    process.env.HAPPIER_SERVER_FLAVOR = flavor;
    const role = getServerRoleFromEnv(process.env);
    if (deploymentEnv.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_WORKER === '1') {
        if (role !== 'worker' || options?.claimHomeOwner || options?.printHomeClaimCode) {
            throw new Error('The private deployment broker requires the isolated worker role');
        }
        const { startPrivateDeploymentBroker } = await import('@/app/deployments/privateBroker/startPrivateDeploymentBroker');
        return await startPrivateDeploymentBroker(deploymentEnv);
    }
    if (deploymentEnv.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_FILE || deploymentEnv.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_DB_URL) {
        throw new Error('Broker custody settings require the isolated deployment broker preset');
    }
    const workerRoles = getHostedWorkerRolesFromEnv(process.env);
    const dbProvider = getDbProviderFromEnv(process.env, resolveDefaultDbProvider(flavor));
    process.env.HAPPY_DB_PROVIDER = dbProvider;
    process.env.HAPPIER_DB_PROVIDER = dbProvider;


    if (flavor === 'light' && isPersonalHomeRuntimePurpose(process.env.HAPPIER_MANAGED_RELAY_PURPOSE)) {
        // Admission is independent of database/files backends. A retained operation marker must
        // block PostgreSQL/S3 configurations before any backend, listener, or Iroh owner opens.
        const {
            assertPersonalHomeBootAdmission,
            resolveServingPersonalHomeRuntimeLayout,
        } = await import('@happier-dev/cli-common/firstPartyRuntime/server');
        await assertPersonalHomeBootAdmission(
            resolveServingPersonalHomeRuntimeLayout({ env: process.env, workingDirectory: process.cwd() }),
            { kind: 'ordinary', startupNonce: process.env.HAPPIER_SERVER_STARTUP_RECEIPT_NONCE },
        );
    }

    // Validate Cloud configuration before Light installs local fallback keys.
    const cloud = isHappierCloudDeployment(deploymentEnv);
    if (cloud && (!deploymentEnv.HAPPIER_SERVER_AUTH_KEYRING || !deploymentEnv.HAPPIER_SERVER_STORAGE_KEYRING)) {
        throw Object.assign(new Error('Happier Cloud requires both the auth signing and storage sealing keyrings'), {
            code: 'CLOUD_SERVER_KEYRINGS_REQUIRED',
        });
    }
    const shouldApplyLocalDefaults = shouldApplyLightDefaultEnv(process.env, flavor);
    if (shouldApplyLocalDefaults) {
        applyLightDefaultEnv(process.env);
        applyPackagedLightRuntimeSqliteDefaults(process.env);
        await ensureHandyMasterSecret(process.env);
        await ensureStorageSealingKeyring(process.env);
        await ensureAuthSigningKeyring(process.env);
    }

    const { signing, storage } = readServerKeyrings(process.env);
    if (!signing || !storage) {
        log({ module: 'server-keyring', level: 'warn' }, 'Server keyrings are incomplete. Legacy master-secret protection is in use.');
    }
    // Light defaults also locate the database and local files before the Home settings overlay.
    let sqliteMigrationUsesSampleMasterSecret: boolean | undefined;
    if (dbProvider === 'postgres') {
        // initDbPostgres is synchronous (unlike other provider initializers).
        initDbPostgres();
    } else if (dbProvider === 'mysql') {
        await initDbMysql();
    } else if (dbProvider === 'pglite') {
        await initDbPglite();
    } else if (dbProvider === 'sqlite') {
        const dataDir = resolveServerLightDataDir(process.env);
        if (!process.env.DATABASE_URL || !process.env.DATABASE_URL.trim()) {
            if (!dataDir) {
                throw new Error('HAPPIER_SERVER_LIGHT_DATA_DIR (or HAPPY_SERVER_LIGHT_DATA_DIR) must be set when using sqlite without DATABASE_URL');
            }
            process.env.DATABASE_URL = resolveLightSqliteDatabaseUrl(dataDir);
        }
        if (dataDir) {
            const { applySqliteMigrationsIfNeeded } = await import('@/flavors/light/sqliteMigrations');
            ({ usesSampleMasterSecret: sqliteMigrationUsesSampleMasterSecret } =
                await applySqliteMigrationsIfNeeded({ env: process.env, dataDir }));
        }
        await initDbSqlite();
    } else {
        throw new Error(`Unsupported HAPPY_DB_PROVIDER/HAPPIER_DB_PROVIDER: ${dbProvider}`);
    }

    // The deployment-local Home owner claim is a one-shot that needs exactly
    // this much of startup: the resolved database provider and nothing else.
    // Running it here reuses the one provider dispatch above instead of giving
    // the operator command a second, subtly different way to open the Home, and
    // returns before any listener, file backend, or worker opens.
    const closeDb = () => dbProvider === 'pglite' ? shutdownDbPglite() : shutdownDbClient();
    if (options?.claimHomeOwner) {
        const { runHomeOwnerClaimCommand } = await import('@/app/home/governance/claimHomeOwnerCommand');
        const claim = await runHomeOwnerClaimCommand(options.claimHomeOwner);
        process.stdout.write(`${JSON.stringify(claim.output)}\n`);
        process.exitCode = claim.exitCode;
        await closeDb();
        return;
    }
    if (options?.printHomeClaimCode) {
        const { runPrintHomeClaimCodeCommand } = await import('@/app/home/governance/claimHomeOwnerCommand');
        const printed = await runPrintHomeClaimCodeCommand();
        process.stdout.write(`${JSON.stringify(printed.output)}\n`);
        process.exitCode = printed.exitCode;
        await closeDb();
        return;
    }

    if (dbProvider === 'sqlite') {
        const diagnostics = resolveSqliteStartupDiagnosticsFromEnv(process.env);
        log(
            { module: 'storage', event: 'sqlite-startup-diagnostics', sqlite: diagnostics },
            'SQLite startup diagnostics',
        );
        if (diagnostics.ignoredDatabaseUrlQueryParameters.length > 0) {
            log(
                {
                    module: 'storage',
                    level: 'warn',
                    event: 'sqlite-unsupported-url-query-parameters',
                    ignoredDatabaseUrlQueryParameters: diagnostics.ignoredDatabaseUrlQueryParameters,
                    databaseUrlPoolAcquisitionTimeoutStatus: diagnostics.databaseUrlPoolAcquisitionTimeoutStatus,
                },
                'SQLite ignores unsupported database URL query parameters; pool acquisition remains unbounded',
            );
        }
    }

    const sqliteWalModule = dbProvider === 'sqlite'
        ? await import('@/storage/sqliteWalCheckpoint')
        : null;
    const sqliteWalCheckpointIntervalMs = sqliteWalModule
        ? sqliteWalModule.resolveSqliteWalCheckpointIntervalMsFromEnv(process.env)
        : null;
    // The SQLite maintenance connection serves write-armed WAL maintenance and the
    // retention sweep's free-page reclamation.
    const shouldStartSqliteMaintenanceClient = sqliteWalModule !== null;
    const sqliteWalCheckpointBusyTimeoutMs = sqliteWalModule
        ? sqliteWalModule.resolveSqliteWalCheckpointBusyTimeoutMsFromEnv(process.env)
        : null;
    const sqliteIncrementalVacuumPages = sqliteWalModule
        && sqliteWalModule.isSqliteIncrementalVacuumEnabledFromEnv(process.env)
        ? sqliteWalModule.resolveSqliteIncrementalVacuumPagesFromEnv(process.env)
        : null;

    let dbConnected = false;
    let sqliteWalCheckpointClient: SqliteMaintenanceClient | null = null;
    let sqliteWalCheckpointWorker: ReturnType<typeof startSqliteWalCheckpointWorker> = null;
    let sqliteLifecycleCleanedUp = false;
    const cleanupSqliteLifecycle = async (): Promise<void> => {
        if (sqliteLifecycleCleanedUp) return;
        sqliteLifecycleCleanedUp = true;

        let firstError: unknown = null;
        try {
            await sqliteWalCheckpointWorker?.stop();
        } catch (error) {
            firstError ??= error;
        } finally {
            sqliteWalCheckpointWorker = null;
        }

        try {
            await sqliteWalCheckpointClient?.$disconnect();
        } catch (error) {
            firstError ??= error;
        } finally {
            sqliteWalCheckpointClient = null;
        }

        try {
            await disconnectDbReadinessProbe();
        } catch (error) {
            firstError ??= error;
        }

        if (dbConnected) {
            try {
                await db.$disconnect();
            } catch (error) {
                firstError ??= error;
            } finally {
                dbConnected = false;
            }
        }

        if (firstError) {
            throw firstError;
        }
    };

    let unregisterDbShutdown = () => {};
    let startupCompleted = false;

    try {
        // Storage
        await db.$connect();
        dbConnected = true;

        if (sqliteMigrationUsesSampleMasterSecret ?? usesPublishedSampleMasterSecret(process.env)) {
            if (sqliteMigrationUsesSampleMasterSecret === undefined) {
                await assertSampleMasterSecretHasAccounts(db);
            }
            log(
                { module: 'server-keyring', level: 'warn', code: SERVER_SAMPLE_MASTER_SECRET_CODE },
                'HANDY_MASTER_SECRET uses the published sample. Follow Server key rotation in the self-hosting environment reference to secure this Home and preserve stored data.',
            );
        }

        // Home settings startup overlay (plan 2026-09-26-home-owner-console §3.14): stored
        // `apply: 'restart'` values fill the keys the deployment left unset, once, before any reader
        // of those keys below. An invalid stored value is ignored with a logged reason.
        // Stored restart secrets are sealed with the at-rest key, so it is ready before they are read.
        await initEncrypt();
        try {
            const { backfillHomeSignInAddressAtStartup } = await import('@/app/home/settings/homeSettings');
            await backfillHomeSignInAddressAtStartup(deploymentEnv);
        } catch (error) {
            log({ module: 'home-settings', level: 'warn', err: error }, 'Could not save the existing Reach address as the Home sign-in address');
        }
        applyStartupHomeEnvToProcess(await loadStartupHomeEnv({
            env: deploymentEnv,
            readStored: () => readStoredHomeSettingsForStartup(),
            log: (line) => log({ module: 'home-settings' }, line),
        }), process.env);
        if (dbProvider === 'sqlite') await warnIfSqliteDatabaseFilesExceedThreshold(process.env);
        // Reject malformed Collection limits before readiness, using the effective restart configuration.
        readPluginsFeatureEnv(process.env);
        const cloudCatalog = isCloudPlansCatalog(process.env);
        if (cloud && !cloudCatalog) {
            throw Object.assign(new Error('Happier Cloud requires HAPPIER_PLANS__CONFIG=cloud'), {
                code: 'cloud_plans_catalog_required',
            });
        }
        if (cloudCatalog) {
            const [
                { readHostedVoiceProviderDollarCapSeconds },
                { assertCloudBillingStartup },
                { isServerFeatureEnabledForRequest },
            ] = await Promise.all([
                import('@/app/voice/hostedVoiceQuota'),
                import('@/app/plans/assertCloudBillingStartup'),
                import('@/app/features/catalog/serverFeatureGate'),
            ]);
            if (isServerFeatureEnabledForRequest('voice.happierVoice', process.env)
                && readHostedVoiceProviderDollarCapSeconds(process.env) === null) {
                throw new Error('voice_provider_dollar_cap_required');
            }
            assertCloudBillingStartup(process.env, deploymentEnv);
        }
        initializeServerLogging(process.env);
        initializeServerSentry(process.env);

        const filesBackend = getFilesBackendFromEnv(process.env, resolveDefaultFilesBackend(flavor));
        process.env.HAPPY_FILES_BACKEND = filesBackend;
        process.env.HAPPIER_FILES_BACKEND = filesBackend;
        const socketAdapterConfig = readSocketAdapterRuntimeConfigFromEnv(process.env, resolveDefaultSocketAdapter(flavor));
        const socketAdapter = socketAdapterConfig.adapter;
        process.env.HAPPY_SOCKET_ADAPTER = socketAdapter;
        process.env.HAPPIER_SOCKET_ADAPTER = socketAdapter;
        const shouldEnableRedisAdapter = shouldEnableRedisAdapterFromEnv(process.env, flavor);
        if (filesBackend === 'local') {
            initFilesLocalFromEnv(process.env);
        } else if (filesBackend === 's3') {
            await initFilesS3FromEnv(process.env);
        } else {
            throw new Error(`Unsupported HAPPY_FILES_BACKEND/HAPPIER_FILES_BACKEND: ${String(filesBackend)}`);
        }
        await initializeSessionSystemRecordsProtocolV1Activation(db);
        // Freeze the post-startup deployment env snapshot so live request overlays
        // avoid per-request C++ `process.env` getter scans in feature gates.
        freezeRuntimeHomeBaseEnv(process.env);
        onShutdown('runtime-home-base-env', async () => {
            clearRuntimeHomeBaseEnv();
        });
        if (sqliteWalCheckpointBusyTimeoutMs !== null) {
            sqliteWalCheckpointClient = await createDbSqliteMaintenanceClient(sqliteWalCheckpointBusyTimeoutMs);
            await applySqliteRuntimePragmas(sqliteWalCheckpointClient, process.env);
        }

        // Actively checkpoint the SQLite WAL after committed writes so it cannot be
        // starved by long-lived readers and grow without bound, which slows queries
        // until they hit the Prisma timeout. An idle database schedules nothing.
        if (sqliteWalModule && sqliteWalCheckpointClient && sqliteWalCheckpointIntervalMs !== null && sqliteWalCheckpointIntervalMs > 0) {
            sqliteWalCheckpointWorker = sqliteWalModule.startSqliteWalCheckpointWorker({
                client: sqliteWalCheckpointClient,
                intervalMs: sqliteWalCheckpointIntervalMs,
            });
        }

        if (dbProvider === 'pglite') {
            // When using embedded pglite, ensure Prisma disconnect happens before stopping the socket server.
            unregisterDbShutdown = onShutdown('db', async () => {
                await db.$disconnect();
                dbConnected = false;
                await shutdownDbPglite();
            });
        } else if (dbProvider === 'sqlite') {
            unregisterDbShutdown = onShutdown('db', async () => {
                await cleanupSqliteLifecycle();
            });
        } else {
            unregisterDbShutdown = onShutdown('db', async () => {
                await db.$disconnect();
                dbConnected = false;
            });
        }

        const shouldRunPresenceTimeouts = role !== 'worker' || workerRoles.has('connection_worker');
        let presenceTimeouts: ReturnType<(typeof import('@/app/presence/timeout'))['preparePresenceTimeouts']> | null = null;
        if (shouldRunPresenceTimeouts) {
            const { preparePresenceTimeouts } = await import('@/app/presence/timeout');
            presenceTimeouts = preparePresenceTimeouts();
            onShutdown('keepAlive:presence-timeouts', () => presenceTimeouts!.stop());
        }
        const startPresenceConsumer = async () => {
            if (!shouldConsumePresenceFromRedis(process.env)) return;
            const { startPresenceRedisWorker } = await import('@/app/presence/presenceRedisQueue');
            const presenceWorker = startPresenceRedisWorker(readPresenceRedisWorkerConfigFromEnv(process.env));
            onShutdown('presence-redis-worker', () => presenceWorker.stop());
            return presenceWorker;
        };
        const serverIdentityId = await initializeServerIdentityCache(process.env);

        // Redis is optional unless a scale feature needs it. A worker reads its stored work without it and its
        // wakes reconnect by themselves; an API can't own a computer's connection without Redis.
        if (shouldEnableRedisAdapter) {
            const { getRedisClient } = await import('@/storage/redis/redis');
            const answered = getRedisClient().ping();
            if (role === 'worker') {
                void answered.catch(error => {
                    log({ module: 'redis', level: 'warn', errorName: error instanceof Error ? error.name : 'unknown' },
                        'Redis did not answer the startup PING');
                });
            } else {
                await answered;
            }
        }
        if (shouldEnableRedisAdapter && role === 'api') {
            log(
                { module: 'presence' },
                'Redis adapter is enabled: API presence is committed synchronously; workers consume released API observations and deadline wakes.',
            );
        }

        setSocketAdapterModeInfo({
            adapter: socketAdapter,
            redisEnabled: shouldEnableRedisAdapter,
            role,
        });

        // Initialize auth module (the at-rest key was initialized before the Home settings overlay).
        // Dedicated workers that never sign or verify auth tokens skip loading the auth/route graph.
        await loadFiles();
        if (
            role !== 'worker'
            || workerRoles.has('runtime_worker')
            || workerRoles.has('connection_worker')
            || workerRoles.has('monitor_worker')
        ) {
            const { auth } = await import('@/app/auth/auth');
            await auth.init();
        }

        //
        // Start
        //

        let presenceConsumer: Awaited<ReturnType<typeof startPresenceConsumer>>;
        if (role === 'worker') {
            if (!shouldEnableRedisAdapter) {
                throw new Error(
                    "SERVER_ROLE=worker requires Redis socket adapter enabled (set REDIS_URL and HAPPIER_SOCKET_ADAPTER=redis-streams) so worker pushes can fan out to connected API sockets",
                );
            }
            const needsEventRouter = workerRoles.size > 0;
            const needsHumanPresencePublisher = workerRoles.has('runtime_worker')
                || workerRoles.has('connection_worker');
            if (needsEventRouter || needsHumanPresencePublisher) {
                const { createRedisStreamsRoomEmitter } = await import('@/app/events/createRedisStreamsRoomEmitter');
                // Background workers should publish into rooms without joining the Socket.IO cluster as a fetchSockets peer.
                const workerRoomEmitter = createRedisStreamsRoomEmitter({
                    maxLen: socketAdapterConfig.redisStreamsOptions.maxLen,
                    streamName: socketAdapterConfig.redisStreamsOptions.streamName,
                });
                const [routerMod, presenceMod] = await Promise.all([
                    needsEventRouter ? import('@/app/events/connectionEventRouter') : Promise.resolve(null),
                    needsHumanPresencePublisher
                        ? import('@/app/session/humanPresence/sessionHumanPresenceAccessChanges')
                        : Promise.resolve(null),
                ]);
                if (routerMod) {
                    routerMod.eventRouter.setIo(workerRoomEmitter);
                }
                if (presenceMod) {
                    // Access transitions this process commits (directory reconciliation)
                    // must still reach the API nodes that own human presence rooms.
                    presenceMod.registerSessionHumanPresenceAccessChangePublisher(workerRoomEmitter);
                }
            }

            if (workerRoles.has('connection_worker')) presenceConsumer = await startPresenceConsumer();
        }

        // Expose health + metrics in all roles (metrics server can be disabled via METRICS_ENABLED=false).
        const metricsServerStarted = await startMetricsServer();

        const needsServerRoleWork = role !== 'worker'
            || workerRoles.has('runtime_worker')
            || workerRoles.has('connection_worker')
            || workerRoles.has('monitor_worker');
        let roleWork: ReturnType<(typeof import('@/app/workers/serverRoleWork'))['prepareServerRoleWork']> | null = null;
        if (needsServerRoleWork) {
            const { prepareServerRoleWork } = await import('@/app/workers/serverRoleWork');
            roleWork = prepareServerRoleWork({
                env: process.env,
                role,
                roles: workerRoles,
                redisChannelPrefix: shouldEnableRedisAdapter ? socketAdapterConfig.redisStreamsOptions.channelPrefix : undefined,
            });
            if (roleWork.stopWakes) onShutdown('split-role-wakes', roleWork.stopWakes);
        }
        let apiListenerOwner: Awaited<ReturnType<typeof import('@/app/api/api').startApi>> | null = null;
        if (role === 'all' || role === 'api') {
            const [
                { startApi },
                { resolveInferredPublicServerAccess },
                { prepareHomeIrohStartup },
                { createHomeConnectionDescriptorContinuityStoreForServer },
                { readHomeConfigEnv },
                { refreshAuthDiagnosticsLogsFlag },
            ] = await importApiModules();
            // Authenticated HTTP and socket handlers read these diagnostic flags in-process.
            await refreshAuthDiagnosticsLogsFlag();
            // Warm inference without blocking startup. If an address arrives afterward, publish it.
            const publicAddressInference = resolveInferredPublicServerAccess(process.env).then(
                ({ inferred }) => inferred !== null,
                () => false,
            );
            const composeHomeIroh = prepareHomeIrohStartup(await readHomeConfigEnv());
            const homeConnectionDescriptorContinuityStore =
                createHomeConnectionDescriptorContinuityStoreForServer(process.env);
            const api = await startApi({
                ...(roleWork ? roleWork.voiceMint : {}),
                homeConnectionDescriptorContinuityStore,
            });
            apiListenerOwner = api;
            if (role === 'api' || workerRoles.has('connection_worker')) presenceConsumer = await startPresenceConsumer();
            await composeHomeIroh({
                listener: resolveBoundServerListener(api),
                ingressPort: api.getDecorator<number | null>('homeIrohIngressPort'),
                continuityStore: homeConnectionDescriptorContinuityStore,
                resolveCurrentEnv: () => readHomeConfigEnv(),
                publicAddressInference,
            });
        }

        if (role !== 'worker' || workerRoles.has('runtime_worker')) {
            const { startUsageCounter } = await import('@/app/usage/counted/usageCount');
            onShutdown('usage-counter', startUsageCounter().stop);
        }

        if (roleWork) {
            const stopRoleWork = await roleWork.start(apiListenerOwner ?? undefined);
            onShutdown('keepAlive:server-role-work', stopRoleWork);
        }

        if (presenceTimeouts) {
            const timeouts = presenceTimeouts;
            const readPresence = await roleWork?.machinePresenceReader(apiListenerOwner ?? undefined);
            // Capture the Redis enrollment cursor before the presence census so neither path misses an activation.
            if (presenceConsumer?.ready) {
                void presenceConsumer.ready.then(() => {
                    if (!shutdownSignal.aborted) return timeouts.start(readPresence);
                });
            } else {
                void timeouts.start(readPresence);
            }
        }

        if (workerRoles.has('connection_worker')) {
            const { startHomeDiscordGateway } = await import('@/app/plugins/webhooks/homeDiscordGateway');
            const discordGateway = startHomeDiscordGateway({ env: process.env, role, redisEnabled: shouldEnableRedisAdapter });
            if (discordGateway) onShutdown('home-discord-gateway', discordGateway.stop);
        }

        if (workerRoles.has('monitor_worker')) {
            if (!presenceTimeouts) {
                const { resumeLocalAutomaticRestartDeadlines, stopLocalMachinePresenceTimeout } = await import('@/app/presence/timeout');
                const resume = resumeLocalAutomaticRestartDeadlines().catch(error => {
                    log({ module: 'presence-timeout', level: 'warn', err: error }, 'Automatic restart deadlines could not be resumed');
                });
                onShutdown('keepAlive:monitor-return-deadlines', async () => {
                    await stopLocalMachinePresenceTimeout();
                    await resume;
                });
            }
            const { startHomeMonitorWorker } = await import('@/app/workers/homeMonitorWorker');
            const homeMonitorWorker = startHomeMonitorWorker({ redisEnabled: shouldEnableRedisAdapter,
                readMachinePresence: await roleWork?.machinePresenceReader(apiListenerOwner ?? undefined) });
            onShutdown('home-monitor-worker', homeMonitorWorker.stop);
        }
        if (workerRoles.has('growth_worker')) {
            const { startGrowthWorker } = await import('@/app/workers/growthWorker');
            const growthWorker = startGrowthWorker({ redisEnabled: shouldEnableRedisAdapter });
            onShutdown('growth-worker', growthWorker.stop);
        }
        if (workerRoles.has('deployment_worker')) {
            const { startDeploymentWorker } = await import('@/app/workers/deploymentWorker');
            const deploymentWorker = startDeploymentWorker({ redisEnabled: shouldEnableRedisAdapter });
            onShutdown('deployment_worker', deploymentWorker.stop);
        }
        if (workerRoles.has('runtime_worker')) {
            const [
                { startBillingReconciliationWorker },
                { startHostedPresetWorker },
                { startEnterpriseIdentitySyncWorker },
                { startVoiceProviderIdentityBackfillWorker },
                { startRetentionWorker },
                { startSessionMessageContentByteUpgrade },
                { startInstanceHeartbeat },
                { readHomeConfigEnv },
            ] = await importRuntimeWorkerModules();
            const billingReconciliationWorker = startBillingReconciliationWorker({ redisEnabled: shouldEnableRedisAdapter });
            onShutdown('billing-reconciliation-worker', billingReconciliationWorker.stop);
            const hostedPresetWorker = startHostedPresetWorker({
                redisEnabled: shouldEnableRedisAdapter,
                serverRole: role,
                readMachinePresence: await roleWork?.machinePresenceReader(apiListenerOwner ?? undefined),
            });
            onShutdown('hosted-preset-worker', hostedPresetWorker.stop);
            const enterpriseIdentitySyncWorker = startEnterpriseIdentitySyncWorker({
                env: process.env,
                redisEnabled: shouldEnableRedisAdapter,
            });
            if (enterpriseIdentitySyncWorker) {
                onShutdown('enterprise-identity-sync-worker', async () => {
                    await enterpriseIdentitySyncWorker.stop();
                });
            }
            const voiceProviderIdentityBackfillWorker = startVoiceProviderIdentityBackfillWorker();
            onShutdown('voice-provider-identity-backfill-worker', voiceProviderIdentityBackfillWorker.stop);
            const sqliteReclaimClient = sqliteWalCheckpointClient;
            const retentionWorker = startRetentionWorker({
                readEnv: () => readHomeConfigEnv(process.env),
                forwardManagedPluginWebhook: await roleWork?.managedWebhookForwarder(apiListenerOwner ?? undefined),
                // Free pages appear only when rows are deleted, which the sweep does.
                ...(sqliteWalModule && sqliteReclaimClient && sqliteIncrementalVacuumPages !== null
                    ? { reclaimStorage: () => sqliteWalModule.reclaimSqliteFreePages(sqliteReclaimClient, sqliteIncrementalVacuumPages) }
                    : {}),
            });
            if (retentionWorker) {
                onShutdown('retention-worker', async () => {
                    retentionWorker.stop();
                });
            }
            // One-time 0.2 → 0.3 SessionMessage byte encoding; serves both forms while it runs, then ends.
            const sessionMessageContentByteUpgrade = startSessionMessageContentByteUpgrade();
            onShutdown('session-message-content-byte-upgrade', sessionMessageContentByteUpgrade.stop);
            // Exact record counts can monopolize the intentionally single-connection
            // SQLite runtime. They are operational metrics, so only collect them when
            // the metrics endpoint is enabled and the database can serve concurrent work.
            if (metricsServerStarted && dbProvider !== 'sqlite') {
                enableDatabaseRecordCountsOnScrape();
            }
            const instanceHeartbeat = startInstanceHeartbeat({ flavor, dbProvider });
            if (instanceHeartbeat) {
                onShutdown('instance-heartbeat', async () => {
                    instanceHeartbeat.stop();
                });
            }
        }

        //
        // Ready
        //

        const personalHomeReadiness = flavor === 'light'
            && isPersonalHomeRuntimePurpose(process.env.HAPPIER_MANAGED_RELAY_PURPOSE)
            ? await (await import('@/app/runtime/personalHomeReadiness')).createPersonalHomeAuthenticatedReadiness(process.env)
            : null;
        await writeStartupReceiptFromEnvironment(process.env, apiListenerOwner, personalHomeReadiness, serverIdentityId);
        log('Ready');
        startupCompleted = true;
        await awaitShutdown();
        log('Shutting down...');
    } catch (error) {
        clearRuntimeHomeBaseEnv();
        if (dbProvider === 'sqlite' && !startupCompleted) {
            unregisterDbShutdown();
            try {
                await cleanupSqliteLifecycle();
            } catch {
                // Preserve the startup failure as the primary error.
            }
        }
        throw error;
    }
}
