import { posix } from 'node:path';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { createHash } from 'node:crypto';
import type { DeploymentExecEnvPortV1 } from '@happier-dev/plugin-sdk/exec';
import type { DeploymentImageV1, DeploymentReceiptDetailV1, DeploymentRestoreUploadFormatV1, DeploymentRestoreUploadSourceV1 } from '@happier-dev/deployments/contracts/v1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { prepareDeploymentRestoreV1, confirmDeploymentRestoreV1, recoverDeploymentRestoreV1, runDeploymentBackupV1, resolveDeploymentRestoreCaptureV1,
    deploymentRestoreStepProgressV1, buildPostgresAmcheckInstallationProbeArgv, formatPostgresDatabaseConninfo, postgresMaintenanceDatabase,
    type DeploymentRestorePrepareInputV1, type DeploymentRestoreConfirmInputV1,
    type DeploymentRestorePrepareReceiptV1, type DeploymentRestoreResultV1,
    type DeploymentRestoreNativeRequestV1, type DeploymentRestoreNativeResultV1,
    type DeploymentBackupRunInputV1, type DeploymentBackupRunResultV1, type DeploymentRestoreResolvedCaptureV1,
    type ResticAccessV1, type DeploymentRestoreDestinationV1, type DeploymentRestoreDatabaseDestinationV1,
    type DeploymentRestoreVolumeDestinationV1, type DeploymentRestoreSqliteDestinationV1,
    type DeploymentRestoreMongoDestinationV1, type DeploymentRestoreCopyMappingV1 } from '@happier-dev/deployments';
import type { OwnServerDeploymentReceipt, OwnServerDeploymentTargetHostInput } from './ownServerDeploymentTarget';
import type { OwnServerDatabaseUsernameForHost } from './backupDestination';
import { createNativeComposeLifecycle, executeAdmittedServiceCommand, admitServiceCommandStreamForHost,
    type NativeComposeEnvironmentProject, type NativeComposeProjectRender,
    type NativeComposeActivatedProject, type NativeComposeObservationIo } from '@/daemon/local/services/launch/nativeComposeLifecycle';
import { machineNativeEffectAdmission, type MachineNativeEffectContext } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { readCredentialRedactionValues } from '@/plugins/runtime/invocation/services/credentialRedactionValues';
import { admitServiceCommandInputForHost } from '@/daemon/local/services/launch/serviceCommand';
import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import { createBufferTransferPayloadSource } from '@/machines/transfer/transferPayloadSource';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';
import type { AdmittedDeploymentRestoreUpload } from '@/transfers/targets/deploymentRestoreUpload';
import { createNativeSqliteRestore } from './nativeSqliteRestore';
import { admitOwnServerRestoreUpload } from './restoreUpload';
import { backupOwnServerNativeMysql } from './nativeMysqlBackup';
import { restoreOwnServerNativeMysql } from './nativeMysqlRestore';
import { nativeMongoDumpCommand, nativeMongoRestoreCommand } from './nativeMongoCommands';
import { isFirstPartyNativeMysqlImage } from '@/daemon/local/services/launch/nativeMysqlImage';

/** A receipt transition whose content is the own-server arm. */
export type OwnServerReceiptContentTransition = Omit<Parameters<OwnServerDeploymentTargetHostInput['writeTransition']>[0], 'content'>
    & Readonly<{ content: OwnServerDeploymentReceipt['content'] }>;

/** Captured by the existing own-server host, inside its admitted native job.
 * readAccess belongs to the SAME P42 prepare closure, not attachment decoding.
 */
export type OwnServerNativeRestoreInput = Readonly<{
    project: NativeComposeEnvironmentProject;
    render: NativeComposeProjectRender;
    activation: NativeComposeActivatedProject;
    images?: readonly DeploymentImageV1[];
    context: MachineNativeEffectContext;
    io: NativeComposeObservationIo;
    runtimeImage: DeploymentImageV1;
    execEnv: DeploymentExecEnvPortV1;
    readAccess(): ResticAccessV1;
    readDatabaseUsername(service: string): Promise<OwnServerDatabaseUsernameForHost | undefined>;
    /** Native activation can retain this source even when its reply fails or is cancelled. */
    retainSource(): Promise<void>;
    onStopPending(status: 'stop_pending'): void;
    /** The serving receipt CAS records this admitted activation before writers stop. */
    beforeActivation?(): Promise<void>;
    /** Planned interruption, published before stop; actual custody remains separate. */
    onExpectedDownServicesChanged?(services: readonly string[]): Promise<void>;
    onIncumbentServicesChanged?(services: readonly string[]): Promise<void>;
    /** Reported beside a completed backup/restore when one or more stopped writers fail to restart. */
    onWriterRestartFailed?(services: readonly string[]): void;
    onNamedVolumeBindingsChanged?(bindings: NativeComposeProjectRender['namedVolumes'],
        activated: Readonly<{ project: NativeComposeActivatedProject; render: NativeComposeProjectRender }>): Promise<void>;
    operationProgress?: ActionExecutorContext['operationProgress'];
    onBackupSettled?: DeploymentBackupRunInputV1['onSettled'];
}>;

export type OwnServerNativeUploadRestoreInput = Omit<OwnServerNativeRestoreInput, 'execEnv' | 'readAccess' | 'runtimeImage'>
    & Readonly<{ upload: AdmittedDeploymentRestoreUpload; runtimeImage?: DeploymentImageV1 }>;
/** Original-volume recovery needs native control, without backup/upload credentials. */
export type OwnServerNativeRestoreRecoveryInput = Omit<OwnServerNativeRestoreInput, 'execEnv' | 'readAccess' | 'runtimeImage'>
    & Readonly<{ runtimeImage?: DeploymentImageV1 }>;

type NativeRestore = Readonly<{
    access?: ResticAccessV1;
    signal: AbortSignal;
    execute(request: DeploymentRestoreNativeRequestV1): Promise<DeploymentRestoreNativeResultV1>;
    executeBackup: DeploymentBackupRunInputV1['execute'];
    onBackupSettled?: DeploymentBackupRunInputV1['onSettled'];
    runProtectedStage<T>(effect: () => Promise<T>): Promise<T>;
    onStep: NonNullable<DeploymentRestorePrepareInputV1['onStep']>;
}>;
const unsupported = (): never => { throw new PluginError({ code: 'unsupported_action',
    message: 'The admitted native restore tools are unavailable' }); };
const completedControl = { kind: 'completed' as const, exitCode: 0, stdout: '', stdoutTruncated: false };

