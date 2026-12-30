import { isRecord } from '@happier-dev/protocol/common/records';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { DeploymentRestoreIntegrityUnavailableV1 } from '@happier-dev/protocol/deployments/deploymentBackupRestoreV1';
import type { DeploymentMysqlBackupMetadataV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { postgresqlBoundedLoginAuthoritySql } from '@happier-dev/deployment-protocol';
import { postgresqlAccessNotReturned, postgresqlAccessRightChanges, postgresqlAccessRightsSql, readPostgresqlAccessRights,
    type PostgresqlAccessRightRow } from '@happier-dev/databases/access';
import { DEPLOYMENT_RESTORE_AMCHECK_CREATE_DENIED_V1, readDeploymentBackupMaintenanceFailureEvidenceV1, type DeploymentBackupConfigurationV1, type DeploymentBackupNativeFailureV1, type DeploymentBackupSourceV1, type DeploymentRestoreStepV1, type DeploymentBackupManifest, type DeploymentRestoreUploadSourceV1, type DeploymentRestoreUploadFormatV1 } from '@happier-dev/deployments/contracts/v1';
export { deploymentRestoreStepProgressV1, readDeploymentRestoreStepProgressV1 } from '@happier-dev/deployments/contracts/v1';

import { runDeploymentBackupV1, type DeploymentBackupNativeResultV1, type DeploymentBackupRunInputV1,
    type DeploymentBackupRunResultV1 } from '../actions/backups.js';
import { readResticNativeJsonV1 } from './manifestV1.js';
import { readBackupNativeFailureEvidenceV1, verifyDeploymentBackupV1 } from './verificationV1.js';
import { buildResticRequestV1, type ResticAccessV1, type ResticRequestV1 } from './resticExecutor.js';
import { createActionExecuteFailureError, projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentRestoreRecoveryPointV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentRestoreMysqlDestinationV1 } from './deploymentBackupContracts.js';
export type { DeploymentRestoreMysqlDestinationV1 } from './deploymentBackupContracts.js';

/** Exact native identities and supported tools are captured by P41/P30 at admission.
 * Staging/recovery names belong to this operation, not a caller-selected live database. */
export type DeploymentRestoreDatabaseDestinationV1 = Readonly<{
    environmentId: string; revision: number; service: string; adapter: 'postgres-v1';
    database: string; stagingDatabase: string; recoveryDatabase: string;
    databaseExists: boolean; hasMeaningfulData: boolean;
    /** Exact admitted writers to stop/resume; excludes deliberately stopped services. */
    writerServices: readonly string[];
}>;
export type DeploymentRestoreVolumeDestinationV1 = Readonly<{
    environmentId: string; revision: number; service: string; adapter: 'volume-v1';
    volume: string; currentVolume: string; stagingVolume: string; hasMeaningfulData: boolean;
    writerServices: readonly string[]; runningServices: readonly string[];
}>;
export type DeploymentRestoreSqliteDestinationV1 = Readonly<{
    environmentId: string; revision: number; service: string; adapter: 'sqlite-v1'; path: string;
    stagingVolume: string; hasMeaningfulData: boolean; writerServices: readonly string[];
}>;
export type DeploymentRestoreMongoDestinationV1 = Readonly<{
    environmentId: string; revision: number; service: string; adapter: 'mongo-v1'; database: string;
    hasMeaningfulData: boolean; writerServices: readonly string[];
}>;
export type DeploymentRestoreManagedPostgresDestinationV1 = Readonly<{
    environmentId: string; revision: number; service: string; targetLinkId: string;
    adapter: 'managed-postgres-v1'; database: string; hasMeaningfulData: boolean;
}>;
export type DeploymentRestoreDestinationV1 = DeploymentRestoreDatabaseDestinationV1 | DeploymentRestoreVolumeDestinationV1
    | DeploymentRestoreSqliteDestinationV1 | DeploymentRestoreMysqlDestinationV1 | DeploymentRestoreMongoDestinationV1
    | DeploymentRestoreManagedPostgresDestinationV1;
/** These requests describe native IO, not lifecycle callbacks. P30 owns process,
 * stream checksum/EOF, cancellation and settlement; P41 owns exact service control,
 * supported engine integrity checks and service/app health. No adapter is supplied
 * by default: registration must remain unavailable until these real producers exist. */
export type DeploymentRestoreNativeRequestV1 =
    | Readonly<{ kind: 'restic'; request: ResticRequestV1 }>
    | Readonly<{ kind: 'service'; mode: 'exec'; service: string; argv: readonly string[]; stdin?: string;
        environmentOverrides?: Readonly<Record<string, string>>; sensitiveValues?: readonly string[] }>
    | Readonly<{ kind: 'restoreStream'; producer: ResticRequestV1;
        consumer: Readonly<{ mode: 'exec'; service: string; argv: readonly string[]; environmentOverrides?: Readonly<Record<string, string>> }> }>
    | Readonly<{ kind: 'restoreUpload'; source: DeploymentRestoreUploadSourceV1;
        consumer: Readonly<{ mode: 'exec'; service: string; argv: readonly string[]; environmentOverrides: Readonly<Record<string, string>> }> }>
    | Readonly<{ kind: 'writers'; operation: 'stop' | 'start'; services: readonly string[] }>
    | Readonly<{ kind: 'integrity'; service: string; database: string }>
    | Readonly<{ kind: 'stageVolume'; destination: DeploymentRestoreVolumeDestinationV1; request: ResticRequestV1 }>
    | Readonly<{ kind: 'volumeArchive'; mode: 'list'; source: DeploymentRestoreUploadSourceV1 }>
    | Readonly<{ kind: 'volumeArchive'; mode: 'extract'; source: DeploymentRestoreUploadSourceV1; destination: DeploymentRestoreVolumeDestinationV1 }>
    | Readonly<{ kind: 'switchVolume'; destination: DeploymentRestoreVolumeDestinationV1; physicalName: string }>
    /** Answers with the copy behind each restored volume, for as long as that one still exists. */
    | Readonly<{ kind: 'replacedVolumes' }>
    | Readonly<{ kind: 'removeVolume'; physicalName: string }>
    | Readonly<{ kind: 'sqliteStage'; destination: DeploymentRestoreSqliteDestinationV1;
        source: DeploymentBackupManifest | DeploymentRestoreUploadSourceV1; operationId: string }>
    | Readonly<{ kind: 'sqlite'; operation: 'admitStage' | 'requireAbsent' | 'snapshotRecovery' | 'activate' | 'recover';
        destination: DeploymentRestoreSqliteDestinationV1; operationId: string }>
    | Readonly<{ kind: 'mysqlFresh'; operation: 'restore'; destination: DeploymentRestoreMysqlDestinationV1; operationId: string;
        producer: ResticRequestV1; metadata: DeploymentMysqlBackupMetadataV1;
        expectedPayload: Readonly<{ checksumSha256: string; bytes: number }> }>
    | Readonly<{ kind: 'mongoRestore'; destination: DeploymentRestoreMongoDestinationV1; producer: ResticRequestV1 }>
    | Readonly<{ kind: 'managedPostgresRestore'; destination: DeploymentRestoreManagedPostgresDestinationV1; producer: ResticRequestV1 }>
    | Readonly<{ kind: 'health'; service: string }>;
export type DeploymentRestoreNativeResultV1 = Readonly<{ kind: 'outcome_unknown'; accessNotRestored?: readonly string[] }>
    /** The managed restore broke off. Without `databaseUnchanged` its data may have been replaced. */
    | Readonly<{ kind: 'interrupted'; error: unknown; databaseUnchanged?: true; accessNotRestored?: readonly string[] }>
    | (Omit<Extract<DeploymentBackupNativeResultV1, { kind: 'completed' }>, 'producer'> & Readonly<{
        producer?: Readonly<{ exitCode: number; checksumSha256: string; bytes: number }>;
        /** Where logins may do something else than before the restore: one table or right and its reason per line. */
        accessNotRestored?: readonly string[];
    }>)
    /** `unverified` is a running service that declares no health check of its own. */
    | Readonly<{ kind: 'health'; status: 'healthy' | 'unhealthy' | 'unverified' | 'unknown';
        /** The other services of a switched volume's app that did not come up cleanly. */
        notStarted?: readonly string[] }>
    | DeploymentRestoreIntegrityUnavailableV1;
type NativeExecute = (request: DeploymentRestoreNativeRequestV1) => Promise<DeploymentRestoreNativeResultV1>;
type RestoreCapture = Readonly<{
    source: DeploymentBackupManifest | DeploymentRestoreUploadSourceV1; destination: DeploymentRestoreDestinationV1;
    /** Captured by the source/tool preflight; a dump manifest alone does not prove format. */
    sourceFormat: 'volume' | 'mysqlSql' | 'mongoArchive' | DeploymentRestoreUploadFormatV1;
    access?: ResticAccessV1; signal: AbortSignal; execute: NativeExecute;
    /** The existing Action operation pushes these closed native step facts. */
    onStep?(step: DeploymentRestoreStepV1): void;
}>;
export type DeploymentRestorePrepareInputV1 = RestoreCapture & Readonly<{
    operationId: string; safetyBackup?: DeploymentBackupRunInputV1;
    configuration?: Pick<DeploymentBackupConfigurationV1, 'destinationRef'>;
    /** A person's restore ends the copies its predecessors left. An automatic rollback doesn't, and neither does going
     * back to an earlier restore's safety backup. */
    removeEarlierCopies?: true;
}>;
/** Data an earlier restore set aside, and when. An `external` volume is the person's own, never Happier's to delete. */
export type DeploymentRestoreCopyV1 = Readonly<{ name: string; restoredAt: string; external?: true }>;
/** Stored in the existing prepare Action receipt. No prepared-token/state store. */
export type DeploymentRestorePrepareReceiptV1 = Readonly<{
    kind: 'prepared'; operationId: string; source: RestoreCapture['source'];
    sourceFormat: RestoreCapture['sourceFormat']; destination: DeploymentRestoreDestinationV1;
    steps?: readonly DeploymentRestoreStepV1[];
    /** What the person reads before confirming, and all that the confirmed restore may remove. */
    earlierCopies?: readonly DeploymentRestoreCopyV1[];
}>;
export type DeploymentRestoreConfirmInputV1 = RestoreCapture & Readonly<{
    prepare: DeploymentRestorePrepareReceiptV1;
    safetyBackup?: DeploymentBackupRunInputV1;
    /** The host's ONE native protected stage, under the same admitted context.
     * signal/execute already use that owner's forwarded job signal. */
    runProtectedStage<T>(effect: () => Promise<T>): Promise<T>;
}>;
type RestoreFailureCode = 'backup_required' | 'backup_failed' | 'backup_repository_missing' | 'backup_source_not_running' | 'backup_integrity_failed' | 'restore_failed'
    | 'restore_snapshot_incomplete' | 'stale_input' | 'cancelled' | 'outcome_unknown' | 'unsupported_action' | 'service_admission_unavailable'
    | 'service_not_stopped';
type RestoreNotActivatedNextAction = 'none' | 'checkServiceHealth' | 'retryFreshDatabaseRestore';
export type DeploymentRestoreResultV1 = Readonly<{
    source: DeploymentBackupManifest | DeploymentRestoreUploadSourceV1; destination: DeploymentRestoreDestinationV1;
    safetyBackup?: DeploymentBackupRunResultV1; code?: RestoreFailureCode; nativeFailure?: DeploymentBackupNativeFailureV1;
    missingServices?: readonly string[];
    failureCause?: ActionFailureCauseV1;
    recoveryFailureCause?: ActionFailureCauseV1;
    /** The service that could not be stopped, which is why nothing was replaced. */
    runningService?: string;
    /** Where database logins may do something else than before the restore: one table, login or right per line. */
    accessNotRestored?: readonly string[];
    steps?: readonly DeploymentRestoreStepV1[];
    /** Services that connect to the restored data and did not come up cleanly. Only the service that holds the data
     * decides about the restore: undoing it for these would drop what the app wrote since. */
    notStarted?: readonly string[];
    /** The data this restore took out of use: what it replaced, or, once it was undone, the restored data with what the
     * app wrote into it. It stays on the server; the next restore may end only what an earlier one replaced. */
    replacedCopy?: Readonly<{ name: string }>;
    /** Copies of earlier restores that are still on the server, and why removing them failed. */
    earlierCopies?: Readonly<{ names: readonly string[]; failureCause?: ActionFailureCauseV1 }>;
}> & (Readonly<{ kind: 'restored'; verified: true; nextAction: 'none' }>
    | Readonly<{ kind: 'restored'; verified: false; nextAction: DeploymentRestoreIntegrityUnavailableV1['nextAction'];
        integrity: DeploymentRestoreIntegrityUnavailableV1 }>
    | Readonly<{ kind: 'notActivated'; verified: false; nextAction: RestoreNotActivatedNextAction }>
    | Readonly<{ kind: 'rolledBack' | 'outcome_unknown' | 'recoveryRequired'; verified: false;
        nextAction: 'none' | 'inspectManagedDatabase' | 'inspectStagingDatabase' | 'observeDatabaseNames' | 'restoreRecoveryDatabase' | 'checkServiceHealth'
            | 'inspectStagingVolume' | 'restorePreviousVolume' }>);

function refuse(code: RestoreFailureCode): never { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); }
function codeOf(error: unknown): RestoreFailureCode {
    if (error && typeof error === 'object' && 'code' in error) {
        const code = error.code;
        if (code === 'native_failed') return 'restore_failed';
        if (code === 'backup_required' || code === 'backup_failed' || code === 'backup_repository_missing' || code === 'backup_source_not_running'
            || code === 'backup_integrity_failed' || code === 'restore_failed'
            || code === 'stale_input' || code === 'cancelled' || code === 'unsupported_action' || code === 'service_admission_unavailable'
            || code === 'service_not_stopped') return code;
    }
    return 'outcome_unknown';
}
function readRunningService(error: unknown): Pick<DeploymentRestoreResultV1, 'runningService'> {
    if (codeOf(error) !== 'service_not_stopped') return {};
    const details = (error as { details?: unknown }).details;
    return isRecord(details) && typeof details.service === 'string' ? { runningService: details.service } : {};
}
function cancelled(signal: AbortSignal) { if (signal.aborted) refuse('cancelled'); }

