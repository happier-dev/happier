import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BROKER_JOBS_PATH_V1, type BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    DeploymentNativePreviewBrokerInputV1Schema,
    DeploymentNativePreviewBrokerSuccessV1Schema,
    type DeploymentNativePreviewBrokerCandidateV1,
    type DeploymentNativePreviewLinkResultV1,
    type DeploymentNativePreviewLookupInputV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentTargetLinkArtifactV1 } from '@happier-dev/protocol/deployments/deploymentTargetLinkContentV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    normalizeScmHostingRepositoryIdentity,
    sameScmHostingRepositoryIdentity,
    type ScmHostingRepositoryIdentityV1,
} from '@happier-dev/protocol/scm/hostingRepositoryIdentity';

import { mintDeploymentTargetCheckSecretUsesInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { readDeploymentTargetCheckSavedSecretsInTx, readOwnedHostedDeploymentEntryMaterialsInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { accountEncryptionCurrentnessSelect, projectAccountEncryptionCurrentnessFromRow } from '@/app/encryption/accountEncryptionCurrentness';
import { resolveProjectSourceQueryScopeInTx } from '@/app/projects/sources/projectSourceQuery';
import { resolveProjectSourcesAccessInTx } from '@/app/projects/sources/projectSourceService';
import { platformTargetSupportsRole, readPlatformDeploymentTarget, readPlatformDeploymentTargetKey } from '@/app/workers/platformTargetRole';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { inTx } from '@/storage/inTx';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { projectDeploymentSourceAdmission, type DeploymentAuthentication } from './deploymentAdmission';
import { lookupHostedNativePreviewCandidates, type HostedNativePreviewCandidate } from './hostedDeploymentPreviewLookup';
import { readPlainDeploymentContentsInTx } from './deploymentStoredContent';
import { brokerUnavailable } from './privateBroker/runPrivateBrokerOperation';
import { submitPrivateBrokerRequest } from './privateBroker/submitPrivateBrokerOperation';

type HostedNativePreviewRepositoryInput = Readonly<{
    serverId: string;
    projectSourceId?: string;
    repository: ScmHostingRepositoryIdentityV1;
    findPreview: DeploymentNativePreviewLookupInputV1;
    requesterAccountId: string;
    requestId: string;
    authentication: DeploymentAuthentication;
    signal: AbortSignal;
    fetchProvider?: typeof fetch;
    includeNativePreviewCandidates?: true;
    previewBrokerJob?: BrokerJobV1;
}>;

type HostedNativePreviewProjection = Readonly<{
    nativePreviews: DeploymentNativePreviewLinkResultV1[];
    nativePreviewAccountCurrentness?: AccountEncryptionCurrentnessResponse;
}>;

/** Resolve readable hosted links and project their exact Saved Secret pins for a native preview lookup. */
export function readHostedNativePreviewsForRepository(
    input: HostedNativePreviewRepositoryInput & { previewBrokerJob?: undefined },
): Promise<HostedNativePreviewProjection>;
export function readHostedNativePreviewsForRepository(
    input: HostedNativePreviewRepositoryInput,
): Promise<HostedNativePreviewProjection | ActionExecuteFailure>;
export async function readHostedNativePreviewsForRepository(
    input: HostedNativePreviewRepositoryInput,
): Promise<HostedNativePreviewProjection | ActionExecuteFailure> {
    input.signal.throwIfAborted();
    const selectedRepository = normalizeScmHostingRepositoryIdentity(input.repository);
    const job = input.previewBrokerJob;
    if (!selectedRepository) return job ? brokerUnavailable() : { nativePreviews: [] };
    const candidateAuthentication = input.includeNativePreviewCandidates === true
        && input.authentication.authenticationAuthority === 'present_user'
        ? { ...input.authentication, authenticationAuthority: input.authentication.authenticationAuthority }
        : undefined;
    let signedLinkIds: string[] | undefined;
    if (job) {
        const { actionId, homeId, requester } = job.press.request;
        if (!candidateAuthentication || actionId !== DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 || homeId !== input.serverId
            || requester.accountId !== input.requesterAccountId || requester.sessionId !== null) return brokerUnavailable();
        const signedInput = DeploymentNativePreviewBrokerInputV1Schema.safeParse(job.input);
        if (!signedInput.success) return brokerUnavailable();
        signedLinkIds = signedInput.data.candidates.map(({ operands }) => operands.targetLinkId);
    }

    const { candidates, brokerCandidates, immediateResults, accountCurrentness } = await inTx(async tx => {
        const candidates: HostedNativePreviewCandidate[] = [];
        const brokerCandidates: DeploymentNativePreviewBrokerCandidateV1[] = [];
        const immediateResults: DeploymentNativePreviewLinkResultV1[] = [];
        const projection = { candidates, brokerCandidates, immediateResults,
            accountCurrentness: null as AccountEncryptionCurrentnessResponse | null };
        let readableSourceIds: string[];
        if (input.projectSourceId) {
            readableSourceIds = [input.projectSourceId];
        } else {
            const sourceScope = await resolveProjectSourceQueryScopeInTx(tx, {
                actorAccountId: input.requesterAccountId,
                authentication: input.authentication,
                includeDeleted: false,
            });
            if (!sourceScope.ok) return projection;
            const provider = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
            const sourceTable = prismaRuntime.raw(provider === 'mysql' ? '`ProjectSource`' : '"ProjectSource"');
            const sourceIdColumn = prismaRuntime.raw(provider === 'mysql' ? 's.`id`' : 's."id"');
            readableSourceIds = (await tx.$queryRaw<Array<{ id: string }>>(prismaRuntime.sql`
                SELECT ${sourceIdColumn} AS id FROM ${sourceTable} s WHERE ${sourceScope.where}
            `)).map(row => row.id);
        }
        if (readableSourceIds.length === 0) return projection;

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
        if (matchingAdmissions.size === 0) return projection;

        const standardEnvs = await tx.deploymentEnvironment.findMany({
            where: {
                ...(input.findPreview.environmentId ? { id: input.findPreview.environmentId } : {}),
                projectSourceId: { in: [...matchingAdmissions.keys()] },
                purpose: 'standard',
                deletedAt: null,
                controllerMachineId: null,
                ...(signedLinkIds ? { runtimeTargetLinkId: { in: signedLinkIds } } : {}),
                runtimeTargetLink: { is: { sourceKind: 'plugin', deletedAt: null, detachedAt: null } },
            },
            orderBy: { id: 'desc' },
            select: {
                id: true,
                revision: true,
                projectSourceId: true,
                controllerMachineId: true,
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
        if (standardEnvs.length === 0) return projection;

        const capableEnvs: Array<{
            env: (typeof standardEnvs)[number];
            pluginId: string;
            targetKey: NonNullable<ReturnType<typeof readPlatformDeploymentTargetKey>>;
            admission: ReturnType<typeof projectDeploymentSourceAdmission>;
        }> = [];
        for (const env of standardEnvs) {
            const link = env.runtimeTargetLink;
            if (!link?.pluginId) continue;
            const targetKey = readPlatformDeploymentTargetKey(link.pluginId, link.targetKind);
            if (!targetKey || !(await platformTargetSupportsRole(targetKey, 'findPreview'))) continue;
            capableEnvs.push({ env, targetKey, pluginId: link.pluginId, admission: matchingAdmissions.get(env.projectSourceId)! });
        }
        if (capableEnvs.length === 0) return projection;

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

        const eligible: Array<{
            env: (typeof standardEnvs)[number];
            targetKey: NonNullable<ReturnType<typeof readPlatformDeploymentTargetKey>>;
            pluginId: string;
            admission: ReturnType<typeof projectDeploymentSourceAdmission>;
            operands: DeploymentNativePreviewBrokerCandidateV1['operands'];
            hostedCredential: Readonly<{ resourceId: string; resourceRevision: number }>;
        }> = [];
        for (const [index, { env, targetKey, pluginId, admission }] of capableEnvs.entries()) {
            const opened = openedLinks[index];
            if (!opened?.ok || !opened.content) continue;
            const content = opened.content;
            const access = content.repositoryAccess;
            if (access && !sameScmHostingRepositoryIdentity(access.repository, selectedRepository)) continue;
            const link = env.runtimeTargetLink!;
            if (access?.status === 'needsGitAccess') {
                immediateResults.push({ environmentId: env.id, targetLinkId: link.id, result: { v: 1, kind: 'needs_git_access' } });
                continue;
            }
            const { credentialPrincipal: principal, providerIdentity, providerEnvironment, repositoryAccess, preparedNative } = content;
            if (principal?.kind !== 'account' || principal.target.kind !== 'hosted'
                || principal.accountId !== input.requesterAccountId || !providerIdentity || !providerEnvironment) continue;

            eligible.push({
                env,
                targetKey,
                admission,
                pluginId,
                operands: {
                    v: 1,
                    serverId: input.serverId,
                    environmentId: env.id,
                    expectedRevision: env.revision,
                    targetLinkId: link.id,
                    expectedTargetLinkRevision: link.revision,
                    credentialPrincipal: principal,
                    providerIdentity,
                    providerEnvironment,
                    repositoryAccess,
                    preparedNative,
                },
                hostedCredential: principal.target.hostedCredential,
            });
        }

        const admissions = await mintDeploymentTargetCheckSecretUsesInTx(tx, {
            serverId: input.serverId,
            requesterAccountId: input.requesterAccountId,
            requestId: input.requestId,
            authentication: input.authentication,
            items: eligible.map(({ env, admission, hostedCredential }) => ({
                projectSourceId: env.projectSourceId,
                admission,
                environment: env,
                hostedCredential,
            })),
        });
        const admittedItems = eligible.flatMap((item, index) => {
            const admitted = admissions[index];
            return admitted?.ok && admitted.owner.kind === 'account' ? [{ ...item, use: admitted.use }] : [];
        });
        const secrets = await readDeploymentTargetCheckSavedSecretsInTx(
            tx, input.requesterAccountId, admittedItems.map(({ use }) => use), job !== undefined,
        );
        const entryMaterials = candidateAuthentication && !job
            ? await readOwnedHostedDeploymentEntryMaterialsInTx(
                tx, input.requesterAccountId, candidateAuthentication, admittedItems.flatMap(({ hostedCredential }, index) => {
                    const secret = secrets[index];
                    return secret?.ok && 'entryDigest' in secret ? [hostedCredential] : [];
                }),
            )
            : undefined;
        if (entryMaterials?.size) {
            const account = await tx.account.findUnique({
                where: { id: input.requesterAccountId }, select: accountEncryptionCurrentnessSelect,
            });
            projection.accountCurrentness = account ? projectAccountEncryptionCurrentnessFromRow(account) : null;
        }
        for (const [index, { targetKey, pluginId, operands, hostedCredential }] of admittedItems.entries()) {
            const secret = secrets[index];
            if (!secret) continue;
            const { environmentId, targetLinkId } = operands;
            if (secret.ok && 'entryDigest' in secret) {
                const candidate = {
                    entryDigest: secret.entryDigest,
                    target: { pluginId, localId: readPlatformDeploymentTarget(targetKey).contributionId },
                    operands,
                };
                const entryMaterial = entryMaterials?.get(hostedCredential.resourceId);
                if (job) brokerCandidates.push(candidate);
                else if (entryMaterial && projection.accountCurrentness) {
                    immediateResults.push({
                        environmentId, targetLinkId, candidate, entryMaterial, repository: selectedRepository, selector: input.findPreview,
                    });
                } else {
                    immediateResults.push({ environmentId, targetLinkId, failure: brokerUnavailable() });
                }
                continue;
            }
            if (!secret.ok) {
                immediateResults.push({
                    environmentId,
                    targetLinkId,
                    failure: { ok: false, errorCode: secret.error, error: secret.error, requestId: input.requestId },
                });
                continue;
            }
            candidates.push({
                environmentId,
                targetLinkId,
                findInput: { ...input.findPreview, ...operands, target: targetKey, secretValue: secret.value.secretValue, repository: selectedRepository },
            });
        }
        return projection;
    });

    if (job) {
        // Re-admit the signed links so an unreadable sibling can be left out without changing any admitted operand.
        const projection = { kind: 'findPreview', repository: selectedRepository, selector: input.findPreview, candidates: brokerCandidates };
        if (brokerCandidates.length === 0 || !sameStrictJsonValue(job.input, projection, { omitUndefinedObjectMembers: true })) {
            return brokerUnavailable();
        }
        const response = await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, job, DeploymentNativePreviewBrokerSuccessV1Schema, input.signal);
        return response.ok ? { nativePreviews: response.result } : response;
    }

    return {
        nativePreviews: [...immediateResults, ...await lookupHostedNativePreviewCandidates(candidates, input.signal, input.fetchProvider)],
        ...(accountCurrentness ? { nativePreviewAccountCurrentness: accountCurrentness } : {}),
    };
}