/** P41's PostgreSQL integrity codec: default pg_amcheck corruption checks of
 * supported tables/TOAST/materialized views/sequences/btree indexes, not SELECT 1.
 * Missing amcheck is reported separately; this operator never installs extensions.
 * https://www.postgresql.org/docs/15/app-pgamcheck.html
 * Positional conninfo selects ONE literal database, unlike --database patterns.
 * https://www.postgresql.org/docs/15/libpq-connect.html#LIBPQ-CONNSTRING
 */
function integrityCommand(database: string): readonly string[] {
    return ['pg_amcheck', '--no-password', formatPostgresDatabaseConninfo(database)];
}

type NativeRestoreServiceInput = Pick<OwnServerNativeRestoreInput, 'project' | 'activation' | 'io' | 'render' | 'context' | 'readDatabaseUsername'>;
function restoreServices(input: NativeRestoreServiceInput) {
    const services = new Map<string, { native: ReturnType<typeof createNativeComposeLifecycle>;
        username?: Promise<string | undefined>; launch: ReturnType<NativeComposeActivatedProject['authorizeServiceObserver']> }>();
    const lifecycle = (name: string) => {
        const existing = services.get(name);
        if (existing) return existing.native.lifecycle;
        const native = createNativeComposeLifecycle({ args: input.activation.composeArgs, io: input.io,
            retainLaunch: () => input.activation.authorizeServiceObserver(), engineId: input.render.engineId,
            environment: { composeService: name, containerIds: input.activation.nativeIdsForService(name),
                facts: input.activation.nativeFactsForService(name) } });
        const launch = input.activation.authorizeServiceObserver();
        services.set(name, { native, launch });
        native.bindLaunch(launch);
        return native.lifecycle;
    };
    return { lifecycle,
        settledHealth(name: string, justStarted: boolean) {
            lifecycle(name);
            return services.get(name)!.native.settledHealth({ signal: input.context.operation.signal, justStarted });
        },
        async someKeepRestarting(names: readonly string[]): Promise<boolean> {
            const answers = await Promise.all(names.map(async name => {
                lifecycle(name);
                return services.get(name)!.native.keepsRestarting({ signal: input.context.operation.signal });
            }));
            return answers.includes(true);
        },
        /** `restarting`: also names a service that crashes and is started again and again, for a caller that stops them all. */
        async readRunning(names: readonly string[], options?: Readonly<{ restarting: true }>): Promise<string[] | null> {
            // Every read borrows the admitted native project until it settles.
            const signal = input.context.operation.signal;
            const observations = await Promise.allSettled(names.map(async name => {
                const { phase, readiness } = await lifecycle(name).inspect({ signal });
                const restarting = options?.restarting && phase === 'unknown' && readiness === 'not_ready';
                return { name, phase: restarting ? 'running' as const : phase };
            }));
            const running: string[] = [];
            for (const observation of observations) {
                if (observation.status === 'rejected') throw observation.reason;
                const { name, phase } = observation.value;
                if (phase === 'running') running.push(name);
                else if (phase !== 'stopped') return null;
            }
            return running;
        },
        async admit(name: string, argv: readonly string[], environmentOverrides?: Readonly<Record<string, string>>,
            sensitiveValues?: readonly string[], containerIdentity = false) {
            const service = lifecycle(name);
            if (!service.admitServiceCommand) return unsupported();
            const captured = services.get(name)!;
            // One resolution per native service capture; version probes do not
            // connect, and writer lifecycle operations need no database operand.
            const username = containerIdentity || argv.includes('--version') || argv.includes('--list') || argv.some(arg => arg.startsWith('--username=')) ? undefined
                : await (captured.username ??= input.readDatabaseUsername(name).then(material => {
                    captured.launch.secretRedactionLease?.add(material?.secretValues.flatMap(rawCredential =>
                        readCredentialRedactionValues({ rawCredential })) ?? []);
                    return material?.username;
                }));
            const command = username === undefined ? argv : [argv[0]!, `--username=${username}`, ...argv.slice(1)];
            return service.admitServiceCommand({ mode: 'exec', argv: command }, { context: input.context,
                keys: input.render.keys, signal: input.context.operation.signal, environmentOverrides, sensitiveValues, async assertCurrent() {
                    if (!input.activation.isCurrent()) throw new PluginError({ code: 'deployment_generation_required',
                        message: 'The admitted restore generation is unavailable' });
                } });
        },
        async dispose() { await Promise.all([...services.values()].map(service => service.launch.release())); },
    };
}

/** Whether somebody put anything into the database: relations, functions, types or large
 * objects made after initdb (their oids start at 16384) that no extension brought along. */
