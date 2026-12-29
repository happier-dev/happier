import type { ActionExecutorContext, ActionExecuteFailure, ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { isRecord } from '@happier-dev/protocol/common/records';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
const isDeepStrictEqual = (left: unknown, right: unknown): boolean => sameStrictJsonValue(left, right, { omitUndefinedObjectMembers: true });
import {
    DeploymentBackupRestoreResultV1Schema, DeploymentBackupActionResultSchemasV1,
    type DeploymentBackupActionIdV1, type DeploymentBackupActionInputV1,
    type DeploymentBackupActionResultV1,
    type DeploymentBackupInventoryInputV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentBackupRecordedHealthV1 } from '@happier-dev/protocol';
import { readDeploymentBackupReceiptV1, type DeploymentBackupConfigurationV1 } from '@happier-dev/deployments/contracts/v1';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { readDeploymentBackupMaintenanceFailureEvidenceV1 } from '@happier-dev/deployments';
import type { HostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import type { OwnServerDeploymentTargetForHost } from '../targets/ownServer/ownServerDeploymentTarget';
import { OwnServerRestorePreparationForHostSchema } from '../targets/ownServer/restorePreparation';
import { deploymentBackupFailureCodeV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { projectDeploymentBackupHistory } from './backupHistory';
import { projectDeploymentException } from '../deploymentFailure';
import { carryActionFailureDiagnostic } from '@happier-dev/protocol/actions/executor/resultProjection';
import { isDeploymentBackupReadActionIdV1, DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1, DEPLOYMENT_BACKUP_TEST_ACTION_ID_V1,
    DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1, DEPLOYMENT_BACKUP_INVENTORY_ACTION_ID_V1, DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1,
    DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';

const failure = (code: string, step: string): ActionExecuteFailure => ({
    ok: false, errorCode: code, error: code, details: { step, code },
});

/** Read the incumbent operation receipts only. Scheduled verification owns freshness; this
 * projection neither acquires repository credentials nor executes a native backup Action. */
export function createDeploymentBackupRecordedHealthForHost(host: Readonly<{
    machineId: string;
    readBackupOperations?(target: Parameters<HostActionOperationRuntime['readDeploymentBackupOperations']>[0]['target'],
        context: ActionExecutorContext): ReturnType<HostActionOperationRuntime['readDeploymentBackupOperations']>;
}>) {
    return async (input: DeploymentBackupInventoryInputV1, configuration: DeploymentBackupConfigurationV1,
        context: ActionExecutorContext): Promise<DeploymentBackupRecordedHealthV1 | ActionExecuteFailure> => {
        // The incumbent operation authority is daemon-local. A controller cannot infer
        // an empty history for a different target whose receipts it cannot reach.
        if (input.machineId !== host.machineId) return failure('service_operation_unavailable', 'capture');
        const operations = await host.readBackupOperations?.(input, context);
        if (!operations) return failure('service_operation_unavailable', 'capture');
        const { backups, captures, verifications } = projectDeploymentBackupHistory(operations, configuration.configRevision);
        // A copy an earlier run made of a service the latest one left out doesn't show that it is still backed up.
        const incomplete = backups.lastSuccessfulBackup?.missingServices !== undefined;
        const allVerified = !incomplete && configuration.sources.every(source => {
            for (const capture of captures) {
                const manifest = capture.manifests.find(item => item.sourceId === source.sourceId
                    && item.kind === source.kind && item.configRevision === configuration.configRevision);
                if (!manifest) continue;
                const latest = verifications.find(({ evidence }) => evidence.backupOperationId === capture.snapshot.operationId
                    && evidence.snapshotId === manifest.snapshot.snapshotId && evidence.configRevision === manifest.configRevision);
                return latest?.manifest !== undefined && latest.evidence.result === 'verified';
            }
            return false;
        });
        return { status: allVerified ? 'ready' : 'actionNeeded',
            reason: allVerified ? 'configured_sources_verified' : !backups.lastSuccessfulBackup ? 'no_verified_backup_yet'
                : incomplete ? 'backup_incomplete' : 'backup_verification_required',
            backups };
    };
}

/** Public calls consume the incumbent operation's exact scoped capture and verification evidence.
 * No preparation Action, backup index, credential value or caller-provided manifest is introduced. */
export function createDeploymentBackupActionForHost(host: Readonly<{
    serverId: string;
    machineId: string;
    assertCurrent(context: ActionExecutorContext): Promise<void>;
    readBackupOperations?(target: Parameters<HostActionOperationRuntime['readDeploymentBackupOperations']>[0]['target'],
        context: ActionExecutorContext): ReturnType<HostActionOperationRuntime['readDeploymentBackupOperations']>;
    readBackupHistoryOperations?(input: DeploymentBackupInventoryInputV1, context: ActionExecutorContext): Promise<Readonly<{
        operations: Awaited<ReturnType<HostActionOperationRuntime['readDeploymentBackupOperations']>>;
        audience: 'reader' | 'operator';
    }> | undefined>;
    backup: OwnServerDeploymentTargetForHost['backup'];
}>): NonNullable<ActionExecutorDeps['deploymentBackupAction']> {
    return async <TId extends DeploymentBackupActionIdV1>(actionId: TId, input: DeploymentBackupActionInputV1<TId>,
        context: ActionExecutorContext): Promise<DeploymentBackupActionResultV1<TId> | ActionExecuteFailure> => {
        try {
            const readHistory = actionId === DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1 ? host.readBackupHistoryOperations : undefined;
            if (!readHistory) await host.assertCurrent(context);
            if (input.serverId !== host.serverId || input.machineId !== host.machineId
                || readInstallationIdentityIfExistsSync()?.installationId !== input.installationId) return failure('target_mismatch', 'admission');
            if (!isDeploymentBackupReadActionIdV1(actionId) && context.operationAcceptance?.actionId !== actionId) {
                return failure('service_operation_unavailable', 'admission');
            }
            if (actionId === DEPLOYMENT_BACKUP_RUN_ACTION_ID_V1) {
                const result = await host.backup({ actionId: 'deployments.backups.run', input, context });
                return DeploymentBackupActionResultSchemasV1[actionId].parse(result) as DeploymentBackupActionResultV1<TId>;
            }
            if (actionId === DEPLOYMENT_BACKUP_TEST_ACTION_ID_V1) {
                const result = await host.backup({ actionId: 'deployments.backups.test', input, context });
                return DeploymentBackupActionResultSchemasV1[actionId].parse(result) as DeploymentBackupActionResultV1<TId>;
            }
            const historyRead = await readHistory?.(input, context);
            const operations = readHistory ? historyRead?.operations : await host.readBackupOperations?.(input, context);
            if (!operations) return failure('service_operation_unavailable', 'capture');
            const recorded = projectDeploymentBackupHistory(operations, input.configRevision);
            if (actionId === DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1) {
                const history = historyRead?.audience === 'reader'
                    ? { audience: 'reader', history: { entries: recorded.backups.history?.entries.map(({ action, completedAt, state }) => ({
                        action, completedAt, state: state === 'succeeded' ? 'succeeded' : 'failed',
                    })) ?? [] } }
                    : { configRevision: input.configRevision, ...recorded.backups, ...recorded.scopedHistory };
                return DeploymentBackupActionResultSchemasV1[actionId].parse({ kind: 'history',
                    environmentId: input.environmentId, ...history }) as DeploymentBackupActionResultV1<TId>;
            }
            const captures = recorded.restorable.flatMap(({ snapshot, manifests, restoreCaptures }) => manifests
                .map(manifest => ({ backupOperationId: snapshot.operationId, manifest,
                    capture: restoreCaptures?.find(item => isDeepStrictEqual(item.source, manifest)) })));
            if (actionId === DEPLOYMENT_BACKUP_INVENTORY_ACTION_ID_V1) {
                const result = DeploymentBackupActionResultSchemasV1[DEPLOYMENT_BACKUP_INVENTORY_ACTION_ID_V1].parse(
                    await host.backup({ actionId: 'deployments.backups.inventory', input, context, verificationEvidence: captures }));
                const restores = new Set(recorded.restorable.filter(({ snapshot }) =>
                    snapshot.actionId === DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1).map(({ snapshot }) => snapshot.operationId));
                const snapshots = result.snapshots.map(entry => entry.verification.kind === 'verified'
                    && restores.has(entry.verification.backupOperationId)
                    ? { ...entry, verification: { ...entry.verification, fromRestore: true as const } } : entry);
                return { ...result, snapshots } as DeploymentBackupActionResultV1<TId>;
            }
            if (actionId === DEPLOYMENT_BACKUP_VERIFY_ACTION_ID_V1) {
                // The canonical schema narrows this generic input at the Action boundary.
                const selected = 'backupOperationId' in input && 'snapshotId' in input ? captures.find(capture =>
                    capture.backupOperationId === input.backupOperationId
                    && capture.manifest.snapshot.snapshotId === input.snapshotId
                    && capture.manifest.configRevision === input.configRevision) : undefined;
                if (!selected || !('level' in input)) return failure('backup_required', 'capture');
                const result = await host.backup({ actionId: 'deployments.backups.verify', input: { ...input,
                    backupOperationId: selected.backupOperationId, snapshotId: selected.manifest.snapshot.snapshotId,
                    level: input.level }, context, manifest: selected.manifest,
                    ...(selected.capture ? { capture: selected.capture } : {}) });
                return DeploymentBackupActionResultSchemasV1[actionId].parse(result) as DeploymentBackupActionResultV1<TId>;
            }
            const proof = recorded.verifications.find(item => item.evidence.result === 'verified'
                && item.evidence.configRevision === input.configRevision && item.manifest);
            const verified = proof?.manifest ? { kind: 'verified' as const,
                level: proof.evidence.level, manifest: proof.manifest } : undefined;
            if (!verified || !('retention' in input)) return failure('backup_required', 'verification');
            const completedPreparations = new Set<string>();
            for (const { snapshot, input: authoredInput } of operations) {
                if (snapshot.actionId !== DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 || snapshot.state !== 'succeeded'
                    || !('mode' in authoredInput) || authoredInput.mode !== 'confirm') continue;
                const result = DeploymentBackupRestoreResultV1Schema.safeParse(snapshot.result);
                if (result.success && result.data.kind === 'restored') {
                    completedPreparations.add(authoredInput.prepareOperationId);
                }
            }
            const protectedSnapshotIds = new Set<string>();
            for (const { snapshot } of operations) {
                if (snapshot.actionId !== DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1 || snapshot.state !== 'succeeded'
                    || completedPreparations.has(snapshot.operationId)) continue;
                const result = DeploymentBackupRestoreResultV1Schema.safeParse(snapshot.result);
                if (!result.success) continue;
                // The data is damaged or its state unknown, so the copy made just before may be the only good one.
                if (result.data.kind === 'recoveryRequired' || result.data.kind === 'outcome_unknown') {
                    for (const saved of readDeploymentBackupReceiptV1(snapshot)?.manifests ?? []) protectedSnapshotIds.add(saved.snapshot.snapshotId);
                }
                if (result.data.kind !== 'prepared') continue;
                const evidence = result.data.evidence;
                if (!isRecord(evidence)) continue;
                const native = OwnServerRestorePreparationForHostSchema.safeParse(evidence.native);
                if (!native.success) continue;
                if (native.data.prepared.source.kind !== 'upload') protectedSnapshotIds.add(native.data.prepared.source.snapshot.snapshotId);
            }
            const result = await host.backup({ actionId: 'deployments.backups.prune', input: { ...input,
                retention: input.retention }, context, verification: verified, protectedSnapshotIds: [...protectedSnapshotIds] });
            return DeploymentBackupActionResultSchemasV1[actionId].parse(result) as DeploymentBackupActionResultV1<TId>;
        } catch (error) {
            const step = error && typeof error === 'object' && 'step' in error && typeof error.step === 'string'
                ? error.step : 'native';
            const partial = readDeploymentBackupMaintenanceFailureEvidenceV1(error);
            const projected = projectDeploymentException(error, { signal: context.signal, phase: 'deployment.backup.native' });
            // A cause its owner typed (the backup tool's image could not be pulled) keeps its own words.
            const generic = !(isRecord(projected.details) && 'kind' in projected.details)
                && deploymentBackupFailureCodeV1(projected.errorCode) !== projected.errorCode;
            const errorCode = generic ? deploymentBackupFailureCodeV1(projected.errorCode) : projected.errorCode;
            return carryActionFailureDiagnostic({ ...projected, ...(generic ? { errorCode, error: errorCode } : {}), details: {
                ...(!generic && isRecord(projected.details) ? projected.details : {}), step, code: errorCode, ...partial,
            } }, projected);
        }
    };
}