/** The public restore owner admitted this scoped recovery point. Reuse the same
 * volume activation and protected stage; never restore from a guessed latest backup. */
export async function recoverDeploymentRestoreV1(input: Readonly<{
    recovery: Omit<DeploymentRestoreRecoveryPointV1, 'destination'> & Readonly<{ destination: DeploymentRestoreVolumeDestinationV1 }>;
    signal: AbortSignal; execute: NativeExecute; onStep?: RestoreCapture['onStep'];
    runProtectedStage<T>(effect: () => Promise<T>): Promise<T>;
}>): Promise<DeploymentRestoreResultV1> {
    const { recovery } = input;
    const steps = restoreSteps({ ...(input.onStep ? { onStep: input.onStep } : {}) }, recovery.steps);
    const { code: previousCode, steps: _steps, safetyBackup, failureCause, nativeFailure, ...requiredEvidence } = recovery;
    const evidence = { ...requiredEvidence, ...(safetyBackup ? { safetyBackup: {
        kind: safetyBackup.kind, manifests: safetyBackup.manifests,
        ...(safetyBackup.restoreCaptures ? { restoreCaptures: safetyBackup.restoreCaptures } : {}),
    } } : {}),
        ...(failureCause ? { failureCause } : {}), ...(nativeFailure ? { nativeFailure } : {}) };
    // The app may have run on the restored data: whatever becomes of this, the result says where that is.
    const replacedCopy = { name: recovery.destination.stagingVolume };
    return input.runProtectedStage(async () => {
        try {
            cancelled(input.signal);
            const health = await steps.run('start', () => input.execute({ kind: 'switchVolume',
                destination: recovery.destination, physicalName: recovery.destination.currentVolume }));
            steps.record('health', readServing(health));
            return { ...evidence, ...steps.nameNotStarted(readNotStarted(health)),
                replacedCopy, kind: 'rolledBack', verified: false, nextAction: 'none', steps: steps.snapshot(),
                ...(previousCode ? { code: codeOf({ code: previousCode }) } : {}) };
        } catch (error) {
            steps.failRunning();
            const cause = projectActionFailureCauseV1(error, 'restore.recover');
            return { ...evidence, replacedCopy, kind: 'recoveryRequired', verified: false, nextAction: 'restorePreviousVolume',
                code: codeOf(error), steps: steps.snapshot(), failureCause: recovery.failureCause ?? cause,
                ...(recovery.failureCause ? { recoveryFailureCause: cause } : {}) };
        }
    });
}

