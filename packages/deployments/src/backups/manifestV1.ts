import { isBackupVaultDestinationRefV1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DeploymentBackupManifestV1Schema, DeploymentBackupSnapshotV1Schema, type DeploymentBackupConfigurationV1, type DeploymentBackupManifest, type DeploymentBackupManifestV1, type DeploymentBackupSnapshotV1 } from '@happier-dev/deployments/contracts/v1';

export type ResticSnapshotV1 = DeploymentBackupSnapshotV1;
export type BackupManifestV1 = DeploymentBackupManifestV1;
export type ResticBackupSummaryV1 = Readonly<{ snapshotId: string; totalBytesProcessed: number; totalFilesProcessed: number }>;

/** Restic 0.19.1 splits --tag on commas without escaping; keep source IDs intact outside transport. */
export function buildResticSourceTagV1(sourceId: string): string {
    if (!sourceId) throw new RangeError('A restic source identifier is required');
    // Keep lossless legacy tags stable: native retention groups snapshots by host and tags.
    return sourceId.includes(',') || /\p{White_Space}$/u.test(sourceId)
        ? `src-v1:${encodeURIComponent(sourceId)}` : `src:${sourceId}`;
}

/** Legacy src: snapshot tags remain literal, including percent-containing source IDs. */
export function readResticSourceIdsV1(tags: readonly string[]): string[] {
    return tags.filter(tag => tag.startsWith('src:') || tag.startsWith('src-v1:')).map(tag => {
        if (tag.startsWith('src:')) return tag.slice(4);
        try { return decodeURIComponent(tag.slice(7)); } catch { return ''; }
    });
}

export const RESTIC_REPOSITORY_PASSWORD_INCORRECT_EXIT_CODE_V1 = 12;

export function isResticVaultCredentialFailureV1(exitCode: number, destinationRef: DeploymentBackupConfigurationV1['destinationRef'] | undefined): boolean {
    return exitCode === RESTIC_REPOSITORY_PASSWORD_INCORRECT_EXIT_CODE_V1
        && destinationRef !== undefined && isBackupVaultDestinationRefV1(destinationRef);
}

export function resticEvidenceFailureV1(code: 'backup_failed' | 'backup_repository_missing' | 'outcome_unknown'): never {
    throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code });
}
/** The pinned restic's exit 10 positively says that no repository is there (S3 NoSuchKey, a folder that is gone).
 * Wrong passwords, access and transport failures exit otherwise. */
export function resticExitFailureCodeV1(exitCode: number): 'backup_failed' | 'backup_repository_missing' {
    return exitCode === 10 ? 'backup_repository_missing' : 'backup_failed';
}
export function readResticNativeRecordV1(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return resticEvidenceFailureV1('outcome_unknown');
    return value as Record<string, unknown>;
}
export function readResticNativeJsonV1(stdout: string): unknown {
    try { return JSON.parse(stdout); } catch { return resticEvidenceFailureV1('outcome_unknown'); }
}
function nativeValue<T>(read: () => T): T {
    try { return read(); } catch { return resticEvidenceFailureV1('outcome_unknown'); }
}

/** Native backup output is JSON Lines (status records followed by one terminal summary), not one document. */
export function readResticBackupSummaryV1(stdout: string, exitCode: number, stdoutTruncated = false): ResticBackupSummaryV1 {
    if (exitCode !== 0) return resticEvidenceFailureV1(resticExitFailureCodeV1(exitCode));
    if (stdoutTruncated) return resticEvidenceFailureV1('outcome_unknown');
    const rows = stdout.split(/\r?\n/u).filter(line => line.trim()).map(line => readResticNativeRecordV1(readResticNativeJsonV1(line)));
    const summaries = rows.filter(row => row.message_type === 'summary');
    const summary = summaries[0];
    if (!summary || summaries.length !== 1 || summary !== rows.at(-1) || summary.dry_run === true) return resticEvidenceFailureV1('outcome_unknown');
    return nativeValue(() => ({ snapshotId: DeploymentBackupSnapshotV1Schema.shape.snapshotId.parse(summary.snapshot_id),
        totalBytesProcessed: DeploymentBackupManifestV1Schema.shape.totalBytesProcessed.parse(summary.total_bytes_processed),
        totalFilesProcessed: DeploymentBackupManifestV1Schema.shape.totalFilesProcessed.parse(summary.total_files_processed) }));
}

export function readResticRepositoryConfigV1(stdout: string, exitCode: number, stdoutTruncated = false): Readonly<{ repositoryId: string; repositoryVersion: 2 }> {
    if (exitCode !== 0) return resticEvidenceFailureV1(resticExitFailureCodeV1(exitCode));
    if (stdoutTruncated) return resticEvidenceFailureV1('outcome_unknown');
    const config = readResticNativeRecordV1(readResticNativeJsonV1(stdout));
    if (config.version !== 2) return resticEvidenceFailureV1('backup_failed');
    return { repositoryVersion: 2, repositoryId: nativeValue(() => DeploymentBackupManifestV1Schema.shape.repositoryId.parse(config.id)) };
}

