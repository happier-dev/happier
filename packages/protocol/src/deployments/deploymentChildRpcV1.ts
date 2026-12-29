import { DeploymentServiceCopiesInputV1Schema } from './deploymentServiceCopiesV1.js';
import { DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1 } from './deploymentActionIdsV1.js';
import { z } from '../zodRuntimePolicy.js';
import type { ExternalActionExecutionAuthorizationBindingV1, ReviewedActionChildHttpProofV1 } from '../actions/externalActionApi.js';
import { computeActionInputApprovalDigestV1 } from '../actions/actionInputApprovalDigestV1.js';
import { readDeploymentReviewedChildV1, readDeploymentRolloutRecoveryChildV1,
    readDeploymentRolloutRecoveryInputDigestV1 } from '../actions/specs/deploymentPreparationScope.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ArtifactOwnerV1Schema } from '../artifacts/artifactOwnerV1.js';
import { RPC_METHODS } from '../rpc/methods.js';
import { sameStrictJsonValue, StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { DeploymentIdentifierV1Schema as id, DeploymentRevisionV1Schema as revision } from './deploymentIdentifiersV1.js';
import { DeploymentArtifactContentReferenceV1Schema } from './deploymentArtifactContentReferenceV1.js';
import { CloudflareTunnelConnectorsPerMachineV1Schema } from './cloudflareTunnelConnectorsV1.js';
import { DEFAULT_DEPLOYMENT_ON_FAILURE_V1, EnvironmentSecretBindingV1Schema } from './storedAppInputV1.js';
import { DeploymentBindingsSetInputV1Schema } from './deploymentBindingPatchV1.js';
import { DeploymentDeployInputV1Schema, DeploymentDeployIntentInputV1Schema, DeploymentRollbackInputV1Schema, DeploymentRollbackIntentInputV1Schema } from './deploymentDeployIntentV1.js';
import { DeploymentEnvironmentCreateIntentInputV1Schema } from './deploymentTemplateInstantiationV1.js';
import { DeploymentPreviewDomainFactV1Schema } from './deploymentPreviewTemplateV1.js';
import { deploymentChildEffectActionIdForRootV1, isDeploymentDomainRemoveActionIdV1, isDeploymentDomainAddActionIdV1,
    isDeploymentMembershipActionIdV1,
    DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1, DEPLOYMENT_TEARDOWN_ACTION_ID_V1,
    DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1,
    DEPLOYMENT_ROLLBACK_ACTION_ID_V1, DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1 } from './deploymentActionIdsV1.js';
import { DeploymentDomainAddInputV1Schema, DeploymentDomainAddPreparedInputV1Schema, DeploymentDomainRemoveInputV1Schema, DeploymentDomainAttachedVerifyInputV1Schema, DeploymentDomainPreviewInputV1Schema,
    DeploymentDomainPlacementV1Schema, DeploymentDomainProviderPlacementV1Schema, DeploymentDomainTopologyV1Schema, DeploymentDomainTelemetryAppV1Schema } from './deploymentDomainV1.js';
import { DeploymentDomainNativeTargetV1Schema, DeploymentDomainUrlFactsV1Schema, readDeploymentDomainTemporaryMachineIdV1 } from './deploymentDomainContentV1.js';
import { AccessProviderRefV1Schema, accessProviderRefsEqualV1 } from '../plugins/contributions/accessProviderSelection.js';
import { DeploymentDomainTemporaryStopReasonV1Schema } from './deploymentDomainProviderResultV1.js';
import type { DeploymentPreparationAdmissionV1 } from './deploymentPreparationAdmissionV1.js';
import { DeploymentTemplateInstantiateInputV1Schema, readDeploymentTemplateDeployIntentV1 } from './deploymentTemplateInstantiationV1.js';
import { DeploymentPromoteInputV1Schema, DeploymentPromoteIntentInputV1Schema } from './deploymentPromoteIntentV1.js';
import { DeploymentBackupRestoreConfirmInputV1Schema, DeploymentNativeSnapshotOfferV1Schema } from './deploymentBackupRestoreV1.js';
import { DeploymentTeardownInputV1Schema, DeploymentTeardownActionInputV1Schema, DeploymentTeardownStepV1Schema } from './deploymentTeardownRequestV1.js';
import { matchesDeploymentDomainPreparedInputV1, DeploymentDomainNativeAdmissionV1Schema, computeDeploymentDomainAuthoredMetadataDigestV1,
    isDeploymentDomainNativeAdmissionV1, isDeploymentEnvironmentUpdateNativeAdmissionV1, projectDeploymentNativeAdmissionV1 } from './deploymentCandidatePublicationV1.js';
export { isDeploymentChildRootActionIdV1, isDeploymentChildEffectActionIdV1, deploymentOperationForRootActionV1, deploymentChildEffectActionIdForRootV1,
    isDeploymentDomainChildActionIdV1, isDeploymentDomainAddActionIdV1, isDeploymentDomainRemoveActionIdV1,
    type DeploymentRootOperationV1, type DeploymentDomainChildActionIdV1 } from './deploymentActionIdsV1.js';

const placement = { v: z.literal(1), machineId: id, installationId: id };
export const DeploymentBackupSourcePrepareChildV1Schema = lazyZodSchema(() => z.strictObject({
    ...placement, kind: z.literal('prepare'), actionId: z.literal('deployments.environments.update'),
    input: z.strictObject({ serverId: id, environmentId: id, expectedRevision: revision,
        ...DeploymentArtifactContentReferenceV1Schema.shape, mode: z.literal('preview'), defaultsFor: z.literal('backups') }),
}));
/** The restore root retains the private reviewed offer; routing projects only admission references. */
export const DeploymentSnapshotChildRpcV1Schema = lazyZodSchema(() => z.strictObject({
    ...placement, kind: z.literal('snapshot'), actionId: z.literal('deployments.backups.restore'),
    input: DeploymentBackupRestoreConfirmInputV1Schema, actionOperationId: id,
    offer: DeploymentNativeSnapshotOfferV1Schema, label: id, reason: id,
}).check(z.refine(value => value.machineId === value.offer.controller.machineId
    && value.installationId === value.offer.controller.installationId
    && value.input.snapshot !== false && sameStrictJsonValue(value.input.snapshotReview, value.offer))));
/** The reviewed binding author supplies only the selected role's sealed recipient grant. */
export const DeploymentDataRoleChildRpcV1Schema = lazyZodSchema(() => z.strictObject({
    ...placement, kind: z.literal('dataRole'), actionId: z.literal('deployments.bindings.set'),
    input: DeploymentBindingsSetInputV1Schema, targetLinkId: id, deploymentId: id, service: id,
    use: EnvironmentSecretBindingV1Schema.check(z.refine(value => value.purpose === 'dataRole' && 'service' in value)),
    grant: StrictJsonValueSchema,
}).check(z.refine(value => value.use.purpose === 'dataRole' && 'service' in value.use
    && value.use.service === value.service
    && (!('set' in value.input) || value.input.set.some(binding => sameStrictJsonValue(binding, value.use))))));
export const DeploymentTeardownReviewChildRpcV1Schema = lazyZodSchema(() => z.strictObject({
    ...placement, kind: z.literal('prepare'), actionId: z.literal('deployments.teardown'),
    input: z.strictObject({ serverId: id, environmentId: id, targetLinkId: id, reason: DeploymentTeardownInputV1Schema.shape.reason }),
    expectedRevision: revision, expectedTargetLinkRevision: revision,
}));
export const DeploymentDomainDnsChildRpcV1Schema = lazyZodSchema(() => z.strictObject({
    ...placement, kind: z.literal('domainDns'), actionId: z.literal('deployments.domains.verify'),
    input: DeploymentDomainPreviewInputV1Schema,
}));
export type DeploymentDomainDnsChildRpcV1 = z.infer<typeof DeploymentDomainDnsChildRpcV1Schema>;
export const DeploymentDomainChildRoutingV1Schema = lazyZodSchema(() => z.strictObject({
    ...placement, kind: z.literal('domain'), actionId: z.enum(['deployments.domains.add', 'deployments.domains.remove', 'deployments.domains.verify']),
    input: z.strictObject({ serverId: id, environmentId: id, domainId: id }), expectedDomainRevision: revision,
    capture: DeploymentDomainPlacementV1Schema, actionOperationId: z.optional(id),
    projection: z.optional(z.literal('certificateRenewal')),
    /** Read-only native topology for this admitted launch, never Domain setup. */
    observeTopology: z.optional(z.strictObject({ environmentId: id, deploymentId: id, actionOperationId: id })),
}).check(z.refine(value => (value.actionId === 'deployments.domains.verify' || value.actionOperationId !== undefined)
    && (value.observeTopology === undefined || value.actionId === 'deployments.domains.verify' && value.capture.desired)
    && (value.projection === undefined || value.actionId === 'deployments.domains.verify' && value.capture.desired
        && value.capture.listener === 'public' && value.observeTopology === undefined)
    && value.input.serverId === value.capture.placement.serverId && value.input.environmentId === value.capture.placement.environmentId
    && value.input.domainId === value.capture.placement.domainId && value.machineId === value.capture.placement.machineId
    && value.installationId === value.capture.placement.installationId
    && (value.actionOperationId === undefined || value.actionOperationId === value.capture.placement.actionOperationId))));
export const DeploymentDomainChildRpcV1Schema = lazyZodSchema(() => z.safeExtend(DeploymentDomainChildRoutingV1Schema, {
    topology: z.optional(DeploymentDomainTopologyV1Schema),
    environmentOwner: z.optional(ArtifactOwnerV1Schema),
    /** Private admitted Account result; removal includes it only after the
     * Domain parent's existing last-consumer decision. */
    cloudflareConnector: z.optional(z.strictObject({ tunnelId: id,
        connectorsPerMachine: z.optional(CloudflareTunnelConnectorsPerMachineV1Schema),
        connector: z.strictObject({ imageRef: id, version: id }), networkName: id, grantRef: id })),
    /** This run still changes another route on this Machine, which may need the same ports. */
    firewallSettledLater: z.optional(z.literal(true)),
}));
export type DeploymentDomainChildRpcV1 = z.infer<typeof DeploymentDomainChildRpcV1Schema>;
export const DeploymentDomainTemporaryChildRoutingV1Schema = lazyZodSchema(() => z.strictObject({
    ...placement, kind: z.literal('domainTemporary'),
    actionId: z.enum(['deployments.domains.add', 'deployments.domains.remove', 'deployments.domains.verify']),
    input: z.strictObject({ serverId: id, environmentId: id, domainId: id }), expectedDomainRevision: revision,
    providerPlacement: DeploymentDomainProviderPlacementV1Schema,
}).check(z.refine(value => value.providerPlacement.workload?.machineId === value.machineId
    && value.providerPlacement.workload.installationId === value.installationId
    && value.providerPlacement.serverId === value.input.serverId && value.providerPlacement.environmentId === value.input.environmentId
    && value.providerPlacement.domainId === value.input.domainId)));
export const DeploymentDomainTemporaryChildRpcV1Schema = lazyZodSchema(() => z.safeExtend(DeploymentDomainTemporaryChildRoutingV1Schema, {
    origin: z.optional(z.strictObject({ provider: AccessProviderRefV1Schema,
        target: z.pick(DeploymentDomainNativeTargetV1Schema, { service: true, containerPort: true }) })),
}).check(z.refine(value => (value.actionId === DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1) === (value.origin !== undefined))));
export type DeploymentDomainTemporaryChildRpcV1 = z.infer<typeof DeploymentDomainTemporaryChildRpcV1Schema>;
export const DeploymentDomainTemporaryChildResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('ready'), route: z.strictObject({ provider: AccessProviderRefV1Schema,
        url: z.url(), audience: z.enum(['public', 'tailnet']), testOnly: z.boolean() }) }),
    z.strictObject({ kind: z.literal('stopped'), reason: DeploymentDomainTemporaryStopReasonV1Schema }),
    z.strictObject({ kind: z.literal('removed') }),
    z.strictObject({ kind: z.literal('unavailable'), reason: id, approvalUrl: z.optional(z.url()) }),
]));
export const DeploymentDomainRemoveDiscoverInputV1Schema = lazyZodSchema(() => z.strictObject({
    ...DeploymentDomainRemoveInputV1Schema.shape, ...DeploymentArtifactContentReferenceV1Schema.shape,
    targetLinkId: id, expectedTargetLinkRevision: revision,
    telemetryMachineId: DeploymentDomainAddPreparedInputV1Schema.shape.telemetryMachineId,
}));
export type DeploymentDomainRemoveDiscoverInputV1 = z.infer<typeof DeploymentDomainRemoveDiscoverInputV1Schema>;
const domainDiscoverRoutingShapes = () => [
    z.strictObject({ ...placement, kind: z.literal('domainDiscover'), actionId: z.literal('deployments.domains.add'), input: DeploymentDomainAddPreparedInputV1Schema }),
    z.strictObject({ ...placement, kind: z.literal('domainDiscover'), actionId: z.literal('deployments.domains.remove'), input: DeploymentDomainRemoveDiscoverInputV1Schema }),
] as const;
export const DeploymentDomainDiscoverChildRoutingV1Schema = lazyZodSchema(() => z.discriminatedUnion('actionId', domainDiscoverRoutingShapes()));
export const DeploymentDomainDiscoverChildRpcV1Schema = lazyZodSchema(() => {
    const privatePlacement = { telemetryApp: z.optional(DeploymentDomainTelemetryAppV1Schema) };
    const [add, remove] = domainDiscoverRoutingShapes();
    return z.discriminatedUnion('actionId', [z.safeExtend(add, privatePlacement), z.safeExtend(remove, privatePlacement)]);
});
export type DeploymentDomainDiscoverChildRpcV1 = z.infer<typeof DeploymentDomainDiscoverChildRpcV1Schema>;
const domainReviewPlacement = () => ({ ...placement, kind: z.literal('domainReview'),
    actionId: z.literal(DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1), telemetryMachineId: z.optional(id) });
