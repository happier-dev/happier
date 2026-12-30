import { projectHostedDeploymentOperationV1, projectHostedDeploymentSourceIntentV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/mini';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { BrokerJobV1Schema, type BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import type { DeploymentDeployAdmissionInputV1, DeploymentRollbackAdmissionInputV1 } from '@happier-dev/protocol';
import {
    DeploymentTargetRoleResultV1Schema,
    type DeploymentTargetLinkProviderContentV1,
    type DeploymentTargetRoleV1,
} from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { DeploymentHostedCredentialPinV1Schema,
    PRIVATE_VERCEL_BROKER_PLUGIN_ID, type DeploymentHostedDeployAdmissionInputV1, type DeploymentHostedRollbackAdmissionInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
    DeploymentBrokerGrantEffectV1Schema, type DeploymentBrokerGrantEffectV1,
    type DeploymentBrokerGrantMutationV1,
    sameDeploymentBrokerGrantNativeSourceV1,
} from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { requiresPrivateBrokerDeploymentCustodyV1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { DeploymentIdentifierV1Schema, DeploymentTimestampV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { SignedPrivateBrokerEffectV1Schema, type SignedPrivateBrokerEffectV1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionExecutionResult';

import { admitHostedDeploymentCredentialPinInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import type { Tx } from '@/storage/inTx';
import { platformTargetSupportsRole, readPlatformDeploymentTarget, readPlatformDeploymentTargetKey } from '@/app/workers/platformTargetRole';
import { deploymentFailure, type DeploymentAuthentication } from './deploymentAdmission';
import { brokerFailure } from './privateBroker/runPrivateBrokerOperation';
import type { AdmittedDeploymentEnvironment } from './deploymentEnvironmentService';
import { readPlainDeploymentReceiptContentInTx, readPlainDeploymentTargetLinkContentInTx } from './deploymentStoredContent';
import type { RetainedDeploymentArtifactContentReferenceV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';

import { hostedDeploymentOperationV1, hostedDeploymentTargetKeyV1 } from './hostedDeploymentOperationContract';
const hostedReceipt = z.strictObject({
    target: hostedDeploymentTargetKeyV1,
    operation: hostedDeploymentOperationV1,
    brokerJob: z.optional(BrokerJobV1Schema),
    brokerCancelJob: z.optional(BrokerJobV1Schema),
    credential: DeploymentHostedCredentialPinV1Schema,
    brokerEffect: z.optional(SignedPrivateBrokerEffectV1Schema),
    brokerGrantEffect: z.optional(DeploymentBrokerGrantEffectV1Schema),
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
}).check(z.refine(receipt => (!receipt.pendingAtProvider || !receipt.outcome) && (!receipt.brokerCancelJob || !!receipt.brokerJob)));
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
    const { brokerEffect, brokerGrantEffect, brokerJob } = result.data;
    return [brokerEffect, brokerGrantEffect, brokerJob].filter(Boolean).length <= 1 ? result.data : null;
}

type HostedTarget = Readonly<{
    pluginId: string | null;
    targetKind: string;
    role: string;
    machineId?: string | null;
    machines: readonly unknown[];
}>;

export async function readHostedDeploymentGitTargetInTx(tx: Tx, requesterAccountId: string,
    loaded: AdmittedDeploymentEnvironment, link: HostedTarget & (RetainedDeploymentArtifactContentReferenceV1 | { hostedProvider: { v: DeploymentTargetLinkProviderContentV1 } }),
) {
    const target = readPlatformDeploymentTargetKey(link.pluginId, link.targetKind);
    if (!target || link.role !== 'runtime' || link.machineId || link.machines.length || loaded.row.buildMachineId) {
        return deploymentFailure('unsupported_action');
    }
    const targetClaim = 'hostedProvider' in link ? { ok: true as const, content: link.hostedProvider.v }
        : await readPlainDeploymentTargetLinkContentInTx(tx, requesterAccountId, loaded.admission.owner, link);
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
    if (principal?.kind !== 'account' || principal.accountId !== requesterAccountId
        || principal.purpose.consumer.pluginId !== link.pluginId
        || principal.purpose.purpose !== readPlatformDeploymentTarget(target).purpose
        || (principal.target.kind !== 'account' && principal.target.kind !== 'hosted')) return deploymentFailure('deployment_access_denied');
    return { ok: true as const, target,
        claim: { ...claim, credentialPrincipal: principal, providerIdentity: claim.providerIdentity, providerEnvironment: claim.providerEnvironment },
        principal: { ...principal, target: principal.target } };
}

export async function readHostedDeploymentRoleTargetInTx(tx: Tx, accountId: string, loaded: AdmittedDeploymentEnvironment,
    targetLinkId: string, role: DeploymentTargetRoleV1) {
    const { row } = loaded;
    if (row.controllerMachineId !== null || row.runtimeTargetLinkId !== targetLinkId) return deploymentFailure('deployment_conflict');
    const link = await tx.deploymentTargetLink.findFirst({ where: { id: targetLinkId, environmentId: row.id,
        deletedAt: null, detachedAt: null, sourceKind: 'plugin' }, include: { machines: { orderBy: { position: 'asc' } } } });
    if (!link) return deploymentFailure('deployment_conflict');
    const target = await readHostedDeploymentGitTargetInTx(tx, accountId, loaded, link);
    if (!target.ok) return target;
    if (target.principal.target.kind !== 'hosted' || !await platformTargetSupportsRole(target.target, role)) {
        return deploymentFailure('unsupported_action');
    }
    return { ok: true as const, link, target, pin: target.principal.target.hostedCredential };
}

export async function admitHostedDeploymentGrantMutationInTx(tx: Tx, requesterAccountId: string,
    request: Extract<DeploymentBrokerGrantMutationV1['request'], { grant: unknown }>,
    loaded: AdmittedDeploymentEnvironment,
) {
    const { grant } = request;
    if (!loaded.admission.canManage || loaded.admission.owner.kind !== 'account'
        || loaded.admission.owner.accountId !== requesterAccountId) return deploymentFailure('deployment_access_denied');
    if (loaded.row.deletedAt || loaded.row.controllerMachineId !== null
        || loaded.admission.source.id !== grant.projectSourceId || loaded.row.runtimeTargetLinkId !== grant.targetLinkId) {
        return deploymentFailure('deployment_conflict');
    }
    const link = await tx.deploymentTargetLink.findFirst({
        where: { id: grant.targetLinkId, environmentId: grant.environmentId, deletedAt: null, detachedAt: null },
        include: { machines: true },
    });
    if (!link || link.sourceKind !== 'plugin') return deploymentFailure('deployment_conflict');
    const target = await readHostedDeploymentGitTargetInTx(tx, requesterAccountId, loaded, link);
    if (!target.ok) return target;
    if (target.principal.target.kind !== 'hosted'
        || target.principal.target.hostedCredential.resourceId !== request.resourceId) return deploymentFailure('deployment_access_denied');
    const { claim } = target;
    return target.target === grant.targetKey
        && isDeepStrictEqual(grant.providerIdentity, claim.providerIdentity)
        && isDeepStrictEqual(grant.providerEnvironment, claim.providerEnvironment)
        && sameScmHostingRepositoryIdentity(grant.repository, claim.repositoryAccess?.repository)
        && sameDeploymentBrokerGrantNativeSourceV1(grant, {
            branch: claim.preparedNative?.gitBranch, gitSource: claim.preparedNative?.gitSource,
        }) ? { ok: true as const } : deploymentFailure('deployment_conflict');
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
    brokerAuthority?: SignedPrivateBrokerEffectV1 | DeploymentBrokerGrantEffectV1 | BrokerJobV1,
) {
    const brokerEffect = brokerAuthority && 'request' in brokerAuthority ? brokerAuthority : undefined;
    const brokerGrantEffect = brokerAuthority && 'role' in brokerAuthority ? brokerAuthority : undefined;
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

    const gitTarget = await readHostedDeploymentGitTargetInTx(tx, requesterAccountId, loaded, link);
    if (!gitTarget.ok) return gitTarget;
    const { claim, principal, target } = gitTarget;
    if (principal.target.kind === 'hosted' && principal.target.hostedCredential.resourceId !== credential.resourceId) {
        return deploymentFailure('deployment_access_denied');
    }
    const source = loaded.admission.source;
    if (brokerGrantEffect && (principal.target.kind !== 'hosted'
        || principal.target.hostedCredential.resourceRevision !== credential.resourceRevision
        || !claim.preparedNative?.gitBranch
        || ('branch' in input && input.branch !== undefined && input.branch !== claim.preparedNative.gitBranch)
        || target !== readPlatformDeploymentTargetKey(PRIVATE_VERCEL_BROKER_PLUGIN_ID, 'vercel'))) {
        return deploymentFailure('deployment_conflict');
    }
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
    } else if (!brokerGrantEffect) {
        const binding = await admitHostedDeploymentCredentialPinInTx(tx, requesterAccountId, credential, authentication);
        if (!binding) return deploymentFailure('deployment_access_denied');
        if ('error' in binding) return brokerFailure(binding.error);
        if (binding.custody === 'broker') {
            if (!brokerJob) return brokerFailure('broker_signer_unavailable');
            if (principal.target.kind !== 'hosted' || principal.target.hostedCredential.resourceRevision !== credential.resourceRevision
                || brokerJob.press.request.entries.length !== 1 || brokerJob.press.request.entries[0]?.entryDigest !== binding.entryDigest) {
                return deploymentFailure('deployment_conflict');
            }
        } else if (brokerJob) return deploymentFailure('deployment_conflict');
    }

    const contentReference = prepared ?? (prior?.contentArtifactId && prior.contentHeaderVersion !== null && prior.contentBodyVersion !== null
        ? { contentArtifactId: prior.contentArtifactId, contentHeaderVersion: prior.contentHeaderVersion,
            contentBodyVersion: prior.contentBodyVersion } : null);
    const candidate = contentReference
        ? await readPlainDeploymentReceiptContentInTx(tx, requesterAccountId, loaded.admission.owner, contentReference) : null;
    if (candidate && !candidate.ok) return candidate;
    const authoredContent = 'contentArtifactId' in input ? null : {
        sourceMethod: 'gitIntegration' as const,
        sourceIntent: rollback ? candidate?.content?.sourceIntent
            : projectHostedDeploymentSourceIntentV1({
                source: { id: source.id, revision: source.revision, defaultBranch: source.repository?.repository.defaultBranch ?? undefined },
                target, preparedBranch: claim.preparedNative?.gitBranch, branch: input.branch, commitSha: input.commitSha,
                usesLegacyGrant: !!brokerGrantEffect,
            }),
        ...(!rollback && input.reason !== undefined ? { reason: input.reason } : {}),
        machines: [], images: [], machineResults: [], steps: [],
        platform: { ...claim, targetLinkRevision: link.revision,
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
    const admitted = hostedReceipt.safeParse({ target, operation, credential, brokerEffect, brokerGrantEffect, brokerJob, authoredIntentDigest });
    if (!admitted.success) return deploymentFailure('deployment_invalid');
    if (brokerJob && !isDeepStrictEqual(brokerJob.input,
        projectNativeJsonValueForTransport({ target, ...admitted.data.operation }))) return deploymentFailure('deployment_conflict');
    return { ok: true as const, receipt: admitted.data, authoredContent };
}
