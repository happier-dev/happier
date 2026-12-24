import {
    DeploymentBackupRunReceiptSchema, DeploymentBackupVerifyReceiptSchema, DeploymentBackupPruneResultV1Schema,
    DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1, DEPLOYMENT_BACKUP_PRUNE_ACTION_ID_V1,
    DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, DeploymentBackupRestoreResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentBackupHistoryV2 } from '@happier-dev/protocol/deployments/deploymentBackupHistoryV1';
import type { DeploymentBackupRecordedHealthV1 } from '@happier-dev/protocol';
import { readDeploymentBackupMaintenanceFailureEvidenceV1 } from '@happier-dev/deployments';
import { DeploymentRestoreRecoveryPointV1Schema } from '@happier-dev/deployments/contracts/v1';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { DeploymentBackupOperation } from '@/daemon/actionOperations/actionOperationStore';
import { OwnServerRestorePreparationForHostSchema } from '../targets/ownServer/restorePreparation';

const readStep = (result: unknown): string | undefined => result && typeof result === 'object' && !Array.isArray(result)
    && 'step' in result && typeof result.step === 'string' ? result.step : undefined;

/** Both readiness and the target-host history Action consume this receipt projection.
 * Retention remains the operation store's existing policy; this is not a second ledger.
 * The last backup and its check answer for the saved configuration: a copy made for an earlier place is not in this one.
 * `entries` keep every attempt. Restore selects from `restorable` alone and names no configuration. */
