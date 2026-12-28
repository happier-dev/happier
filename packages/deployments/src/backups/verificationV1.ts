import { isBackupVaultDestinationRefV1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DeploymentBackupManifestV1Schema, DeploymentBackupSnapshotV1Schema, DeploymentBackupNativeFailureV1Schema, readDeploymentBackupMaintenanceFailureEvidenceV1, type DeploymentBackupMaintenanceFailureEvidenceV1, type DeploymentBackupConfigurationV1, type DeploymentBackupManifest } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentBackupNativeResultV1, DeploymentBackupRunInputV1 } from '../actions/backups.js';
import { isResticSnapshotBoundToManifestV1, readResticNativeJsonV1, readResticNativeRecordV1,
    readResticRepositoryConfigV1, readResticSnapshotsV1, resticExitFailureCodeV1, RESTIC_REPOSITORY_PASSWORD_INCORRECT_EXIT_CODE_V1 } from './manifestV1.js';
import { buildResticRequestV1, RESTIC_VOLUME_SOURCE_PATH_V1, type ResticCommandV1 } from './resticExecutor.js';

export type DeploymentBackupReadInputV1 = Pick<DeploymentBackupRunInputV1, 'environmentId' | 'access' | 'signal' | 'execute'>;
export type DeploymentBackupVerificationV1 = Readonly<{
    kind: 'verified'; level: 'manifestReadBack' | 'repositoryCheck'; manifest: DeploymentBackupManifest;
}>;
export type DeploymentBackupVerifyInputV1 = DeploymentBackupReadInputV1 & Readonly<{
    configRevision: number; manifest: DeploymentBackupManifest; destinationRef?: DeploymentBackupConfigurationV1['destinationRef'];
    level: DeploymentBackupVerificationV1['level'];
}>;

export function backupOperationFailureV1(code: string, step: string, evidence?: DeploymentBackupMaintenanceFailureEvidenceV1): never {
    throw Object.assign(createActionExecuteFailureError({ ok: false, errorCode: code, error: code }), { step, ...(evidence ? { details: evidence } : {}) });
}

/** The admitted process owner has already redacted stderr; retain only its closed failure facts. */
export function readBackupNativeFailureEvidenceV1(nativeResult?: Extract<DeploymentBackupNativeResultV1, { kind: 'completed' }>)
    : Pick<DeploymentBackupMaintenanceFailureEvidenceV1, 'nativeFailure'> | undefined {
    const native = nativeResult && nativeResult.exitCode !== 0
        ? DeploymentBackupNativeFailureV1Schema.safeParse({ exitCode: nativeResult.exitCode,
            stderr: nativeResult.stderr, stderrTruncated: nativeResult.stderrTruncated }) : undefined;
    return native?.success ? { nativeFailure: native.data } : undefined;
}

/** Native stdout stays private; only the admitted adapter's closed, redacted failure facts cross a catch. */
export async function backupOperationStepV1<T>(step: string, effect: () => T | Promise<T>,
    nativeResult?: Extract<DeploymentBackupNativeResultV1, { kind: 'completed' }>): Promise<T> {
    try { return await effect(); } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
            ? error.code : 'outcome_unknown';
        return backupOperationFailureV1(code, step, { ...readDeploymentBackupMaintenanceFailureEvidenceV1(error),
            ...readBackupNativeFailureEvidenceV1(nativeResult) });
    }
}

/** Consumes the already-admitted native adapter; this does not own processes or credentials. */
export async function executeBackupOperationStepV1(input: DeploymentBackupReadInputV1, command: ResticCommandV1, step: string,
    vaultRepository = false) {
    return backupOperationStepV1(step, async () => {
        if (input.signal.aborted) return backupOperationFailureV1('cancelled', step);
        const result = await input.execute(buildResticRequestV1({ environmentId: input.environmentId, access: input.access, command }));
        if (result.kind === 'outcome_unknown') return backupOperationFailureV1('outcome_unknown', step);
        if (result.exitCode !== 0) {
            const code = vaultRepository && result.exitCode === RESTIC_REPOSITORY_PASSWORD_INCORRECT_EXIT_CODE_V1
                ? 'backup_vault_recovery_required' : resticExitFailureCodeV1(result.exitCode);
            return backupOperationStepV1(step, () => backupOperationFailureV1(code, step), result);
        }
        return result;
    });
}

