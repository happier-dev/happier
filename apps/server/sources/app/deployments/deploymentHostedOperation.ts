import type { BrokerHostedPushAdmissionV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { projectHostedDeploymentOperationV1, projectHostedDeploymentSourceIntentV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/mini';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { BrokerJobV1Schema, type BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BrokerPersonJobV1Schema, type BrokerPersonJobV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import type { DeploymentDeployAdmissionInputV1, DeploymentRollbackAdmissionInputV1 } from '@happier-dev/protocol';
import {
    DeploymentTargetRoleResultV1Schema,
    type DeploymentTargetLinkProviderContentV1,
    type DeploymentTargetRoleV1,
} from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { DeploymentHostedCredentialPinV1Schema,
    type DeploymentHostedDeployAdmissionInputV1, type DeploymentHostedRollbackAdmissionInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentTargetLinkProviderProjectionV1Schema } from '@happier-dev/protocol/deployments/deploymentTargetLinkContentV1';
import { requiresPrivateBrokerDeploymentCustodyV1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { DeploymentIdentifierV1Schema, DeploymentTimestampV1Schema, isPrivateBrokerCredentialResourceId } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { SignedPrivateBrokerEffectV1Schema, type SignedPrivateBrokerEffectV1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionExecutionResult';

import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { readHostedDeploymentCredentialUseInTx } from '@/app/teams/credentials/privateBrokerRecipient';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import { teamHostedDeploymentTargetLinkArtifactId } from '@/app/artifacts/teamHostedDeploymentArtifact';
import type { Tx } from '@/storage/inTx';
import { platformTargetSupportsRole, readPlatformDeploymentTarget, readPlatformDeploymentTargetKey } from '@/app/workers/platformTargetRole';
import { deploymentFailure, type DeploymentAuthentication } from './deploymentAdmission';
import { brokerFailure } from './privateBroker/runPrivateBrokerOperation';
import { readDeploymentCredentialCustody } from './privateBroker/submitPrivateBrokerOperation';
import type { AdmittedDeploymentEnvironment } from './deploymentEnvironmentService';
import { readPlainDeploymentReceiptContentInTx, readPlainDeploymentTargetLinkContentInTx } from './deploymentStoredContent';
import type { RetainedDeploymentArtifactContentReferenceV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';

import { hostedDeploymentOperationV1, hostedDeploymentTargetKeyV1 } from './hostedDeploymentOperationContract';
const hostedReceipt = z.strictObject({
    target: hostedDeploymentTargetKeyV1,
    operation: hostedDeploymentOperationV1,
    brokerJob: z.optional(z.union([BrokerJobV1Schema, BrokerPersonJobV1Schema])),
    brokerPush: z.optional(z.strictObject({ operationId: DeploymentIdentifierV1Schema })),
    brokerCancelJob: z.optional(BrokerJobV1Schema),
    credential: DeploymentHostedCredentialPinV1Schema,
    brokerEffect: z.optional(SignedPrivateBrokerEffectV1Schema),
    authoredIntentDigest: z.optional(z.string()),
    pendingAtProvider: z.optional(z.strictObject({
        providerDeploymentId: DeploymentIdentifierV1Schema,
        nextObservationAtMs: DeploymentTimestampV1Schema,
        cancelDispatched: z.optional(z.literal(true)),
    })),
    outcome: z.optional(z.union([
        z.strictObject({ result: DeploymentTargetRoleResultV1Schema }),
        z.strictObject({ error: z.string().check(z.minLength(1)), failureCause: z.optional(ActionFailureCauseV1Schema),
            providerDeploymentId: z.optional(DeploymentIdentifierV1Schema) }),
    ])),
}).check(z.refine(receipt => (!receipt.pendingAtProvider || !receipt.outcome) && (!receipt.brokerCancelJob || (receipt.brokerJob && 'input' in receipt.brokerJob))));
export type HostedDeploymentReceipt = z.infer<typeof hostedReceipt>;
export type HostedDeploymentOutcome = NonNullable<HostedDeploymentReceipt['outcome']>;

export function readHostedProviderDeploymentId(receipt: HostedDeploymentReceipt) {
    const outcome = receipt.outcome;
    return receipt.pendingAtProvider?.providerDeploymentId
        ?? (outcome && ('result' in outcome ? outcome.result.providerDeploymentId : outcome.providerDeploymentId));
}

export function readHostedDeploymentReceipt(value: unknown): HostedDeploymentReceipt | null {
    const result = hostedReceipt.safeParse(value);
    if (!result.success) return null;
    const { brokerEffect, brokerJob, brokerPush } = result.data;
    return [brokerEffect, brokerJob, brokerPush].filter(Boolean).length <= 1 ? result.data : null;
}

export function isDispatchedSharedHostedDeployment(startedAt: Date | null, receipt: HostedDeploymentReceipt | null) {
    return startedAt !== null && receipt?.brokerJob !== undefined && 'permission' in receipt.brokerJob;
}

type HostedTarget = Readonly<{
    pluginId: string | null;
    targetKind: string;
    role: string;
    machineId?: string | null;
    machines: readonly unknown[];
}>;

export async function readHostedDeploymentGitTargetInTx(tx: Tx, requesterAccountId: string,
    loaded: AdmittedDeploymentEnvironment, link: HostedTarget & ((RetainedDeploymentArtifactContentReferenceV1 & { id?: string }) | { hostedProvider: { v: DeploymentTargetLinkProviderContentV1 } }),
    authentication: DeploymentAuthentication, admittedTeamPush?: true,
) {
    const target = readPlatformDeploymentTargetKey(link.pluginId, link.targetKind);
    if (!target || link.role !== 'runtime' || link.machineId || link.machines.length || loaded.row.buildMachineId) {
        return deploymentFailure('unsupported_action');
    }
    const owner = loaded.admission.owner;
    if (owner.kind === 'team' && !('hostedProvider' in link)
        && (link.id === undefined || link.contentArtifactId !== teamHostedDeploymentTargetLinkArtifactId(
            { teamId: owner.teamId, environmentId: loaded.row.id }, link.id))) {
        return deploymentFailure('deployment_content_unavailable');
    }
    const targetClaim = 'hostedProvider' in link ? { ok: true as const, content: link.hostedProvider.v }
        : await readPlainDeploymentTargetLinkContentInTx(tx, requesterAccountId, owner, link, authentication, admittedTeamPush);
    if (!targetClaim.ok) return targetClaim;
    const claim = targetClaim.content;
    if (!claim || claim.sourceMethod !== 'gitIntegration' || claim.repositoryAccess?.status !== 'ready'
        || !claim.providerIdentity || !claim.providerEnvironment) {
        return deploymentFailure('unsupported_action');
    }
    const source = loaded.admission.source;
    const repository = source.repository && normalizeScmHostingRepositoryIdentity({
        kind: source.repository.provider.kind,
        deployment: source.repository.provider.baseUrl,
        repository: source.repository.repository.nameWithOwner,
    });
    if (!sameScmHostingRepositoryIdentity(repository, claim.repositoryAccess.repository)) return deploymentFailure('deployment_conflict');
    const principal = claim.credentialPrincipal;
    if (principal?.kind !== 'account'
        || principal.purpose.consumer.pluginId !== link.pluginId
        || principal.purpose.purpose !== readPlatformDeploymentTarget(target).purpose
        || (principal.target.kind !== 'account' && principal.target.kind !== 'hosted')) return deploymentFailure('deployment_access_denied');
    if ('artifactOwner' in targetClaim && loaded.admission.owner.kind === 'team'
        && (targetClaim.artifactOwner.kind !== 'team' || targetClaim.artifactOwner.teamId !== loaded.admission.owner.teamId)) {
        return deploymentFailure('deployment_content_unavailable');
    }
    return { ok: true as const, target,
        claim: { ...claim, credentialPrincipal: principal, providerIdentity: claim.providerIdentity, providerEnvironment: claim.providerEnvironment },
        principal: { ...principal, target: principal.target } };
}

export function refuseLegacyHostedDeploymentPrincipal(
    owner: AdmittedDeploymentEnvironment['admission']['owner'], requesterAccountId: string,
    principal: Extract<DeploymentTargetLinkProviderContentV1['credentialPrincipal'], { kind: 'account' }>,
) {
    if (principal.target.kind === 'hosted' && principal.target.hostedCredential.teamCredentialResourceId !== undefined) {
        return deploymentFailure('unsupported_action');
    }
    if (principal.accountId !== requesterAccountId) return owner.kind === 'team'
        ? brokerFailure('broker_credential_owner_required') : deploymentFailure('deployment_access_denied');
    return null;
}

export function projectHostedDeploymentCredentialRefusal(
    refusal: Extract<Awaited<ReturnType<typeof readHostedDeploymentCredentialUseInTx>>, { ok: false }>,
    canIdentifyStaleOwnCredential: boolean,
) {
    if (refusal.errorCode === 'deployment_access_denied') return deploymentFailure(refusal.errorCode);
    if (refusal.errorCode === 'broker_credential_owner_required' && canIdentifyStaleOwnCredential) {
        return brokerFailure('broker_credential_replaced');
    }
    return brokerFailure(refusal.errorCode);
}

/** Only the requester of an own-key press can sign its Stop. */
export function isOtherRequestersOwnHostedBrokerJob(receipt: HostedDeploymentReceipt | null, requesterAccountId: string) {
    const job = receipt?.brokerJob;
    return job !== undefined && 'input' in job
        && job.press.request.requester.accountId !== requesterAccountId;
}

export async function readHostedDeploymentRoleTargetInTx(tx: Tx, accountId: string, loaded: AdmittedDeploymentEnvironment,
    targetLinkId: string, role: DeploymentTargetRoleV1, authentication: DeploymentAuthentication) {
    const { row } = loaded;
    if (row.controllerMachineId !== null || row.runtimeTargetLinkId !== targetLinkId) return deploymentFailure('deployment_conflict');
    const link = await tx.deploymentTargetLink.findFirst({ where: { id: targetLinkId, environmentId: row.id,
        deletedAt: null, detachedAt: null, sourceKind: 'plugin' }, include: { machines: { orderBy: { position: 'asc' } } } });
    if (!link) return deploymentFailure('deployment_conflict');
    const target = await readHostedDeploymentGitTargetInTx(tx, accountId, loaded, link, authentication);
    if (!target.ok) return target;
    const refusal = refuseLegacyHostedDeploymentPrincipal(loaded.admission.owner, accountId, target.principal);
    if (refusal) return refusal;
    if (target.principal.target.kind !== 'hosted' || !await platformTargetSupportsRole(target.target, role)) {
        return deploymentFailure('unsupported_action');
    }
    return { ok: true as const, link, target, pin: target.principal.target.hostedCredential };
}

type HostedRequest = (DeploymentDeployAdmissionInputV1 | DeploymentRollbackAdmissionInputV1
    | DeploymentHostedDeployAdmissionInputV1 | DeploymentHostedRollbackAdmissionInputV1)
    & { actionOperationId: string; hostedCredential: z.output<typeof DeploymentHostedCredentialPinV1Schema> };
type HostedRollbackSource = Readonly<{
    contentArtifactId: string | null;
    contentHeaderVersion: number | null;
    contentBodyVersion: number | null;
    id: string;
    environmentId: string;
    revision: number;
    requestKey: string;
    targetLinkId: string;
    acceptedHostedOperation: unknown;
}>;

export async function admitHostedDeploymentInTx(tx: Tx, requesterAccountId: string, input: HostedRequest,
    loaded: AdmittedDeploymentEnvironment, link: HostedTarget & RetainedDeploymentArtifactContentReferenceV1 & Readonly<{ id: string; revision: number; sourceKind: string; detachedAt: Date | null }>,
    prior: HostedRollbackSource | null, authentication: DeploymentAuthentication, authoredIntentDigest?: string,
    brokerAuthority?: SignedPrivateBrokerEffectV1 | BrokerJobV1 | BrokerPersonJobV1,
    brokerPush?: BrokerHostedPushAdmissionV1,
) {
    const brokerEffect = brokerAuthority && 'request' in brokerAuthority ? brokerAuthority : undefined;
    const request = brokerEffect?.request;
    const brokerJob = brokerAuthority && 'press' in brokerAuthority ? brokerAuthority : undefined;
    const credential = input.hostedCredential;
    if (link.sourceKind !== 'plugin' || link.detachedAt) return deploymentFailure('unsupported_action');
    const rollback = 'deploymentId' in input;
    const prepared = 'contentArtifactId' in input ? input : null;
    if (rollback && 'restoreBackupId' in input && input.restoreBackupId || !rollback && 'contentArtifactId' in input
        && (input.pendingDeploy || input.whenBusy === 'supersede' || input.onFailure || input.services || input.approvalProfileId)) {
        return deploymentFailure('unsupported_action');
    }

    const admittedTeamPush = brokerPush?.teamId === undefined ? undefined : brokerPush;
    if (admittedTeamPush && admittedTeamPush.targetLinkId !== link.id) {
        return deploymentFailure('deployment_conflict');
    }
    const gitTarget = await readHostedDeploymentGitTargetInTx(tx, requesterAccountId, loaded, link, authentication,
        admittedTeamPush ? true : undefined);
    if (!gitTarget.ok) return gitTarget;
    const { claim, principal, target } = gitTarget;
    const owner = loaded.admission.owner;
    const pin = principal.target.kind === 'hosted' ? principal.target.hostedCredential : null;
    const teamHomeCustody = owner.kind === 'team' && readDeploymentCredentialCustody() === 'home';
    if (request || (brokerPush && !admittedTeamPush) || !pin || isPrivateBrokerCredentialResourceId(pin.resourceId)) {
        const refusal = refuseLegacyHostedDeploymentPrincipal(owner, requesterAccountId, principal);
        if (refusal) return refusal;
        if (credential.teamCredentialResourceId !== undefined || pin && pin.resourceId !== credential.resourceId) {
            return deploymentFailure('deployment_access_denied');
        }
        if (owner.kind === 'team' && !request && !brokerJob
            && (!teamHomeCustody || isPrivateBrokerCredentialResourceId(credential.resourceId))) {
            return brokerFailure('broker_signer_unavailable');
        }
    }
    const source = loaded.admission.source;
    if (request) {
        if (!requiresPrivateBrokerDeploymentCustodyV1(link.pluginId, link.targetKind) || principal.target.kind !== 'hosted') {
            return deploymentFailure('deployment_access_denied');
        }
        if (request.projectSourceId !== source.id || request.sourceRevision !== source.revision
            || request.expectedTargetLinkRevision !== link.revision
            || request.providerAccountId !== claim.providerIdentity?.providerAccountId
            || request.providerProjectId !== claim.providerIdentity?.providerResourceId
            || !isDeepStrictEqual(request.providerEnvironment, claim.providerEnvironment)
            || !sameScmHostingRepositoryIdentity(request.repository, claim.repositoryAccess?.repository)) {
            return deploymentFailure('deployment_conflict');
        }
    } else if (brokerPush) {
        const signedPrincipal = brokerPush.claim.credentialPrincipal;
        const signedHostedCredential = signedPrincipal?.kind === 'account' && signedPrincipal.target.kind === 'hosted'
            ? signedPrincipal.target.hostedCredential : null;
        if (!requiresPrivateBrokerDeploymentCustodyV1(link.pluginId, link.targetKind)
            || principal.target.kind !== 'hosted' || signedHostedCredential === null
            || principal.target.hostedCredential.resourceId !== signedHostedCredential.resourceId
            || principal.target.hostedCredential.resourceRevision !== signedHostedCredential.resourceRevision
            || principal.target.hostedCredential.teamCredentialResourceId !== signedHostedCredential.teamCredentialResourceId
            || signedPrincipal?.kind !== 'account' || principal.accountId !== signedPrincipal.accountId
            || brokerPush.claim.providerIdentity?.providerAccountId !== claim.providerIdentity?.providerAccountId
            || brokerPush.claim.providerIdentity?.providerResourceId !== claim.providerIdentity?.providerResourceId
            || !isDeepStrictEqual(brokerPush.claim.providerEnvironment, claim.providerEnvironment)
            || !sameScmHostingRepositoryIdentity(brokerPush.claim.repositoryAccess?.repository, claim.repositoryAccess?.repository)
            || brokerPush.source.id !== source.id) {
            return deploymentFailure('deployment_conflict');
        }
    } else {
        if (pin?.teamCredentialResourceId !== credential.teamCredentialResourceId) {
            return credential.teamCredentialResourceId === undefined
                ? brokerFailure('broker_credential_owner_required') : deploymentFailure('deployment_access_denied');
        }
        const binding = await readHostedDeploymentCredentialUseInTx(tx, {
            homeId: input.serverId, requesterAccountId, authentication,
            environment: { id: loaded.row.id, owner },
            credential: pin && (pin.teamCredentialResourceId !== undefined || principal.accountId !== requesterAccountId)
                ? pin : credential,
        });
        if (!binding.ok) return projectHostedDeploymentCredentialRefusal(binding, principal.accountId === requesterAccountId);
        if (principal.accountId !== (binding.kind === 'shared' ? binding.ownerAccountId : requesterAccountId)
            || pin && pin.resourceId !== credential.resourceId) return deploymentFailure('deployment_access_denied');
        if (binding.custody === 'broker') {
            if (!brokerJob) return brokerFailure('broker_signer_unavailable');
            if (!pin || pin.resourceRevision !== credential.resourceRevision || brokerJob.press.request.entries.length !== 1
                || brokerJob.press.request.entries[0]?.entryDigest !== binding.entryDigest) {
                return deploymentFailure('deployment_conflict');
            }
            if (binding.kind === 'shared') {
                if (!('permission' in brokerJob) || brokerJob.teamId !== binding.teamId
                    || brokerJob.resourceId !== binding.teamCredentialResourceId
                    || !isDeepStrictEqual(brokerJob.permission, binding.permission)) return deploymentFailure('deployment_conflict');
            } else if ('permission' in brokerJob) return deploymentFailure('deployment_conflict');
        } else {
            if (owner.kind === 'team' && !teamHomeCustody) return brokerFailure('broker_signer_unavailable');
            if (brokerJob) return deploymentFailure('deployment_conflict');
        }
    }

    const contentReference = prepared ?? (prior?.contentArtifactId && prior.contentHeaderVersion !== null && prior.contentBodyVersion !== null
        ? { contentArtifactId: prior.contentArtifactId, contentHeaderVersion: prior.contentHeaderVersion,
            contentBodyVersion: prior.contentBodyVersion } : null);
    const candidate = contentReference
        ? await readPlainDeploymentReceiptContentInTx(tx, requesterAccountId, loaded.admission.owner, contentReference, authentication) : null;
    if (candidate && !candidate.ok) return candidate;
    const authoredContent = 'contentArtifactId' in input ? null : {
        sourceMethod: 'gitIntegration' as const,
        sourceIntent: rollback ? candidate?.content?.sourceIntent
            : projectHostedDeploymentSourceIntentV1({
                source: { id: source.id, revision: source.revision, defaultBranch: source.repository?.repository.defaultBranch ?? undefined },
                target, preparedBranch: claim.preparedNative?.gitBranch, branch: input.branch, commitSha: input.commitSha,
            }),
        ...(!rollback && input.reason !== undefined ? { reason: input.reason } : {}),
        machines: [], images: [], machineResults: [], steps: [],
        platform: { ...DeploymentTargetLinkProviderProjectionV1Schema.parse(claim), targetLinkRevision: link.revision,
            observation: { v: 1 as const, state: 'queued' as const, observedAtMs: (await readTransactionDatabaseTime(tx)).getTime() } },
    };
    const reviewed = authoredContent ?? candidate?.content;
    if (!reviewed || !('platform' in reviewed) || !reviewed.platform || reviewed.sourceMethod !== 'gitIntegration'
        || (reviewed.sourceIntent?.kind !== 'repository' && reviewed.sourceIntent?.kind !== 'repositoryRef')) {
        return deploymentFailure('unsupported_action');
    }
    if (reviewed.sourceIntent.projectSourceId !== source.id
        || (!rollback && reviewed.sourceIntent.sourceRevision !== source.revision)
        || reviewed.platform.targetLinkRevision !== link.revision
        || !isDeepStrictEqual(reviewed.platform.providerIdentity, claim.providerIdentity)
        || !isDeepStrictEqual(reviewed.platform.providerEnvironment, claim.providerEnvironment)
        || !isDeepStrictEqual(reviewed.platform.credentialPrincipal, claim.credentialPrincipal)) {
        return deploymentFailure('deployment_conflict');
    }

    const operationInput = {
        serverId: input.serverId, environmentId: input.environmentId, environmentRevision: prepared?.expectedRevision ?? loaded.row.revision,
        actionOperationId: input.actionOperationId, targetLinkId: link.id, targetLinkRevision: link.revision,
        claim: { ...claim, credentialPrincipal: principal },
    };
    let operation;
    if (rollback) {
        const priorHosted = readHostedDeploymentReceipt(prior?.acceptedHostedOperation);
        const priorOutcome = priorHosted?.outcome;
        if (!prior || prior.targetLinkId !== link.id
            || priorHosted?.target !== target || !priorOutcome || !('result' in priorOutcome)
            || (request?.operation === 'vercel.rollback'
                && (request.priorDeploymentId !== prior.id || priorHosted.brokerEffect?.request.operationId !== prior.id))
            || !priorOutcome.result.providerDeploymentId
            || !isDeepStrictEqual(priorHosted.operation.operands.providerIdentity, claim.providerIdentity)
            || !isDeepStrictEqual(priorHosted.operation.operands.providerEnvironment, claim.providerEnvironment)) {
            return deploymentFailure('deployment_conflict');
        }
        operation = projectHostedDeploymentOperationV1({ ...operationInput, role: 'rollback', priorDeployment: {
            environmentId: prior.environmentId, deploymentId: prior.id, expectedRevision: prior.revision,
            providerDeploymentId: priorOutcome.result.providerDeploymentId,
        } });
    } else {
        operation = projectHostedDeploymentOperationV1({ ...operationInput, role: 'deploy', sourceIntent: reviewed.sourceIntent });
    }
    const admitted = hostedReceipt.safeParse({ target, operation, credential, brokerEffect, brokerJob,
        ...(brokerPush ? { brokerPush: { operationId: brokerPush.operationId } } : {}), authoredIntentDigest });
    if (!admitted.success) return deploymentFailure('deployment_invalid');
    if (brokerJob) {
        const projectedInput = projectNativeJsonValueForTransport({ target, ...admitted.data.operation });
        const press = brokerJob.press.request;
        const matches = 'permission' in brokerJob
            ? press.inputDigest === computeActionInputApprovalDigestV1(press.actionId, projectedInput)
            : isDeepStrictEqual(brokerJob.input, projectedInput);
        if (!matches) return deploymentFailure('deployment_conflict');
    }
    return { ok: true as const, receipt: admitted.data, authoredContent };
}

/** Preserve an admitted Broker push refusal in the Environment's ordinary deployment history. */
export async function createRefusedBrokerHostedDeploymentInTx(tx: Tx, requesterAccountId: string,
    input: HostedRequest, loaded: AdmittedDeploymentEnvironment,
    link: HostedTarget & RetainedDeploymentArtifactContentReferenceV1 & Readonly<{ id: string; revision: number; sourceKind: string; detachedAt: Date | null }>,
    brokerPush: BrokerHostedPushAdmissionV1, failure: Readonly<{ error: string }>, authentication: DeploymentAuthentication, authoredIntentDigest?: string,
) {
    // A push names its branch and commit itself: neither a rollback nor content prepared on a computer.
    if ('deploymentId' in input || 'contentArtifactId' in input) return null;
    const targetState = await readHostedDeploymentGitTargetInTx(tx, requesterAccountId, loaded, link, authentication);
    if (!targetState.ok) return null;
    const { claim, principal, target } = targetState;
    if (principal.target.kind !== 'hosted'
        || refuseLegacyHostedDeploymentPrincipal(loaded.admission.owner, requesterAccountId, principal)) return null;
    const source = loaded.admission.source;
    const sourceIntent = projectHostedDeploymentSourceIntentV1({
        source: { id: source.id, revision: source.revision, defaultBranch: source.repository?.repository.defaultBranch ?? undefined },
        target, preparedBranch: claim.preparedNative?.gitBranch, branch: input.branch, commitSha: input.commitSha,
    });
    const operation = projectHostedDeploymentOperationV1({
        serverId: input.serverId, environmentId: input.environmentId, environmentRevision: loaded.row.revision,
        actionOperationId: input.actionOperationId, targetLinkId: link.id, targetLinkRevision: link.revision,
        claim: { ...claim, credentialPrincipal: principal }, role: 'deploy', sourceIntent,
    });
    const observedAtMs = (await readTransactionDatabaseTime(tx)).getTime();
    const authoredContent = {
        sourceMethod: 'gitIntegration' as const, sourceIntent,
        machines: [], images: [], machineResults: [], steps: [],
        platform: { ...DeploymentTargetLinkProviderProjectionV1Schema.parse(claim), targetLinkRevision: link.revision,
            observation: { v: 1 as const, state: 'failed' as const, observedAtMs } },
    };
    const receipt = hostedReceipt.safeParse({ target, operation, credential: input.hostedCredential,
        brokerPush: { operationId: brokerPush.operationId }, authoredIntentDigest,
        outcome: { error: failure.error },
    });
    return receipt.success ? { ok: true as const, receipt: receipt.data, authoredContent } : null;
}