function restoreSteps(input: Pick<RestoreCapture, 'onStep'>, previous: readonly DeploymentRestoreStepV1[] = []) {
    let steps = [...previous];
    const record = (id: DeploymentRestoreStepV1['id'], status: DeploymentRestoreStepV1['status']) => {
        const step = { id, status };
        const index = steps.findIndex(item => item.id === id);
        if (index < 0) steps = [...steps, step];
        else steps = steps.map((item, at) => at === index ? step : item);
        input.onStep?.(step);
    };
    /** Not a full success: the check then reads as failed, and earlier copies stay. */
    const nameNotStarted = (services: readonly string[]): Pick<DeploymentRestoreResultV1, 'notStarted'> => {
        if (!services.length) return {};
        record('health', 'failed');
        return { notStarted: services };
    };
    return { record, snapshot: () => steps,
        /** A service without a health check is no failed restore: the step then says its health was not read. */
        async health(read: () => Promise<DeploymentRestoreNativeResultV1>, readOthers?: () => Promise<readonly string[]>) {
            record('health', 'running');
            try {
                const own = readServing(await read());
                const notStarted = await readOthers?.() ?? [];
                record('health', own);
                return nameNotStarted(notStarted);
            } catch (error) { record('health', 'failed'); throw error; }
        },
        nameNotStarted,
        failRunning() { for (const step of steps) if (step.status === 'running') record(step.id, 'failed'); },
        async run<T>(id: DeploymentRestoreStepV1['id'], effect: () => Promise<T>) {
            record(id, 'running');
            try { const value = await effect(); record(id, 'completed'); return value; }
            catch (error) { record(id, 'failed'); throw error; }
        },
    };
}
function readNotStarted(observed: DeploymentRestoreNativeResultV1): readonly string[] {
    return observed.kind === 'health' ? observed.notStarted ?? [] : [];
}
function readServing(observed: DeploymentRestoreNativeResultV1): 'completed' | 'skipped' {
    if (observed.kind !== 'health' || observed.status === 'unknown') return refuse('outcome_unknown');
    if (observed.status === 'unhealthy') return refuse('restore_failed');
    return observed.status === 'healthy' ? 'completed' : 'skipped';
}
function completed(result: DeploymentRestoreNativeResultV1, failureCause?: ActionFailureCauseV1) {
    if (result.kind !== 'completed') return refuse('outcome_unknown');
    if (result.exitCode !== 0) throw createActionExecuteFailureError({
        ok: false, errorCode: 'restore_failed', error: 'restore_failed',
        details: readBackupNativeFailureEvidenceV1(result),
        ...(failureCause ? { failureCause } : {}),
    });
    return result;
}
function identifier(value: string) { return `"${value.replaceAll('"', '""')}"`; }
function literal(value: string) { return `'${value.replaceAll("'", "''")}'`; }
function service(destination: DeploymentRestoreDatabaseDestinationV1, argv: readonly string[]): Extract<DeploymentRestoreNativeRequestV1, { kind: 'service' }> {
    return { kind: 'service', service: destination.service, mode: 'exec', argv };
}

// pg_restore needs to read the custom archive twice to select TOC entries.
// The staging login can write application comments, but only the owner can
// comment on the administrator-installed amcheck extension.
const restorePostgresArchiveWithAmcheck = String.raw`set -eu
umask 077
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch" || :' EXIT
trap 'exit 1' HUP INT TERM
cat > "$scratch/archive"
pg_restore --list "$scratch/archive" > "$scratch/contents"
sed '/^[0-9][0-9]*; 0 0 COMMENT - EXTENSION amcheck[[:blank:]]*$/d' "$scratch/contents" > "$scratch/restore"
pg_restore --use-list="$scratch/restore" "$@" -- "$scratch/archive"`;

/** libpq conninfo selects one literal database, including names with spaces or quotes. */
export function formatPostgresDatabaseConninfo(database: string): string {
    const escaped = database.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
    return `dbname='${escaped}'`;
}

export function buildPostgresAmcheckInstallationProbeArgv(database: string): readonly string[] {
    return postgresSqlArgv(`--dbname=${formatPostgresDatabaseConninfo(database)}`,
        "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'amcheck')");
}

function postgresSqlArgv(databaseArgument: string, statement: string): readonly string[] {
    return ['psql', '-X', '-v', 'ON_ERROR_STOP=1', databaseArgument, '-At', '-c', statement];
}

/**
 * Where to connect to create, rename or remove databases. PostgreSQL refuses to rename the database a connection is in,
 * and an app that names none keeps its data in `postgres`.
 */
export function postgresMaintenanceDatabase(database: string): string {
    return database === 'postgres' ? 'template1' : 'postgres';
}

function sql(destination: DeploymentRestoreDatabaseDestinationV1, statement: string) {
    return service(destination, postgresSqlArgv(`--dbname=${postgresMaintenanceDatabase(destination.database)}`, statement));
}
const POSTGRES_DATABASE_ACCESS_SQL = `SELECT pg_catalog.json_build_object(
    'version', pg_catalog.current_setting('server_version_num')::int,
    'rights', (SELECT pg_catalog.json_agg(entry) FROM (${postgresqlAccessRightsSql}) AS entry),
    'roles', (SELECT pg_catalog.json_agg(pg_catalog.json_build_object('name', pg_catalog.quote_ident(role.rolname),
        'administrator', role.rolsuper OR role.rolname = current_user OR pg_catalog.left(role.rolname, 3) = 'pg_',
        'ownsTables', EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE c.relowner = role.oid AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
                AND n.nspname <> 'information_schema' AND pg_catalog.left(n.nspname, 3) <> 'pg_'
                AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_depend d WHERE d.deptype = 'e'
                    AND d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.objid = c.oid)),
        'actsAsOwner', pg_catalog.pg_has_role(role.oid, db.datdba, 'USAGE'))) FROM pg_catalog.pg_roles AS role),
    'settings', (SELECT COALESCE(pg_catalog.json_agg(pg_catalog.json_build_object('role', role.rolname, 'setting', setting)), '[]'::json)
        FROM pg_catalog.pg_db_role_setting AS kept CROSS JOIN pg_catalog.unnest(kept.setconfig) AS setting
            LEFT JOIN pg_catalog.pg_roles AS role ON role.oid = kept.setrole
        WHERE kept.setdatabase = db.oid))
    FROM pg_catalog.pg_database AS db WHERE db.datname = pg_catalog.current_database()`;

type PostgresDatabaseAccess = Readonly<{ version: number; rights: readonly PostgresqlAccessRightRow[];
    roles: readonly Readonly<{ name: string; administrator: boolean; ownsTables: boolean; actsAsOwner: boolean }>[];
    /** `name=value` rows of `ALTER DATABASE ... SET`, or of `ALTER ROLE ... IN DATABASE ... SET` with a role. */
    settings: readonly Readonly<{ role: string | null; setting: string }>[] }>;
function isPostgresDatabaseAccess(value: unknown): value is PostgresDatabaseAccess {
    return isRecord(value) && typeof value.version === 'number' && Array.isArray(value.rights) && Array.isArray(value.roles) && Array.isArray(value.settings);
}

type PostgresDatabaseSetting = PostgresDatabaseAccess['settings'][number];
/** Takes the stored text as it is: written out as a value, a list such as `search_path` would become one single name. */
function applyDatabaseSetting(database: string, { role, setting }: PostgresDatabaseSetting): string {
    const [name, value] = [setting.slice(0, setting.indexOf('=')), setting.slice(setting.indexOf('=') + 1)];
    return `BEGIN; SELECT pg_catalog.set_config(${literal(name)}, ${literal(value)}, true); ALTER ${
        role === null ? 'DATABASE' : `ROLE ${identifier(role)} IN DATABASE`} ${identifier(database)} SET ${
        name.split('.').map(identifier).join('.')} FROM CURRENT; COMMIT`;
}

/** Happier's own mark on the database a restore set aside. Without it a database is never Happier's to remove. */
const POSTGRES_COPY_MARK = 'happier.restoreCopy';
function readCopyMark(destination: DeploymentRestoreDatabaseDestinationV1, copy: string, restoredAt: string) {
    return { mark: POSTGRES_COPY_MARK, environmentId: destination.environmentId, service: destination.service,
        database: destination.database, copy, restoredAt };
}
function markReplacedDatabase(destination: DeploymentRestoreDatabaseDestinationV1) {
    return sql(destination, `COMMENT ON DATABASE ${identifier(destination.recoveryDatabase)} IS ${
        literal(JSON.stringify(readCopyMark(destination, destination.recoveryDatabase, new Date().toISOString())))}`);
}
const POSTGRES_COPIES_SQL = `SELECT COALESCE(pg_catalog.json_agg(pg_catalog.json_build_object('name', datname, 'mark', mark)), '[]'::json)
    FROM (SELECT datname, pg_catalog.shobj_description(oid, 'pg_database') AS mark FROM pg_catalog.pg_database) AS described
    WHERE mark LIKE '{"mark":"${POSTGRES_COPY_MARK}"%'`;

/** The copies behind a volume, newest first: what its restore replaced, what that one replaced, and so on. */
export function readEarlierRestoreCopiesV1(name: string, replaced: Readonly<Record<string, DeploymentRestoreCopyV1>>): DeploymentRestoreCopyV1[] {
    const copies: DeploymentRestoreCopyV1[] = [];
    for (let next = replaced[name]; next && next.name !== name && !copies.includes(next); next = replaced[next.name]) copies.push(next);
    return copies;
}

