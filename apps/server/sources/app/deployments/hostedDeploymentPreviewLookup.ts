import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentNativePreviewLinkCompletedV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentTargetFindPreviewResultV1Schema, type DeploymentTargetFindPreviewInputV1,
    type DeploymentTargetFindPreviewResultV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';

import type { OutboundIdentityFetch } from '@/app/net/outboundIdentityFetch';
import { createHostedDeploymentHttp } from '@/app/workers/hostedDeploymentTargetRead';
import { platformTargetSupportsRole, readPlatformDeploymentTarget, runPlatformTargetRole,
    type PlatformDeploymentTargetKey } from '@/app/workers/platformTargetRole';

const HOSTED_NATIVE_PREVIEW_LOOKUP_CONCURRENCY = 4;

export type HostedNativePreviewCandidate = Readonly<{
    environmentId: string;
    targetLinkId: string;
    findInput: HostedApiFindPreviewInput;
}>;

async function lookupHostedNativePreviewCandidate(
    candidate: HostedNativePreviewCandidate,
    signal: AbortSignal,
    fetchProvider: OutboundIdentityFetch['fetch'] | undefined,
): Promise<DeploymentNativePreviewLinkCompletedV1> {
    signal.throwIfAborted();
    try {
        const result = await findHostedApiPreviewDeployment(candidate.findInput, signal, fetchProvider);
        return { environmentId: candidate.environmentId, targetLinkId: candidate.targetLinkId, result };
    } catch (error) {
        if (signal.aborted) throw error;
        const errorCode = isPluginError(error) ? error.code : 'provider_request_failed';
        return {
            environmentId: candidate.environmentId,
            targetLinkId: candidate.targetLinkId,
            failure: {
                ok: false,
                errorCode,
                error: errorCode,
                ...(isPluginError(error) && error.details !== undefined ? { details: error.details } : {}),
                failureCause: projectActionFailureCauseV1(error, 'deployment.findPreview'),
            },
        };
    }
}

export async function lookupHostedNativePreviewCandidates(
    candidates: readonly HostedNativePreviewCandidate[],
    signal: AbortSignal,
    fetchProvider?: OutboundIdentityFetch['fetch'],
): Promise<DeploymentNativePreviewLinkCompletedV1[]> {
    if (candidates.length === 0) return [];
    const lookupResults = new Array<DeploymentNativePreviewLinkCompletedV1>(candidates.length);
    let nextIndex = 0;
    const workerCount = Math.min(HOSTED_NATIVE_PREVIEW_LOOKUP_CONCURRENCY, candidates.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
        while (nextIndex < candidates.length) {
            signal.throwIfAborted();
            const index = nextIndex;
            nextIndex += 1;
            lookupResults[index] = await lookupHostedNativePreviewCandidate(
                candidates[index]!,
                signal,
                fetchProvider,
            );
        }
    }));
    return lookupResults;
}

export type HostedApiFindPreviewInput = Readonly<{
    target: PlatformDeploymentTargetKey;
    secretValue: string;
    serverId: string;
    environmentId: string;
    expectedRevision: number;
    targetLinkId: string;
    expectedTargetLinkRevision: number;
    credentialPrincipal: DeploymentTargetFindPreviewInputV1['credentialPrincipal'];
    providerIdentity: DeploymentTargetFindPreviewInputV1['providerIdentity'];
    providerEnvironment: DeploymentTargetFindPreviewInputV1['providerEnvironment'];
    repositoryAccess?: DeploymentTargetFindPreviewInputV1['repositoryAccess'];
    preparedNative?: DeploymentTargetFindPreviewInputV1['preparedNative'];
    repository: DeploymentTargetFindPreviewInputV1['repository'];
    pullRequestNumber?: number;
    headBranch?: string;
    headSha?: string;
    pullRequests?: DeploymentTargetFindPreviewInputV1['pullRequests'];
}>;

/** Read-only hosted preview lookup without a HostedDeploymentExecution receipt. */
async function findHostedApiPreviewDeployment(
    input: HostedApiFindPreviewInput,
    signal: AbortSignal,
    fetchProvider: OutboundIdentityFetch['fetch'] = globalThis.fetch,
): Promise<DeploymentTargetFindPreviewResultV1> {
    signal.throwIfAborted();
    if (!(await platformTargetSupportsRole(input.target, 'findPreview'))) {
        return { v: 1, kind: 'unmatched' };
    }
    const target = readPlatformDeploymentTarget(input.target);
    const http = createHostedDeploymentHttp(target, input.secretValue, fetchProvider);
    const operands = {
        v: 1 as const,
        serverId: input.serverId,
        environmentId: input.environmentId,
        expectedRevision: input.expectedRevision,
        targetLinkId: input.targetLinkId,
        expectedTargetLinkRevision: input.expectedTargetLinkRevision,
        credentialPrincipal: input.credentialPrincipal,
        providerIdentity: input.providerIdentity,
        providerEnvironment: input.providerEnvironment,
        ...(input.repositoryAccess ? { repositoryAccess: input.repositoryAccess } : {}),
        ...(input.preparedNative ? { preparedNative: input.preparedNative } : {}),
        repository: input.repository,
        ...(input.pullRequestNumber === undefined ? {} : { pullRequestNumber: input.pullRequestNumber }),
        ...(input.headBranch === undefined ? {} : { headBranch: input.headBranch }),
        ...(input.headSha === undefined ? {} : { headSha: input.headSha }),
        ...(input.pullRequests === undefined ? {} : { pullRequests: input.pullRequests }),
    };
    const raw = await runPlatformTargetRole(input.target, 'findPreview', operands, { http, signal, now: Date.now });
    return DeploymentTargetFindPreviewResultV1Schema.parse(raw);
}
