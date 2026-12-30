import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentPostgresBackupScopeV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { DeploymentBackupSnapshotV1Schema, DeploymentMysqlBackupMetadataV1Schema, readDeploymentBackupMaintenanceFailureEvidenceV1, type DeploymentBackupConfigurationV1, type DeploymentBackupSourceV1, type DeploymentEnvironmentContentV1, type DeploymentPreMigrationBackupV1, type DeploymentBackupRestoreCapture, type DeploymentBackupManifest, type DeploymentMysqlBackupMetadataV1 } from '@happier-dev/deployments/contracts/v1';

import { buildResticRequestV1, RESTIC_VOLUME_SOURCE_PATH_V1, type ResticAccessV1, type ResticCommandV1, type ResticRequestV1 } from '../backups/resticExecutor.js';
import { isResticVaultCredentialFailureV1, readResticBackupManifestV1, readResticBackupSummaryV1,
    readResticRepositoryConfigV1, readResticSnapshotsV1 } from '../backups/manifestV1.js';
import { backupOperationFailureV1, backupOperationStepV1, readBackupNativeFailureEvidenceV1, readBackDeploymentBackupManifestV1 } from '../backups/verificationV1.js';

/** Facts supplied by the canonical native execution adapter; dump bytes never cross this result. */
export type DeploymentBackupNativeResultV1 = Readonly<{ kind: 'outcome_unknown' }> | Readonly<{
    kind: 'completed'; exitCode: number; stdout: string; stdoutTruncated: boolean;
    /** Captured stderr has already crossed the admitted native owner's credential redactor. */
    stderr?: string; stderrTruncated?: boolean;
    producer?: Readonly<{ exitCode: number; checksumSha256: string }>;
    stdoutChecksumSha256?: string; stdoutBytes?: number;
    mysql?: DeploymentMysqlBackupMetadataV1;
    postgresScope?: DeploymentPostgresBackupScopeV1;
}>;
export type DeploymentBackupRunResultV1 = Readonly<{ kind: 'verified'; manifests: readonly DeploymentBackupManifest[];
    restoreCaptures?: readonly DeploymentBackupRestoreCapture[];
    /** Services left out because they weren't running; with any, this is not a full backup. */
    missingServices?: readonly string[] }>;
type CapturedData = NonNullable<NonNullable<DeploymentEnvironmentContentV1['template']>['data']>[number];
export type DeploymentBackupRunInputV1 = Readonly<{
    environmentId: string; configuration: DeploymentBackupConfigurationV1; data?: readonly CapturedData[];
    access: ResticAccessV1; signal: AbortSignal;
    /** The admitted host publishes this run's outcome, including safety/pre-migration runs. */
    onSettled?(outcome: 'succeeded' | 'failed' | 'outcome_unknown' | 'cancelled', configRevision: number, failureCode?: string,
        missingServices?: readonly string[]): Promise<void>;
    /** The source this copy exists for (the data a restore replaces). Any other source whose service isn't running is
     * left out and named; without this one there is no safety copy, so the run fails. */
    requiresSource?(source: DeploymentBackupSourceV1): boolean;
    /** Exact database resolved by the admitted native producer, never a binding key. */
    restoreTargets?: readonly DeploymentBackupRestoreCapture['target'][];
    /** The pre-migration caller binds this completion to its existing receipt CAS.
     * A verified backup is not returned until its recovery capture is retained. */
    preMigrationBackup?: Readonly<Pick<DeploymentPreMigrationBackupV1, 'sourceFormat' | 'target'> & {
        writeCapture(capture: DeploymentPreMigrationBackupV1): Promise<void>;
    }>;
    /** ONE retained native capture of ONE prepared phase. The host releases it only after this whole call settles.
     * It retains template/binding facts privately, resolves declaration keys at their owner, and owns producer argv,
     * stream/checksum/terminal custody. Never rematerialize secrets or consume a single-use attachment per step. */
    execute: (request: ResticRequestV1, source?: DeploymentBackupSourceV1) => Promise<DeploymentBackupNativeResultV1>;
}>;
type FailureCode = 'backup_failed' | 'backup_integrity_failed' | 'outcome_unknown' | 'cancelled' | 'unsupported_action' | 'backup_source_not_running';
type SnapshotEvidence = Readonly<{ environmentId: string; sourceId: string; configRevision: number; repositoryId: string; snapshotId: string }>;
function refuse(code: FailureCode, step?: string): never { throw Object.assign(createActionExecuteFailureError({ ok: false, errorCode: code, error: code }), { ...(step ? { step } : {}) }); }
function failureCode(error: unknown): string {
    if (error && typeof error === 'object' && 'code' in error) {
        const code = error.code;
        if (typeof code === 'string') return code;
    }
    return 'outcome_unknown';
}