type DeploymentRestoreCopiedDestinationV1 = DeploymentRestoreDatabaseDestinationV1 | DeploymentRestoreVolumeDestinationV1;
/** The one answer to "what did earlier restores of this data leave?", newest first. */
async function readEarlierCopies(destination: DeploymentRestoreCopiedDestinationV1, execute: NativeExecute): Promise<DeploymentRestoreCopyV1[]> {
    const observed = completed(await execute(destination.adapter === 'volume-v1' ? { kind: 'replacedVolumes' } : sql(destination, POSTGRES_COPIES_SQL)));
    if (observed.stdoutTruncated) refuse('outcome_unknown');
    const answer: unknown = readResticNativeJsonV1(observed.stdout);
    if (destination.adapter === 'volume-v1') {
        if (!isRecord(answer)) return refuse('outcome_unknown');
        return readEarlierRestoreCopiesV1(destination.currentVolume, Object.fromEntries(Object.entries(answer).flatMap(([name, copy]) =>
            isRecord(copy) && typeof copy.name === 'string' && typeof copy.restoredAt === 'string'
                ? [[name, { name: copy.name, restoredAt: copy.restoredAt, ...(copy.external === true ? { external: true as const } : {}) }]] : [])));
    }
    if (!Array.isArray(answer)) return refuse('outcome_unknown');
    return answer.flatMap((row: unknown) => {
        // The serving database is never a copy, whatever comment a restored file gave it.
        if (!isRecord(row) || typeof row.name !== 'string' || typeof row.mark !== 'string' || row.name === destination.database) return [];
        let mark: unknown;
        try { mark = JSON.parse(row.mark); } catch { return []; }
        // Somebody else's comment, another database's copy, or a copy renamed by hand is not this one's.
        return isRecord(mark) && typeof mark.restoredAt === 'string' && sameStrictJsonValue(mark, readCopyMark(destination, row.name, mark.restoredAt))
            ? [{ name: row.name, restoredAt: mark.restoredAt }] : [];
    }).sort((left, right) => right.restoredAt.localeCompare(left.restoredAt));
}

function rename(destination: DeploymentRestoreDatabaseDestinationV1, from: string, to: string) {
    return sql(destination, `ALTER DATABASE ${identifier(from)} RENAME TO ${identifier(to)}`);
}
function sameMembers(left: readonly string[], right: readonly string[]) {
    const leftSet = new Set(left), rightSet = new Set(right);
    return leftSet.size === rightSet.size && [...leftSet].every(member => rightSet.has(member));
}
function sameMysqlMetadata(left: DeploymentMysqlBackupMetadataV1 | undefined, right: DeploymentMysqlBackupMetadataV1 | undefined) {
    if (!left || !right) return left === right;
    return left.family === right.family && left.version === right.version && left.imageConfigDigest === right.imageConfigDigest
        && Object.entries(left.objects).every(([kind, members]) => sameMembers(members, right.objects[kind as keyof typeof right.objects]));
}
function sameSource(left: RestoreCapture['source'], right: RestoreCapture['source']) {
    if (left.kind === 'upload' || right.kind === 'upload') return left.kind === 'upload' && right.kind === 'upload'
        && left.transferId === right.transferId && left.sizeBytes === right.sizeBytes && left.sha256 === right.sha256;
    if (left.schemaVersion === 2 || right.schemaVersion === 2) {
        if (left.schemaVersion !== 2 || right.schemaVersion !== 2
            || !sameStrictJsonValue(left.postgresScope, right.postgresScope)) return false;
    } else if (!sameMysqlMetadata(left.mysql, right.mysql)) return false;
    return left.environmentId === right.environmentId && left.sourceId === right.sourceId && left.kind === right.kind
        && left.configRevision === right.configRevision && left.repositoryId === right.repositoryId
        && left.snapshot.snapshotId === right.snapshot.snapshotId && left.snapshot.treeId === right.snapshot.treeId
        && left.snapshot.hostname === right.snapshot.hostname && left.snapshot.time === right.snapshot.time
        && sameMembers(left.snapshot.tags, right.snapshot.tags)
        && left.producerChecksumSha256 === right.producerChecksumSha256 && left.totalBytesProcessed === right.totalBytesProcessed
        && left.totalFilesProcessed === right.totalFilesProcessed && left.snapshot.paths.length === right.snapshot.paths.length
        && left.snapshot.paths.every((path, index) => path === right.snapshot.paths[index]);
}
function sameDestination(left: DeploymentRestoreDestinationV1, right: DeploymentRestoreDestinationV1) {
    if (left.adapter === 'mysql-v1' || right.adapter === 'mysql-v1') {
        return left.adapter === 'mysql-v1' && right.adapter === 'mysql-v1'
            && left.environmentId === right.environmentId && left.revision === right.revision && left.service === right.service
            && left.database === right.database && left.family === right.family
            && left.targetName === right.targetName && left.volumeName === right.volumeName;
    }
    if (left.adapter === 'managed-postgres-v1' || right.adapter === 'managed-postgres-v1') {
        return left.adapter === 'managed-postgres-v1' && right.adapter === 'managed-postgres-v1'
            && left.environmentId === right.environmentId && left.revision === right.revision
            && left.service === right.service && left.targetLinkId === right.targetLinkId
            && left.database === right.database && left.hasMeaningfulData === right.hasMeaningfulData;
    }
    if (left.adapter === 'mongo-v1' || right.adapter === 'mongo-v1') {
        return left.adapter === 'mongo-v1' && right.adapter === 'mongo-v1'
            && left.environmentId === right.environmentId && left.revision === right.revision && left.service === right.service
            && left.database === right.database && left.hasMeaningfulData === right.hasMeaningfulData
            && sameMembers(left.writerServices, right.writerServices);
    }
    if (left.adapter === 'sqlite-v1' || right.adapter === 'sqlite-v1') {
        return left.adapter === 'sqlite-v1' && right.adapter === 'sqlite-v1'
            && left.environmentId === right.environmentId && left.revision === right.revision && left.service === right.service
            && left.path === right.path && left.stagingVolume === right.stagingVolume
            && left.hasMeaningfulData === right.hasMeaningfulData && sameMembers(left.writerServices, right.writerServices);
    }
    if (left.adapter === 'volume-v1' || right.adapter === 'volume-v1') {
        return left.adapter === 'volume-v1' && right.adapter === 'volume-v1'
            && left.environmentId === right.environmentId && left.revision === right.revision && left.service === right.service
            && left.volume === right.volume && left.currentVolume === right.currentVolume && left.stagingVolume === right.stagingVolume
            && left.hasMeaningfulData === right.hasMeaningfulData && sameMembers(left.writerServices, right.writerServices)
            && sameMembers(left.runningServices, right.runningServices);
    }
    return left.environmentId === right.environmentId && left.revision === right.revision && left.service === right.service
        && left.adapter === right.adapter && left.database === right.database && left.stagingDatabase === right.stagingDatabase
        && left.recoveryDatabase === right.recoveryDatabase && left.databaseExists === right.databaseExists
        && left.hasMeaningfulData === right.hasMeaningfulData && sameMembers(left.writerServices, right.writerServices);
}

/** Read exact native evidence from the selected repository, never "latest".
 * The host already admitted the source manifest; native repository bytes remain
 * an external boundary and must agree with that owned receipt. */
async function verifySource(input: RestoreCapture & Pick<DeploymentRestorePrepareInputV1, 'configuration'>) {
    const source = input.source;
    if (source.kind === 'upload') return undefined;
    if (!input.access) return refuse('backup_required');
    await verifyDeploymentBackupV1({ environmentId: source.environmentId, configRevision: source.configRevision,
        manifest: source, access: input.access, signal: input.signal, level: 'manifestReadBack',
        ...(input.configuration ? { destinationRef: input.configuration.destinationRef } : {}), execute: async request => {
            const result = await input.execute({ kind: 'restic', request });
            if (result.kind !== 'completed') return refuse('outcome_unknown');
            return result;
        } });
    return source.snapshot.paths[0]!;
}

/** Whether this run saves exactly what the restore replaces. It is made while confirming, once the app has stopped: a copy
 * made at the check would miss everything the app wrote until then. */
function savesReplacedData(destination: DeploymentRestoreDestinationV1, backup: DeploymentBackupRunInputV1 | undefined): backup is DeploymentBackupRunInputV1 {
    return backup?.environmentId === destination.environmentId && backup.configuration.sources.some(source => replacedSource(destination, source));
}
function replacedSource(destination: DeploymentRestoreDestinationV1, source: DeploymentBackupSourceV1): boolean {
    return source.service === destination.service && (destination.adapter === 'volume-v1'
        ? source.kind === 'volume' && source.volume === destination.volume
        : source.kind === 'dump' && (destination.adapter !== 'managed-postgres-v1' || source.managedTargetLinkId === destination.targetLinkId));
}