export function projectDeploymentBackupHistory(operations: readonly DeploymentBackupOperation[], configRevision?: number) {
    const completed = operations.filter(({ snapshot }) => snapshot.settledAt !== undefined)
        .sort((a, b) => b.snapshot.settledAt! - a.snapshot.settledAt!);
    const captures = completed.flatMap(({ snapshot }) => {
        if (snapshot.actionId !== DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1 || snapshot.state !== 'succeeded') return [];
        const result = DeploymentBackupRunReceiptSchema.safeParse(snapshot.result);
        return result.success && result.data.operationId === snapshot.operationId
            ? [{ snapshot, manifests: result.data.manifests, restoreCaptures: result.data.restoreCaptures, missingServices: result.data.missingServices }] : [];
    });
    // Every backup this history can restore: a restore's own safety copy is the way back, never a backup someone made.
    const restorable = [...captures, ...completed.flatMap(({ snapshot }) => {
        if (snapshot.actionId !== DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 || snapshot.state !== 'succeeded') return [];
        const result = DeploymentBackupRestoreResultV1Schema.safeParse(snapshot.result);
        if (!result.success || !('evidence' in result.data) || !isRecord(result.data.evidence)) return [];
        // A linked database's copy is taken while confirming, so its confirm holds it, whatever became of the restore.
        const safety = result.data.kind === 'prepared'
            ? OwnServerRestorePreparationForHostSchema.safeParse(result.data.evidence.native).data?.prepared.safetyBackup
            : DeploymentRestoreRecoveryPointV1Schema.safeParse(result.data.evidence).data?.safetyBackup;
        return safety ? [{ snapshot, manifests: safety.manifests, restoreCaptures: safety.restoreCaptures }] : [];
    })];
    const verifications = completed.flatMap(({ snapshot, input: authoredInput }) => {
        if (snapshot.actionId !== DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1 || !('backupOperationId' in authoredInput)
            || !('level' in authoredInput)) return [];
        const result = DeploymentBackupVerifyReceiptSchema.safeParse(snapshot.result);
        const verified = snapshot.state === 'succeeded' && result.success
            && result.data.operationId === snapshot.operationId
            && result.data.backupOperationId === authoredInput.backupOperationId
            && result.data.snapshotId === authoredInput.snapshotId
            && result.data.configRevision === authoredInput.configRevision;
        if (!verified && snapshot.state !== 'failed' && snapshot.state !== 'cancelled') return [];
        const capture = captures.find(item => item.snapshot.operationId === authoredInput.backupOperationId);
        const manifest = capture?.manifests.find(item => item.snapshot.snapshotId === authoredInput.snapshotId
            && item.configRevision === authoredInput.configRevision
            && (!verified || result.success && item.repositoryId === result.data.repositoryId));
        const step = readStep(snapshot.result);
        return [{ manifest, evidence: {
            operationId: snapshot.operationId, completedAt: snapshot.settledAt!,
            configRevision: authoredInput.configRevision, backupOperationId: authoredInput.backupOperationId,
            snapshotId: authoredInput.snapshotId, level: authoredInput.level,
            result: verified ? 'verified' as const : snapshot.state === 'cancelled' ? 'cancelled' as const : 'failed' as const,
            ...(snapshot.error ? { code: snapshot.error.errorCode } : {}), ...(step ? { step } : {}),
        } }];
    });
    const entries: DeploymentBackupHistoryV2['entries'] = [];
    let scoped = false;
    for (const { snapshot, input } of completed) {
        if (snapshot.state !== 'succeeded' && snapshot.state !== 'failed' && snapshot.state !== 'cancelled') continue;
        // Restore has its own history and names no backup configuration.
        if (!('configRevision' in input)) continue;
        let action: 'backup' | 'verify' | 'prune';
        let snapshotIds: string[] = [];
        let missingServices: readonly string[] | undefined;
        let excludedPostgresSchemas: DeploymentBackupHistoryV2['entries'][number]['excludedPostgresSchemas'];
        switch (snapshot.actionId) {
            case DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1: {
                action = 'backup';
                const capture = captures.find(item => item.snapshot.operationId === snapshot.operationId);
                if (snapshot.state === 'succeeded' && !capture) continue;
                snapshotIds = capture?.manifests.map(manifest => manifest.snapshot.snapshotId) ?? [];
                missingServices = capture ? capture.missingServices
                    : readDeploymentBackupMaintenanceFailureEvidenceV1({ details: snapshot.result })?.missingServices;
                const scopedManifest = capture?.manifests.find(manifest => manifest.schemaVersion === 2);
                excludedPostgresSchemas = scopedManifest?.postgresScope.excludedSchemas;
                scoped ||= scopedManifest !== undefined;
                break;
            }
            case DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1: {
                action = 'verify';
                const verification = verifications.find(item => item.evidence.operationId === snapshot.operationId);
                if (!verification) continue;
                snapshotIds = [verification.evidence.snapshotId];
                break;
            }
            case DEPLOYMENT_BACKUP_PRUNE_ACTION_ID_V1: {
                action = 'prune';
                if (snapshot.state === 'succeeded') {
                    const result = DeploymentBackupPruneResultV1Schema.safeParse(snapshot.result);
                    if (!result.success || result.data.environmentId !== input.environmentId
                        || result.data.configRevision !== input.configRevision) continue;
                    snapshotIds = result.data.forgottenSnapshotIds;
                } else {
                    snapshotIds = [...(readDeploymentBackupMaintenanceFailureEvidenceV1({ details: snapshot.result })
                        ?.removedSnapshotIds ?? [])];
                }
                break;
            }
            default: continue;
        }
        const step = readStep(snapshot.result);
        entries.push({ operationId: snapshot.operationId, action, state: snapshot.state,
            configRevision: input.configRevision, startedAt: snapshot.startedAt ?? snapshot.createdAt,
            completedAt: snapshot.settledAt!, snapshotIds,
            ...(excludedPostgresSchemas?.length ? { excludedPostgresSchemas } : {}),
            ...(missingServices ? { missingServices: [...missingServices] } : {}),
            ...(snapshot.error ? { code: snapshot.error.errorCode } : {}), ...(step ? { step } : {}) });
    }
    const latestBackup = captures.find(capture => capture.manifests[0]?.configRevision === configRevision);
    const latestVerification = verifications.find(verification => verification.evidence.configRevision === configRevision);
    const backups: DeploymentBackupRecordedHealthV1['backups'] = {
        history: { entries: scoped ? entries.map(entry => {
            const { excludedPostgresSchemas: _excluded, ...legacy } = entry;
            return legacy;
        }) : entries },
        ...(latestBackup ? { lastSuccessfulBackup: { operationId: latestBackup.snapshot.operationId,
            completedAt: latestBackup.snapshot.settledAt!, configRevision: latestBackup.manifests[0]!.configRevision,
            snapshotIds: latestBackup.manifests.map(manifest => manifest.snapshot.snapshotId),
            ...(latestBackup.missingServices ? { missingServices: latestBackup.missingServices } : {}) } } : {}),
        ...(latestVerification ? { lastVerification: latestVerification.evidence } : {}),
    };
    return { backups, captures, restorable, verifications,
        ...(scoped ? { scopedHistory: { schemaVersion: 2 as const, history: { entries } } } : {}) };
}