export const DeploymentDomainReviewChildRpcV1Schema = lazyZodSchema(() => z.strictObject({
    ...domainReviewPlacement(), input: DeploymentDomainAddInputV1Schema, telemetryApp: z.optional(DeploymentDomainTelemetryAppV1Schema),
}));
export type DeploymentDomainReviewChildRpcV1 = z.infer<typeof DeploymentDomainReviewChildRpcV1Schema>;
export const DeploymentDomainReviewChildRoutingV1Schema = lazyZodSchema(() => z.strictObject({
    ...domainReviewPlacement(),
    input: z.union([DeploymentDomainAddPreparedInputV1Schema, z.omit(z.strictObject(DeploymentDomainAddPreparedInputV1Schema.shape), {
        contentArtifactId: true, contentHeaderVersion: true, contentBodyVersion: true, provider: true,
    })]),
    inputDigest: DeploymentDomainNativeAdmissionV1Schema.shape.inputDigest,
}));
export function matchesDeploymentDomainReviewRoutingV1(routing: z.infer<typeof DeploymentDomainReviewChildRoutingV1Schema>,
    binding: ExternalActionExecutionAuthorizationBindingV1): boolean {
    const native = binding.deploymentNativeAdmission;
    if (binding.actionId !== routing.actionId || !isDeploymentDomainNativeAdmissionV1(native) || native.actionId !== routing.actionId
        || binding.serverIdentityId !== routing.input.serverId || native.environmentId !== routing.input.environmentId
        || native.domainId !== routing.input.domainId || native.inputDigest !== routing.inputDigest) return false;
    if (native.authoredMetadataDigest !== undefined) return !('contentArtifactId' in routing.input)
        && computeDeploymentDomainAuthoredMetadataDigestV1(routing.input) === native.authoredMetadataDigest;
    if (!('contentArtifactId' in routing.input)) return false;
    const projected = projectDeploymentNativeAdmissionV1(routing.actionId, routing.input);
    return isDeploymentDomainNativeAdmissionV1(projected) && projected.inputDigest === native.inputDigest;
}
const job = lazyZodSchema(() => z.union([
    z.strictObject({ ...placement, kind: z.literal('review') }),
    z.strictObject({ ...placement, kind: z.literal('build'), deploymentId: id, actionOperationId: id }),
    z.strictObject({ ...placement, kind: z.literal('retention'), deploymentId: id, actionOperationId: id,
        settledTargetLinkRevision: revision, settledDeploymentRevision: revision, activeDeploymentId: id }),
    z.strictObject({ ...placement, kind: z.literal('member'), deploymentId: id, actionOperationId: id,
        phase: z.enum(['activate', 'restore', 'observe', 'cleanup']), selectedDeploymentId: id }),
]));
const root = lazyZodSchema(() => z.discriminatedUnion('actionId', [
    z.strictObject({ actionId: z.literal('deployments.deploy'), input: DeploymentDeployInputV1Schema }),
    z.strictObject({ actionId: z.literal('deployments.rollback'), input: DeploymentRollbackInputV1Schema }),
    z.strictObject({ actionId: z.literal('deployments.promote'), input: DeploymentPromoteInputV1Schema }),
]));

