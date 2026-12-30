import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DEPLOYMENT_BACKUP_KEEP_FIELDS_V1, type DeploymentBackupRetentionV1 } from '@happier-dev/protocol/deployments/deploymentBackupRetentionV1';
import { isResticSnapshotOwnedV1, readResticNativeJsonV1, readResticNativeRecordV1,
    readResticNativeSnapshotV1, resticEvidenceFailureV1, resticExitFailureCodeV1 } from './manifestV1.js';

export type BackupRetentionV1 = DeploymentBackupRetentionV1;

/** Omission is not a policy. Keep everything has no native forget request. */
export function buildResticRetentionArgsV1(retention: BackupRetentionV1): string[] {
    if (retention.kind === 'keepEverything') return [];
    const args: string[] = [];
    for (const key of DEPLOYMENT_BACKUP_KEEP_FIELDS_V1) {
        const count = retention[key];
        if (count === undefined) continue;
        args.push(`--keep-${key}`, String(count));
    }
    return args;
}

/** Restic decides retention policy; this owner narrows its dry-run removals to owned, unprotected exact snapshots. */
export function selectResticForgetCandidatesV1(input: Readonly<{ stdout: string; exitCode: number; environmentId: string;
    protectedSnapshotIds: readonly string[] }>): string[] {
    if (input.exitCode !== 0) return resticEvidenceFailureV1(resticExitFailureCodeV1(input.exitCode));
    if (!input.stdout.trim()) return [];
    const groups = readResticNativeJsonV1(input.stdout);
    if (!Array.isArray(groups)) return resticEvidenceFailureV1('outcome_unknown');
    const protectedIds = new Set(input.protectedSnapshotIds), seen = new Set<string>();
    const candidates: string[] = [];
    for (const raw of groups) {
        const group = readResticNativeRecordV1(raw);
        if (group.remove === null || group.remove === undefined) continue;
        if (!Array.isArray(group.remove)) return resticEvidenceFailureV1('outcome_unknown');
        for (const value of group.remove) {
            const snapshot = readResticNativeSnapshotV1(value);
            if (!isResticSnapshotOwnedV1(snapshot, input.environmentId)) {
                throw createActionExecuteFailureError({ ok: false, errorCode: 'backup_integrity_failed', error: 'backup_integrity_failed' });
            }
            if (seen.has(snapshot.snapshotId)) continue;
            seen.add(snapshot.snapshotId);
            if (!protectedIds.has(snapshot.snapshotId)) candidates.push(snapshot.snapshotId);
        }
    }
    return candidates;
}