/** restic 0.19.1 init --json returns the created repository ID directly. */
export function readResticRepositoryInitializationV1(stdout: string, exitCode: number, stdoutTruncated = false): Readonly<{ repositoryId: string }> {
    if (exitCode !== 0) return resticEvidenceFailureV1(resticExitFailureCodeV1(exitCode));
    if (stdoutTruncated) return resticEvidenceFailureV1('outcome_unknown');
    const initialized = readResticNativeRecordV1(readResticNativeJsonV1(stdout));
    if (initialized.message_type !== 'initialized') return resticEvidenceFailureV1('outcome_unknown');
    return { repositoryId: nativeValue(() => DeploymentBackupManifestV1Schema.shape.repositoryId.parse(initialized.id)) };
}

export function readResticNativeSnapshotV1(value: unknown): ResticSnapshotV1 {
    const snapshot = readResticNativeRecordV1(value);
    return nativeValue(() => DeploymentBackupSnapshotV1Schema.parse({ snapshotId: snapshot.id, treeId: snapshot.tree,
        hostname: snapshot.hostname, time: snapshot.time, paths: snapshot.paths, tags: snapshot.tags }));
}
export function readResticSnapshotsV1(stdout: string, exitCode: number, stdoutTruncated = false): ResticSnapshotV1[] {
    if (exitCode !== 0) return resticEvidenceFailureV1(resticExitFailureCodeV1(exitCode));
    if (stdoutTruncated) return resticEvidenceFailureV1('outcome_unknown');
    const snapshots = readResticNativeJsonV1(stdout);
    if (!Array.isArray(snapshots)) return resticEvidenceFailureV1('outcome_unknown');
    return snapshots.map(readResticNativeSnapshotV1);
}
export function isResticSnapshotOwnedV1(snapshot: ResticSnapshotV1, environmentId: string): boolean {
    return snapshot.hostname === `happier-env-${environmentId}` && snapshot.tags.includes('happier')
        && snapshot.tags.includes(`env:${environmentId}`);
}

/** The immutable native snapshot must be the one bound by the existing operation receipt. */
export function isResticSnapshotBoundToManifestV1(snapshot: ResticSnapshotV1, manifest: DeploymentBackupManifest): boolean {
    const expected = manifest.snapshot;
    const expectedTags = new Set(expected.tags), actualTags = new Set(snapshot.tags);
    return isResticSnapshotOwnedV1(snapshot, manifest.environmentId)
        && snapshot.snapshotId === expected.snapshotId && snapshot.treeId === expected.treeId
        && snapshot.hostname === expected.hostname && snapshot.time === expected.time
        && snapshot.paths.length === expected.paths.length && snapshot.paths.every((path, index) => path === expected.paths[index])
        && actualTags.size === expectedTags.size && snapshot.tags.every(tag => expectedTags.has(tag))
        && readResticSourceIdsV1(snapshot.tags).includes(manifest.sourceId) && snapshot.tags.includes(`kind:${manifest.kind}`);
}

/** Snapshot summaries are optional native facts; absence does not mean a zero-byte backup. */
export function readResticSnapshotInventoryV1(stdout: string, exitCode: number, stdoutTruncated = false): Readonly<{
    snapshot: ResticSnapshotV1; totalBytesProcessed?: number; totalFilesProcessed?: number;
}>[] {
    if (exitCode !== 0) return resticEvidenceFailureV1(resticExitFailureCodeV1(exitCode));
    if (stdoutTruncated) return resticEvidenceFailureV1('outcome_unknown');
    const rows = readResticNativeJsonV1(stdout);
    if (!Array.isArray(rows)) return resticEvidenceFailureV1('outcome_unknown');
    return rows.map(value => {
        const row = readResticNativeRecordV1(value), snapshot = readResticNativeSnapshotV1(row);
        if (row.summary === undefined || row.summary === null) return { snapshot };
        const summary = readResticNativeRecordV1(row.summary);
        return { snapshot,
            ...(summary.total_bytes_processed === undefined ? {} : { totalBytesProcessed: nativeValue(() =>
                DeploymentBackupManifestV1Schema.shape.totalBytesProcessed.parse(summary.total_bytes_processed)) }),
            ...(summary.total_files_processed === undefined ? {} : { totalFilesProcessed: nativeValue(() =>
                DeploymentBackupManifestV1Schema.shape.totalFilesProcessed.parse(summary.total_files_processed)) }) };
    });
}

/** Bind already-normalized native evidence; do not parse a manifest we just constructed. */
export function readResticBackupManifestV1(input: Readonly<{ summary: ResticBackupSummaryV1; snapshots: readonly ResticSnapshotV1[];
    environmentId: string; sourceId: string; configRevision: number; repositoryId: string;
} & ({ kind: 'dump'; producerChecksumSha256: string } | { kind: 'volume' })>): BackupManifestV1 {
    const snapshot = input.snapshots.find(snapshot => snapshot.snapshotId === input.summary.snapshotId);
    if (!snapshot || input.snapshots.length !== 1 || !isResticSnapshotOwnedV1(snapshot, input.environmentId)
        || !snapshot.tags.includes(`kind:${input.kind}`) || !readResticSourceIdsV1(snapshot.tags).includes(input.sourceId)) return resticEvidenceFailureV1('outcome_unknown');
    return { schemaVersion: 1, environmentId: input.environmentId, sourceId: input.sourceId, kind: input.kind,
        configRevision: input.configRevision, repositoryId: input.repositoryId, snapshot,
        totalBytesProcessed: input.summary.totalBytesProcessed, totalFilesProcessed: input.summary.totalFilesProcessed,
        ...(input.kind === 'dump' ? { producerChecksumSha256: input.producerChecksumSha256 } : {}) };
}