/** Private finite child work. Content, authority and acceptance remain with their canonical owners. */
export const DeploymentServiceCopiesChildRpcV1Schema = lazyZodSchema(() => z.strictObject({
    ...placement, kind: z.literal('serviceCopies'), actionId: z.literal(DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1),
    input: DeploymentServiceCopiesInputV1Schema, targetLinkId: id, deploymentId: id, actionOperationId: id,
    checkOnly: z.optional(z.literal(true)),
}));
export type DeploymentServiceCopiesChildRpcV1 = z.infer<typeof DeploymentServiceCopiesChildRpcV1Schema>;

export const DeploymentChildRpcV1Schema = lazyZodSchema(() => z.union([
    DeploymentServiceCopiesChildRpcV1Schema,
    DeploymentBackupSourcePrepareChildV1Schema,
    DeploymentSnapshotChildRpcV1Schema,
    DeploymentDataRoleChildRpcV1Schema,
    DeploymentTeardownReviewChildRpcV1Schema,
    DeploymentDomainChildRpcV1Schema, DeploymentDomainTemporaryChildRpcV1Schema, DeploymentDomainDiscoverChildRpcV1Schema,
    DeploymentDomainDnsChildRpcV1Schema, DeploymentDomainReviewChildRpcV1Schema,
    z.strictObject({ ...placement, kind: z.literal('teardown'), actionId: z.literal('deployments.teardown'),
        input: DeploymentTeardownInputV1Schema, deploymentId: id, actionOperationId: id,
        step: DeploymentTeardownStepV1Schema, mode: z.enum(['observe', 'execute']) }),
    z.strictObject({ ...placement, kind: z.literal('prepare'), actionId: z.literal('deployments.deploy'),
        input: z.safeExtend(DeploymentDeployIntentInputV1Schema, { targetLinkId: id }), expectedRevision: revision, expectedTargetLinkRevision: revision,
        previewDomain: z.optional(DeploymentPreviewDomainFactV1Schema), domainUrlFacts: z.optional(DeploymentDomainUrlFactsV1Schema) }),
    ...job._zod.def.options.map(shape => z.union(root._zod.def.options.map(action => z.strictObject({ ...shape.shape, ...action.shape })))),
]).check(z.refine(value => value.kind !== 'member' || value.phase !== 'cleanup' || value.selectedDeploymentId === value.deploymentId)));
export type DeploymentChildRpcV1 = z.infer<typeof DeploymentChildRpcV1Schema>;