export async function prepareDeploymentRestoreV1(input: DeploymentRestorePrepareInputV1): Promise<DeploymentRestorePrepareReceiptV1> {
    const steps = restoreSteps(input);
    steps.record('safety', 'running');
    try {
        cancelled(input.signal);
        const { destination } = input;
        if (destination.adapter === 'mysql-v1') {
            if (input.sourceFormat !== 'mysqlSql' || input.source.kind !== 'dump'
                || input.source.schemaVersion !== 1 || input.source.mysql?.family !== destination.family) refuse('unsupported_action');
        } else if (destination.adapter === 'managed-postgres-v1') {
            if (input.sourceFormat !== 'postgresCustom' || input.source.kind !== 'dump'
                || !input.source.producerChecksumSha256) refuse('unsupported_action');
        } else if (destination.adapter === 'mongo-v1') {
            if (input.sourceFormat !== 'mongoArchive' || input.source.kind !== 'dump'
                || !input.source.producerChecksumSha256) refuse('unsupported_action');
        } else if (destination.adapter === 'sqlite-v1') {
            if (input.sourceFormat !== 'sqlite' || input.source.kind !== 'upload' && input.source.kind !== 'dump') refuse('unsupported_action');
        } else if (destination.adapter === 'volume-v1') {
            if (input.source.kind === 'upload' ? input.sourceFormat !== 'volumeTar'
                : input.source.kind !== 'volume' || input.sourceFormat !== 'volume') refuse('unsupported_action');
            if (destination.currentVolume === destination.stagingVolume) refuse('stale_input');
        } else {
        if (destination.adapter !== 'postgres-v1' || (input.source.kind === 'upload'
            ? input.sourceFormat !== 'postgresCustom' && input.sourceFormat !== 'postgresSql'
            : input.source.kind !== 'dump' || input.sourceFormat !== 'postgresCustom')) refuse('unsupported_action');
        if (new Set([destination.database, destination.stagingDatabase, destination.recoveryDatabase]).size !== 3) refuse('stale_input');
        }
        // A managed database opens the place for its copy only when it is confirmed.
        if (destination.hasMeaningfulData && destination.adapter !== 'managed-postgres-v1'
            && !savesReplacedData(destination, input.safetyBackup)) refuse('backup_required');
        await verifySource(input);
        // Staging validates the source before writers stop; its failure is the check's own.
        if (destination.adapter === 'sqlite-v1' && input.source.kind !== 'upload')
            completed(await input.execute({ kind: 'sqliteStage', destination, source: input.source, operationId: input.operationId }));
        let earlierCopies: readonly DeploymentRestoreCopyV1[] = [];
        // Only an app that runs again ends them, so without one there is nothing to announce.
        if (input.removeEarlierCopies && (destination.adapter === 'volume-v1' && destination.runningServices.length
            || destination.adapter === 'postgres-v1' && destination.databaseExists && destination.writerServices.length)) {
            // Copies that can't be read now aren't announced, so they stay; the result names them.
            earlierCopies = await readEarlierCopies(destination, input.execute).catch(() => []);
        }
        const removable = earlierCopies.filter(copy => !copy.external);
        steps.record('safety', 'skipped');
        return { kind: 'prepared', operationId: input.operationId, source: input.source, sourceFormat: input.sourceFormat, destination,
            ...(removable.length ? { earlierCopies: removable } : {}), steps: steps.snapshot() };
    } catch (error) {
        steps.failRunning();
        // Keep the child backup's exact recovery evidence alongside its failed phase.
        const details = error && typeof error === 'object' && 'details' in error && error.details
            && typeof error.details === 'object' ? error.details : {};
        throw Object.assign(error instanceof Error ? error : new Error(codeOf(error)), {
            details: { ...details, steps: steps.snapshot() },
        });
    }
}

/** Invoked inside a fresh host admission. Source/target authority, target revision
 * CAS and credential acquisition are the host owners' work, once at that boundary.
 * This exact receipt comparison prevents substitution; it is not a phase authority loop. */
