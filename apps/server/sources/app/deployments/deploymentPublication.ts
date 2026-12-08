import { acquireAccountChangePublicationLocksInTx, markAccountChangesBatch, markAccountProjectionChanges, markAccountsChanged, type MarkAccountChangeBatchEntry } from '@/app/changes/markAccountChanged';
import { lockMachinePublicationInTx } from '@/app/machines/machineAccess';
import { getDbProviderFromEnv, resolveDbSqlDialect } from '@/config/databaseProvider';
import type { Tx } from '@/storage/inTx';
import type { DeploymentSourceAdmission } from './deploymentAdmission';
import { buildDeploymentAccountChangeV1 } from '@happier-dev/protocol';
import { buildDeploymentReceiptCompletionWakeV1, type DeploymentReceiptCompletionV1 } from '@happier-dev/protocol/plugins/events/hostReferencesV1';
import { resolveProjectSourceAudienceInTx } from '@/app/projects/sources/projectSourceService';
import { readMachineAudienceAccountIdsForMachinesInTx } from '@/app/machines/machineRecipientWork';

export function readDeploymentTelemetryMachineAudiencesInTx(tx: Tx, machineIds: readonly (string | null)[]) {
    return readMachineAudienceAccountIdsForMachinesInTx(tx, machineIds.filter((id): id is string => id !== null));
}

export async function readDeploymentTelemetryPublicationAccountIdsInTx(tx: Tx, machineIds: readonly (string | null)[]): Promise<string[]> {
    const audiences = await readDeploymentTelemetryMachineAudiencesInTx(tx, machineIds);
    return [...audiences.values()].flat();
}

export const DEPLOYMENT_TELEMETRY_ORIGIN_DOMAIN_STATE = 'active';

export const deploymentTelemetryCapabilitiesSelect = {
    telemetryMetricsEnabled: true,
    telemetryAppLlmCostEnabled: true,
    telemetryExceptionsEnabled: true,
    telemetryEventsEnabled: true,
} as const;

export function projectDeploymentTelemetryCapabilities(row: Readonly<Record<keyof typeof deploymentTelemetryCapabilitiesSelect, boolean>>) {
    return { metrics: row.telemetryMetricsEnabled, appLlmCost: row.telemetryAppLlmCostEnabled,
        exceptions: row.telemetryExceptionsEnabled, ...(row.telemetryEventsEnabled ? { events: true as const } : {}) };
}

export const clearedDeploymentTelemetryPendingAssignment = {
    telemetryPendingTokenHash: null,
    telemetryPendingTargetLinkId: null,
    telemetryPendingTargetLinkRevision: null,
} as const;

export class DeploymentTelemetryAssignmentConflictError extends Error {
    constructor() {
        super('The collector already has this bearer assigned to another Environment');
    }
}

export const deploymentTelemetryCandidateSelect = {
    telemetryPendingTokenHash: true,
    telemetryPendingTargetLinkId: true,
    telemetryPendingTargetLinkRevision: true,
    runtimeTargetLink: { select: { id: true, targetKind: true, revision: true, detachedAt: true, deletedAt: true } },
} as const;

export function readWorkersTelemetryCandidate(row: Readonly<{
    telemetryPendingTokenHash: string | null;
    telemetryPendingTargetLinkId: string | null;
    telemetryPendingTargetLinkRevision: number | null;
    runtimeTargetLink: Readonly<{ id: string; targetKind: string; revision: number;
        detachedAt: Date | null; deletedAt: Date | null }> | null;
}>): string | null {
    const link = row.runtimeTargetLink;
    return link?.targetKind === 'cloudflare-workers' && link.deletedAt === null && link.detachedAt === null
        && row.telemetryPendingTargetLinkId === link.id && row.telemetryPendingTargetLinkRevision === link.revision
        ? row.telemetryPendingTokenHash : null;
}

/** The caller holds the Environment lock and has admitted this collector selection. */
export async function stampDeploymentTelemetryAssignmentInTx(tx: Tx, environmentId: string,
    stamp: Readonly<{ machineId: string; tokenHash: string }>,
    workersCandidateLink?: Readonly<{ id: string; revision: number }>,
    options?: Readonly<{ clearPending?: true }>,
): Promise<void> {
    // Environment locks do not serialize stamps from other Environments. Use the
    // collector's Machine row so the duplicate lookup and stamp commit together.
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    if (dialect === 'mysql') {
        await tx.$queryRawUnsafe('SELECT `id` FROM `Machine` WHERE `id` = ? FOR UPDATE', stamp.machineId);
    } else {
        await lockMachinePublicationInTx(tx, stamp.machineId);
    }
    const matches = await tx.deploymentEnvironment.findMany({
        where: { id: { not: environmentId }, telemetryMachineId: stamp.machineId, deletedAt: null,
            OR: [{ telemetryTokenHash: stamp.tokenHash }, { telemetryPendingTokenHash: stamp.tokenHash }] },
        select: { telemetryTokenHash: true, ...deploymentTelemetryCandidateSelect },
    });
    // Throw inside the transaction to roll back the Link or Receipt write.
    if (matches.some(row => row.telemetryTokenHash === stamp.tokenHash || readWorkersTelemetryCandidate(row) === stamp.tokenHash))
        throw new DeploymentTelemetryAssignmentConflictError();
    const changed = await tx.deploymentEnvironment.updateMany({ where: { id: environmentId, telemetryMachineId: stamp.machineId },
        data: workersCandidateLink ? {
            telemetryPendingTokenHash: stamp.tokenHash,
            telemetryPendingTargetLinkId: workersCandidateLink.id,
            telemetryPendingTargetLinkRevision: workersCandidateLink.revision,
        } : { telemetryTokenHash: stamp.tokenHash, ...(options?.clearPending ? clearedDeploymentTelemetryPendingAssignment : {}) } });
    if (changed.count !== 1) throw new Error('Locked deployment telemetry collector changed during assignment write');
}