/** The one name of the Deploy that a reviewed pull request preview Create runs. */
export const deploymentPreviewDeployRequestKeyV1 = (createRequestKey: string): string => `${createRequestKey}-deploy`;

/** Catalog and preview Creates name their first Deploy after the captured Environment key, independently of the
 * Action request ID; every other Create uses that request ID. Two missing keys never match. */
export function matchesDeploymentCreateChildRequestKeyV1(root: Readonly<{ requestId?: string;
    deploymentPreparationAdmission?: DeploymentPreparationAdmissionV1 }>, requestKey: string | undefined): boolean {
    const admission = root.deploymentPreparationAdmission;
    const expected = admission?.operation !== 'create' ? root.requestId
        : admission.preview ? deploymentPreviewDeployRequestKeyV1(admission.requestKey)
            : admission.catalogApp ? admission.requestKey : root.requestId;
    return expected !== undefined && requestKey === expected;
}

export function matchesDeploymentBackupSourcePrepareRootV1(
    binding: ExternalActionExecutionAuthorizationBindingV1 | undefined,
    child: z.infer<typeof DeploymentBackupSourcePrepareChildV1Schema>,
): boolean {
    const native = binding?.deploymentNativeAdmission;
    return binding?.actionId === child.actionId && binding.serverIdentityId === child.input.serverId
        && isDeploymentEnvironmentUpdateNativeAdmissionV1(native) && native.mode === 'preview' && native.defaultsFor === 'backups'
        && native.environmentId === child.input.environmentId && native.expectedRevision === child.input.expectedRevision;
}