export async function confirmDeploymentRestoreV1(input: DeploymentRestoreConfirmInputV1): Promise<DeploymentRestoreResultV1> {
    const { destination, prepare } = input;
    const steps = restoreSteps(input, prepare.steps);
    if (!sameSource(input.source, prepare.source) || input.sourceFormat !== prepare.sourceFormat
        || !sameDestination(destination, prepare.destination)) refuse('stale_input');
    const replacedBackup = input.safetyBackup;
    if (destination.hasMeaningfulData && !savesReplacedData(destination, replacedBackup)) refuse('backup_required');
    let safetyBackup: DeploymentBackupRunResultV1 | undefined;
    const saveReplacedData = async () => {
        if (!destination.hasMeaningfulData || !replacedBackup) { steps.record('safety', 'skipped'); return; }
        safetyBackup = await steps.run('safety', () => runDeploymentBackupV1({ ...replacedBackup, signal: input.signal,
            requiresSource: source => replacedSource(destination, source) }));
    };
    let integrity: DeploymentRestoreIntegrityUnavailableV1 | undefined;
    const result = (...[kind, nextAction, code, error]:
        | [kind: 'notActivated', nextAction: RestoreNotActivatedNextAction, code?: RestoreFailureCode | undefined, error?: unknown]
        | [kind: Exclude<DeploymentRestoreResultV1['kind'], 'notActivated'>,
            nextAction: Exclude<DeploymentRestoreResultV1, { kind: 'restored' | 'notActivated' }>['nextAction'],
            code?: RestoreFailureCode | undefined, error?: unknown]): DeploymentRestoreResultV1 => {
        const { nativeFailure, missingServices } = readDeploymentBackupMaintenanceFailureEvidenceV1(error) ?? {};
        const evidence = { source: prepare.source, destination, steps: steps.snapshot(),
            ...(error === undefined ? {} : { failureCause: projectActionFailureCauseV1(error, 'restore') }),
            ...(nativeFailure ? { nativeFailure } : {}), ...(missingServices ? { missingServices } : {}), ...readRunningService(error),
            ...(safetyBackup ? { safetyBackup } : {}), ...(code ? { code } : {}) };
        if (kind === 'notActivated') return { ...evidence, kind, verified: false, nextAction };
        return kind === 'restored' ? integrity
            ? { ...evidence, kind, verified: false, nextAction: integrity.nextAction, integrity }
            : { ...evidence, kind, verified: true, nextAction: 'none' }
            : { ...evidence, kind, verified: false, nextAction };
    };
    const execute = async (request: DeploymentRestoreNativeRequestV1) => {
        cancelled(input.signal);
        return input.execute(request);
    };
    /** Starts what was stopped for the restore. The service that holds the data is judged by its own health afterwards. */
    const startApp = (services: readonly string[]) => steps.run('start', async () => {
        const started = await execute({ kind: 'writers', operation: 'start', services });
        if (started.kind !== 'outcome_unknown') completed(started);
    });
    const observeNotStarted = async (copied: Readonly<{ service: string; writerServices: readonly string[] }>) => {
        const names: string[] = [];
        for (const name of copied.writerServices) {
            if (name === copied.service) continue;
            // The data is restored by now: neither this look nor a Stop during it may undo that.
            const observed = await execute({ kind: 'health', service: name }).catch(() => null);
            if (observed?.kind !== 'health' || observed.status === 'unhealthy' || observed.status === 'unknown') names.push(name);
        }
        return names;
    };
    /** The app that uses the restored data runs. A service without a health check doesn't count. */
    const appServes = async (copied: DeploymentRestoreCopiedDestinationV1) => {
        if (!steps.snapshot().some(step => step.id === 'health' && step.status === 'completed')) return false;
        if (copied.adapter === 'volume-v1') return true;
        for (const name of copied.writerServices) {
            const observed = await execute({ kind: 'health', service: name });
            if (observed.kind !== 'health' || observed.status !== 'healthy') return false;
        }
        return copied.writerServices.length > 0;
    };
    /** The restore is settled here: an earlier copy that stays is named beside its result, never instead of it. */
    const settleCopies = async (outcome: DeploymentRestoreResultV1, copied: DeploymentRestoreCopiedDestinationV1): Promise<DeploymentRestoreResultV1> => {
        if (outcome.kind !== 'restored') return outcome;
        const name = copied.adapter === 'volume-v1' ? copied.currentVolume : copied.recoveryDatabase;
        const kept = { ...outcome, replacedCopy: { name } };
        let names: readonly string[] = [];
        try {
            if (copied.adapter === 'postgres-v1') completed(await execute(markReplacedDatabase(copied)));
            const copies = (await readEarlierCopies(copied, execute)).filter(copy => copy.name !== name);
            names = copies.map(copy => copy.name);
            const announced = copies.filter(copy => prepare.earlierCopies?.some(item => item.name === copy.name));
            if (announced.length && await appServes(copied)) {
                // Oldest first: the others keep naming what is left when one can't be removed.
                for (const copy of announced.reverse()) {
                    completed(await execute(copied.adapter === 'volume-v1' ? { kind: 'removeVolume', physicalName: copy.name }
                        : sql(copied, `DROP DATABASE ${identifier(copy.name)}`)));
                    names = names.filter(item => item !== copy.name);
                }
            }
            return names.length ? { ...kept, earlierCopies: { names } } : kept;
        } catch (error) {
            return { ...kept, earlierCopies: { names, failureCause: projectActionFailureCauseV1(error, 'restore.removeEarlierCopies') } };
        }
    };
    if (destination.adapter === 'mysql-v1') {
        const { source, access } = input;
        if (!access || source.kind !== 'dump' || source.schemaVersion !== 1 || !source.mysql || !source.producerChecksumSha256) return refuse('backup_required');
        const metadata = source.mysql;
        const producer = buildResticRequestV1({ access, environmentId: source.environmentId,
            command: { kind: 'dump', snapshotId: source.snapshot.snapshotId, path: source.snapshot.paths[0]! } });
        const expectedPayload = { checksumSha256: source.producerChecksumSha256, bytes: source.totalBytesProcessed };
        try {
            await steps.run('restore', async () => completed(await execute({ kind: 'mysqlFresh', operation: 'restore',
                destination, operationId: prepare.operationId, producer, metadata, expectedPayload })));
            steps.record('health', 'completed');
            return result('restored', 'none');
        } catch (error) {
            return result('notActivated', 'retryFreshDatabaseRestore', codeOf(error), error);
        }
    }
    if (destination.adapter === 'managed-postgres-v1') {
        const { source, access } = input;
        if (!access || source.kind !== 'dump' || !source.producerChecksumSha256) return refuse('backup_required');
        let restoreAttempted = false;
        let changedAccess: Pick<DeploymentRestoreResultV1, 'accessNotRestored'> = {};
        return input.runProtectedStage(async () => {
            try {
                const path = await verifySource(input);
                steps.record('stop', 'skipped');
                const producer = buildResticRequestV1({ access, environmentId: source.environmentId,
                    command: { kind: 'dump', snapshotId: source.snapshot.snapshotId, path: path ?? refuse('backup_integrity_failed') } });
                await saveReplacedData();
                cancelled(input.signal);
                restoreAttempted = true;
                await steps.run('restore', async () => {
                    const native = await execute({ kind: 'managedPostgresRestore', destination, producer });
                    if ('accessNotRestored' in native && native.accessNotRestored) changedAccess = { accessNotRestored: native.accessNotRestored };
                    if (native.kind === 'interrupted') {
                        if (!native.databaseUnchanged) throw native.error;
                        restoreAttempted = false;
                        throw createActionExecuteFailureError({ ok: false, errorCode: 'restore_failed', error: 'restore_failed',
                            failureCause: projectActionFailureCauseV1(native.error, 'restore') });
                    }
                    const restored = completed(native);
                    if (restored.producer?.exitCode !== 0
                        || restored.producer.checksumSha256 !== source.producerChecksumSha256
                        || restored.producer.bytes !== source.totalBytesProcessed) refuse('backup_integrity_failed');
                });
                steps.record('start', 'skipped');
                // In-place pg_restore cleans only objects named in the archive; objects created after it stay.
                steps.record('health', 'skipped');
                return changedAccess.accessNotRestored?.length
                    ? { ...result('recoveryRequired', 'inspectManagedDatabase', 'restore_snapshot_incomplete'), ...changedAccess }
                    : result('restored', 'none');
            } catch (error) {
                steps.failRunning();
                return restoreAttempted
                    ? { ...result('recoveryRequired', 'checkServiceHealth', codeOf(error), error), ...changedAccess }
                    : result('notActivated', 'none', codeOf(error), error);
            }
        });
    }
    if (destination.adapter === 'mongo-v1') {
        const { source, access } = input;
        if (!access || source.kind !== 'dump' || !source.producerChecksumSha256) return refuse('backup_required');
        let restoreAttempted = false;
        return input.runProtectedStage(async () => {
            let writersStopped = false;
            const control = async (operation: 'stop' | 'start') => {
                if (!destination.writerServices.length) { steps.record(operation, 'skipped'); return; }
                if (operation === 'stop') writersStopped = true;
                await steps.run(operation, async () => completed(await execute({ kind: 'writers', operation,
                    services: destination.writerServices })));
                if (operation === 'start') writersStopped = false;
            };
            try {
                const path = await verifySource(input);
                await control('stop');
                await saveReplacedData();
                cancelled(input.signal);
                restoreAttempted = true;
                const producer = buildResticRequestV1({ access, environmentId: source.environmentId,
                    command: { kind: 'dump', snapshotId: source.snapshot.snapshotId, path: path ?? refuse('backup_integrity_failed') } });
                await steps.run('restore', async () => {
                    const restored = completed(await execute({ kind: 'mongoRestore', destination, producer }));
                    if (restored.producer?.exitCode !== 0
                        || restored.producer.checksumSha256 !== source.producerChecksumSha256
                        || restored.producer.bytes !== source.totalBytesProcessed) refuse('backup_integrity_failed');
                });
                if (writersStopped) { writersStopped = false; await startApp(destination.writerServices); }
                else steps.record('start', 'skipped');
                const notStarted = await steps.health(() => execute({ kind: 'health', service: destination.service }), () => observeNotStarted(destination));
                return { ...result('restored', 'none'), ...notStarted };
            } catch (error) {
                steps.failRunning();
                if (writersStopped && !input.signal.aborted) {
                    try { await control('start'); }
                    catch (restartError) {
                        if (!restoreAttempted) return result('notActivated', 'checkServiceHealth', codeOf(error), error);
                        return result('recoveryRequired', 'checkServiceHealth', codeOf(restartError), restartError);
                    }
                }
                return restoreAttempted
                    ? result('recoveryRequired', 'checkServiceHealth', codeOf(error), error)
                    : result('notActivated', writersStopped ? 'checkServiceHealth' : 'none', codeOf(error), error);
            }
        });
    }
    if (destination.adapter === 'sqlite-v1') {
        let activationAttempted = false;
        const activate = async () => {
            let writersStopped = false;
            let recoveryReady = false;
            const control = async (operation: 'stop' | 'start') => {
                if (!destination.writerServices.length) { steps.record(operation, 'skipped'); return; }
                if (operation === 'stop') writersStopped = true;
                await steps.run(operation, async () => completed(await execute({ kind: 'writers', operation,
                    services: destination.writerServices })));
                if (operation === 'start') writersStopped = false;
            };
            const health = () => execute({ kind: 'health', service: destination.service });
            const restarted = destination.writerServices.includes(destination.service);
            try {
                await control('stop');
                await saveReplacedData();
                if (destination.hasMeaningfulData) {
                    completed(await execute({ kind: 'sqlite', operation: 'snapshotRecovery', destination, operationId: prepare.operationId }));
                    recoveryReady = true;
                } else {
                    // The app may have created its database until it stopped. That data has no copy, so it stays.
                    completed(await execute({ kind: 'sqlite', operation: 'requireAbsent', destination, operationId: prepare.operationId }));
                }
                cancelled(input.signal);
                activationAttempted = true;
                await steps.run('restore', async () => completed(await execute({ kind: 'sqlite', operation: 'activate', destination, operationId: prepare.operationId })));
                if (writersStopped) { writersStopped = false; await startApp(destination.writerServices); }
                else steps.record('start', 'skipped');
                if (!restarted) steps.record('health', 'skipped');
                const notStarted = restarted ? await steps.health(health, () => observeNotStarted(destination))
                    : steps.nameNotStarted(await observeNotStarted(destination));
                return { ...result('restored', 'none'), ...notStarted };
            } catch (error) {
                steps.failRunning();
                if (activationAttempted && recoveryReady && !input.signal.aborted) {
                    try {
                        // A lost resume acknowledgement may leave some writers live.
                        await control('stop');
                        completed(await execute({ kind: 'sqlite', operation: 'recover', destination, operationId: prepare.operationId }));
                        await control('start');
                        if (restarted) readServing(await health());
                        return result('rolledBack', 'none', codeOf(error), error);
                    } catch (recoveryError) {
                        return result('recoveryRequired', 'inspectStagingDatabase', codeOf(recoveryError), recoveryError);
                    }
                }
                if (writersStopped && !input.signal.aborted) {
                    try { await control('start'); }
                    catch (restartError) {
                        if (!activationAttempted) return result('notActivated', 'checkServiceHealth', codeOf(error), error);
                        return result('recoveryRequired', 'checkServiceHealth', codeOf(restartError), restartError);
                    }
                }
                return activationAttempted
                    ? result('recoveryRequired', 'inspectStagingDatabase', codeOf(error), error)
                    : result('notActivated', writersStopped ? 'checkServiceHealth' : 'none', codeOf(error), error);
            }
        };
        try {
            completed(await execute({ kind: 'sqlite', operation: 'admitStage', destination, operationId: prepare.operationId }));
            return await input.runProtectedStage(activate);
        } catch (error) {
            steps.failRunning();
            return activationAttempted
                ? result('recoveryRequired', 'inspectStagingDatabase', codeOf(error), error)
                : result('notActivated', 'none', codeOf(error), error);
        }
    }

    if (destination.adapter === 'volume-v1') {
        let switchAttempted = false;
        try {
            await verifySource(input);
            const source = input.source;
            await steps.run('restore', async () => completed(await execute(source.kind === 'upload'
                ? { kind: 'volumeArchive', mode: 'extract', source, destination }
                : { kind: 'stageVolume', destination, request: buildResticRequestV1({ environmentId: source.environmentId,
                    access: input.access ?? refuse('backup_required'), command: { kind: 'restoreVolume', snapshotId: source.snapshot.snapshotId } }) })));
            return await input.runProtectedStage(async () => {
                try {
                    await steps.run('stop', async () => completed(await execute({ kind: 'writers', operation: 'stop', services: destination.writerServices })));
                    await saveReplacedData();
                    cancelled(input.signal);
                    switchAttempted = true;
                    const health = await steps.run('start', () => execute({ kind: 'switchVolume', destination, physicalName: destination.stagingVolume }));
                    // Nothing ran, so nothing read the restored volume.
                    steps.record('health', destination.runningServices.length ? readServing(health) : 'skipped');
                    const notStarted = steps.nameNotStarted(readNotStarted(health));
                    return await settleCopies({ ...result('restored', 'none'), ...notStarted }, destination);
                } catch (error) {
                    if (switchAttempted) {
                        const replacedCopy = { name: destination.stagingVolume };
                        try {
                            const recovered = await execute({ kind: 'switchVolume', destination, physicalName: destination.currentVolume });
                            readServing(recovered);
                            return { ...result('rolledBack', 'checkServiceHealth', codeOf(error), error), replacedCopy };
                        } catch {
                            // Undo did not verify. Keep the activation's first cause
                            // with the recovery action instead of replacing it with undo's failure.
                        }
                        return { ...result('recoveryRequired', 'restorePreviousVolume', codeOf(error), error), replacedCopy };
                    }
                    if (input.signal.aborted) return result('notActivated', 'checkServiceHealth', codeOf(error), error);
                    try {
                        await steps.run('start', async () => completed(await execute({ kind: 'writers', operation: 'start',
                            services: destination.writerServices })));
                    } catch {
                        return result('notActivated', 'checkServiceHealth', codeOf(error), error);
                    }
                    return result('notActivated', 'none', codeOf(error), error);
                }
            });
        } catch (error) {
            steps.failRunning();
            return switchAttempted
                ? result('recoveryRequired', 'restorePreviousVolume', codeOf(error), error)
                : result('notActivated', 'none', codeOf(error), error);
        }
    }
    let writersStopped = false;
    let incumbentUnchanged = false;
    let accessNotRestored: readonly string[] = [];
    /** The restored data the app ran on, once it is taken out of the app's way again. */
    let undoneCopy: Pick<DeploymentRestoreResultV1, 'replacedCopy'> = {};
    const observeNames = async () => {
        const observed = completed(await execute(sql(destination, `SELECT COALESCE(json_agg(datname), '[]'::json) FROM pg_database WHERE datname IN (${[
            destination.database, destination.stagingDatabase, destination.recoveryDatabase].map(literal).join(',')})`)));
        if (observed.stdoutTruncated) refuse('outcome_unknown');
        const names: unknown = readResticNativeJsonV1(observed.stdout);
        if (!Array.isArray(names) || names.some(name => typeof name !== 'string')) return refuse('outcome_unknown');
        return { canonical: names.includes(destination.database), stage: names.includes(destination.stagingDatabase), old: names.includes(destination.recoveryDatabase) };
    };
    const undo = async (names: Awaited<ReturnType<typeof observeNames>>, code?: RestoreFailureCode, error?: unknown) => {
        const fullSwap = names.canonical && !names.stage && names.old === destination.databaseExists;
        const halfSwap = !names.canonical && names.stage && names.old && destination.databaseExists;
        if (fullSwap || halfSwap) {
            if (!writersStopped && destination.writerServices.length) {
                writersStopped = true;
                await steps.run('stop', async () => completed(await execute({ kind: 'writers', operation: 'stop', services: destination.writerServices })));
            }
            // Only a completed swap let the app write to the restored data.
            if (fullSwap) {
                completed(await execute(rename(destination, destination.database, destination.stagingDatabase)));
                undoneCopy = { replacedCopy: { name: destination.stagingDatabase } };
            }
            if (names.old) completed(await execute(rename(destination, destination.recoveryDatabase, destination.database)));
            return { ...result('rolledBack', 'checkServiceHealth', code, error), ...undoneCopy };
        }
        return names.canonical === destination.databaseExists && names.stage && !names.old
            ? result('notActivated', 'none', code, error)
            : result('outcome_unknown', 'observeDatabaseNames', code, error);
    };
    const recoveryFailure = (error: unknown) => {
        const code = codeOf(error);
        return { ...(code === 'outcome_unknown' ? result('outcome_unknown', 'observeDatabaseNames', code, error)
            : result('recoveryRequired', input.signal.aborted ? 'observeDatabaseNames' : 'restoreRecoveryDatabase', code, error)), ...undoneCopy };
    };
    const restartWriters = async (outcome: DeploymentRestoreResultV1): Promise<DeploymentRestoreResultV1> => {
        if (!writersStopped) return { ...outcome, steps: steps.snapshot() };
        if (input.signal.aborted) return outcome.kind === 'notActivated'
            ? { ...outcome, nextAction: 'checkServiceHealth', steps: steps.snapshot() }
            : { ...outcome, steps: steps.snapshot() };
        try { await steps.run('start', async () => completed(await execute({ kind: 'writers', operation: 'start', services: destination.writerServices }))); }
        catch (error) {
            return outcome.kind === 'notActivated'
                ? { ...outcome, nextAction: 'checkServiceHealth', steps: steps.snapshot(),
                    recoveryFailureCause: projectActionFailureCauseV1(error, 'restore.restartWriters') }
                : result('recoveryRequired', 'checkServiceHealth', codeOf(error), error);
        }
        return { ...outcome, steps: steps.snapshot() };
    };
    try {
        steps.record('restore', 'running');
        // A killed/force-stopped predecessor cannot execute recovery. A fresh
        // admission observes only these operation-owned names before any import.
        const names = await observeNames();
        incumbentUnchanged = names.canonical === destination.databaseExists && !names.old;
        const stagedBeforeActivation = names.stage && incumbentUnchanged;
        const activatedEmptyDestination = !destination.databaseExists && names.canonical && !names.stage && !names.old;
        if (names.old || stagedBeforeActivation || activatedEmptyDestination) return await input.runProtectedStage(async () => {
            steps.record('restore', 'failed');
            let recovered: DeploymentRestoreResultV1;
            // Stop may have landed just before the first rename. The incumbent
            // names are intact; resume only this restore's exact admitted writers.
            if (stagedBeforeActivation) writersStopped = destination.writerServices.length > 0;
            try { recovered = await undo(names); }
            catch (error) { recovered = recoveryFailure(error); }
            return restartWriters(recovered);
        });
        if (names.stage || names.canonical !== destination.databaseExists) {
            steps.record('restore', 'failed');
            return result('outcome_unknown', 'observeDatabaseNames');
        }
        const path = await verifySource(input);
        // PostgreSQL, rather than a SQL keyword filter, is the import authority.
        // Keep this nonprivileged owner after activation: promoting SECURITY
        // DEFINER objects to the administration user would promote dump code too.
        const role = destination.stagingDatabase;
        const password = globalThis.crypto.randomUUID().replaceAll('-', '') + globalThis.crypto.randomUUID().replaceAll('-', '');
        const environmentOverrides = { PGPASSWORD: password };
        const roleCommand = async (statement: string) => completed(await execute({ kind: 'service', mode: 'exec',
            service: destination.service, argv: ['psql', '-X', '-v', 'ON_ERROR_STOP=1', `--dbname=${postgresMaintenanceDatabase(destination.database)}`],
            stdin: statement, sensitiveValues: [password] }));
        const readAccess = async (database: string) => {
            const observed = completed(await execute({ ...service(destination, postgresSqlArgv(
                `--dbname=${formatPostgresDatabaseConninfo(database)}`, POSTGRES_DATABASE_ACCESS_SQL)),
                // Policy texts name tables by search path, and a database can have its own: read both databases with one.
                environmentOverrides: { PGOPTIONS: '-c search_path=pg_catalog' } }));
            const access = observed.stdoutTruncated ? undefined : readResticNativeJsonV1(observed.stdout);
            return isPostgresDatabaseAccess(access) ? { ...access, rights: readPostgresqlAccessRights(access.rights) } : refuse('outcome_unknown');
        };
        /**
         * The backup is restored without access rights: every login gets what it has in the replaced database. The settings
         * saved for that database, such as its `search_path`, are in no backup either.
         */
        const carryAccessOver = async (database: string, owner: string): Promise<readonly string[]> => {
            const before = await readAccess(destination.database);
            const administrators = new Set(before.roles.filter(entry => entry.administrator).map(entry => entry.name));
            // Owning a type alone never made a login an owner of the data.
            const owners = [...new Set(before.rights.flatMap(right => right.prefix || right.holder.startsWith('TYPE ') || !right.owner
                || administrators.has(right.owner) ? [] : [right.owner]))];
            const databaseOwner = before.rights.find(right => right.holder === 'DATABASE')?.owner;
            // One restored owner holds everything, so only the login that owned it all may act as that owner. Tables of
            // an extension don't count: an administrator has to install those.
            const successor = owners.find(name => name === databaseOwner)
                ?? (owners.length === 1 && !before.roles.some(entry => entry.administrator && entry.ownsTables) ? owners[0] : undefined);
            if (successor) completed(await execute(sql(destination,
                `GRANT ${identifier(owner)} TO ${successor}${before.version >= 160000 ? ' WITH INHERIT TRUE' : ''}`)));
            const settings = new Map(before.settings.map(entry => [applyDatabaseSetting(database, entry), entry]));
            const statements = [...postgresqlAccessRightChanges(before.rights, (await readAccess(database)).rights).statements, ...settings.keys()];
            // Each statement stands alone. PostgreSQL's code for a refused one follows its line number; a setting can span lines.
            const lines = statements.flatMap(statement => statement.split('\n').map(() => statement));
            const granted = statements.length ? completed(await execute({ ...service(destination, ['psql', '-X', '-q', '-v', 'VERBOSITY=verbose',
                `--dbname=${formatPostgresDatabaseConninfo(database)}`, '-f', '-']), stdin: statements.map(statement => `${statement};\n`).join('') })) : undefined;
            // The first code on a line says why; the rest of that line only fails after it.
            const codes = new Map([...(granted?.stderr ?? '').matchAll(/^psql:<stdin>:(\d+): \S+:\s+([0-9A-Z]{5}): /gmu)].reverse()
                .map(([, line, code]) => [lines[Number(line) - 1] ?? '', code!]));
            const after = await readAccess(database);
            const settingKey = ({ role, setting }: PostgresDatabaseSetting) => JSON.stringify([role, setting.split('=')[0]]);
            const carried = new Set(after.settings.map(settingKey));
            const actsAsOwner = new Set(after.roles.filter(entry => entry.actsAsOwner).map(entry => entry.name));
            return [...owners.filter(name => !actsAsOwner.has(name)).map(name => `${name}: no longer owns its tables, so it cannot change their structure`),
                ...postgresqlAccessNotReturned(before.rights, after.rights, codes),
                // Only the name: people keep keys in such settings, and this line goes into the receipt.
                ...[...settings].filter(([, entry]) => !carried.has(settingKey(entry))).map(([statement, { role, setting }]) =>
                    `${setting.split('=')[0]}, set for ${role === null ? 'this database' : `${role} in this database`}: ${codes.get(statement) ?? 'not permitted'}`)];
        };
        // PostgreSQL 16 lets a non-superuser create a database for an owner only
        // after it can SET ROLE to that owner. The grant runs one way: the native
        // actor may act as the restricted owner, and the owner gains nothing.
        // The owner belongs to no other role. It inherits because PostgreSQL 15 otherwise
        // refuses it the public schema of its own database, and with it the whole import.
        await roleCommand(`CREATE ROLE ${identifier(role)} LOGIN PASSWORD ${literal(password)} NOSUPERUSER INHERIT NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; GRANT ${identifier(role)} TO CURRENT_USER;`);
        const retireTemporaryLogin = () => roleCommand(`ALTER ROLE ${identifier(role)} NOLOGIN PASSWORD NULL;`);
        try {
            completed(await execute(service(destination, ['createdb',
                `--maintenance-db=${postgresMaintenanceDatabase(destination.database)}`, '--template=template0',
                `--owner=${role}`, '--', destination.stagingDatabase])));
            const completeStageImport = (result: DeploymentRestoreNativeResultV1) => completed(result,
                result.kind === 'completed' && result.exitCode !== 0
                    && /\bERROR:[ \t]+permission denied to create extension "amcheck"[ \t]*(?:\r?\n|$)/.test(result.stderr ?? '')
                    ? { phase: 'restore.import', errorClass: 'Error', errorCode: 'restore_failed', httpStatus: null,
                        nativeErrorReason: DEPLOYMENT_RESTORE_AMCHECK_CREATE_DENIED_V1 } : undefined);
            let preinstalledAmcheck = false;
            if (destination.databaseExists && input.sourceFormat === 'postgresCustom') {
                const installed = completed(await execute(service(destination,
                    buildPostgresAmcheckInstallationProbeArgv(destination.database))));
                if (installed.stdoutTruncated || !['t', 'f'].includes(installed.stdout.trim())) refuse('outcome_unknown');
                preinstalledAmcheck = installed.stdout.trim() === 't';
                if (preinstalledAmcheck) completeStageImport(await execute(service(destination, postgresSqlArgv(
                    `--dbname=${formatPostgresDatabaseConninfo(destination.stagingDatabase)}`,
                    'CREATE EXTENSION IF NOT EXISTS amcheck'))));
            }
            const authority = completed(await execute({ kind: 'service', mode: 'exec', service: destination.service,
                argv: ['psql', '-X', '-v', 'ON_ERROR_STOP=1', `--username=${role}`, `--dbname=${destination.stagingDatabase}`, '-At', '-c',
                    `SELECT current_user = ${literal(role)} AND ${postgresqlBoundedLoginAuthoritySql} FROM pg_catalog.pg_roles WHERE rolname = current_user`],
                environmentOverrides, sensitiveValues: [password] }));
            if (authority.stdout.trim() !== 't' || authority.stdoutTruncated) refuse('unsupported_action');
            const connectionArgs = [`--username=${role}`, `--dbname=${destination.stagingDatabase}`];
            const archiveArgs = ['--no-owner', '--no-acl', '--exit-on-error', '--single-transaction', ...connectionArgs];
            const argv = input.sourceFormat === 'postgresSql'
                ? ['psql', '-X', '-v', 'ON_ERROR_STOP=1', '--single-transaction', ...connectionArgs]
                : preinstalledAmcheck
                    ? ['sh', '-c', restorePostgresArchiveWithAmcheck, 'happier-postgres-stage', ...archiveArgs]
                    : ['pg_restore', '--clean', '--if-exists', ...archiveArgs];
            const consumer = { mode: 'exec' as const, service: destination.service, environmentOverrides, argv };
            const imported = await execute(input.source.kind === 'upload'
                ? { kind: 'restoreUpload', source: input.source, consumer }
                : { kind: 'restoreStream', producer: buildResticRequestV1({ environmentId: input.source.environmentId,
                    access: input.access ?? refuse('backup_required'), command: { kind: 'dump', snapshotId: input.source.snapshot.snapshotId,
                        path: path ?? refuse('backup_integrity_failed') } }), consumer });
            const restored = completeStageImport(imported);
            if (input.source.kind !== 'upload' && (restored.producer?.exitCode !== 0
                || restored.producer.checksumSha256 !== input.source.producerChecksumSha256
                || restored.producer.bytes !== input.source.totalBytesProcessed)) refuse('backup_integrity_failed');
            // The administration identity inherits the restored objects through the
            // grant above; functions retain the restricted owner, including on
            // later re-backup.
            if (destination.databaseExists) accessNotRestored = await carryAccessOver(destination.stagingDatabase, role);
        } catch (error) {
            // Keep the failed stage and its restricted owner for inspection.
            steps.failRunning();
            const outcome = result('notActivated', 'none', codeOf(error), error);
            if (!input.signal.aborted) {
                try { await retireTemporaryLogin(); }
                catch (cleanupError) {
                    return { ...outcome, recoveryFailureCause: projectActionFailureCauseV1(cleanupError, 'restore.retireTemporaryLogin') };
                }
            }
            return outcome;
        }
        await retireTemporaryLogin();
        const checkIntegrity = async (database: string) => {
            const checked = await execute({ kind: 'integrity', service: destination.service, database });
            if (checked.kind === 'unavailable') integrity = checked;
            else completed(checked);
        };
        await checkIntegrity(destination.stagingDatabase);
        return await input.runProtectedStage(async () => {
            let activationAttempted = false;
            let outcome: DeploymentRestoreResultV1;
            try {
                if (destination.writerServices.length) {
                    // A failed/unknown stop may have stopped some writers. Own their restart.
                    writersStopped = true;
                    await steps.run('stop', async () => completed(await execute({ kind: 'writers', operation: 'stop', services: destination.writerServices })));
                } else {
                    steps.record('stop', 'skipped');
                }
                await saveReplacedData();
                cancelled(input.signal);
                activationAttempted = true;
                incumbentUnchanged = false;
                if (destination.databaseExists) completed(await execute(rename(destination, destination.database, destination.recoveryDatabase)));
                completed(await execute(rename(destination, destination.stagingDatabase, destination.database)));
                await checkIntegrity(destination.database);
                steps.record('restore', 'completed');
                if (writersStopped) {
                    // A lost start acknowledgement may mean writers are already live;
                    // recovery must stop them again before renaming databases.
                    writersStopped = false;
                    await startApp(destination.writerServices);
                } else {
                    steps.record('start', 'skipped');
                }
                const notStarted = await steps.health(() => execute({ kind: 'health', service: destination.service }), () => observeNotStarted(destination));
                outcome = { ...result('restored', 'none'), ...notStarted, ...(accessNotRestored.length ? { accessNotRestored } : {}) };
            } catch (error) {
                steps.failRunning();
                const code = codeOf(error);
                outcome = result('notActivated', 'none', code, error);
                if (activationAttempted && !input.signal.aborted) {
                    // Unknown exit is not permission to replay a rename. Observe
                    // the exact operation-bound names, then undo only a proven swap.
                    try { outcome = await undo(await observeNames(), code, error); }
                    catch (recoveryError) { outcome = recoveryFailure(recoveryError); }
                } else if (activationAttempted) outcome = result('recoveryRequired', 'observeDatabaseNames', code, error);
            }
            const settled = await restartWriters(outcome);
            return destination.databaseExists ? settleCopies(settled, destination) : settled;
        });
    } catch (error) {
        steps.failRunning();
        return incumbentUnchanged
            ? result('notActivated', 'none', codeOf(error), error)
            : result('outcome_unknown', 'observeDatabaseNames', codeOf(error), error);
    }
}