/** Canonical producer filenames also identify the supported legacy dump format. */
export function deploymentBackupDumpFilenameV1(adapter: NonNullable<CapturedData['logicalBackup']>['adapter'], service: string): string {
    return `${service}.${{ 'postgres-v1': 'dump', 'mysql-v1': 'sql', 'mongo-v1': 'archive.gz', 'sqlite-v1': 'sqlite' }[adapter]}`;
}

/** Current config/data have already crossed admission/storage decoding. This owner trusts that capture, not caller revisions/subsets.
 * Native JSON and raw-stream checksum facts are normalized here; verified is returned only after exact payload read-back.
 * Public Action activation additionally requires the real P30/P42 adapter. This function is not a second process runner. */
export async function runDeploymentBackupV1(input: DeploymentBackupRunInputV1): Promise<DeploymentBackupRunResultV1> {
    let result: DeploymentBackupRunResultV1;
    try { result = await executeDeploymentBackup(input); }
    catch (error) {
        const code = failureCode(error);
        if (code === 'outcome_unknown' || code === 'cancelled') await input.onSettled?.(code, input.configuration.configRevision);
        else {
            const missing = readDeploymentBackupMaintenanceFailureEvidenceV1(error)?.missingServices;
            await input.onSettled?.('failed', input.configuration.configRevision, code, ...(missing ? [missing] : []));
        }
        throw error;
    }
    if (result.missingServices) await input.onSettled?.('succeeded', input.configuration.configRevision, undefined, result.missingServices);
    else await input.onSettled?.('succeeded', input.configuration.configRevision);
    return result;
}