/** Shared by a just-created backup and exact receipt verification. Repository/snapshot binding precedes this read. */
export async function readBackDeploymentBackupManifestV1(input: DeploymentBackupReadInputV1 & Readonly<{ manifest: DeploymentBackupManifest }>): Promise<void> {
    const { manifest } = input;
    if (manifest.kind === 'volume') return readBackDeploymentVolumeManifestV1(input);
    const path = manifest.snapshot.paths[0];
    if (manifest.snapshot.paths.length !== 1 || !path || !path.startsWith('/') || path.slice(1).includes('/')
        || manifest.totalFilesProcessed !== 1) return backupOperationFailureV1('backup_integrity_failed', 'manifest');
    const [treeOutcome, payloadOutcome] = await Promise.allSettled([
        executeBackupOperationStepV1(input, { kind: 'tree', treeId: manifest.snapshot.treeId }, 'tree'),
        executeBackupOperationStepV1(input, { kind: 'dump', snapshotId: manifest.snapshot.snapshotId, path }, 'payload'),
    ]);
    if (treeOutcome.status === 'rejected') throw treeOutcome.reason;
    const tree = treeOutcome.value;
    await backupOperationStepV1('tree', () => {
        if (tree.stdoutTruncated) return backupOperationFailureV1('outcome_unknown', 'tree');
        const nativeTree = readResticNativeRecordV1(readResticNativeJsonV1(tree.stdout));
        if (!Array.isArray(nativeTree.nodes) || nativeTree.nodes.length !== 1) return backupOperationFailureV1('backup_integrity_failed', 'tree');
        const file = readResticNativeRecordV1(nativeTree.nodes[0]);
        if (file.name !== path.slice(1) || file.type !== 'file'
            || file.size !== manifest.totalBytesProcessed) return backupOperationFailureV1('backup_integrity_failed', 'tree');
    });
    if (payloadOutcome.status === 'rejected') throw payloadOutcome.reason;
    const payload = payloadOutcome.value;
    await backupOperationStepV1('payload', () => {
        // Native stdout may be omitted/truncated; its stream checksum/count are the evidence, not captured text.
        const checksum = DeploymentBackupSnapshotV1Schema.shape.snapshotId.parse(payload.stdoutChecksumSha256);
        const bytes = DeploymentBackupManifestV1Schema.shape.totalBytesProcessed.parse(payload.stdoutBytes);
        if (checksum !== manifest.producerChecksumSha256 || bytes !== manifest.totalBytesProcessed) {
            return backupOperationFailureV1('backup_integrity_failed', 'payload');
        }
    });
    if (input.signal.aborted) return backupOperationFailureV1('cancelled', 'payload');
}

/** Read-only integrity operation: no restore preparation, backup, deletion, activation or metadata writes. */
export async function verifyDeploymentBackupV1(input: DeploymentBackupVerifyInputV1): Promise<DeploymentBackupVerificationV1> {
    const { manifest } = input;
    if (manifest.environmentId !== input.environmentId || manifest.configRevision !== input.configRevision) {
        return backupOperationFailureV1('stale_input', 'manifest');
    }
    const vaultRepository = input.destinationRef !== undefined && isBackupVaultDestinationRefV1(input.destinationRef);
    const config = await executeBackupOperationStepV1(input, { kind: 'config' }, 'repository', vaultRepository);
    await backupOperationStepV1('repository', () => {
        if (readResticRepositoryConfigV1(config.stdout, config.exitCode, config.stdoutTruncated).repositoryId !== manifest.repositoryId) {
            return backupOperationFailureV1('backup_integrity_failed', 'repository');
        }
    });
    const inventory = await executeBackupOperationStepV1(input, { kind: 'snapshots', snapshotId: manifest.snapshot.snapshotId }, 'snapshot');
    await backupOperationStepV1('snapshot', () => {
        const snapshots = readResticSnapshotsV1(inventory.stdout, inventory.exitCode, inventory.stdoutTruncated);
        if (snapshots.length !== 1 || !snapshots[0] || !isResticSnapshotBoundToManifestV1(snapshots[0], manifest)) {
            return backupOperationFailureV1('backup_integrity_failed', 'snapshot');
        }
    });
    await readBackDeploymentBackupManifestV1(input);
    if (input.level === 'repositoryCheck') await executeBackupOperationStepV1(input, { kind: 'check' }, 'repositoryCheck');
    if (input.signal.aborted) return backupOperationFailureV1('cancelled', input.level === 'repositoryCheck' ? 'repositoryCheck' : 'payload');
    return { kind: 'verified', level: input.level, manifest };
}

/** The exact snapshot/tree is bound by the operation receipt. Restic's directory
 * dump streams an authenticated tar of that subtree and fails on unreadable
 * content. Consume it through the native raw-byte path, never bounded text or a
 * host staging directory. Restic remains the file/metadata decoder. */
async function readBackDeploymentVolumeManifestV1(input: DeploymentBackupReadInputV1 & Readonly<{ manifest: DeploymentBackupManifest }>): Promise<void> {
    const { manifest } = input;
    if (manifest.snapshot.paths.length !== 1 || manifest.snapshot.paths[0] !== RESTIC_VOLUME_SOURCE_PATH_V1) {
        return backupOperationFailureV1('backup_integrity_failed', 'manifest');
    }
    const payload = await executeBackupOperationStepV1(input,
        { kind: 'dump', snapshotId: manifest.snapshot.snapshotId, path: RESTIC_VOLUME_SOURCE_PATH_V1 }, 'payload');
    DeploymentBackupManifestV1Schema.shape.totalBytesProcessed.parse(payload.stdoutBytes);
    DeploymentBackupSnapshotV1Schema.shape.snapshotId.parse(payload.stdoutChecksumSha256);
}
