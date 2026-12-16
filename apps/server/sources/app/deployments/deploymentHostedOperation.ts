import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/mini';
import type { DeploymentDeployAdmissionInputV1, DeploymentRollbackAdmissionInputV1 } from '@happier-dev/protocol';
import {
    DeploymentTargetDeployInputV1Schema, DeploymentTargetRollbackInputV1Schema, DeploymentTargetRoleResultV1Schema,
    type DeploymentTargetLinkProviderContentV1,
} from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { DeploymentHostedCredentialPinV1Schema,
    type DeploymentHostedDeployAdmissionInputV1, type DeploymentHostedRollbackAdmissionInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { requiresPrivateBrokerDeploymentCustodyV1 } from '@happier-dev/protocol/deployments/vercelDeploymentIdentityV1';
import { DeploymentIdentifierV1Schema, DeploymentTimestampV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { SignedPrivateBrokerEffectV1Schema, type SignedPrivateBrokerEffectV1 } from '@happier-dev/protocol/deployments/deploymentBrokerEffectV1';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { ActionFailureCauseV1Schema } from '@happier-dev/protocol/actions/actionExecutionResult';

import { admitHostedDeploymentCredentialPinInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import type { Tx } from '@/storage/inTx';
import { isPlatformDeploymentTargetKey, readPlatformDeploymentTarget, readPlatformDeploymentTargetKey, type PlatformDeploymentTargetKey } from '@/app/workers/platformTargetRole';
import { deploymentFailure } from './deploymentAdmission';
import type { AdmittedDeploymentEnvironment } from './deploymentEnvironmentService';
import { readPlainDeploymentReceiptContentInTx, readPlainDeploymentTargetLinkContentInTx, type DeploymentContentReference } from './deploymentStoredContent';

const ownedRoleFields = { deploymentId: true, expectedDeploymentRevision: true } as const;
const legacyCredentialRef = z.optional(DeploymentTargetDeployInputV1Schema.shape.credentialRef);
const storedOperation = z.discriminatedUnion('role', [
    z.strictObject({ role: z.literal('deploy'), operands: z.extend(z.omit(DeploymentTargetDeployInputV1Schema, ownedRoleFields), { credentialRef: legacyCredentialRef }) }),
    z.strictObject({ role: z.literal('rollback'), operands: z.extend(z.omit(DeploymentTargetRollbackInputV1Schema, ownedRoleFields), { credentialRef: legacyCredentialRef }) }),
]);
const targetKey = z.custom<PlatformDeploymentTargetKey>(isPlatformDeploymentTargetKey);
const hostedReceipt = z.strictObject({
    target: targetKey,
    operation: storedOperation,
    credential: DeploymentHostedCredentialPinV1Schema,
    brokerEffect: z.optional(SignedPrivateBrokerEffectV1Schema),
    authoredIntentDigest: z.optional(z.string()),
    pendingAtProvider: z.optional(z.strictObject({
        providerDeploymentId: DeploymentIdentifierV1Schema,
        nextObservationAtMs: DeploymentTimestampV1Schema,
    })),
    outcome: z.optional(z.union([
        z.strictObject({ result: DeploymentTargetRoleResultV1Schema }),
        z.strictObject({ error: z.string().check(z.minLength(1)), failureCause: z.optional(ActionFailureCauseV1Schema) }),
    ])),
}).check(z.refine(receipt => !receipt.pendingAtProvider || Boolean(receipt.brokerEffect && !receipt.outcome)));
export type HostedDeploymentReceipt = z.infer<typeof hostedReceipt>;
export type HostedDeploymentOutcome = NonNullable<HostedDeploymentReceipt['outcome']>;

export function readHostedDeploymentReceipt(value: unknown): HostedDeploymentReceipt | null {
    const result = hostedReceipt.safeParse(value);
    return result.success ? result.data : null;
}

type HostedTarget = Readonly<{
    pluginId: string | null;
    targetKind: string;
    role: string;
    machineId?: string | null;
    machines: readonly unknown[];
}>;

export async function readHostedDeploymentGitTargetInTx(tx: Tx, requesterAccountId: string,
    loaded: AdmittedDeploymentEnvironment, link: HostedTarget & (DeploymentContentReference | { hostedProvider: { v: DeploymentTargetLinkProviderContentV1 } }),
) {
    const target = readPlatformDeploymentTargetKey(link.pluginId, link.targetKind);
    if (!target || link.role !== 'runtime' || link.machineId || link.machines.length || loaded.row.buildMachineId) {
        return deploymentFailure('unsupported_action');
    }
    const targetClaim = 'hostedProvider' in link ? { ok: true as const, content: link.hostedProvider.v }
        : await readPlainDeploymentTargetLinkContentInTx(tx, requesterAccountId, loaded.admission.owner, link);
    if (!targetClaim.ok) return targetClaim;
    const claim = targetClaim.content;
    if (!claim || claim.sourceMethod !== 'gitIntegration' || claim.repositoryAccess?.status !== 'ready') {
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
    return { ok: true as const, target, claim, principal: { ...principal, target: principal.target } };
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
    loaded: AdmittedDeploymentEnvironment, link: HostedTarget & DeploymentContentReference & Readonly<{ id: string; revision: number; sourceKind: string; detachedAt: Date | null }>,
    prior: HostedRollbackSource | null, authoredIntentDigest?: string, brokerEffect?: SignedPrivateBrokerEffectV1,
) {
    const request = brokerEffect?.request;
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
    } else if (!(await admitHostedDeploymentCredentialPinInTx(tx, requesterAccountId, credential))) {
        return deploymentFailure('deployment_access_denied');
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
            : { kind: 'repositoryRef' as const, projectSourceId: source.id, sourceRevision: source.revision,
                branch: input.branch ?? (target === 'happier.deploy.cloudflare/cloudflare-workers' && !input.commitSha
                    ? claim.preparedNative?.gitBranch ?? source.repository?.repository.defaultBranch : undefined),
                commitSha: input.commitSha },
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
        || (!(rollback && authoredContent) && reviewed.sourceIntent.sourceRevision !== source.revision)
        || reviewed.platform.targetLinkRevision !== link.revision
        || !isDeepStrictEqual(reviewed.platform.providerIdentity, claim.providerIdentity)
        || !isDeepStrictEqual(reviewed.platform.providerEnvironment, claim.providerEnvironment)
        || !isDeepStrictEqual(reviewed.platform.credentialPrincipal, claim.credentialPrincipal)) {
        return deploymentFailure('deployment_conflict');
    }

    const operands = {
        v: 1 as const, serverId: input.serverId, environmentId: input.environmentId, expectedRevision: prepared?.expectedRevision ?? loaded.row.revision,
        actionOperationId: input.actionOperationId, targetLinkId: link.id, expectedTargetLinkRevision: link.revision,
        ...(principal.target.kind === 'account' ? { credentialRef: principal.target.account } : {}),
        credentialPrincipal: principal,
        providerIdentity: claim.providerIdentity, providerEnvironment: claim.providerEnvironment,
        repositoryAccess: claim.repositoryAccess, preparedNative: claim.preparedNative,
    };
    let operation: unknown;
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
        operation = { role: 'rollback', operands: { ...operands, priorDeployment: {
            environmentId: prior.environmentId, deploymentId: prior.id, expectedRevision: prior.revision,
            providerDeploymentId: priorOutcome.result.providerDeploymentId,
        } } };
    } else {
        operation = { role: 'deploy', operands: {
            ...operands, sourceIntent: reviewed.sourceIntent, sourceMethod: 'gitIntegration',
        } };
    }
    const admitted = hostedReceipt.safeParse({ target, operation, credential, brokerEffect, authoredIntentDigest });
    if (!admitted.success) return deploymentFailure('deployment_invalid');
    return { ok: true as const, receipt: admitted.data, authoredContent };
}