/** Input derivation is separate from admission: Home and the receiver must still
 * prove the current parent receipt, operation, candidate and installed role. */
export function doesDeploymentChildInputMatchRootV1(input: Readonly<{
    rootInput: unknown; child: DeploymentChildRpcV1; rootActionId?: string; rootRequestId?: string;
    rootBinding?: ExternalActionExecutionAuthorizationBindingV1;
    rootPreparationAdmission?: DeploymentPreparationAdmissionV1; reviewedChild?: ReviewedActionChildHttpProofV1;
    /** The reviewed children Home bound into the signed root at mint. */
    rootReviewedChildPlan?: ExternalActionExecutionAuthorizationBindingV1['deploymentReviewedChildPlan'];
}>): boolean {
    const child = input.child;
    if (child.kind === 'serviceCopies') {
        return input.rootBinding
            ? input.rootBinding.serverIdentityId === child.input.serverId
                && sameStrictJsonValue(input.rootBinding.deploymentNativeAdmission, projectDeploymentNativeAdmissionV1(child.actionId, child.input))
            : input.rootActionId === child.actionId && sameStrictJsonValue(input.rootInput, child.input);
    }
    if (child.kind === 'prepare' && child.actionId === 'deployments.environments.update') {
        return matchesDeploymentBackupSourcePrepareRootV1(input.rootBinding, child);
    }
    if (child.actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1 && input.rootActionId !== child.actionId) {
        return input.rootBinding !== undefined && child.input.serverId === input.rootBinding.serverIdentityId
            && readDeploymentRolloutRecoveryChildV1(input.rootBinding, input.reviewedChild) === child.input.environmentId
            && input.reviewedChild !== undefined
            && input.reviewedChild.inputDigest === readDeploymentRolloutRecoveryInputDigestV1(child.input);
    }
    if (child.kind === 'domainReview') {
        if (input.rootActionId !== child.actionId) return false;
        const binding = input.rootBinding;
        if (binding) {
            const projected = projectDeploymentNativeAdmissionV1(child.actionId, child.input);
            const native = binding.deploymentNativeAdmission;
            return binding.actionId === child.actionId && binding.serverIdentityId === child.input.serverId
                && isDeploymentDomainNativeAdmissionV1(native) && native.actionId === child.actionId
                && isDeploymentDomainNativeAdmissionV1(projected) && projected.inputDigest === native.inputDigest;
        }
        const original = DeploymentDomainAddInputV1Schema.safeParse(input.rootInput);
        return original.success && sameStrictJsonValue(original.data, child.input);
    }
    if (child.kind === 'domain' && child.observeTopology) {
        if (deploymentChildEffectActionIdForRootV1(input.rootActionId ?? '', input.rootPreparationAdmission, child.actionId) !== child.actionId) return false;
        const binding = input.rootBinding;
        if (input.rootInput === undefined && binding) return binding.actionId === input.rootActionId
            && binding.serverIdentityId === child.input.serverId && binding.environmentId === child.observeTopology.environmentId;
        const original = input.rootInput;
        return original !== null && typeof original === 'object'
            && Reflect.get(original, 'serverId') === child.input.serverId
            && Reflect.get(original, 'environmentId') === child.observeTopology.environmentId;
    }
    if (child.kind === 'domainDns') {
        const original = DeploymentDomainPreviewInputV1Schema.safeParse(input.rootInput);
        return input.rootActionId === child.actionId && original.success && sameStrictJsonValue(original.data, child.input);
    }
    if (child.kind === 'domainTemporary') {
        const schema = child.actionId === 'deployments.domains.add' ? DeploymentDomainAddInputV1Schema
            : child.actionId === 'deployments.domains.remove' ? DeploymentDomainRemoveInputV1Schema : DeploymentDomainAttachedVerifyInputV1Schema;
        const original = schema.safeParse(input.rootInput);
        if (input.rootActionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1 && isDeploymentDomainRemoveActionIdV1(child.actionId)) {
            const teardown = DeploymentTeardownActionInputV1Schema.safeParse(input.rootInput);
            return teardown.success && !('detachKeepRunning' in teardown.data) && teardown.data.serverId === child.input.serverId
                && teardown.data.environmentId === child.input.environmentId;
        }
        if (!original.success || input.rootActionId !== child.actionId || original.data.serverId !== child.input.serverId
            || original.data.environmentId !== child.input.environmentId || original.data.domainId !== child.input.domainId
            || child.expectedDomainRevision !== (child.actionId === 'deployments.domains.verify'
                ? original.data.expectedDomainRevision : (original.data.expectedDomainRevision ?? 0) + 1)) return false;
        if (child.actionId !== DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1) return true;
        if (!('content' in original.data) || !child.origin || original.data.targetLinkId !== child.providerPlacement.targetLinkId) return false;
        const content = original.data.content;
        return readDeploymentDomainTemporaryMachineIdV1(content) === child.machineId
            && content.ingress !== undefined && accessProviderRefsEqualV1(content.ingress.provider, child.origin.provider)
            && content.target.service === child.origin.target.service && content.target.containerPort === child.origin.target.containerPort;
    }
    if (child.kind === 'snapshot') {
        const original = DeploymentBackupRestoreConfirmInputV1Schema.safeParse(input.rootInput);
        return input.rootActionId === child.actionId && original.success
            && sameStrictJsonValue(original.data, child.input);
    }
    if (child.kind === 'dataRole') {
        const original = DeploymentBindingsSetInputV1Schema.safeParse(input.rootInput);
        return input.rootActionId === child.actionId && original.success && sameStrictJsonValue(original.data, child.input);
    }
    if (input.rootActionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1 && input.rootInput !== undefined) {
        const rootTeardown = DeploymentTeardownActionInputV1Schema.safeParse(input.rootInput);
        if (rootTeardown.success && 'nothingDeployed' in rootTeardown.data) return false;
        if (rootTeardown.success && 'mode' in rootTeardown.data && rootTeardown.data.mode === 'preview'
            && !(child.kind === 'prepare' && child.actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1)) return false;
    }
    if (child.kind === 'prepare' && child.actionId === DEPLOYMENT_TEARDOWN_ACTION_ID_V1) {
        const original = DeploymentTeardownActionInputV1Schema.safeParse(input.rootInput);
        return input.rootActionId === child.actionId && original.success && !('detachKeepRunning' in original.data)
            && original.data.serverId === child.input.serverId && original.data.environmentId === child.input.environmentId
            && original.data.reason === child.input.reason
            && (original.data.targetLinkId === undefined || original.data.targetLinkId === child.input.targetLinkId);
    }
    if (child.kind === 'teardown') {
        if (input.rootActionId !== child.actionId) return false;
        const exact = DeploymentTeardownInputV1Schema.safeParse(input.rootInput);
        if (exact.success) return sameStrictJsonValue(exact.data, child.input);
        const intent = DeploymentTeardownActionInputV1Schema.safeParse(input.rootInput);
        return intent.success && !('detachKeepRunning' in intent.data) && !('dataCreation' in intent.data)
            && intent.data.serverId === child.input.serverId
            && intent.data.environmentId === child.input.environmentId && intent.data.reason === child.input.reason
            && sameStrictJsonValue('volumes' in intent.data ? intent.data.volumes : undefined, child.input.volumes)
            && intent.data.removeEnvironment === child.input.removeEnvironment
            && (intent.data.targetLinkId === undefined || intent.data.targetLinkId === child.input.targetLinkId)
            && (intent.data.requestKey === undefined || intent.data.requestKey === child.input.requestKey)
            && (!('expectedRevision' in intent.data) || intent.data.expectedRevision === child.input.expectedRevision)
            && (!('expectedTargetLinkRevision' in intent.data) || intent.data.expectedTargetLinkRevision === child.input.expectedTargetLinkRevision)
            && (!('machines' in intent.data) || sameStrictJsonValue(intent.data.machines, child.input.machines));
    }
    if (isDeploymentMembershipActionIdV1(input.rootActionId ?? '', input.rootPreparationAdmission)
        && (child.kind === 'domainDiscover' || child.kind === 'domain') && child.actionId === DEPLOYMENT_DOMAIN_ADD_ACTION_ID_V1
        && (child.kind === 'domain' || child.input.membershipDeploymentId !== undefined)) {
        if (child.kind === 'domain') return true;
        const binding = input.rootBinding;
        return binding !== undefined && binding.actionId === input.rootActionId
            && binding.serverIdentityId === child.input.serverId
            && (binding.environmentId === undefined || binding.environmentId === child.input.environmentId)
            && child.input.membershipDeploymentId !== undefined && child.input.membershipMachines !== undefined;
    }
    if (input.rootActionId === 'deployments.teardown' && (child.kind === 'domainDiscover' || child.kind === 'domain')) {
        if (!isDeploymentDomainRemoveActionIdV1(child.actionId)) return false;
        const binding = input.rootBinding;
        // The existing signed teardown admission names the Environment. Home's
        // Domain preparation owner proves each current Domain and target capture.
        if (input.rootInput === undefined && binding) return binding.actionId === input.rootActionId
            && binding.serverIdentityId === child.input.serverId && binding.environmentId === child.input.environmentId;
        const original = DeploymentTeardownActionInputV1Schema.safeParse(input.rootInput);
        if (!original.success || 'detachKeepRunning' in original.data) return false;
        return original.data.serverId === child.input.serverId && original.data.environmentId === child.input.environmentId;
    }
    if (input.rootActionId === DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1
        || input.rootActionId === DEPLOYMENT_TEMPLATE_INSTANTIATE_ACTION_ID_V1 && isDeploymentDomainAddActionIdV1(child.actionId)) {
        if (deploymentChildEffectActionIdForRootV1(input.rootActionId, input.rootPreparationAdmission, child.actionId) !== child.actionId) return false;
        // A reviewed child is admitted only on an exact entry of the signed root's plan.
        const root = { deploymentReviewedChildPlan: input.rootReviewedChildPlan };
        if (child.actionId === 'deployments.deploy') {
            if (input.reviewedChild) {
                if (!readDeploymentReviewedChildV1(root, input.reviewedChild, child.actionId)) return false;
                if (input.reviewedChild.inputDigest === computeActionInputApprovalDigestV1(child.actionId, child.input)) return true;
                // A preview Deploy is reviewed while its proof still names the intent, before the stored candidate.
                if (child.kind !== 'review') return false;
            }
            // Read-only preparation precedes the final candidate revision. Home
            // binds its allocated Environment.
            // A receiver that cannot open the encrypted root consumes its signed binding.
            const original = DeploymentEnvironmentCreateIntentInputV1Schema.safeParse(input.rootInput);
            const serverId = input.rootInput === undefined ? input.rootBinding?.serverIdentityId : original.data?.serverId;
            return (child.kind === 'prepare' || child.kind === 'review') && serverId === child.input.serverId
                && matchesDeploymentCreateChildRequestKeyV1({ requestId: input.rootRequestId,
                    deploymentPreparationAdmission: input.rootPreparationAdmission }, child.input.requestKey);
        }
        const reviewed = input.reviewedChild;
        if (!reviewed || child.actionId !== 'deployments.domains.add'
            || !readDeploymentReviewedChildV1(root, reviewed, child.actionId)) return false;
        const native = reviewed.deploymentNativeAdmission;
        if (native && (!isDeploymentDomainNativeAdmissionV1(native) || native.actionId !== child.actionId || native.environmentId !== child.input.environmentId
            || native.domainId !== child.input.domainId)) return false;
        if (child.kind === 'domainDiscover') return native && input.rootBinding
            ? matchesDeploymentDomainPreparedInputV1(child.input, { ...input.rootBinding,
                deploymentNativeAdmission: native, reviewedChild: reviewed })
            : reviewed.inputDigest === computeActionInputApprovalDigestV1('deployments.domains.add', child.input);
        // Native continuation consumes Home's accepted Domain capture. Its
        // original exact operand was admitted by the signed HTTP child proof.
        return child.kind === 'domain';
    }
    if (child.kind === 'domainDiscover') {
        // Removal discovers current retained content and target references at
        // Home. Those derived observation inputs are not part of its root intent.
        const { contentArtifactId: _contentId, contentHeaderVersion: _header, contentBodyVersion: _body,
            targetLinkId: _targetId, expectedTargetLinkRevision: _targetRevision, telemetryMachineId: _selectedCollector, ...removeRoot } = child.input;
        const rootOperand = isDeploymentDomainRemoveActionIdV1(child.actionId) ? removeRoot : child.input;
        const binding = input.rootBinding;
        const native = binding?.deploymentNativeAdmission;
        if (binding && isDeploymentDomainNativeAdmissionV1(native)) {
            if (input.rootActionId !== child.actionId || binding.actionId !== child.actionId || native.actionId !== child.actionId
                || child.input.serverId !== binding.serverIdentityId || child.input.environmentId !== native.environmentId
                || child.input.domainId !== native.domainId) return false;
            if (native.authoredMetadataDigest !== undefined) {
                return matchesDeploymentDomainPreparedInputV1(child.input, { ...binding, deploymentNativeAdmission: native });
            }
            const projected = projectDeploymentNativeAdmissionV1(child.actionId, rootOperand);
            return isDeploymentDomainNativeAdmissionV1(projected) && projected.inputDigest === native.inputDigest;
        }
        const original = (isDeploymentDomainRemoveActionIdV1(child.actionId)
            ? DeploymentDomainRemoveInputV1Schema : DeploymentDomainAddInputV1Schema).safeParse(input.rootInput);
        return input.rootActionId === child.actionId && original.success && sameStrictJsonValue(original.data, rootOperand);
    }
    if (child.kind === 'domain') {
        const schema = child.actionId === 'deployments.domains.add' ? DeploymentDomainAddInputV1Schema
            : child.actionId === 'deployments.domains.remove' ? DeploymentDomainRemoveInputV1Schema : DeploymentDomainAttachedVerifyInputV1Schema;
        const original = schema.safeParse(input.rootInput);
        return input.rootActionId === child.actionId && original.success && original.data.serverId === child.input.serverId
            && original.data.environmentId === child.input.environmentId && original.data.domainId === child.input.domainId
            && child.projection === ('projection' in original.data ? original.data.projection : undefined)
            && child.expectedDomainRevision === (child.actionId === 'deployments.domains.verify'
                ? original.data.expectedDomainRevision : (original.data.expectedDomainRevision ?? 0) + 1);
    }
    if (input.rootActionId === 'deployments.templates.instantiate') {
        const original = DeploymentTemplateInstantiateInputV1Schema.safeParse(input.rootInput);
        if (!original.success || original.data.mode !== 'apply' || child.actionId !== 'deployments.deploy') return false;
        const template = original.data;
        const deploy = readDeploymentTemplateDeployIntentV1(template);
        if (!deploy) return false;
        return template.serverId === child.input.serverId
            && (template.environment.kind !== 'existing' || template.environment.environmentId === child.input.environmentId)
            && (template.target.kind !== 'existing' || template.target.targetLinkId === child.input.targetLinkId)
            && child.input.requestKey === deploy.requestKey;
    }
    if (child.actionId === 'deployments.deploy') {
        const semantic = DeploymentDeployIntentInputV1Schema.safeParse(input.rootInput);
        if (semantic.success) {
            // Preparation retains every private semantic operand. The receiver
            // proves an omitted runtime link against the current Environment.
            if (child.kind === 'prepare') return sameStrictJsonValue({ ...semantic.data,
                targetLinkId: semantic.data.targetLinkId ?? child.input.targetLinkId }, child.input);
            // This admits transport only. The receiver binds source content
            // from the candidate/current receipt before any native work.
            return semantic.data.serverId === child.input.serverId
                && semantic.data.environmentId === child.input.environmentId
                && (semantic.data.targetLinkId === undefined || semantic.data.targetLinkId === child.input.targetLinkId)
                && (semantic.data.requestKey === undefined || semantic.data.requestKey === child.input.requestKey)
                && sameStrictJsonValue(semantic.data.services ?? null, child.input.services ?? null)
                && (semantic.data.onFailure ?? DEFAULT_DEPLOYMENT_ON_FAILURE_V1) === (child.input.onFailure ?? DEFAULT_DEPLOYMENT_ON_FAILURE_V1)
                && (semantic.data.whenBusy ?? 'refuse') === (child.input.whenBusy ?? 'refuse');
        }
        const original = DeploymentDeployInputV1Schema.safeParse(input.rootInput);
        if (!original.success) return false;
        return child.kind === 'prepare' ? sameStrictJsonValue(child.input, {
            serverId: original.data.serverId, environmentId: original.data.environmentId, targetLinkId: original.data.targetLinkId,
            ...(original.data.onFailure ? { onFailure: original.data.onFailure } : {}),
            ...(original.data.services ? { services: original.data.services } : {}),
        }) : sameStrictJsonValue(original.data, child.input);
    }
    if (child.actionId === 'deployments.rollback') {
        const semantic = DeploymentRollbackIntentInputV1Schema.safeParse(input.rootInput);
        if (semantic.success) return semantic.data.serverId === child.input.serverId
            && semantic.data.environmentId === child.input.environmentId
            && semantic.data.deploymentId === child.input.deploymentId
            && semantic.data.restoreBackupId === child.input.restoreBackupId
            && (semantic.data.requestKey === undefined || semantic.data.requestKey === child.input.requestKey);
        const original = DeploymentRollbackInputV1Schema.safeParse(input.rootInput);
        return original.success && sameStrictJsonValue(original.data, child.input);
    }
    const semantic = DeploymentPromoteIntentInputV1Schema.safeParse(input.rootInput);
    // Transport preserves the original selection. The receiver proves the
    // prepared candidate and current destination/link through its existing owner.
    if (semantic.success) return semantic.data.serverId === child.input.serverId
        && semantic.data.environmentId === child.input.environmentId
        && semantic.data.sourceEnvironmentId === child.input.sourceEnvironmentId
        && semantic.data.sourceDeploymentId === child.input.sourceDeploymentId
        && semantic.data.artifact === child.input.artifact
        && (semantic.data.requestKey === undefined || semantic.data.requestKey === child.input.requestKey);
    const original = DeploymentPromoteInputV1Schema.safeParse(input.rootInput);
    if (!original.success) return false;
    // Promotion preparation alone derives these immutable references. The
    // receiver proves their contents with the canonical promotion derivation.
    const stable = ({ contentArtifactId: _artifact, contentHeaderVersion: _header,
        contentBodyVersion: _body, destinationContent: _destination, ...value }:
        z.infer<typeof DeploymentPromoteInputV1Schema>) => value;
    return sameStrictJsonValue(stable(original.data), stable(child.input));
}

/** Closed transport grammar only; Home and the installed receiver still prove current custody. */
export function readDeploymentChildRpcV1(input: Readonly<{
    rootActionId: string; effectActionId: string; method: string; params: unknown;
    deploymentChildRoot?: true;
    rootPreparationAdmission?: DeploymentPreparationAdmissionV1; reviewedChild?: ReviewedActionChildHttpProofV1;
}>): DeploymentChildRpcV1 | null {
    const effect = deploymentChildEffectActionIdForRootV1(input.rootActionId, input.rootPreparationAdmission, input.effectActionId);
    if (input.deploymentChildRoot !== true || input.effectActionId !== effect
        || input.method !== RPC_METHODS.DAEMON_DEPLOYMENT_CHILD) return null;
    const parsed = DeploymentChildRpcV1Schema.safeParse(input.params);
    if (!parsed.success || parsed.data.actionId !== input.effectActionId) return null;
    const child = parsed.data;
    if (child.actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1 && input.rootActionId !== child.actionId
        && (input.reviewedChild?.role !== DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1
            || input.reviewedChild.environmentId !== child.input.environmentId)) return null;
    return child;
}
