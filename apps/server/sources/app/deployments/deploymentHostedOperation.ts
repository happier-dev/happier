import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod/mini';
import { hasDeploymentReceiptContentV1, type DeploymentDeployAdmissionInputV1, type DeploymentRollbackAdmissionInputV1 } from '@happier-dev/protocol';
import {
    DeploymentTargetDeployInputV1Schema, DeploymentTargetRollbackInputV1Schema, DeploymentTargetRoleResultV1Schema,
    type DeploymentTargetLinkProviderContentV1,
} from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { DeploymentHostedCredentialPinV1Schema, type DeploymentHostedDeployAdmissionInputV1, type DeploymentHostedRollbackAdmissionInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';

import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import type { Tx } from '@/storage/inTx';
import { hostedApiDeploymentTargets, readHostedApiDeploymentTargetKey, type HostedApiDeploymentTargetKey } from '@/app/workers/hostedApiDeploymentTargets';
import { deploymentFailure } from './deploymentAdmission';
import type { AdmittedDeploymentEnvironment } from './deploymentEnvironmentService';
import { readPlainDeploymentReceiptContentInTx, readPlainDeploymentTargetLinkContentInTx, type DeploymentContentReference } from './deploymentStoredContent';
import { admitHostedDeploymentCredentialPinInTx } from '@/app/account/savedSecrets/savedSecretResourceService';

const ownedRoleFields = { deploymentId: true, expectedDeploymentRevision: true } as const;
const legacyCredentialRef = z.optional(DeploymentTargetDeployInputV1Schema.shape.credentialRef);
const storedOperation = z.discriminatedUnion('role', [
    z.strictObject({ role: z.literal('deploy'), operands: z.extend(z.omit(DeploymentTargetDeployInputV1Schema, ownedRoleFields), { credentialRef: legacyCredentialRef }) }),
    z.strictObject({ role: z.literal('rollback'), operands: z.extend(z.omit(DeploymentTargetRollbackInputV1Schema, ownedRoleFields), { credentialRef: legacyCredentialRef }) }),
]);
const targetKey = z.custom<HostedApiDeploymentTargetKey>(value => typeof value === 'string' && Object.hasOwn(hostedApiDeploymentTargets, value));
const hostedReceipt = z.strictObject({
    target: targetKey,
    operation: storedOperation,
    credential: DeploymentHostedCredentialPinV1Schema,
    authoredIntentDigest: z.optional(z.string()),
    outcome: z.optional(z.union([
        z.strictObject({ result: DeploymentTargetRoleResultV1Schema }),
        z.strictObject({ error: z.string().check(z.minLength(1)) }),
    ])),
});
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
    const target = readHostedApiDeploymentTargetKey(link.pluginId, link.targetKind);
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
        || principal.purpose.purpose !== hostedApiDeploymentTargets[target].purpose
        || (principal.target.kind !== 'account' && principal.target.kind !== 'hosted')) return deploymentFailure('deployment_access_denied');
    return { ok: true as const, target, claim, principal: { ...principal, target: principal.target } };
}

type HostedRequest = DeploymentDeployAdmissionInputV1 | DeploymentRollbackAdmissionInputV1
    | ((DeploymentHostedDeployAdmissionInputV1 | DeploymentHostedRollbackAdmissionInputV1) & { actionOperationId: string });
type HostedRollbackSource = Readonly<{
    contentArtifactId: string | null;
    contentHeaderVersion: number | null;
    contentBodyVersion: number | null;
    id: string;
    environmentId: string;
    revision: number;
    targetLinkId: string;
    acceptedHostedOperation: unknown;
}>;

export async function admitHostedDeploymentInTx(tx: Tx, requesterAccountId: string, input: HostedRequest,
    loaded: AdmittedDeploymentEnvironment, link: HostedTarget & DeploymentContentReference & Readonly<{ id: string; revision: number; sourceKind: string; detachedAt: Date | null }>,
    prior: HostedRollbackSource | null, authoredIntentDigest?: string,
) {
    const credential = input.hostedCredential;
    if (!credential || link.sourceKind !== 'plugin' || link.detachedAt) return deploymentFailure('unsupported_action');
    const rollback = 'deploymentId' in input;
    if (rollback && 'restoreBackupId' in input && input.restoreBackupId || !rollback && 'contentArtifactId' in input
        && (input.pendingDeploy || input.whenBusy === 'supersede' || input.onFailure || input.services || input.approvalProfileId)) {
        return deploymentFailure('unsupported_action');
    }

    const [gitTarget, candidate, credentialAdmitted] = await Promise.all([
        readHostedDeploymentGitTargetInTx(tx, requesterAccountId, loaded, link),
        'contentArtifactId' in input ? readPlainDeploymentReceiptContentInTx(tx, requesterAccountId, loaded.admission.owner, input)
            : prior && hasDeploymentReceiptContentV1(prior) && prior.contentHeaderVersion !== null && prior.contentBodyVersion !== null
                ? readPlainDeploymentReceiptContentInTx(tx, requesterAccountId, loaded.admission.owner, {
                    contentArtifactId: prior.contentArtifactId, contentHeaderVersion: prior.contentHeaderVersion,
                    contentBodyVersion: prior.contentBodyVersion,
                }) : null,
        admitHostedDeploymentCredentialPinInTx(tx, requesterAccountId, credential),
    ]);
    if (!gitTarget.ok) return gitTarget;
    if (candidate && !candidate.ok) return candidate;
    if (!credentialAdmitted) return deploymentFailure('deployment_access_denied');
    const { claim, principal, target } = gitTarget;
    if (principal.target.kind === 'hosted' && principal.target.hostedCredential.resourceId !== credential.resourceId) {
        return deploymentFailure('deployment_access_denied');
    }
    const source = loaded.admission.source;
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
        v: 1 as const, serverId: input.serverId, environmentId: input.environmentId, expectedRevision: 'expectedRevision' in input ? input.expectedRevision : loaded.row.revision,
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
    const admitted = hostedReceipt.safeParse({ target, operation, credential, authoredIntentDigest });
    if (!admitted.success) return deploymentFailure('deployment_invalid');
    return { ok: true as const, receipt: admitted.data, authoredContent };
}
