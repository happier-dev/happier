import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import type { DeploymentNativePreviewLinkResultV1, DeploymentNativePreviewLookupInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentTargetLinkArtifactV1 } from '@happier-dev/protocol/deployments/deploymentTargetLinkContentV1';
import {
    normalizeScmHostingRepositoryIdentity,
    sameScmHostingRepositoryIdentity,
    type ScmHostingRepositoryIdentityV1,
} from '@happier-dev/protocol/scm/hostingRepositoryIdentity';

import { mintDeploymentTargetCheckSecretUseInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { readHostedWorkerSavedSecretInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { resolveProjectSourceQueryScopeInTx } from '@/app/projects/sources/projectSourceQuery';
import { resolveProjectSourcesAccessInTx } from '@/app/projects/sources/projectSourceService';
import { findHostedApiPreviewDeployment, type HostedApiFindPreviewInput } from '@/app/workers/hostedWorkerExecution';
import { platformTargetSupportsRole, readPlatformDeploymentTargetKey } from '@/app/workers/platformTargetRole';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { inTx } from '@/storage/inTx';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { projectDeploymentSourceAdmission, type DeploymentAuthentication } from './deploymentAdmission';
import { readPlainDeploymentContentsInTx } from './deploymentStoredContent';

type HostedNativePreviewCandidate = Readonly<{
    environmentId: string;
    targetLinkId: string;
    findInput: HostedApiFindPreviewInput;
}>;

/**
 * Resolve all Home-hosted standard runtime target links readable by `requesterAccountId`
 * for `repository`, open their admitted hosted credentials via `mintDeploymentTargetCheckSecretUseInTx`,
 * and run read-only `findHostedApiPreviewDeployment` for each eligible link.
 */
export async function readHostedNativePreviewsForRepository(input: Readonly<{
    serverId: string;
    projectSourceId?: string;
    repository: ScmHostingRepositoryIdentityV1;
    findPreview: DeploymentNativePreviewLookupInputV1;
    requesterAccountId: string;
    requestId: string;
    authentication: DeploymentAuthentication;
    signal: AbortSignal;
    fetchProvider?: typeof fetch;
}>): Promise<readonly DeploymentNativePreviewLinkResultV1[]> {
    input.signal.throwIfAborted();
    const selectedRepository = normalizeScmHostingRepositoryIdentity(input.repository);
    if (!selectedRepository) return [];

    const { candidates, immediateResults } = await inTx(async tx => {
        const empty = { candidates: [] as HostedNativePreviewCandidate[], immediateResults: [] as DeploymentNativePreviewLinkResultV1[] };
        let readableSourceIds: string[];
        if (input.projectSourceId) {
            readableSourceIds = [input.projectSourceId];
        } else {
            const sourceScope = await resolveProjectSourceQueryScopeInTx(tx, {
                actorAccountId: input.requesterAccountId,
                authentication: input.authentication,
                includeDeleted: false,
            });
            if (!sourceScope.ok) return empty;
            const provider = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
            const sourceTable = prismaRuntime.raw(provider === 'mysql' ? '`ProjectSource`' : '"ProjectSource"');
            const sourceIdColumn = prismaRuntime.raw(provider === 'mysql' ? 's.`id`' : 's."id"');
            readableSourceIds = (await tx.$queryRaw<Array<{ id: string }>>(prismaRuntime.sql`
                SELECT ${sourceIdColumn} AS id FROM ${sourceTable} s WHERE ${sourceScope.where}
            `)).map(row => row.id);
        }
        if (readableSourceIds.length === 0) return empty;

        const sourceMap = await resolveProjectSourcesAccessInTx(
            tx, input.requesterAccountId, readableSourceIds, input.authentication, { includeDeleted: false },
        );
        const matchingAdmissions = new Map<string, ReturnType<typeof projectDeploymentSourceAdmission>>();
        for (const [id, source] of sourceMap) {
            if (!source.ok) continue;
            const admission = projectDeploymentSourceAdmission(source);
            const selector = admission.source.repository;
            const repo = selector && normalizeScmHostingRepositoryIdentity({
                kind: selector.provider.kind, deployment: selector.provider.baseUrl, repository: selector.repository.nameWithOwner,
            });
            if (repo && sameScmHostingRepositoryIdentity(repo, selectedRepository)) {
                matchingAdmissions.set(id, admission);
            }
        }
        if (matchingAdmissions.size === 0) return empty;

        const standardEnvs = await tx.deploymentEnvironment.findMany({
            where: {
                ...(input.findPreview.environmentId ? { id: input.findPreview.environmentId } : {}),
                projectSourceId: { in: [...matchingAdmissions.keys()] },
                purpose: 'standard',
                deletedAt: null,
                controllerMachineId: null,
                runtimeTargetLink: { is: { sourceKind: 'plugin', deletedAt: null, detachedAt: null } },
            },
            orderBy: { id: 'desc' },
            select: {
                id: true,
                revision: true,
                projectSourceId: true,
                runtimeTargetLink: {
                    select: {
                        id: true,
                        revision: true,
                        pluginId: true,
                        targetKind: true,
                        contentArtifactId: true,
                        contentHeaderVersion: true,
                        contentBodyVersion: true,
                    },
                },
            },
        });
        if (standardEnvs.length === 0) return empty;

        const capableEnvs: Array<{
            env: (typeof standardEnvs)[number];
            targetKey: NonNullable<ReturnType<typeof readPlatformDeploymentTargetKey>>;
            admission: ReturnType<typeof projectDeploymentSourceAdmission>;
        }> = [];
        for (const env of standardEnvs) {
            const link = env.runtimeTargetLink;
            if (!link) continue;
            const targetKey = readPlatformDeploymentTargetKey(link.pluginId, link.targetKind);
            if (!targetKey || !(await platformTargetSupportsRole(targetKey, 'findPreview'))) continue;
            capableEnvs.push({ env, targetKey, admission: matchingAdmissions.get(env.projectSourceId)! });
        }
        if (capableEnvs.length === 0) return empty;

        const openedLinks = await readPlainDeploymentContentsInTx(
            tx,
            input.requesterAccountId,
            capableEnvs.map(({ env, admission }) => ({
                owner: admission.owner,
                reference: env.runtimeTargetLink!,
                expectedStoredKind: DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
                access: 'read' as const,
                open: readDeploymentTargetLinkArtifactV1,
            })),
        );

        const prepared: HostedNativePreviewCandidate[] = [];
        const immediate: DeploymentNativePreviewLinkResultV1[] = [];
        for (const [index, { env, targetKey }] of capableEnvs.entries()) {
            const opened = openedLinks[index];
            if (!opened?.ok || !opened.content) continue;
            const content = opened.content;
            const access = content.repositoryAccess;
            if (access && !sameScmHostingRepositoryIdentity(access.repository, selectedRepository)) continue;
            const link = env.runtimeTargetLink!;
            if (access?.status === 'needsGitAccess') {
                immediate.push({ environmentId: env.id, targetLinkId: link.id, result: { v: 1, kind: 'needs_git_access' } });
                continue;
            }
            const principal = content.credentialPrincipal;
            if (principal.kind !== 'account' || principal.target.kind !== 'hosted'
                || principal.accountId !== input.requesterAccountId) continue;

            const admitted = await mintDeploymentTargetCheckSecretUseInTx(tx, {
                serverId: input.serverId,
                projectSourceId: env.projectSourceId,
                environmentId: env.id,
                requesterAccountId: input.requesterAccountId,
                requestId: input.requestId,
                authentication: input.authentication,
                hostedCredential: principal.target.hostedCredential,
            });
            if (!admitted.ok) continue;
            const secret = await readHostedWorkerSavedSecretInTx(tx, admitted.use);
            if (!secret.ok) continue;

            prepared.push({
                environmentId: env.id,
                targetLinkId: link.id,
                findInput: {
                    target: targetKey,
                    secretValue: secret.value.secretValue,
                    serverId: input.serverId,
                    environmentId: env.id,
                    expectedRevision: env.revision,
                    targetLinkId: link.id,
                    expectedTargetLinkRevision: link.revision,
                    credentialPrincipal: principal,
                    providerIdentity: content.providerIdentity,
                    providerEnvironment: content.providerEnvironment,
                    ...(content.repositoryAccess ? { repositoryAccess: content.repositoryAccess } : {}),
                    ...(content.preparedNative ? { preparedNative: content.preparedNative } : {}),
                    repository: selectedRepository,
                    ...(input.findPreview.pullRequestNumber === undefined ? {} : { pullRequestNumber: input.findPreview.pullRequestNumber }),
                    ...(input.findPreview.headBranch === undefined ? {} : { headBranch: input.findPreview.headBranch }),
                    ...(input.findPreview.headSha === undefined ? {} : { headSha: input.findPreview.headSha }),
                    ...(input.findPreview.pullRequests === undefined ? {} : { pullRequests: input.findPreview.pullRequests }),
                },
            });
        }
        return { candidates: prepared, immediateResults: immediate };
    });

    const results: DeploymentNativePreviewLinkResultV1[] = [...immediateResults];
    if (candidates.length === 0) return results;
    for (const candidate of candidates) {
        input.signal.throwIfAborted();
        try {
            const result = await findHostedApiPreviewDeployment(candidate.findInput, input.signal, input.fetchProvider);
            results.push({ environmentId: candidate.environmentId, targetLinkId: candidate.targetLinkId, result });
        } catch (error) {
            if (input.signal.aborted) throw error;
            const errorCode = isPluginError(error) ? error.code : 'provider_request_failed';
            results.push({
                environmentId: candidate.environmentId,
                targetLinkId: candidate.targetLinkId,
                failure: {
                    ok: false,
                    errorCode,
                    error: errorCode,
                    ...(isPluginError(error) && error.details !== undefined ? { details: error.details } : {}),
                    failureCause: projectActionFailureCauseV1(error, 'deployment.findPreview'),
                },
            });
        }
    }
    return results;
}