const POSTGRES_HAS_CONTENT_SQL = `SELECT ${[
    { catalog: 'pg_class', kind: " AND o.relkind IN ('r','p','v','m','S','f','c')" },
    { catalog: 'pg_proc', kind: '' },
    { catalog: 'pg_type', kind: " AND o.typtype IN ('d','e','r')" },
].map(({ catalog, kind }) => `EXISTS (SELECT 1 FROM pg_catalog.${catalog} o WHERE o.oid >= 16384${kind}`
    + ` AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.classid = 'pg_catalog.${catalog}'::regclass`
    + " AND d.objid = o.oid AND d.deptype = 'e'))").join(' OR ')} OR EXISTS (SELECT 1 FROM pg_catalog.pg_largeobject_metadata)`;

/** A restore stops the whole app, not only the services that mount the data: the others write through those. */
async function readRunningApp(input: NativeRestoreServiceInput, services: ReturnType<typeof restoreServices>): Promise<string[]> {
    const running = await services.readRunning(input.render.review.services.map(service => service.name), { restarting: true });
    if (!running) throw new PluginError({ code: 'deployment_operation_not_started', message: 'A service of the app has unknown native state' });
    return running;
}

/** Native destination observation precedes backup credential acquisition. */
type DatabaseObservation = Readonly<{ operationId: string; environmentId: string; revision: number }>;
type PostgresTarget = Pick<DeploymentRestoreDatabaseDestinationV1, 'service' | 'adapter' | 'database'>;
type SqliteTarget = Pick<DeploymentRestoreSqliteDestinationV1, 'service' | 'adapter' | 'path'>;
type MongoTarget = Pick<DeploymentRestoreMongoDestinationV1, 'service' | 'adapter' | 'database'>;
export function observeOwnServerNativeRestoreDestination(input: NativeRestoreServiceInput, capture: DatabaseObservation & Readonly<{ target: PostgresTarget }>): Promise<DeploymentRestoreDatabaseDestinationV1>;
export function observeOwnServerNativeRestoreDestination(input: NativeRestoreServiceInput, capture: DatabaseObservation & Readonly<{ target: SqliteTarget }>): Promise<DeploymentRestoreSqliteDestinationV1>;
export function observeOwnServerNativeRestoreDestination(input: NativeRestoreServiceInput, capture: DatabaseObservation & Readonly<{ target: MongoTarget }>): Promise<DeploymentRestoreMongoDestinationV1>;
export function observeOwnServerNativeRestoreDestination(input: NativeRestoreServiceInput, capture: DatabaseObservation & Readonly<{ target: PostgresTarget | SqliteTarget | MongoTarget }>): Promise<DeploymentRestoreDatabaseDestinationV1 | DeploymentRestoreSqliteDestinationV1 | DeploymentRestoreMongoDestinationV1>;
export async function observeOwnServerNativeRestoreDestination(input: NativeRestoreServiceInput,
    capture: DatabaseObservation & Readonly<{ target: PostgresTarget | SqliteTarget | MongoTarget }>): Promise<DeploymentRestoreDatabaseDestinationV1 | DeploymentRestoreSqliteDestinationV1 | DeploymentRestoreMongoDestinationV1> {
    const services = restoreServices(input);
    const readDatabaseWriters = async (targetService: string): Promise<string[]> => {
        const writers = await services.readRunning(input.activation.services.filter(name => name !== targetService), { restarting: true });
        if (!writers) throw new PluginError({ code: 'deployment_operation_not_started', message: 'A database writer has unknown native state' });
        return writers;
    };
    let hasPrimaryError = false;
    try {
        return await machineNativeEffectAdmission.runStage(input.context, async () => {
            if (capture.target.adapter === 'mongo-v1') {
                return { environmentId: capture.environmentId, revision: capture.revision, ...capture.target,
                    hasMeaningfulData: true, writerServices: await readDatabaseWriters(capture.target.service) };
            }
            if (capture.target.adapter === 'sqlite-v1') {
                const target = capture.target;
                const selected = input.render.review.services.find(service => service.name === target.service);
                const mounted = selected?.mounts.filter(mount => {
                    if (!mount.target) return false;
                    const relative = posix.relative(mount.target, target.path);
                    return relative !== '..' && !relative.startsWith('../') && !posix.isAbsolute(relative);
                }).sort((a, b) => (b.target?.length ?? 0) - (a.target?.length ?? 0))[0];
                if (!mounted?.source || mounted.type !== 'volume' && mounted.type !== 'bind') return unsupported();
                const writerServices = await readRunningApp(input, services);
                return createNativeSqliteRestore(input, async () => unsupported()).observe(target, { ...capture, writerServices });
            }
            const target = capture.target;
            const query = async (connection: string, sql: string): Promise<string> => {
                const command = await services.admit(target.service,
                    ['psql', '-X', '-v', 'ON_ERROR_STOP=1', `--dbname=${connection}`, '-At', '-c', sql]);
                const answer = await executeAdmittedServiceCommand(command).catch(error => {
                    if (isPluginError(error) && error.code === 'service_not_running') {
                        throw new PluginError({ code: 'restore_destination_not_running', message: 'The destination database is not running' });
                    }
                    throw error;
                });
                if (answer.kind !== 'completed' || answer.exitCode !== 0 || answer.stdoutTruncated) {
                    throw new PluginError({ code: 'deployment_operation_not_started', message: 'The destination database observation did not settle' });
                }
                return answer.stdout;
            };
            const probeDatabase = async (): Promise<Readonly<{ exists: boolean; hasContent: boolean }>> => {
                const databases: unknown = JSON.parse(await query(postgresMaintenanceDatabase(target.database),
                    'SELECT COALESCE(json_agg(datname),\'[]\'::json) FROM pg_database'));
                if (!Array.isArray(databases) || databases.some(value => typeof value !== 'string')) return unsupported();
                if (!databases.includes(target.database)) return { exists: false, hasContent: false };
                const content = (await query(formatPostgresDatabaseConninfo(target.database), POSTGRES_HAS_CONTENT_SQL)).trim();
                if (content !== 't' && content !== 'f') return unsupported();
                return { exists: true, hasContent: content === 't' };
            };
            // Both native reads must settle before the project is released.
            const [database, writers] = await Promise.allSettled([probeDatabase(), readDatabaseWriters(target.service)]);
            if (database.status === 'rejected') throw database.reason;
            if (writers.status === 'rejected') throw writers.reason;
            // Preserve any database with content, including schema-only data, with
            // the parent's safety backup. PostgreSQL's image creates its database empty,
            // so that one alone protects nothing. Names fit PostgreSQL's 63-byte limit.
            const identity = createHash('sha256').update(capture.operationId).digest('base64url');
            return { environmentId: capture.environmentId, revision: capture.revision, ...target,
                stagingDatabase: `happier_${identity}_stage`, recoveryDatabase: `happier_${identity}_old`,
                databaseExists: database.value.exists, hasMeaningfulData: database.value.hasContent, writerServices: writers.value };
        });
    } catch (error) {
        hasPrimaryError = true;
        throw error;
    } finally {
        try {
            if (hasPrimaryError) {
                await settleDeploymentCleanup('settle_native', () => input.project.settleNative(), 'deployment.restore.cleanup');
            } else {
                await input.project.settleNative();
            }
        } finally {
            await settleDeploymentCleanup('restore_services', () => services.dispose(), 'deployment.restore.cleanup');
        }
    }
}

/** P41 resolves the logical volume once; the restore keeps its physical binding
 * and the exact running set so activation cannot start deliberately stopped services. */
export async function observeOwnServerNativeVolumeRestoreDestination(input: NativeRestoreServiceInput,
    capture: Readonly<{ operationId: string; environmentId: string; revision: number;
        target: Pick<DeploymentRestoreVolumeDestinationV1, 'service' | 'adapter' | 'volume'> }>): Promise<DeploymentRestoreVolumeDestinationV1> {
    const binding = input.render.namedVolumes.find(value => value.volume === capture.target.volume);
    const selected = input.render.review.services.find(value => value.name === capture.target.service);
    if (!binding || !selected?.mounts.some(mount => mount.type === 'volume' && mount.source === binding.volume)) return unsupported();
    const services = restoreServices(input);
    let hasPrimaryError = false;
    try {
        return await machineNativeEffectAdmission.runStage(input.context, async () => {
            const runningServices = await readRunningApp(input, services);
            const identity = createHash('sha256').update(capture.operationId).digest('base64url');
            return { environmentId: capture.environmentId, revision: capture.revision, ...capture.target,
                currentVolume: binding.physicalName, stagingVolume: `happier_${identity}_stage`,
                hasMeaningfulData: true, writerServices: runningServices, runningServices };
        });
    } catch (error) {
        hasPrimaryError = true;
        throw error;
    } finally {
        try {
            if (hasPrimaryError) {
                await settleDeploymentCleanup('settle_native', () => input.project.settleNative(), 'deployment.restore.cleanup');
            } else {
                await input.project.settleNative();
            }
        } finally {
            await settleDeploymentCleanup('restore_services', () => services.dispose(), 'deployment.restore.cleanup');
        }
    }
}

type NativeBackupTarget = (Pick<DeploymentRestoreDatabaseDestinationV1, 'service' | 'database'> & Readonly<{ adapter?: 'postgres-v1' | 'mysql-v1' | 'mongo-v1' }>)
    | Pick<DeploymentRestoreSqliteDestinationV1, 'service' | 'path'> | Pick<DeploymentRestoreVolumeDestinationV1, 'service' | 'volume'>;
async function withNativeRestore<T>(input: OwnServerNativeRestoreInput | OwnServerNativeUploadRestoreInput | OwnServerNativeRestoreRecoveryInput,
    destination: NativeBackupTarget | undefined, effect: (native: NativeRestore) => Promise<T>,
    operation: 'restore' | 'restoreWithSafety' | 'backup' | 'repository' = 'restore', backupTargets: readonly NativeBackupTarget[] = []): Promise<T> {
    const signal = input.context.operation.signal;
    if (!signal) throw new PluginError({ code: 'unsupported_action', message: 'Restore requires its admitted job signal' });
    const attachment = 'execEnv' in input ? await input.execEnv.prepare({ backupDestination: { configKey: 'destination' } }, { signal }) : undefined;
    const services = restoreServices(input);
    const stoppedServices = new Set<string>();
    const startedServices = new Set<string>();
    const expectedDownServices = new Set<string>();
    const volumeProjects: NativeComposeEnvironmentProject[] = [];
    let hasPrimaryError = false;
    try {
        const access = 'readAccess' in input ? input.readAccess() : undefined;
        const nativeService = services.lifecycle;
        const admitService = services.admit;
        const admitRestic = (request: Extract<DeploymentRestoreNativeRequestV1, { kind: 'restic' }>['request']) => {
            if (!attachment || !input.runtimeImage) return unsupported();
            return input.project.admitResticCommand({ render: input.render, context: input.context,
                runtimeImage: input.runtimeImage, request, destinationAttachment: attachment,
                signal: input.context.operation.signal });
        };
        const sqlite = createNativeSqliteRestore(input, admitRestic);
        const execute = (request: DeploymentRestoreNativeRequestV1): Promise<DeploymentRestoreNativeResultV1> =>
            machineNativeEffectAdmission.runStage(input.context, async () => {
                switch (request.kind) {
                    case 'managedPostgresRestore': return unsupported();
                    case 'mysqlFresh': return restoreOwnServerNativeMysql(input, request, admitRestic);
                    case 'mongoRestore': return executeAdmittedServiceCommand(admitServiceCommandStreamForHost({
                        producer: await admitRestic(request.producer),
                        consumer: await admitService(request.destination.service, nativeMongoRestoreCommand(request.destination.database)),
                    }));
                    case 'sqliteStage': return sqlite.stageSource(request);
                    case 'sqlite': return sqlite.execute(request);
                    case 'restic': return executeAdmittedServiceCommand(await admitRestic(request.request));
                    case 'service': {
                        const command = await admitService(request.service, request.argv, request.environmentOverrides, request.sensitiveValues);
                        return executeAdmittedServiceCommand(request.stdin === undefined ? command : admitServiceCommandInputForHost({
                            command, source: createBufferTransferPayloadSource(Buffer.from(request.stdin)) }));
                    }
                    case 'volumeArchive': {
                        if (!('upload' in input) || !input.runtimeImage || input.upload.transferId !== request.source.transferId
                            || input.upload.sha256 !== request.source.sha256 || input.upload.sizeBytes !== request.source.sizeBytes) return unsupported();
                        const command = { render: input.render, context: input.context, runtimeImage: input.runtimeImage,
                            archive: { mode: request.mode }, signal };
                        const admitted = request.mode === 'extract'
                            ? await input.project.admitVolumeRestoreCommand({ ...command, physicalName: request.destination.stagingVolume,
                                replaces: request.destination.currentVolume })
                            : await input.project.admitResticCommand(command);
                        return executeAdmittedServiceCommand(admitServiceCommandInputForHost({ command: admitted,
                            source: { kind: 'native', sizeBytes: input.upload.sizeBytes, manifestHash: `sha256:${input.upload.sha256}`,
                                readChunk: input.upload.readChunk } }));
                    }
                    case 'restoreUpload': {
                        if (!('upload' in input) || input.upload.transferId !== request.source.transferId
                            || input.upload.sha256 !== request.source.sha256 || input.upload.sizeBytes !== request.source.sizeBytes) return unsupported();
                        return executeAdmittedServiceCommand(admitServiceCommandInputForHost({
                            command: await admitService(request.consumer.service, request.consumer.argv, request.consumer.environmentOverrides),
                            source: { kind: 'native', sizeBytes: input.upload.sizeBytes, manifestHash: `sha256:${input.upload.sha256}`,
                                readChunk: input.upload.readChunk } }));
                    }
                    case 'restoreStream': return executeAdmittedServiceCommand(admitServiceCommandStreamForHost({
                        producer: await admitRestic(request.producer),
                        consumer: await admitService(request.consumer.service, request.consumer.argv, request.consumer.environmentOverrides),
                    }));
                    case 'integrity': {
                        const installed = await executeAdmittedServiceCommand(await admitService(request.service,
                            buildPostgresAmcheckInstallationProbeArgv(request.database)));
                        if (installed.kind !== 'completed' || installed.exitCode !== 0) return installed;
                        if (installed.stdout.trim() === 'f' && !installed.stdoutTruncated) return { kind: 'unavailable',
                            reason: 'amcheck_extension_missing', nextAction: 'installAmcheckAndRunIntegrityCheck' } satisfies DeploymentRestoreNativeResultV1;
                        if (installed.stdout.trim() !== 't' || installed.stdoutTruncated) throw new PluginError({
                            code: 'restore_failed', message: 'The PostgreSQL integrity prerequisite could not be read' });
                        return executeAdmittedServiceCommand(await admitService(request.service, integrityCommand(request.database)));
                    }
                    case 'stageVolume': {
                        if (!attachment || !input.runtimeImage) return unsupported();
                        return executeAdmittedServiceCommand(await input.project.admitVolumeRestoreCommand({
                        render: input.render, context: input.context, runtimeImage: input.runtimeImage, request: request.request,
                        physicalName: request.destination.stagingVolume, replaces: request.destination.currentVolume,
                        destinationAttachment: attachment, signal }));
                    }
                    case 'switchVolume': {
                        const reboundVolume = { volume: request.destination.volume, physicalName: request.physicalName };
                        const bindings = input.render.namedVolumes.map(binding => binding.volume === reboundVolume.volume ? reboundVolume : binding);
                        const project = input.project.createVolumeRestoreCandidate(bindings);
                        volumeProjects.push(project);
                        const render = await project.render({ signal });
                        await input.retainSource();
                        const active = await project.activate({ render, context: input.context, signal,
                            volumeRebind: { ...reboundVolume, runningServices: request.destination.runningServices } });
                        await input.onNamedVolumeBindingsChanged?.(bindings, { project: active, render });
                        for (const name of request.destination.writerServices) {
                            stoppedServices.delete(name);
                            expectedDownServices.delete(name);
                        }
                        await input.onIncumbentServicesChanged?.([...stoppedServices]);
                        await input.onExpectedDownServicesChanged?.([...expectedDownServices]);
                        return { kind: 'health', status: active.health === 'healthy' || !request.destination.runningServices.length
                            ? 'healthy' : 'unverified', ...(active.notStarted ? { notStarted: active.notStarted } : {}) };
                    }
                    case 'replacedVolumes':
                        return { ...completedControl, stdout: JSON.stringify(await input.project.readReplacedVolumes({ render: input.render, signal })) };
                    case 'removeVolume':
                        await input.project.removeReplacedVolume({ context: input.context, physicalName: request.physicalName, signal });
                        return completedControl;
                    case 'writers': {
                        if (request.operation === 'stop') {
                            for (const name of request.services) expectedDownServices.add(name);
                            await input.onExpectedDownServicesChanged?.([...expectedDownServices]);
                            for (const name of request.services) {
                                const lifecycle = nativeService(name);
                                const result = await lifecycle.stop({ signal: input.context.operation.signal });
                                if (!('status' in result) || result.status !== 'stopped') {
                                    throw new PluginError({ code: 'service_not_stopped', message: `Service ${name} did not stop`, details: { service: name } });
                                }
                                stoppedServices.add(name);
                                await input.onIncumbentServicesChanged?.([...stoppedServices]);
                            }
                            return completedControl;
                        }
                        const failedWriters: string[] = [];
                        for (const name of request.services) {
                            let restarted = false;
                            try {
                                const lifecycle = nativeService(name);
                                if (!lifecycle.start) {
                                    failedWriters.push(name);
                                } else {
                                    const result = await lifecycle.start({ signal: input.context.operation.signal });
                                    if (result.phase !== 'running') {
                                        failedWriters.push(name);
                                    } else {
                                        restarted = true;
                                        startedServices.add(name);
                                        stoppedServices.delete(name);
                                    }
                                }
                            } catch (error) {
                                failedWriters.push(name);
                                await settleDeploymentCleanup(`writer_restart:${name}`, () => { throw error; }, 'deployment.backup.cleanup');
                            } finally {
                                expectedDownServices.delete(name);
                                await settleDeploymentCleanup('expected_down_clear', () => input.onExpectedDownServicesChanged?.([...expectedDownServices]), 'deployment.backup.cleanup');
                                if (restarted) {
                                    await settleDeploymentCleanup('incumbent_services_update', () => input.onIncumbentServicesChanged?.([...stoppedServices]), 'deployment.backup.cleanup');
                                }
                            }
                        }
                        if (failedWriters.length) {
                            input.onWriterRestartFailed?.(failedWriters);
                            return { kind: 'outcome_unknown' };
                        }
                        return completedControl;
                    }
                    case 'health': {
                        return { kind: 'health', status: await services.settledHealth(request.service, startedServices.has(request.service)) };
                    }
                }
            });
        const executeBackup: DeploymentBackupRunInputV1['execute'] = (request, source) =>
            machineNativeEffectAdmission.runStage(input.context, async () => {
                if (!attachment || !input.runtimeImage || !access) return unsupported();
                const runtimeImage = input.runtimeImage;
                if (!source) return executeAdmittedServiceCommand(await admitRestic(request));
                const notRunning = (message = 'The service that holds this data is not running'): never => {
                    throw new PluginError({ code: 'backup_source_not_running', message });
                };
                // A rollback takes a service added later out of what runs, while its data and its backup source stay.
                if (!input.render.review.services.some(service => service.name === source.service)) return notRunning();
                if (source.kind === 'volume') {
                    const mounted = input.render.review.services.filter(service => service.mounts.some(mount =>
                        mount.type === 'volume' && mount.source === source.volume));
                    if (!mounted.some(service => service.name === source.service)) {
                        return notRunning('The running deployment does not mount the configured backup volume on this service');
                    }
                    const writable = mounted.filter(service => service.mounts.some(mount =>
                        mount.type === 'volume' && mount.source === source.volume && !mount.readOnly));
                    const writerNames = writable.map(service => service.name);
                    const writers = await services.readRunning(writerNames);
                    // One that keeps restarting would write into the copy, and can't be stopped and brought back for it.
                    if (!writers) return await services.someKeepRestarting(writerNames) ? notRunning() : { kind: 'outcome_unknown' };
                    // Stop, finite copy and writer recovery share the existing
                    // protected stage so ordinary Stop cannot strand a writer.
                    return machineNativeEffectAdmission.runStage(input.context, async () => {
                        try {
                            // A restore already stopped them and still expects them down.
                            const stopped = writers.length ? await execute({ kind: 'writers', operation: 'stop', services: writers }) : completedControl;
                            if (stopped.kind !== 'completed' || stopped.exitCode !== 0) return { kind: 'outcome_unknown' };
                            const admitted = await input.project.admitResticCommand({ render: input.render, context: input.context,
                                runtimeImage, request, selector: source, destinationAttachment: attachment, signal });
                            return await executeAdmittedServiceCommand(admitted);
                        } finally {
                            await settleDeploymentCleanup('volume_backup_writer_restart', async () => {
                                const started = await execute({ kind: 'writers', operation: 'start', services: writers });
                                if (started.kind !== 'completed' || started.exitCode !== 0) {
                                    throw new PluginError({
                                        code: 'outcome_unknown',
                                        message: 'The volume backup writer restart did not settle',
                                    });
                                }
                            }, 'deployment.backup.cleanup');
                        }
                    }, { protected: true, onStopPending: input.onStopPending });
                }
                const selected = backupTargets.find(target => target.service === source.service) ?? destination;
                // It is deployed, yet the value that reaches it isn't there.
                if (!selected || source.service !== selected.service) throw new PluginError({ code: 'secret_missing',
                    message: 'The configured database binding is unavailable' });
                if ('path' in selected) return sqlite.backup(request, selected);
                if (!('database' in selected)) return unsupported();
                // These databases are read through their own running server; one that is stopped or keeps restarting can't answer.
                const answering = await services.readRunning([source.service]);
                if (answering ? !answering.length : await services.someKeepRestarting([source.service])) return notRunning();
                if (selected.adapter === 'mysql-v1') {
                    const containers = input.activation.nativeFactsForService(source.service).containerImages;
                    const container = containers.length === 1 ? containers[0] : undefined;
                    const pin = container && input.images?.find(image => image.service === source.service
                        && image.configDigest === container.imageConfigDigest);
                    const family = isFirstPartyNativeMysqlImage('mysql', pin?.registryReference) ? 'mysql'
                        : isFirstPartyNativeMysqlImage('mariadb', pin?.registryReference) ? 'mariadb' : undefined;
                    if (!family || !container || !input.activation.isCurrent()) {
                        throw new PluginError({ code: 'mysql_backup_lock_unavailable',
                            message: 'Online backup requires a managed MySQL-family service with container-admin access' });
                    }
                    const docker = await input.project.readNativeDocker({ render: input.render, signal });
                    try {
                        return await backupOwnServerNativeMysql({ family, database: selected.database,
                            imageConfigDigest: container.imageConfigDigest, containerId: container.id, docker, signal,
                            async dump(argv, beforeConsumerEof) {
                                return executeAdmittedServiceCommand(admitServiceCommandStreamForHost({
                                    producer: await admitService(source.service, argv, undefined, undefined, true),
                                    consumer: await admitRestic(request), beforeConsumerEof,
                                }));
                            },
                        });
                    } finally {
                        try { await docker.dispose(); }
                        catch (error) { recordFailureCause(error, 'deployment.native.mysql_backup.release'); }
                    }
                }
                if (selected.adapter === 'mongo-v1') {
                    return executeAdmittedServiceCommand(admitServiceCommandStreamForHost({
                        producer: await admitService(source.service, nativeMongoDumpCommand(selected.database)),
                        consumer: await admitRestic(request),
                    }));
                }
                return executeAdmittedServiceCommand(admitServiceCommandStreamForHost({
                    producer: await admitService(source.service,
                        ['pg_dump', '-Fc', '--no-owner', '--no-acl', formatPostgresDatabaseConninfo(selected.database)]),
                    consumer: await admitRestic(request),
                }));
            });
        // Prove restore tools in the admitted service image, not on the host, before
        // restore mutations. pg_amcheck requires PostgreSQL 14+. Backup runs invoke
        // pg_dump/mongodump directly without a redundant --version container exec.
        const targets = operation === 'backup' && backupTargets.length ? backupTargets : destination ? [destination] : [];
        const preflightChecks = targets.flatMap(target => {
            if (operation === 'repository' || operation === 'backup' || !('database' in target) || target.adapter === 'mysql-v1') return [];
            const tools = target.adapter === 'mongo-v1'
                ? ['mongorestore', ...(operation === 'restoreWithSafety' ? ['mongodump'] : [])]
                : ['pg_amcheck', 'psql', 'createdb', 'pg_restore', ...(operation === 'restoreWithSafety' ? ['pg_dump'] : [])];
            return tools.map(tool => ({ service: target.service, tool }));
        });
        if (preflightChecks.length) {
            const preflights = await Promise.all(preflightChecks.map(({ service, tool }) =>
                execute({ kind: 'service', mode: 'exec', service, argv: [tool, '--version'] })));
            for (const preflight of preflights) {
                if (preflight.kind !== 'completed') throw new PluginError({ code: 'deployment_operation_not_started', message: 'Native restore tool preflight did not settle' });
                if (preflight.exitCode !== 0) return unsupported();
            }
        }
        return await effect({ access, signal, execute, executeBackup, onBackupSettled: input.onBackupSettled,
            onStep: step => input.operationProgress?.update(deploymentRestoreStepProgressV1(step)),
            runProtectedStage: effect => machineNativeEffectAdmission.runStage(input.context, async () => {
                await input.beforeActivation?.();
                return effect();
            },
                { protected: true, onStopPending: input.onStopPending }) });
    } catch (error) {
        hasPrimaryError = true;
        throw error;
    } finally {
        // runProtectedStage joins its children before returning. Native custody
        // also settles before the job returns the one reusable P42 attachment.
        try {
            if (hasPrimaryError) {
                await settleDeploymentCleanup('settle_native', () => input.project.settleNative(), 'deployment.restore.cleanup');
            } else {
                await input.project.settleNative();
            }
        } finally {
            for (const project of volumeProjects) {
                await settleDeploymentCleanup('volume_project', () => project.dispose(), 'deployment.restore.cleanup');
            }
            await settleDeploymentCleanup('restore_services', () => services.dispose(), 'deployment.restore.cleanup');
            await settleDeploymentCleanup('backup_attachment', attachment ? () => attachment.dispose() : undefined, 'deployment.restore.cleanup');
        }
    }
}

/** Repository reads and retention borrow the same attachment/native custody,
 * without requiring a database source or invoking restore preparation. */
export function withOwnServerNativeBackup<T>(input: OwnServerNativeRestoreInput,
    destinations: readonly NativeBackupTarget[] | undefined,
    effect: (native: Pick<NativeRestore, 'signal' | 'executeBackup' | 'onBackupSettled'> & Readonly<{ access: ResticAccessV1 }>) => Promise<T>): Promise<T> {
    return withNativeRestore(input, undefined, native => effect({ ...native, access: native.access ?? unsupported() }), destinations?.length ? 'backup' : 'repository', destinations);
}

export type OwnServerNativeRestorePrepareCapture = Omit<DeploymentRestorePrepareInputV1,
    'access' | 'signal' | 'execute' | 'safetyBackup'> & Readonly<{
        safetyBackup?: Omit<DeploymentBackupRunInputV1, 'access' | 'signal' | 'execute'>;
    }>;
export type OwnServerNativeUploadRestorePrepareCapture = Omit<OwnServerNativeRestorePrepareCapture, 'source' | 'sourceFormat'>
    & Readonly<{ source: Extract<DeploymentRestorePrepareInputV1['source'], { kind: 'upload' }> }>;

/** The real pg_dump completion retains its non-secret capture through the host's
 * existing Artifact/CAS transition before reporting a verified backup. */
export async function runOwnServerNativePreMigrationBackup(input: OwnServerNativeRestoreInput, capture: Readonly<{
    /** Read when the capture is written: a copy that stops a service writes this receipt before that. */
    receipt: OwnServerDeploymentReceipt;
    destination: Pick<DeploymentRestoreDatabaseDestinationV1, 'environmentId' | 'service' | 'adapter' | 'database'>;
    backup: Omit<DeploymentBackupRunInputV1, 'access' | 'signal' | 'execute' | 'preMigrationBackup'>;
    context: ActionExecutorContext;
    /** The capture only ever writes own-server receipt content. */
    writeTransition(request: OwnServerReceiptContentTransition): ReturnType<OwnServerDeploymentTargetHostInput['writeTransition']>;
}>): Promise<Readonly<{ receipt: OwnServerDeploymentReceipt; backup: DeploymentBackupRunResultV1 }>> {
    if (!capture.receipt.content.ownServer) return unsupported();
    if (capture.receipt.deployment.environmentId !== capture.backup.environmentId
        || capture.destination.environmentId !== capture.backup.environmentId) {
        throw new PluginError({ code: 'stale_input', message: 'The backup receipt belongs to another Environment' });
    }
    return withNativeRestore(input, capture.destination, async native => {
        let receipt = capture.receipt;
        const backup = await runDeploymentBackupV1({ ...capture.backup, access: native.access ?? unsupported(),
            signal: native.signal, execute: native.executeBackup, onSettled: native.onBackupSettled,
            preMigrationBackup: { sourceFormat: 'postgresCustom', target: { service: capture.destination.service,
                adapter: capture.destination.adapter, database: capture.destination.database },
            async writeCapture(preMigrationBackup) {
                receipt = capture.receipt;
                const ownServer = receipt.content.ownServer ?? unsupported();
                const content = { ...receipt.content, ownServer: { ...ownServer, preMigrationBackup } };
                const written = await capture.writeTransition({ environmentId: receipt.deployment.environmentId,
                    deploymentId: receipt.deployment.id, receiptHeader: receipt.deployment,
                    expectedRevision: receipt.deployment.revision, state: receipt.deployment.state,
                    context: capture.context, content });
                if (!written.ok) throw new PluginError({ code: written.errorCode, message: 'The backup capture could not be retained' });
                receipt = { ...receipt, content, deployment: { ...receipt.deployment, revision: written.deploymentRevision } };
            } },
        });
        return { receipt, backup };
    }, 'backup', capture.backup.restoreTargets);
}

export type OwnServerNativeRestoreByIdCapture = Omit<OwnServerNativeRestorePrepareCapture, 'source' | 'sourceFormat'> & Readonly<{
    receipt: DeploymentReceiptDetailV1;
    restoreBackupId: string;
    copy?: DeploymentRestoreCopyMappingV1;
}>;

export type OwnServerNativeRestorePrepareReceipt = DeploymentRestorePrepareReceiptV1 & Readonly<{
    repository?: Pick<ResticAccessV1, 'repository' | 's3'>;
}>;

function atRecordedRepository(input: OwnServerNativeRestoreInput,
    repository: NonNullable<OwnServerNativeRestorePrepareReceipt['repository']>): OwnServerNativeRestoreInput {
    return { ...input, readAccess() {
        const { repository: _repository, s3: _s3, ...custody } = input.readAccess();
        return { ...custody, ...repository };
    } };
}

/** Bind the resolved configuration to the host's existing P42 preparation only
 * after ID admission. This factory creates no new credential service. */
export type OwnServerNativeRestoreInputFactory = (capture: DeploymentRestoreResolvedCaptureV1) =>
    OwnServerNativeRestoreInput | Promise<OwnServerNativeRestoreInput>;

async function resolveNativeRestore(factory: OwnServerNativeRestoreInputFactory, admitted: OwnServerNativeRestoreByIdCapture) {
    const resolved = resolveDeploymentRestoreCaptureV1({ environmentId: admitted.destination.environmentId,
        restoreBackupId: admitted.restoreBackupId, receipt: admitted.receipt, destination: admitted.destination,
        ...(admitted.copy ? { copy: admitted.copy } : {}) });
    if (resolved.kind === 'refused') throw new PluginError({ code: resolved.code, message: 'The restore backup capture is unavailable' });
    const capture: OwnServerNativeRestorePrepareCapture = { operationId: admitted.operationId, source: resolved.capture.source,
        sourceFormat: resolved.capture.sourceFormat, destination: resolved.capture.destination,
        configuration: resolved.capture.configuration, safetyBackup: admitted.safetyBackup };
    return { capture, input: atRecordedRepository(await factory(resolved.capture), resolved.capture.repository) };
}

function restoreOperation(capture: Pick<OwnServerNativeRestorePrepareCapture, 'safetyBackup' | 'destination'>) {
    const safety = capture.safetyBackup;
    if (safety && capture.destination.adapter === 'postgres-v1' && (!safety.data?.some(data => data.logicalBackup?.adapter === 'postgres-v1' && data.service === capture.destination.service))) return unsupported();
    return safety ? 'restoreWithSafety' as const : 'restore' as const;
}

function bindSafetyBackup(safety: OwnServerNativeRestorePrepareCapture['safetyBackup'],
    native: Pick<NativeRestore, 'access' | 'signal' | 'executeBackup' | 'onBackupSettled'>): DeploymentBackupRunInputV1 | undefined {
    return safety ? { ...safety, access: native.access ?? unsupported(), signal: native.signal, execute: native.executeBackup,
        onSettled: native.onBackupSettled } : undefined;
}

async function prepareNativeRestore(capture: OwnServerNativeRestorePrepareCapture | OwnServerNativeUploadRestorePrepareCapture, native: NativeRestore,
    safetyNative: Pick<NativeRestore, 'access' | 'signal' | 'executeBackup' | 'onBackupSettled'> = native,
    upload?: AdmittedDeploymentRestoreUpload): Promise<OwnServerNativeRestorePrepareReceipt> {
    const sourceFormat = upload ? await admitOwnServerRestoreUpload({ upload, destination: capture.destination, operationId: capture.operationId,
        signal: native.signal, execute: native.execute }) : 'sourceFormat' in capture ? capture.sourceFormat : unsupported();
    return { ...await prepareDeploymentRestoreV1({ ...capture, ...native, sourceFormat,
        safetyBackup: bindSafetyBackup(capture.safetyBackup, safetyNative),
    }), ...(native.access ? { repository: { repository: native.access.repository, ...(native.access.s3 ? { s3: native.access.s3 } : {}) } } : {}) };
}

/** Standalone phases own separate P42 preparations; confirmation receives a fresh input. */
export function prepareOwnServerNativeRestore(input: OwnServerNativeUploadRestoreInput,
    admitted: OwnServerNativeUploadRestorePrepareCapture, destinationSafetyInput?: OwnServerNativeRestoreInput):
    Promise<OwnServerNativeRestorePrepareReceipt & Readonly<{ source: DeploymentRestoreUploadSourceV1; sourceFormat: DeploymentRestoreUploadFormatV1 }>>;
export function prepareOwnServerNativeRestore(input: OwnServerNativeRestoreInput | OwnServerNativeUploadRestoreInput,
    admitted: OwnServerNativeRestorePrepareCapture | OwnServerNativeUploadRestorePrepareCapture, destinationSafetyInput?: OwnServerNativeRestoreInput): Promise<OwnServerNativeRestorePrepareReceipt>;
export function prepareOwnServerNativeRestore(input: OwnServerNativeRestoreInputFactory,
    admitted: OwnServerNativeRestoreByIdCapture, destinationSafetyInput?: OwnServerNativeRestoreInput): Promise<OwnServerNativeRestorePrepareReceipt>;
export async function prepareOwnServerNativeRestore(input: OwnServerNativeRestoreInput | OwnServerNativeUploadRestoreInput | OwnServerNativeRestoreInputFactory,
    admitted: OwnServerNativeRestorePrepareCapture | OwnServerNativeUploadRestorePrepareCapture | OwnServerNativeRestoreByIdCapture,
    destinationSafetyInput?: OwnServerNativeRestoreInput): Promise<OwnServerNativeRestorePrepareReceipt> {
    let capture: OwnServerNativeRestorePrepareCapture | OwnServerNativeUploadRestorePrepareCapture;
    let nativeInput: OwnServerNativeRestoreInput | OwnServerNativeUploadRestoreInput;
    if (typeof input === 'function') {
        // The overload pairs the host factory with ID-only admission.
        const resolved = await resolveNativeRestore(input, admitted as OwnServerNativeRestoreByIdCapture);
        capture = resolved.capture;
        nativeInput = resolved.input;
    } else {
        capture = admitted as OwnServerNativeRestorePrepareCapture | OwnServerNativeUploadRestorePrepareCapture;
        nativeInput = input;
    }
    const operation = restoreOperation(capture);
    // A copy reads the source repository but protects an incumbent destination
    // through that destination's own backup credentials and native service.
    const safetyBackup = capture.safetyBackup;
    if (capture.destination.adapter === 'managed-postgres-v1') return unsupported();
    const nativeDestination = capture.destination;
    if (safetyBackup && destinationSafetyInput) return withNativeRestore(nativeInput, nativeDestination,
        native => withOwnServerNativeBackup(destinationSafetyInput, safetyBackup.restoreTargets ?? [nativeDestination],
            safetyNative => prepareNativeRestore(capture, native, safetyNative, 'upload' in nativeInput ? nativeInput.upload : undefined)), 'restore');
    return withNativeRestore(nativeInput, nativeDestination,
        native => prepareNativeRestore(capture, native, native, 'upload' in nativeInput ? nativeInput.upload : undefined), operation, safetyBackup?.restoreTargets);
}

export type OwnServerNativeRestoreSafetyInput = Readonly<{
    backup: NonNullable<OwnServerNativeRestorePrepareCapture['safetyBackup']>;
    input: OwnServerNativeRestoreInput;
}>;

export function confirmOwnServerNativeRestore(input: OwnServerNativeRestoreInput | OwnServerNativeUploadRestoreInput,
    capture: Omit<DeploymentRestoreConfirmInputV1, 'access' | 'signal' | 'execute' | 'runProtectedStage' | 'prepare' | 'safetyBackup'>
        & Readonly<{ prepare: OwnServerNativeRestorePrepareReceipt }>,
    /** Where the replaced data is saved once the app has stopped, through that destination's own credentials. */
    safety?: OwnServerNativeRestoreSafetyInput): Promise<DeploymentRestoreResultV1> {
    const { destination } = capture;
    if (destination.adapter === 'managed-postgres-v1') return unsupported();
    return withNativeRestore('upload' in input ? input : atRecordedRepository(input, capture.prepare.repository ?? unsupported()), destination,
        native => safety ? withOwnServerNativeBackup(safety.input, safety.backup.restoreTargets ?? [destination],
            safetyNative => confirmDeploymentRestoreV1({ ...capture, ...native, safetyBackup: bindSafetyBackup(safety.backup, safetyNative) }))
            : confirmDeploymentRestoreV1({ ...capture, ...native }));
}

export function recoverOwnServerNativeRestore(input: OwnServerNativeRestoreRecoveryInput,
    recovery: Parameters<typeof recoverDeploymentRestoreV1>[0]['recovery']): Promise<DeploymentRestoreResultV1> {
    return withNativeRestore(input, recovery.destination, native => recoverDeploymentRestoreV1({ recovery, ...native }));
}

/** One ID admission and one retained P42 group span both native phases. */
export async function executeOwnServerNativeRestore(factory: OwnServerNativeRestoreInputFactory,
    capture: Omit<OwnServerNativeRestoreByIdCapture, 'safetyBackup'>,
    openSafety?: () => Promise<OwnServerNativeRestoreSafetyInput | undefined>): Promise<Extract<DeploymentRestoreResultV1, { kind: 'restored' }>> {
    const resolved = await resolveNativeRestore(factory, capture);
    const { destination } = resolved.capture;
    if (destination.adapter === 'managed-postgres-v1') return unsupported();
    const safety = await openSafety?.();
    const result = await withNativeRestore(resolved.input, destination, native => {
        const restore = async (safetyNative: Parameters<typeof bindSafetyBackup>[1] = native) => {
            const prepare = await prepareNativeRestore({ ...resolved.capture, safetyBackup: safety?.backup }, native, safetyNative);
            return confirmDeploymentRestoreV1({ prepare, source: prepare.source, sourceFormat: prepare.sourceFormat,
                destination: prepare.destination, ...native, safetyBackup: bindSafetyBackup(safety?.backup, safetyNative),
                async execute(request) {
                    if (request.kind !== 'health' || destination.adapter !== 'postgres-v1') return native.execute(request);
                    // Rollback has yet to reactivate the retained application. Confirm the
                    // restored database directly while the failed release is still installed.
                    const probe = await native.execute({ kind: 'service', mode: 'exec', service: request.service,
                        argv: ['psql', '-X', '-v', 'ON_ERROR_STOP=1', `--dbname=${formatPostgresDatabaseConninfo(destination.database)}`, '-At', '-c', 'SELECT 1'] });
                    return { kind: 'health', status: probe.kind !== 'completed' || probe.stdoutTruncated ? 'unknown'
                        : probe.exitCode !== 0 ? 'unhealthy' : probe.stdout.trim() === '1' ? 'healthy' : 'unknown' };
                } });
        };
        return safety ? withOwnServerNativeBackup(safety.input, safety.backup.restoreTargets ?? [destination], restore) : restore();
    });
    if (result.kind !== 'restored') {
        throw new PluginError({ code: result.kind === 'outcome_unknown' ? 'outcome_unknown' : result.code ?? 'restore_failed',
            message: 'Native database recovery did not complete restoration',
            ...(result.failureCause ? { failureCause: result.failureCause } : {}),
            details: { kind: result.kind, nextAction: result.nextAction, ...(result.runningService ? { runningService: result.runningService } : {}), ...(result.steps ? { steps: result.steps } : {}),
                ...(result.nativeFailure ? { nativeFailure: result.nativeFailure } : {}),
                ...(result.recoveryFailureCause ? { recoveryFailureCause: result.recoveryFailureCause } : {}) } });
    }
    return result;
}