/** Assignment changes invalidate the existing Machine projection for every affected collector audience. */
export async function publishDeploymentTelemetryMachinesInTx(tx: Tx, machineIds: readonly (string | null)[],
    knownAudiences?: ReadonlyMap<string, readonly string[]>,
): Promise<void> {
    const audiences = knownAudiences ?? await readDeploymentTelemetryMachineAudiencesInTx(tx, machineIds);
    if (audiences.size === 0) return;
    await markAccountProjectionChanges(tx, 'machine', audiences);
}

/** Domain changes invalidate the collector and the Source in the same Account publication phase. */
export async function publishDeploymentTelemetryOriginChangeInTx(tx: Tx, sourceAccountIds: readonly string[],
    collectorAudiences: ReadonlyMap<string, readonly string[]> | undefined,
): Promise<void> {
    if (!collectorAudiences?.size) return;
    await acquireAccountChangePublicationLocksInTx(tx, [...sourceAccountIds, ...[...collectorAudiences.values()].flat()]);
    await publishDeploymentTelemetryMachinesInTx(tx, [...collectorAudiences.keys()], collectorAudiences);
}

/** Source-admitted ids and revisions are the complete public invalidation; private content stays in Artifacts. */
export async function publishDeploymentChangesInTx(tx: Tx, admission: Pick<DeploymentSourceAdmission, 'source'>, environmentId: string,
    revision: number, deploymentId?: string, activityChanged = false, knownAccountIds?: readonly string[],
    completion: DeploymentReceiptCompletionV1 | null = null,
    completionRequesterAccountId?: string | null): Promise<void> {
    const accountIds = knownAccountIds ?? await resolveProjectSourceAudienceInTx(tx, [admission.source]);
    await markAccountsChanged(tx, { accountIds, ...buildDeploymentAccountChangeV1({ projectSourceId: admission.source.id, environmentId, revision,
        ...(deploymentId ? { deploymentId } : {}) }),
        ...(deploymentId ? completion !== null && completionRequesterAccountId !== undefined
            ? { wakeEntityIdForAccount: (accountId: string) => buildDeploymentReceiptCompletionWakeV1(environmentId, deploymentId,
                accountId === completionRequesterAccountId ? completion : null) }
            : { wakeEntityId: buildDeploymentReceiptCompletionWakeV1(environmentId, deploymentId, completion) } : {}),
    });
    if (activityChanged) await markAccountsChanged(tx, { accountIds, ...buildDeploymentAccountChangeV1({
        projectSourceId: admission.source.id, environmentId, revision, activityChanged: true,
    }) });
}

export interface DeploymentChangePublicationEntry {
    readonly projectSourceId: string;
    readonly environmentId: string;
    readonly revision: number;
    readonly deploymentId?: string;
    readonly activityChanged?: boolean;
    readonly accountIds: readonly string[];
    readonly completion?: DeploymentReceiptCompletionV1 | null;
    readonly completionRequesterAccountId?: string | null;
}

/** Batch-publish multiple deployment changes in one AccountChange publication pass. */
export async function publishDeploymentChangesBatchInTx(
    tx: Tx,
    entries: readonly DeploymentChangePublicationEntry[],
): Promise<void> {
    if (entries.length === 0) return;
    const batch: MarkAccountChangeBatchEntry[] = [];
    for (const entry of entries) {
        const change = buildDeploymentAccountChangeV1({
            projectSourceId: entry.projectSourceId,
            environmentId: entry.environmentId,
            revision: entry.revision,
            ...(entry.deploymentId ? { deploymentId: entry.deploymentId } : {}),
        });
        const completion = entry.completion ?? null;
        batch.push({
            accountIds: entry.accountIds,
            entityId: change.entityId,
            hint: change.hint,
            ...(entry.deploymentId ? completion !== null && entry.completionRequesterAccountId !== undefined
                ? { wakeEntityIdForAccount: (accountId: string) => buildDeploymentReceiptCompletionWakeV1(entry.environmentId, entry.deploymentId!,
                    accountId === entry.completionRequesterAccountId ? completion : null) }
                : { wakeEntityId: buildDeploymentReceiptCompletionWakeV1(entry.environmentId, entry.deploymentId, completion) } : {}),
        });
        if (entry.activityChanged) {
            const activity = buildDeploymentAccountChangeV1({
                projectSourceId: entry.projectSourceId,
                environmentId: entry.environmentId,
                revision: entry.revision,
                activityChanged: true,
            });
            batch.push({
                accountIds: entry.accountIds,
                entityId: activity.entityId,
                hint: activity.hint,
            });
        }
    }
    await markAccountChangesBatch(tx, batch);
}
