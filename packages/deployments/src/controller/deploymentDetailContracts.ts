import { HostedDeploymentBrokerEntryV1Schema } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { z } from '@happier-dev/protocol/zodRuntimePolicy';
import { DeploymentRuntimeReinstallV1Schema } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { ArtifactDocumentV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ActionActorV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

import { DeploymentEnvironmentContentStoredReadV1Schema, DeploymentEnvironmentHeaderV1Schema } from '../artifacts/deploymentEnvironmentContent.js';
import { DeploymentTargetLinkContentStoredReadV1Schema, DeploymentTargetLinkHeaderV1Schema } from '../targets/deploymentTargetContracts.js';
import { DeploymentContentStoredReadV1Schema, DeploymentReceiptHeaderV1Schema, DeploymentStepV1Schema, type DeploymentContentV1 } from '../artifacts/deploymentReceiptRecord.js';
import { DeploymentIdentifierV1Schema } from '../artifacts/deploymentIdentity.js';
import { DeploymentEnvironmentHealthAggregateV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { DeploymentReviewRevisionV1Schema, projectDeploymentReviewRevisionV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import { DeploymentCancellationConsequenceV1Schema, DeploymentNativeCancellationV1Schema, type DeploymentCancellationConsequenceV1 } from '@happier-dev/protocol/deployments/deploymentStateV1';
import { DeploymentControllerAvailabilityV1Schema, DeploymentEnvironmentInsightsV1Schema, DeploymentNativePreviewLinkResultV1Schema, hasDeploymentReceiptContentV1, type DeploymentReceiptGetInputV1, type DeploymentReceiptGetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentReceiptHistoryItemV1Schema } from '@happier-dev/protocol/deployments/deploymentActivityPageV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { projectDeploymentFailureRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { projectDeploymentReceiptInvestigationV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { DeploymentBindingSavedSecretRevisionsV1Schema, DeploymentEnvironmentSecretScopeV1Schema } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';

import { DeploymentTemplateDataV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTemplates';
import { DeploymentEnvironmentIntendedPlatformV1Schema, DeploymentPendingDeployIntentV1Schema, DeploymentServiceExportV1Schema, DeploymentTemplateRefV1Schema } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { DeploymentPendingAdmissionV1Schema } from '@happier-dev/protocol/deployments/deploymentPendingAdmissionV1';

const collectionCoverage = z.optional(z.enum(['complete', 'partial']));

/** Result of adding servers, derived once from the opened receipt. */
const DeploymentServerJoinV1Schema = z.strictObject({
    outcome: z.enum(['failed', 'succeeded']),
    machineIds: z.readonly(z.array(DeploymentIdentifierV1Schema)),
    /** Untouched servers recorded with the release that served before this attempt. */
    servingMachineIds: z.readonly(z.array(DeploymentIdentifierV1Schema)),
    /** The attempt asked for the release already serving. */
    sameRelease: z.boolean(),
});
export type DeploymentServerJoinV1 = Readonly<z.infer<typeof DeploymentServerJoinV1Schema>>;

/** Private Environment configuration facts stay with the opened page, never public metadata. */
export const DeploymentEnvironmentCollectionV1Schema = z.strictObject({
    items: z.array(z.strictObject({ environment: DeploymentEnvironmentHeaderV1Schema, title: z.string(),
        projectSourceName: z.optional(z.nullable(z.string())),
        insights: z.optional(DeploymentEnvironmentInsightsV1Schema),
        intendedPlatform: DeploymentEnvironmentIntendedPlatformV1Schema,
        /** Saved configuration, independent of backup runs; omitted by older readers or unreadable content. */
        backupConfigured: z.optional(z.boolean()),
        /** Saved Metrics setting; omitted when the private Environment content is unavailable. */
        metricsEnabled: z.optional(z.boolean()),
        /** Move destination: dedicated PostgreSQL on a native data target, or a live managed data link; omission is unknown. */
        databaseMoveCandidate: z.optional(z.boolean()),
        /** Move destination's live managed data link, so its row can name the provider and the Move owner refuse it. */
        managedDataTargetLink: z.optional(DeploymentTargetLinkHeaderV1Schema),
        /** Actual opened template configuration; omitted when the private Artifact is unavailable. */
        previewTemplateConfigured: z.optional(z.boolean()),
        /** Its image is built by Railpack instead of Compose; omitted otherwise and while the content is unavailable. */
        railpack: z.optional(z.literal(true)),
        /** Service exports backed by a database in the opened Environment. */
        databaseExports: z.optional(z.array(z.strictObject({
            key: DeploymentServiceExportV1Schema.shape.key,
            service: DeploymentTemplateDataV1Schema.shape.service,
            engine: DeploymentTemplateDataV1Schema.shape.engine,
            version: DeploymentTemplateDataV1Schema.shape.version,
        }))),
        /** The installed listing's pointer from private template provenance. Older readers omit the exact content reference. */
        catalogTemplate: z.optional(z.partial(DeploymentTemplateRefV1Schema, { ref: true })),
        /** Unknown unless the carried receipt is the runtime link's actual active deployment. */
        liveVersionTitle: z.optional(z.nullable(z.string())),
        /** Opened serving address; null means none resolved, omission means unknown. */
        liveAddress: z.optional(z.nullable(z.string())),
        runtimeTargetLink: z.optional(z.nullable(DeploymentTargetLinkHeaderV1Schema)),
        /** Current live health borrowed from the selected Environment read; omission means it is not observed. */
        healthAggregate: z.optional(DeploymentEnvironmentHealthAggregateV1Schema),
        currentDeployment: z.optional(z.nullable(z.extend(DeploymentReceiptHeaderV1Schema, {
            /** Opened historical actor; null means the older receipt did not capture one. */
            actor: z.optional(z.nullable(ActionActorV1Schema)),
            title: z.optional(z.string()),
            /** Latest-attempt source facts; omission means unreadable, null means not captured. */
            commitSubject: z.optional(z.nullable(z.string())),
            source: z.optional(z.nullable(DeploymentReviewRevisionV1Schema)),
            steps: z.optional(z.nullable(z.array(DeploymentStepV1Schema))),
            serverJoin: z.optional(DeploymentServerJoinV1Schema),
            serverRemovalMachineIds: z.optional(z.readonly(z.array(DeploymentIdentifierV1Schema))),
        }))) })),
    nextCursor: z.nullable(DeploymentIdentifierV1Schema),
    /** Canonical collection total when explicitly requested and available. */
    totalCount: z.optional(z.number().check(z.int(), z.nonnegative())),
    /** Home admitted a native preview-capable link for the selected repository. */
    nativePreviewAvailable: z.optional(z.literal(true)),
    nativePreviews: z.optional(z.array(DeploymentNativePreviewLinkResultV1Schema)),
    coverage: collectionCoverage,
});
export type DeploymentEnvironmentCollectionV1 = z.infer<typeof DeploymentEnvironmentCollectionV1Schema>;

/** Visible history facts projected from the page's opened contents; older transports may omit them. */
export const DeploymentReceiptHistoryV1Schema = z.strictObject({
    ok: z.literal(true), items: z.array(DeploymentReceiptHistoryItemV1Schema),
    nextCursor: z.nullable(DeploymentIdentifierV1Schema),
    coverage: collectionCoverage,
});
export type DeploymentReceiptHistoryV1 = z.infer<typeof DeploymentReceiptHistoryV1Schema>;

/** Artifact bodies serialize ContentV1 directly. The Artifact owner opens its mode-aware envelope. */
export const DeploymentEnvironmentDetailV1Schema = z.strictObject({
    environment: DeploymentEnvironmentHeaderV1Schema,
    /** The same dedicated native destination decision as the collection; backup admission settles separately. */
    databaseMoveCandidate: z.optional(z.boolean()),
    savedSecretRevisions: z.optional(DeploymentBindingSavedSecretRevisionsV1Schema),
    hostedBrokerEntry: z.optional(HostedDeploymentBrokerEntryV1Schema),
    secretScope: z.optional(DeploymentEnvironmentSecretScopeV1Schema),
    controller: z.optional(DeploymentControllerAvailabilityV1Schema),
    content: z.nullable(DeploymentEnvironmentContentStoredReadV1Schema),
    /** Storage mode of the Environment Artifact that supplied the opened content. */
    contentStorageMode: ArtifactDocumentV1Schema.shape.storageMode,
    targetLinks: z.array(z.strictObject({
        targetLink: DeploymentTargetLinkHeaderV1Schema,
        // Custody headers remain available without demanding private link bodies.
        content: z.optional(DeploymentTargetLinkContentStoredReadV1Schema),
        /** How the opened link shows which Environment it was saved for. Never part of the link's own content. */
        savedFor: z.optional(z.strictObject({ secretMark: z.optional(z.string()), ownAccount: z.optional(z.literal(true)) })),
    })),
    /** Opened protected pending intent, scoped to the Environment detail demand. */
    pendingDeployment: z.optional(z.discriminatedUnion('status', [
        z.strictObject({ status: z.literal('ready'), intent: DeploymentPendingDeployIntentV1Schema,
            admission: DeploymentPendingAdmissionV1Schema }),
        z.strictObject({ status: z.literal('unavailable'), reason: z.string() }),
    ])),
    healthAggregate: z.optional(DeploymentEnvironmentHealthAggregateV1Schema),
    /** The read's reinstall fact: a runtime Machine was reinstalled since this Environment deployed there. */
    runtimeReinstall: z.optional(DeploymentRuntimeReinstallV1Schema),
}).check(z.refine(detail => detail.content !== null || detail.environment.contentRedacted === true,
    { message: 'Only content-redacted Environments may omit private content.' }));
export type DeploymentEnvironmentDetailV1 = z.infer<typeof DeploymentEnvironmentDetailV1Schema>;

export const DeploymentReceiptDetailV1Schema = z.strictObject({
    deployment: z.safeExtend(DeploymentReceiptHeaderV1Schema, { contentArtifactId: DeploymentIdentifierV1Schema }),
    content: DeploymentContentStoredReadV1Schema,
    /** The admitted receipt's permission, narrowed by any private provider Stop requirements. */
    cancellable: z.optional(z.boolean()),
    cancellationConsequence: z.optional(DeploymentCancellationConsequenceV1Schema),
    cancellation: z.optional(DeploymentNativeCancellationV1Schema),
});
export type DeploymentReceiptDetailV1 = z.infer<typeof DeploymentReceiptDetailV1Schema>;

export const DeploymentReceiptPresentationV1Schema = z.union([
    DeploymentReceiptDetailV1Schema,
    z.strictObject({
        deployment: z.safeExtend(DeploymentReceiptHeaderV1Schema, { contentArtifactId: z.null() }),
        content: z.null(),
        cancellable: z.optional(z.boolean()),
    }),
]);
export type DeploymentReceiptPresentationV1 = z.infer<typeof DeploymentReceiptPresentationV1Schema>;

type DeploymentReceiptActionSuccessV1 = Extract<z.infer<typeof DeploymentReceiptGetResultV1Schema>, { ok: true }>;

/** Open private Action facts for the exact receipt selected by the admitted Home read. */
export async function readDeploymentReceiptActionFactsV1(
    receipt: DeploymentReceiptActionSuccessV1,
    address: Pick<DeploymentReceiptGetInputV1, 'deploymentId' | 'environmentId' | 'projection'>,
    open: (deployment: DeploymentReceiptDetailV1['deployment']) => Promise<DeploymentReceiptDetailV1 | ActionExecuteFailure>,
): Promise<DeploymentReceiptActionSuccessV1 | ActionExecuteFailure> {
    const { deployment } = receipt;
    if (deployment.id !== address.deploymentId || address.environmentId !== undefined
        && deployment.environmentId !== address.environmentId) {
        return { ok: false, errorCode: 'target_mismatch', error: 'target_mismatch' };
    }
    if (address.projection === undefined && deployment.cancelRequestedAtMs === undefined
        && (deployment.state === 'queued' || deployment.state === 'succeeded' || deployment.state === 'running_unverified')) return receipt;
    if (!hasDeploymentReceiptContentV1(deployment)) return receipt;
    const opened = await open(deployment);
    if ('errorCode' in opened) return opened;
    const { sourceIntent, sourceMethod, failure: recorded, platform } = opened.content;
    const cancellable = projectDeploymentReceiptCancellableV1(opened, receipt.cancellable);
    const cancellation = projectNativeDeploymentCancellationV1(opened);
    const projected = { ...receipt,
        ...(cancellable === undefined ? {} : { cancellable }),
        ...(cancellation === undefined ? {} : { cancellation }),
        ...(address.projection === 'investigation' ? {
            investigation: {
                ...projectDeploymentReceiptInvestigationV1({
                    ...(sourceIntent === undefined ? {} : { sourceIntent }),
                    ...(recorded === undefined ? {} : { failure: recorded }),
                    ...(platform === undefined ? {} : { platform }),
                }),
                sourceLabel: projectDeploymentReviewRevisionV1({ sourceIntent, sourceMethod, platform }),
            },
        } : {}),
        ...(opened.cancellationConsequence ? { cancellationConsequence: opened.cancellationConsequence } : {}) };
    if (deployment.state !== 'failed') return projected;
    if (!recorded) return { ...projected, failureSummary: null };
    const { requiredFact, remedy } = projectDeploymentFailureRecoveryV1(recorded);
    return { ...projected, failureSummary: { phase: recorded.phase, code: recorded.code, requiredFact, remedy } };
}

/** The signed activation step is published before the native owner's first irreversible effect. */
export function hasNativeDeploymentCommitStartedV1(content: DeploymentContentV1): boolean {
    return 'ownServer' in content && content.ownServer?.stageLogs?.some(log =>
        log.steps?.some(step => step.ref === 'activate')) === true;
}

export function projectNativeDeploymentCancellationV1(receipt: Pick<DeploymentReceiptDetailV1, 'deployment' | 'content'>):
    DeploymentReceiptActionSuccessV1['cancellation'] {
    const { deployment, content } = receipt;
    if (deployment.operation !== 'deploy' || deployment.cancelRequestedAtMs === undefined
        || deployment.state === 'cancelled' || !('ownServer' in content) || !content.ownServer) return undefined;
    if (hasNativeDeploymentCommitStartedV1(content)) return 'deployment_cancel_too_late';
    return deployment.state === 'outcome_unknown' ? 'pending_controller' : undefined;
}

/** A contributed deploy can issue a provider Stop only after observing the exact deployment. */
export function readProviderDeploymentCancellationIdV1(content: DeploymentReceiptDetailV1['content']): string | undefined {
    return content.platform?.observation.providerDeploymentId;
}

export function projectDeploymentReceiptCancellableV1(receipt: Pick<DeploymentReceiptDetailV1, 'deployment' | 'content'>,
    admittedCancellable: boolean | undefined): boolean | undefined {
    if (!admittedCancellable || receipt.deployment.operation !== 'deploy') return admittedCancellable;
    if (receipt.content.platform !== undefined) {
        return readProviderDeploymentCancellationIdV1(receipt.content) !== undefined
            || receipt.content.sourceMethod === 'upload' && Boolean(receipt.content.platform.stageLogs?.length)
                && receipt.content.steps.some(step => step.id === 'build' && step.state === 'running');
    }
    return !hasNativeDeploymentCommitStartedV1(receipt.content);
}

/** One private-content projection for UI and agent reads; it grants no cancellation authority. */
export function projectDeploymentCancellationConsequenceV1(receipt: Pick<DeploymentReceiptDetailV1, 'deployment' | 'content'>): DeploymentCancellationConsequenceV1 | undefined {
    if (receipt.deployment.operation === 'teardown' || receipt.content.platform !== undefined) return undefined;
    if (receipt.content.machineResults.some(result => result.incumbentStopped === true)) {
        return { kind: 'service-down-until-rollback' };
    }
    if (!receipt.deployment.predecessorDeploymentId || receipt.deployment.state === 'queued'
        || receipt.deployment.state === 'succeeded' || receipt.deployment.state === 'running_unverified') return undefined;
    const ownServer = 'ownServer' in receipt.content ? receipt.content.ownServer : undefined;
    if (ownServer?.approvedInputBasis.ownServer?.rollout === 'startFirst') return undefined;
    const activating = receipt.content.steps.some(step => step.id === 'activate' && step.state === 'running')
        || ownServer?.stageLogs?.some(log => log.steps?.some(step => step.ref === 'activate' && step.range.end === null));
    return activating ? { kind: 'may-leave-service-down-until-rollback' } : undefined;
}