async function executeDeploymentBackup(input: DeploymentBackupRunInputV1): Promise<DeploymentBackupRunResultV1> {
    const manifests: DeploymentBackupManifest[] = [], snapshots: SnapshotEvidence[] = [];
    const restoreCaptures: DeploymentBackupRestoreCapture[] = [];
    let missingServices: string[] = [];
    const repository = { repository: input.access.repository, ...(input.access.s3 ? { s3: input.access.s3 } : {}) };
    const checkCancelled = () => { if (input.signal.aborted) refuse('cancelled', 'backup'); };
    const { destinationRef } = input.configuration;
    const execute = async (command: ResticCommandV1, step: string, source?: DeploymentBackupSourceV1) => {
        const result = await backupOperationStepV1(command.kind, async () => {
            checkCancelled();
            const native = await input.execute(buildResticRequestV1({ environmentId: input.environmentId, access: input.access, command }), source);
            if (native.kind === 'outcome_unknown') return refuse('outcome_unknown');
            return native;
        });
        if (isResticVaultCredentialFailureV1(result.exitCode, destinationRef)) {
            return backupOperationFailureV1('backup_vault_recovery_required', step, readBackupNativeFailureEvidenceV1(result));
        }
        return result;
    };
    try {
        checkCancelled();
        const recording = input.preMigrationBackup;
        const recordingData = recording && input.data?.find(row => row.service === recording.target.service);
        if (recording && (recordingData?.logicalBackup?.adapter !== 'postgres-v1'
            || input.configuration.sources.filter(source => source.kind === 'dump' && source.service === recording.target.service).length !== 1)) {
            return refuse('unsupported_action');
        }
        const recipes = input.configuration.sources.map(source => {
            if (source.kind === 'volume') return { source, filename: undefined, data: undefined };
            const data = input.data?.find(row => row.service === source.service);
            if (source.kind !== 'dump' || !data?.logicalBackup || source.service !== data.service) return refuse('unsupported_action');
            const adapter = data.logicalBackup.adapter;
            if (adapter === 'sqlite-v1' && !data.logicalBackup.path) return refuse('unsupported_action');
            return { source, data, filename: deploymentBackupDumpFilenameV1(adapter, source.service) };
        });
        const configResult = await execute({ kind: 'config' }, 'repository');
        // Saving the setup proves or creates the repository. A run never creates one: a new, empty repository in place
        // of one that is gone (an unmounted disk) would report a complete backup while every earlier one is lost.
        const { repositoryId } = await backupOperationStepV1('repository', () =>
            readResticRepositoryConfigV1(configResult.stdout, configResult.exitCode, configResult.stdoutTruncated), configResult);
        for (const { source, filename, data } of recipes) {
            let backup: Awaited<ReturnType<typeof execute>>;
            try {
                backup = await execute(source.kind === 'volume'
                    ? { kind: 'backupPaths', sourceId: source.sourceId, paths: [RESTIC_VOLUME_SOURCE_PATH_V1] }
                    : { kind: 'backupStdin', sourceId: source.sourceId, filename: filename! }, 'backup', source);
            } catch (error) {
                if (failureCode(error) !== 'backup_source_not_running') throw error;
                // One service that isn't running must not cost the others their backup.
                if (recording ? source.service === recording.target.service : input.requiresSource?.(source)) {
                    missingServices = [source.service];
                    throw error;
                }
                if (!missingServices.includes(source.service)) missingServices.push(source.service);
                continue;
            }
            if (source.kind === 'dump' && (!backup.producer || backup.producer.exitCode !== 0)) {
                return backupOperationStepV1('producer', () => refuse('backup_failed', 'producer'), backup);
            }
            const summary = await backupOperationStepV1('backup', () => readResticBackupSummaryV1(backup.stdout, backup.exitCode, backup.stdoutTruncated), backup);
            snapshots.push({ environmentId: input.environmentId, sourceId: source.sourceId,
                configRevision: input.configuration.configRevision, repositoryId, snapshotId: summary.snapshotId });
            const producerChecksumSha256 = source.kind === 'dump' ? await backupOperationStepV1('producer', () =>
                DeploymentBackupSnapshotV1Schema.shape.snapshotId.parse(backup.producer!.checksumSha256)) : undefined;
            const inventory = await execute({ kind: 'snapshots', snapshotId: summary.snapshotId }, 'snapshot');
            const resticManifest = await backupOperationStepV1('snapshot', () => readResticBackupManifestV1({ summary,
                snapshots: readResticSnapshotsV1(inventory.stdout, inventory.exitCode, inventory.stdoutTruncated),
                environmentId: input.environmentId, sourceId: source.sourceId,
                configRevision: input.configuration.configRevision, repositoryId,
                ...(source.kind === 'dump' ? { kind: 'dump', producerChecksumSha256: producerChecksumSha256! } : { kind: 'volume' }) }), inventory);
            const mysqlTarget = source.kind === 'dump' && data?.logicalBackup?.adapter === 'mysql-v1'
                ? input.restoreTargets?.find(target => target.service === source.service && target.adapter === 'mysql-v1') : undefined;
            const mysql = data?.logicalBackup?.adapter === 'mysql-v1'
                ? DeploymentMysqlBackupMetadataV1Schema.safeParse(backup.mysql) : undefined;
            if (mysql && (!mysql.success || !mysqlTarget || !producerChecksumSha256 || mysql.data.family !== data?.engine)) {
                return refuse('backup_integrity_failed', 'producer');
            }
            const legacyManifest = mysql?.success ? { ...resticManifest, mysql: mysql.data } : resticManifest;
            const scope = backup.postgresScope;
            if (scope && (data?.logicalBackup?.adapter !== 'postgres-v1' || !producerChecksumSha256 || recording)) {
                return refuse('backup_integrity_failed', 'producer');
            }
            const manifest: DeploymentBackupManifest = scope && producerChecksumSha256
                ? { ...resticManifest, schemaVersion: 2, kind: 'dump', producerChecksumSha256, postgresScope: scope }
                : legacyManifest;
            manifests.push(manifest);
            await readBackDeploymentBackupManifestV1({ ...input, destinationRef, manifest });
            if (source.kind === 'volume') {
                restoreCaptures.push({ source: legacyManifest, sourceFormat: 'volume',
                    target: { service: source.service, adapter: 'volume-v1', volume: source.volume },
                    configuration: input.configuration, repository });
            } else if (data?.logicalBackup?.adapter === 'sqlite-v1') {
                restoreCaptures.push({ source: legacyManifest, sourceFormat: 'sqlite',
                    target: { service: source.service, adapter: 'sqlite-v1', path: data.logicalBackup.path! },
                    configuration: input.configuration, repository });
            } else if (mysql?.success && mysqlTarget?.adapter === 'mysql-v1' && producerChecksumSha256) {
                const { service, adapter, database } = mysqlTarget;
                restoreCaptures.push({ source: { ...legacyManifest, kind: 'dump', producerChecksumSha256, mysql: mysql.data },
                    sourceFormat: 'mysqlSql', target: { service, adapter, database }, configuration: input.configuration, repository });
            } else if (data?.logicalBackup?.adapter === 'mongo-v1') {
                const mongoTarget = input.restoreTargets?.find(target => target.service === source.service && target.adapter === 'mongo-v1');
                if (!mongoTarget || mongoTarget.adapter !== 'mongo-v1' || !producerChecksumSha256) {
                    return refuse('backup_integrity_failed', 'producer');
                }
                const { service, adapter, database } = mongoTarget;
                restoreCaptures.push({ source: { ...legacyManifest, kind: 'dump', producerChecksumSha256 },
                    sourceFormat: 'mongoArchive', target: { service, adapter, database }, configuration: input.configuration, repository });
            } else {
                const target = recording?.target.service === source.service ? recording.target
                    : input.restoreTargets?.find(target => target.service === source.service);
                if (target) {
                    if (data?.logicalBackup?.adapter !== 'postgres-v1' || target.adapter !== 'postgres-v1') return refuse('unsupported_action');
                    restoreCaptures.push({ source: manifest, sourceFormat: 'postgresCustom',
                        target: { service: target.service, adapter: target.adapter, database: target.database },
                        configuration: input.configuration, repository });
                }
            }
        }
        checkCancelled();
        if (missingServices.length && !manifests.length) return refuse('backup_source_not_running', 'source');
    } catch (error) {
        const code = failureCode(error);
        const step = error && typeof error === 'object' && 'step' in error ? error.step : 'source';
        throw Object.assign(createActionExecuteFailureError({ ok: false, errorCode: code, error: code }), { step, details: { snapshots, manifests, ...readDeploymentBackupMaintenanceFailureEvidenceV1(error),
            ...(code === 'backup_source_not_running' ? { missingServices } : {}) } });
    }
    const recording = input.preMigrationBackup;
    if (recording) {
        const capture = restoreCaptures.find((item): item is DeploymentPreMigrationBackupV1 => item.sourceFormat === 'postgresCustom' && item.source.schemaVersion === 1 && input.configuration.sources.some(source =>
            source.sourceId === item.source.sourceId && source.kind === 'dump' && source.service === recording.target.service))!;
        await recording.writeCapture(capture);
    }
    return { kind: 'verified', manifests, ...(restoreCaptures.length ? { restoreCaptures } : {}),
        ...(missingServices.length ? { missingServices } : {}) };
}
