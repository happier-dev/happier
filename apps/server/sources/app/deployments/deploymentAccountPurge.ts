import { scheduleDeploymentPageFileCleanupInTx } from './deploymentPagePublication';
import { planAccountDeploymentArtifactCustodyInTx } from '@/app/artifacts/artifactTeamCustody';
import { recordHostedAnalyticsEnvironmentErasureInTx, type HostedAnalyticsEnvironmentScope } from './hostedAnalyticsService';
import { DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
    PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { readAccountNameFromLegacyProfileV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import type { AccountErasureDeploymentBlockerV1 } from '@happier-dev/protocol/home/governance';
import type { AccountErasurePreviewResponseV1 } from '@happier-dev/protocol/auth/accountErasureReview';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { hasDeploymentArtifactContentV1, type RetainedDeploymentArtifactContentReferenceV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { deploymentContentReference } from './deploymentStoredContent';
import { TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { publishAutomationAssignmentResidencyChangesInTx } from '@/app/automations/automationChangePublisher';
import { eraseArtifactBlobRevisionsForTeamTransferInTx, preparePlainArtifactTeamTransfersInTx } from '@/app/artifacts/artifactStoredContent';
import { readEnvironmentReceiptLinkGranteesInTx } from '@/app/artifacts/artifactSourceReaders';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { resolveProjectSourceAudiencesInTx, sourceFromRow, sourceOwner } from '@/app/projects/sources/projectSourceService';
import { readAccountOwnedProjectSourceIdsInTx, readProjectSourceSetupIdsInTx, readTeamOwnedProjectSourceIdsInTx } from '@/app/projects/sources/projectSourceQuery';
import { clearProjectDeploymentDefaultsForErasedArtifactInTx } from '@/app/projects/projectDeploymentDefaultsService';
import { projectSourceSetupContentReference, readProjectSourceContentReferencesInTx } from '@/app/projects/sources/projectSourceContentReferences';
import { deploymentInProgressStates, isOwnServerDeploymentTarget } from './deploymentAcceptedExecution';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import { lockDeploymentEnvironmentsInTx } from './deploymentEnvironmentService';
import { retireDeploymentDomainsInTx } from './deploymentDomainService';
import { readDeploymentTargetCleanupBlockerInTx, removeAdmittedDeploymentEnvironmentInTx, retireDeploymentTargetLinksInTx } from './deploymentDispositionService';
import { clearedDeploymentTelemetryPendingAssignment, publishDeploymentChangesBatchInTx, type DeploymentChangePublicationEntry } from './deploymentPublication';
import { projectDeploymentTargetHeader } from './deploymentTargetLinkService';
import { readDeploymentTeardownInstallationsInTx, selectLatestDeploymentTeardownFromRows, TEARDOWN_ATTEMPT_SELECT } from './deploymentTeardownProof';
import { clearErasedAccountDeploymentEnvironmentReferencesInTx } from '@/app/automations/automationDeploymentEnvironment';

type SharedEnvironment = AccountErasurePreviewResponseV1['sharedEnvironments'][number];
type TeamComputerLoss = NonNullable<AccountErasurePreviewResponseV1['teamEnvironmentsLosingOwnComputer']>[number];
type TeamContentLoss = Extract<NonNullable<AccountErasurePreviewResponseV1['teamEnvironmentsLosingContent']>[number], { environmentId: string }>;
export type SharedEnvironmentPreview = 'counts' | 'details';
type SharedSource = Readonly<{
    source: ProjectSourceV1;
    environments: readonly (RetainedDeploymentArtifactContentReferenceV1 & { id: string })[];
}>;
export type ErasedEnvironmentAudience = Readonly<{ environmentId: string; accountIds: readonly string[] }>;

async function resolveErasedSharedEnvironmentAudiencesInTx(
    tx: Tx, accountId: string, shares: readonly SharedSource[],
): Promise<ErasedEnvironmentAudience[]> {
    if (!shares.length) return [];
    const sourceAudiences = await resolveProjectSourceAudiencesInTx(tx, shares.map(entry => entry.source));
    const linkAudiences = await readEnvironmentReceiptLinkGranteesInTx(tx,
        shares.flatMap(({ environments }) => environments.map(({ id }) => id)));
    return shares.flatMap(({ environments }, index) => environments.flatMap(({ id }) => {
        const members = new Set(sourceAudiences[index]);
        for (const audience of linkAudiences.get(id)?.values() ?? []) {
            for (const readerId of audience) members.add(readerId);
        }
        members.delete(accountId);
        return members.size ? [{ environmentId: id, accountIds: [...members] }] : [];
    }));
}

async function describeErasedSharedEnvironmentsInTx(
    tx: Tx, shares: readonly SharedSource[], audiences: readonly ErasedEnvironmentAudience[], mode: SharedEnvironmentPreview,
): Promise<SharedEnvironment[]> {
    const membersByEnvironment = new Map(audiences.map(({ environmentId, accountIds }) => [environmentId, accountIds]));
    const shared = shares.flatMap(({ source, environments }) =>
        environments.filter(hasDeploymentArtifactContentV1).flatMap(({ id, ...content }) => {
            const members = membersByEnvironment.get(id);
            return members ? [{ environmentId: id, projectName: source.name, content, members }] : [];
        }));
    const names = new Map<string, string>();
    if (mode === 'details') {
        const memberIds = [...new Set(shared.flatMap(({ members }) => members))];
        for (const ids of portableQueryChunks({ values: memberIds, bindingsPerValue: 1 })) {
            const members = await tx.account.findMany({ where: { id: { in: [...ids] } },
                select: { id: true, name: true, username: true } });
            for (const member of members) {
                const name = readAccountNameFromLegacyProfileV1(member) ?? member.username?.trim();
                if (name) names.set(member.id, name);
            }
        }
    }
    return shared.map(({ environmentId, projectName, content, members }) => {
        const details = mode === 'details'
            ? { projectName, memberNames: [...members].flatMap(id => names.get(id) ?? []).sort() } : {};
        return { environmentId, memberCount: members.length, ...content, ...details };
    }).sort((left, right) => left.environmentId.localeCompare(right.environmentId));
}

const refused = (reason: AccountErasureDeploymentBlockerV1['reason'], scope: Omit<AccountErasureDeploymentBlockerV1, 'reason'> = {}) =>
    ({ status: 'rejected' as const, code: 'account_erasure_deployment_cleanup_required' as const, blocker: { reason, ...scope } });
type RemainingDeployment = NonNullable<AccountErasurePreviewResponseV1['remainingDeployments']>[number];
type PurgeDecision = ReturnType<typeof refused> | Readonly<{
    status: 'ok';
    /** The person's own targets without proof of removal. They are told about them; the deletion goes on. */
    remainingDeployments: readonly RemainingDeployment[];
    sharedEnvironments?: SharedEnvironment[];
    erasedEnvironmentAudiences?: readonly ErasedEnvironmentAudience[];
    teamEnvironmentsLosingOwnComputer?: TeamComputerLoss[];
    teamEnvironmentsLosingContent?: TeamContentLoss[];
    changedTeamSourceIds: readonly string[];
    transferringArtifactIds: readonly string[];
    retiringEnvironments: readonly HostedAnalyticsEnvironmentScope[];
    retiringEnvironmentControllerIds: readonly string[];
    retiringSetups: ReadonlyMap<string, string>;
    retiringDefaults: ReadonlyMap<string, string>;
}>;

const clearedPreview = { purpose: 'standard', previewTemplateEnvironmentId: null, previewRepositoryId: null,
    previewPullRequestId: null, previewTargetLinkId: null } as const;
const receiptHistoryFields = ['predecessorDeploymentId', 'rollbackOfDeploymentId', 'promotedFromDeploymentId'] as const;

async function forIds(values: readonly string[], mutate: (ids: string[]) => Promise<unknown>, fixedBindings = 0): Promise<void> {
    for (const ids of portableQueryChunks({ values, bindingsPerValue: 1, fixedBindings })) await mutate([...ids]);
}

/** Erasure owns admission and the transaction. Deployment owns closure, native
 * retirement evidence and FK order. What still runs on a computer or at a platform
 * is reported, never waited for (owner ruling 2026-12-14: content goes first). Preflight performs the identical read-only
 * decision before erasure revokes credentials; purge runs after blob cleanup.
 * Neither phase grants authority to erase an Account or another person's graph.
 */
export async function purgeRetiredAccountDeploymentGraphInTx(tx: Tx, input: Readonly<{
    accountId: string; preflight?: boolean; endingTeamIds?: ReadonlySet<string>;
    strandedTeamArtifactIds?: readonly string[];
    previewSharedEnvironments?: SharedEnvironmentPreview;
    captureErasedEnvironmentAudiences?: boolean;
    erasedEnvironmentAudiences?: readonly ErasedEnvironmentAudience[];
    previewTeamComputerLoss?: boolean;
    previewTeamContentLoss?: boolean;
    deleteErasedBlobRows?: (transferringArtifactIds: readonly string[]) => Promise<void>;
}>): Promise<PurgeDecision> {
    const { accountId } = input;
    const busy = deploymentInProgressStates();
    // A requester can still have an in-flight operation on another Source.
    // Settled authorship is history and adds no Source to this Account's scope.
    const requested = await tx.deployment.findFirst({ where: { requestedByAccountId: accountId, state: { in: busy } },
        orderBy: { id: 'asc' }, select: { id: true } });
    if (requested) return refused('running_work', { deploymentId: requested.id });
    const artifacts = await tx.artifact.findMany({ where: { accountId },
        select: { id: true } });
    const artifactIds = new Set([...artifacts.map(row => row.id), ...(input.strandedTeamArtifactIds ?? [])]);
    const references = await readProjectSourceContentReferencesInTx(tx, { artifactIds: [...artifactIds] });
    const authored = await tx.deploymentEnvironment.findMany({ where: { createdByAccountId: accountId },
        select: { projectSourceId: true } });
    const ownedSourceIds = new Set((await readAccountOwnedProjectSourceIdsInTx(tx, accountId)).map(row => row.id));
    const authoredSourceIds = new Set(authored.map(row => row.projectSourceId));
    const setupSourceIds = new Set(await readProjectSourceSetupIdsInTx(tx, [...artifactIds]));
    const retiringDefaults = new Map<string, string>();
    const graphSourceIds = new Set([...ownedSourceIds, ...authoredSourceIds]);
    for (const teamId of input.endingTeamIds ?? []) {
        for (const row of await readTeamOwnedProjectSourceIdsInTx(tx, teamId)) graphSourceIds.add(row.id);
    }
    for (const reference of references) {
        if (reference.expectedStoredKind === PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1) {
            retiringDefaults.set(reference.projectSourceId, reference.contentArtifactId);
        } else {
            graphSourceIds.add(reference.projectSourceId);
        }
    }
    const environmentMachineFields = ['controllerMachineId', 'buildMachineId', 'edgeMachineId', 'telemetryMachineId'] as const;
    const childSource = { environment: { select: { projectSourceId: true } } } as const;
    for (const row of await tx.deploymentTargetLink.findMany({ where: { createdByAccountId: accountId }, select: childSource })) {
        graphSourceIds.add(row.environment.projectSourceId);
    }
    for (const row of await tx.deploymentDomain.findMany({ where: { createdByAccountId: accountId }, select: childSource })) {
        graphSourceIds.add(row.environment.projectSourceId);
    }
    const machines = await tx.machine.findMany({ where: { accountId }, select: { id: true } });
    const ownedMachines = new Set(machines.map(row => row.id));
    // Include foreign Environments that would otherwise block Machine deletion. Each
    // arm follows its own FK index rather than OR-ing correlated relation arms.
    for (const ids of portableQueryChunks({ values: machines.map(row => row.id), bindingsPerValue: 1 })) {
        const machineIds = [...ids];
        for (const field of environmentMachineFields) {
            const rows = await tx.deploymentEnvironment.findMany({ where: { [field]: { in: machineIds } },
                select: { projectSourceId: true } });
            for (const row of rows) graphSourceIds.add(row.projectSourceId);
        }
        const links = await tx.deploymentTargetLink.findMany({ where: { machineId: { in: machineIds } },
            select: childSource });
        const members = await tx.deploymentTargetLinkMachine.findMany({ where: { machineId: { in: machineIds } },
            select: { targetLink: { select: childSource } } });
        for (const row of links) graphSourceIds.add(row.environment.projectSourceId);
        for (const row of members) graphSourceIds.add(row.targetLink.environment.projectSourceId);
    }
    const sources = [];
    const sourceIds = new Set([...graphSourceIds, ...retiringDefaults.keys(), ...setupSourceIds]);
    for (const ids of portableQueryChunks({ values: [...sourceIds], bindingsPerValue: 1 })) {
        sources.push(...await tx.projectSource.findMany({ where: { id: { in: [...ids] } }, include: {
            deploymentDefaults: true,
            deploymentEnvironments: { include: { targetLinks: { include: { machines: true } },
                deployments: { select: { ...TEARDOWN_ATTEMPT_SELECT, environmentId: true, requestedAt: true } },
                domains: true } },
        } }));
    }
    const environments: (typeof sources)[number]['deploymentEnvironments'] = [];
    const retiredOrphansOfEndingTeams = new Set<string>();
    const sharedSources: SharedSource[] = [];
    const retiredEnvironmentContent: string[] = [];
    const retiredLinks: string[] = [];
    const linkPlacements: string[] = [];
    const liveLinkPlacements: string[] = [];
    const linkMemberships: string[] = [];
    const retiredDomains: string[] = [];
    const retiringSetups = new Map<string, string>();
    const teamContentLoss = new Map<ProjectSourceV1, Array<{ environment: (typeof environments)[number]; environmentRemoved: boolean }>>();
    const endingLinks: string[] = [];
    const endingDomains: string[] = [];
    const lostReceiptVersions: Array<{ environmentId: string; contentArtifactId: string; contentBodyVersion: number }> = [];
    const environmentChanges = new Map<ProjectSourceV1, Array<{
        environment: (typeof environments)[number]; fields: (typeof environmentMachineFields)[number][];
        losesComputer: boolean;
        environmentRemoved: boolean;
    }>>();
    const refsBySource = new Map<string, typeof references>();
    for (const reference of references) {
        const bucket = refsBySource.get(reference.projectSourceId) ?? [];
        bucket.push(reference);
        refsBySource.set(reference.projectSourceId, bucket);
    }
    const candidates = new Map<string, { teamId: string; references: typeof references }>();
    for (const row of sources) {
        const parsed = sourceFromRow(row);
        if (!parsed.success) continue;
        const owner = sourceOwner(parsed.data);
        if (owner.kind !== 'team' || input.endingTeamIds?.has(owner.teamId)) continue;
        const refs = (refsBySource.get(row.id) ?? []).filter(ref => row.deletedAt === null
            || ref.expectedStoredKind !== PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1);
        const setup = row.deletedAt === null && projectSourceSetupContentReference(parsed.data);
        if (setup && artifactIds.has(setup.contentArtifactId)) refs.push(setup);
        if (refs.length) candidates.set(row.id, { teamId: owner.teamId, references: refs });
    }
    const custody = await planAccountDeploymentArtifactCustodyInTx(tx, accountId, candidates);
    const changedTeamSourceIds = new Set<string>();
    for (const source of sources) {
        if (!source.deploymentDefaults && source.deploymentEnvironments.length === 0 && !setupSourceIds.has(source.id)) continue;
        const authoredEnvironment = authoredSourceIds.has(source.id);
        const authoredDefaults = retiringDefaults.has(source.id);
        const parsed = sourceFromRow(source);
        if (!parsed.success) return refused('graph_dependencies',
            authoredEnvironment || authoredDefaults || setupSourceIds.has(source.id) || ownedSourceIds.has(source.id)
                ? { projectSourceId: source.id } : {});
        const owner = sourceOwner(parsed.data);
        const teamContinues = owner.kind === 'team' && !input.endingTeamIds?.has(owner.teamId);
        if (owner.kind === 'account' && owner.accountId === accountId) {
            environments.push(...source.deploymentEnvironments);
            if (input.previewSharedEnvironments || input.captureErasedEnvironmentAudiences) {
                const shared = source.deploymentEnvironments.filter(row => row.deletedAt === null)
                    .map(row => ({ id: row.id, ...deploymentContentReference(row) }));
                if (shared.length) sharedSources.push({ source: parsed.data, environments: shared });
            }
            continue;
        }
        const setup = projectSourceSetupContentReference(parsed.data);
        const authoredSetup = setup && artifactIds.has(setup.contentArtifactId) ? setup : null;
        const scope = authoredEnvironment || authoredDefaults || authoredSetup ? { projectSourceId: source.id } : {};
        const defaultsArtifactId = source.deploymentDefaults?.contentArtifactId ?? null;
        const currentAuthoredDefaults = authoredDefaults && defaultsArtifactId === retiringDefaults.get(source.id);
        const sourceRefs = refsBySource.get(source.id) ?? [];
        const losesContent = (id: string | null, version: number | null) =>
            id !== null && artifactIds.has(id) && (version === null || !custody.revisions.get(id)?.has(version));
        const losesSetup = authoredSetup && (source.deletedAt !== null || losesContent(authoredSetup.contentArtifactId, authoredSetup.contentBodyVersion));
        const losesDefaults = currentAuthoredDefaults && (source.deletedAt !== null
            || losesContent(defaultsArtifactId, source.deploymentDefaults?.contentBodyVersion ?? null));
        if (currentAuthoredDefaults && !losesDefaults) retiringDefaults.delete(source.id);
        if (authoredSetup && losesSetup) retiringSetups.set(source.id, authoredSetup.contentArtifactId);
        if (teamContinues && (sourceRefs.length || authoredSetup)) changedTeamSourceIds.add(source.id);
        const lostReceiptEnvironmentIds = new Set<string>();
        for (const ref of sourceRefs) {
            if (ref.expectedStoredKind !== DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1 || !ref.environmentId
                || !losesContent(ref.contentArtifactId, ref.contentBodyVersion)) continue;
            if (!teamContinues && ref.deploymentReceiptState && busy.includes(ref.deploymentReceiptState)) {
                return refused('running_work', { artifactId: ref.contentArtifactId });
            }
            lostReceiptEnvironmentIds.add(ref.environmentId);
            if (teamContinues) lostReceiptVersions.push({ environmentId: ref.environmentId,
                contentArtifactId: ref.contentArtifactId, contentBodyVersion: ref.contentBodyVersion });
        }

        for (const environment of source.deploymentEnvironments) {
            if (environment.createdByAccountId === accountId && (owner.kind !== 'team' || (!teamContinues && !environment.deletedAt))) {
                return refused('source_sharing', scope);
            }
            if (owner.kind === 'team' && !teamContinues && environment.deletedAt
                && (environment.createdByAccountId === accountId || environment.createdByAccountId === null)) {
                environments.push(environment);
                if (environment.createdByAccountId === null) retiredOrphansOfEndingTeams.add(environment.id);
                continue;
            }
            const machineFields = environmentMachineFields.filter(field => {
                const value = environment[field];
                return value !== null && ownedMachines.has(value);
            });
            if (machineFields.length && !environment.deletedAt && !teamContinues) return refused('source_sharing', scope);
            let losesDeploymentContent = Boolean(losesSetup || losesDefaults || lostReceiptEnvironmentIds.has(environment.id));
            const losesSettings = losesContent(environment.contentArtifactId, environment.contentBodyVersion);
            if (losesSettings) {
                if (!environment.deletedAt && !teamContinues) return refused('source_sharing', scope);
                retiredEnvironmentContent.push(environment.id);
                losesDeploymentContent = true;
            }
            const runtimeLink = environment.targetLinks.find(link => link.id === environment.runtimeTargetLinkId);
            const environmentRemoved = teamContinues && !environment.deletedAt
                && (losesSettings
                    || Boolean(runtimeLink && losesContent(runtimeLink.contentArtifactId, runtimeLink.contentBodyVersion)));
            let losingLiveTarget = false;
            for (const link of environment.targetLinks) {
                const linkLosesContent = losesContent(link.contentArtifactId, link.contentBodyVersion);
                if (linkLosesContent) {
                    if (!link.deletedAt && !teamContinues) return refused('source_sharing', scope);
                    retiredLinks.push(link.id);
                    if (!link.deletedAt && (!environmentRemoved || link.detachedAt)) endingLinks.push(link.id);
                    losesDeploymentContent = true;
                }
                if (!teamContinues && link.createdByAccountId === accountId
                    && !environment.deletedAt && !link.deletedAt) return refused('source_sharing', scope);
                const hasPlacement = link.machineId !== null && ownedMachines.has(link.machineId);
                const hasMember = link.machines.some(member => ownedMachines.has(member.machineId));
                if (!hasPlacement && !hasMember) continue;
                if (!link.deletedAt && !teamContinues) return refused('source_sharing', scope);
                if (hasPlacement) {
                    (link.deletedAt || link.detachedAt || environmentRemoved || linkLosesContent ? linkPlacements : liveLinkPlacements).push(link.id);
                }
                if (hasMember) linkMemberships.push(link.id);
                if (!link.deletedAt && !link.detachedAt) losingLiveTarget = true;
            }
            for (const domain of environment.domains) {
                if (losesContent(domain.contentArtifactId, domain.contentBodyVersion)) {
                    if (!domain.deletedAt && !teamContinues) return refused('source_sharing', scope);
                    retiredDomains.push(domain.id);
                    if (!domain.deletedAt && !environmentRemoved) endingDomains.push(domain.id);
                    losesDeploymentContent = true;
                }
                if (!teamContinues && domain.createdByAccountId === accountId
                    && !environment.deletedAt && !domain.deletedAt) return refused('source_sharing', scope);
            }
            if (teamContinues && losesDeploymentContent) {
                const affected = teamContentLoss.get(parsed.data) ?? [];
                affected.push({ environment, environmentRemoved });
                teamContentLoss.set(parsed.data, affected);
            }
            const losesComputer = Boolean(machineFields.length || (!environment.deletedAt && losingLiveTarget));
            if (losesComputer || (teamContinues && losesDeploymentContent && !environment.deletedAt)) {
                const changes = environmentChanges.get(parsed.data) ?? [];
                changes.push({ environment, fields: machineFields, losesComputer, environmentRemoved });
                environmentChanges.set(parsed.data, changes);
                if (!environment.deletedAt) changedTeamSourceIds.add(source.id);
            }
            if (!teamContinues && environment.deployments.some(receipt => busy.includes(receipt.state) && environment.targetLinks.some(link =>
                link.id === receipt.targetLinkId && link.createdByAccountId === accountId))) {
                return refused('running_work', scope);
            }
        }

    }

    const preparedTransfers = await preparePlainArtifactTeamTransfersInTx(tx, accountId, custody.plain);
    if (!preparedTransfers.ok) return refused('graph_dependencies', { artifactId: preparedTransfers.artifactId });

    const environmentIds = environments.map(row => row.id);
    const environmentSet = new Set(environmentIds);
    const links = environments.flatMap(row => row.targetLinks);
    const linkIds = links.map(row => row.id);
    const linkSet = new Set(linkIds);
    const receipts = environments.flatMap(row => row.deployments);
    const receiptIds = receipts.map(row => row.id);
    const receiptSet = new Set(receiptIds);
    // The erasing Account only gets links to its own rows in a refusal.
    const refuseGraph = (reason: AccountErasureDeploymentBlockerV1['reason'],
        scope: Omit<AccountErasureDeploymentBlockerV1, 'reason'> = {}) => {
        const { projectSourceId, environmentId, targetLinkId, targetKind, deploymentId } = scope;
        const ownsEnvironment = (id: string) => environments.some(row => row.id === id && row.createdByAccountId === accountId);
        const ownsTarget = targetLinkId && links.some(link => link.id === targetLinkId && link.createdByAccountId === accountId);
        return refused(reason, {
            ...(projectSourceId && ownedSourceIds.has(projectSourceId) ? { projectSourceId } : {}),
            ...(environmentId && ownsEnvironment(environmentId) ? { environmentId } : {}),
            ...(ownsTarget ? { targetLinkId, ...(targetKind ? { targetKind } : {}) } : {}),
            ...(deploymentId && receipts.some(row => row.id === deploymentId && ownsEnvironment(row.environmentId)) ? { deploymentId } : {}),
        });
    };
    const remaining: RemainingDeployment[] = [];
    const projectNames = new Map(sources.map(source => [source.id, source.name]));
    for (const row of environments) {
        if (row.createdByAccountId !== accountId && !retiredOrphansOfEndingTeams.has(row.id)) {
            return refuseGraph('graph_dependencies', { projectSourceId: row.projectSourceId });
        }
        const scope = { environmentId: row.id };
        const running = row.deployments.find(receipt => busy.includes(receipt.state));
        if (running) return refuseGraph('running_work', {
            ...scope, deploymentId: running.id,
        });
        const domainTargets = new Set(row.targetLinks.map(link => link.id));
        if (row.runtimeTargetLinkId && !domainTargets.has(row.runtimeTargetLinkId)) {
            return refuseGraph('graph_dependencies', scope);
        }
        const activeDomains = row.domains.filter(domain => domain.deletedAt === null);
        if (activeDomains.some(domain =>
            !domainTargets.has(domain.targetLinkId) || domain.createdByAccountId !== accountId)) {
            return refuseGraph('graph_dependencies', scope);
        }
        const activeDomainTargets = new Set(activeDomains.map(domain => domain.targetLinkId));
        const environmentContent = hasDeploymentArtifactContentV1(row) ? deploymentContentReference(row) : null;
        const knownLinks = row.targetLinks.map(projectDeploymentTargetHeader);
        const linkTeardowns = new Map(row.targetLinks.map(link => [link.id, selectLatestDeploymentTeardownFromRows(row.deployments, link.id)]));
        let installations: ReturnType<typeof readDeploymentTeardownInstallationsInTx> | undefined;
        const readInstallations = () => installations ??= readDeploymentTeardownInstallationsInTx(tx,
            [...linkTeardowns.values()].flatMap(({ teardown }) => teardown.proof?.machines.map(member => member.machineId) ?? []));
        for (const link of row.targetLinks) {
            if (!link.deletedAt && link.createdByAccountId !== accountId) return refuseGraph('graph_dependencies', scope);
            const target = { ...scope, targetLinkId: link.id, targetKind: link.targetKind };
            if (link.activeDeploymentId && !receiptSet.has(link.activeDeploymentId)) return refuseGraph('graph_dependencies', target);
            if (!environmentContent) continue;
            const preloadedTeardown = linkTeardowns.get(link.id)!;
            const blocker = await readDeploymentTargetCleanupBlockerInTx(tx, link, row.runtimeTargetLinkId, activeDomainTargets.has(link.id),
                { knownLinks, ...preloadedTeardown, readInstallations });
            if (!blocker) continue;
            remaining.push({ environmentId: row.id, targetLinkId: link.id, targetKind: link.targetKind,
                ...(isOwnServerDeploymentTarget(link)
                    ? { place: 'computer' as const, machineIds: link.machines.map(member => member.machineId) } : { place: 'platform' as const }),
                projectName: projectNames.get(row.projectSourceId) ?? '',
                environmentContent, targetContent: deploymentContentReference(link) });
        }
    }
    const retiredPreviews = new Set<string>();
    const retiredCompanions = new Set<string>();
    const retiredRuntimeSelections = new Set<string>();
    const survivingReceiptHistory = { predecessorDeploymentId: new Set<string>(), rollbackOfDeploymentId: new Set<string>(),
        promotedFromDeploymentId: new Set<string>() };
    // Keep operational dependencies. Retired dependants can lose their optional pointers.
    for (const [field, values, blockerField, clear] of [
        ['previewTemplateEnvironmentId', environmentIds, 'environmentId', retiredPreviews],
        ['previewCompanionOfEnvironmentId', environmentIds, 'environmentId', retiredCompanions],
        ['previewTargetLinkId', linkIds, 'targetLinkId', retiredPreviews],
        ['runtimeTargetLinkId', linkIds, 'targetLinkId', retiredRuntimeSelections],
        ['previewRepositoryId', [...ownedSourceIds], 'projectSourceId', retiredPreviews],
    ] as const) {
        for (const ids of portableQueryChunks({ values, bindingsPerValue: 1 })) {
            const references = await tx.deploymentEnvironment.findMany({ where: { [field]: { in: [...ids] } },
                select: { id: true, deletedAt: true, previewTemplateEnvironmentId: true, previewCompanionOfEnvironmentId: true,
                    previewTargetLinkId: true, runtimeTargetLinkId: true, previewRepositoryId: true } });
            for (const row of references) {
                if (environmentSet.has(row.id)) continue;
                if (!row.deletedAt) return refuseGraph('graph_dependencies', { [blockerField]: row[field] ?? undefined });
                clear.add(row.id);
            }
        }
    }
    for (const ids of portableQueryChunks({ values: linkIds, bindingsPerValue: 1 })) {
        const successor = (await tx.deploymentTargetLink.findMany({ where: { predecessorTargetLinkId: { in: [...ids] } },
            select: { id: true, predecessorTargetLinkId: true } })).find(row => !linkSet.has(row.id));
        if (successor) return refuseGraph('graph_dependencies', { targetLinkId: successor.predecessorTargetLinkId ?? undefined });
        const receipt = (await tx.deployment.findMany({ where: { targetLinkId: { in: [...ids] } },
            select: { id: true, targetLinkId: true } })).find(row => !receiptSet.has(row.id));
        if (receipt) return refuseGraph('graph_dependencies', { targetLinkId: receipt.targetLinkId });
        const domain = (await tx.deploymentDomain.findMany({ where: { targetLinkId: { in: [...ids] } },
            select: { environmentId: true, targetLinkId: true } })).find(row => !environmentSet.has(row.environmentId));
        if (domain) return refuseGraph('graph_dependencies', { targetLinkId: domain.targetLinkId });
    }
    for (const ids of portableQueryChunks({ values: receiptIds, bindingsPerValue: 1 })) {
        for (const field of receiptHistoryFields) {
            const references = await tx.deployment.findMany({ where: { [field]: { in: [...ids] } },
                select: { id: true, state: true, predecessorDeploymentId: true, rollbackOfDeploymentId: true, promotedFromDeploymentId: true } });
            for (const row of references) {
                if (receiptSet.has(row.id)) continue;
                if (busy.includes(row.state)) return refuseGraph('running_work', { deploymentId: row[field] ?? undefined });
                survivingReceiptHistory[field].add(row.id);
            }
        }
        const activeLink = (await tx.deploymentTargetLink.findMany({ where: { activeDeploymentId: { in: [...ids] } },
            select: { id: true, activeDeploymentId: true } })).find(row => !linkSet.has(row.id));
        if (activeLink) return refuseGraph('graph_dependencies', { deploymentId: activeLink.activeDeploymentId ?? undefined });
    }
    for (const row of receipts) {
        if (!linkSet.has(row.targetLinkId)) return refuseGraph('graph_dependencies', { deploymentId: row.id });
    }
    const retiringEnvironmentControllerIds = [...new Set([
        ...environments.flatMap(({ deletedAt, controllerMachineId }) =>
            deletedAt === null && controllerMachineId ? [controllerMachineId] : []),
        ...[...environmentChanges.values()].flatMap(changes => changes.flatMap(({ environment, fields }) =>
            !environment.deletedAt && fields.includes('controllerMachineId') && environment.controllerMachineId
                ? [environment.controllerMachineId] : [])),
    ])];
    const erasedEnvironmentAudiences = await resolveErasedSharedEnvironmentAudiencesInTx(tx, accountId, sharedSources);
    const admitted = { status: 'ok' as const, retiringEnvironmentControllerIds, remainingDeployments: remaining, retiringSetups, retiringDefaults,
        ...(input.captureErasedEnvironmentAudiences ? { erasedEnvironmentAudiences } : {}),
        changedTeamSourceIds: [...changedTeamSourceIds],
        transferringArtifactIds: [...custody.plain.keys(), ...custody.encrypted.keys()],
        retiringEnvironments: environments.map(({ id, projectSourceId, telemetryEventsEnabled, telemetryMachineId }) =>
            ({ id, projectSourceId, telemetryEventsEnabled, telemetryMachineId })) };
    if (input.preflight && !input.previewSharedEnvironments) return admitted;
    if (input.preflight && input.previewSharedEnvironments) {
        const namedSources = input.previewTeamComputerLoss
            ? [...environmentChanges].filter(([, changes]) => changes.some(({ environment, losesComputer }) => losesComputer && !environment.deletedAt)) : [];
        const audiences = await resolveProjectSourceAudiencesInTx(tx, namedSources.map(([source]) => source));
        const teamEnvironmentsLosingOwnComputer = namedSources.flatMap(([source, changes], index) => {
            const canRead = audiences[index].includes(accountId);
            return changes.flatMap(({ environment, losesComputer }) => !losesComputer || environment.deletedAt ? [] : [{
                environmentId: environment.id, projectName: canRead ? source.name : '',
                environmentContent: canRead ? deploymentContentReference(environment) : null,
            }]);
        });
        const contentSources = input.previewTeamContentLoss ? [...teamContentLoss] : [];
        const contentAudiences = await resolveProjectSourceAudiencesInTx(tx, contentSources.map(([source]) => source));
        const teamEnvironmentsLosingContent = contentSources.flatMap(([source, affected], index) => {
            const canRead = contentAudiences[index].includes(accountId);
            return affected.map(({ environment, environmentRemoved }) => ({
                ...(environmentRemoved ? { environmentRemoved: true as const } : {}),
                environmentId: environment.id, projectName: canRead ? source.name : '',
                environmentContent: canRead ? deploymentContentReference(environment) : null,
            }));
        });
        return { ...admitted, ...(input.previewTeamComputerLoss ? { teamEnvironmentsLosingOwnComputer } : {}),
            ...(input.previewTeamContentLoss ? { teamEnvironmentsLosingContent } : {}),
            sharedEnvironments: await describeErasedSharedEnvironmentsInTx(tx, sharedSources, erasedEnvironmentAudiences, input.previewSharedEnvironments) };
    }
    await input.deleteErasedBlobRows?.(admitted.transferringArtifactIds);
    await preparedTransfers.apply();
    for (const [id, { teamId, provenanceKey, bodyVersion, promoteInlineHead }] of custody.encrypted) {
        const inlineHead = promoteInlineHead ? await tx.artifactRevision.findFirstOrThrow({
            where: { artifactId: id, blobId: null }, orderBy: { bodyVersion: 'desc' },
            select: { bodyVersion: true, body: true, provenance: true },
        }) : null;
        await eraseArtifactBlobRevisionsForTeamTransferInTx(tx, id, bodyVersion, inlineHead?.bodyVersion ?? bodyVersion);
        await tx.artifact.update({ where: { id, accountId }, data: {
            accountId: null, ownerTeamId: teamId, teamEncryptionMode: 'e2ee',
            dataEncryptionKey: new Uint8Array(), provenanceDataEncryptionKey: provenanceKey,
            ...(inlineHead ? { ...inlineHead, currentBlobId: null, lastUpdateOperation: null } : {}),
        } });
    }
    for (const refs of portableQueryChunks({ values: lostReceiptVersions, bindingsPerValue: 3 })) {
        await tx.deployment.updateMany({ where: { OR: [...refs] }, data: { contentArtifactId: null } });
    }
    const liveSources = [...environmentChanges].filter(([, changes]) => changes.some(({ environment }) => !environment.deletedAt));
    const audiences = await resolveProjectSourceAudiencesInTx(tx, liveSources.map(([source]) => source));
    const audienceBySource = new Map(liveSources.map(([source], index) => [source, audiences[index]]));
    const removalAudiences = new Map(input.erasedEnvironmentAudiences?.map(({ environmentId, accountIds }) => [environmentId, accountIds]));
    const liveRemovals = environments.filter(row => row.deletedAt === null && removalAudiences.has(row.id));
    const removalRecipients = new Set(liveRemovals.flatMap(row => removalAudiences.get(row.id) ?? []));
    removalRecipients.delete(accountId);
    // A guest may also have left while the Account's files were being deleted.
    const activeRecipients = new Set<string>();
    for (const ids of portableQueryChunks({ values: [...removalRecipients], bindingsPerValue: 1 })) {
        for (const recipient of await tx.account.findMany({
            where: { id: { in: [...ids] }, status: 'active' }, select: { id: true },
        })) activeRecipients.add(recipient.id);
    }
    const publications: DeploymentChangePublicationEntry[] = liveRemovals.flatMap(row => {
        const accountIds = (removalAudiences.get(row.id) ?? []).filter(id => activeRecipients.has(id));
        return accountIds.length ? [{ projectSourceId: row.projectSourceId, environmentId: row.id,
            revision: row.revision + 1, accountIds }] : [];
    });
    const endingEnvironments = liveSources.flatMap(([, changes]) => changes.flatMap(change =>
        change.environmentRemoved ? [change.environment.id] : []));
    await lockDeploymentEnvironmentsInTx(tx, endingEnvironments);
    const now = endingLinks.length || endingDomains.length || endingEnvironments.length
        ? await readTransactionDatabaseTime(tx) : null;
    if (now) {
        await forIds(endingLinks, ids => retireDeploymentTargetLinksInTx(tx, { id: { in: ids } }, now, true), 4);
        await forIds(endingDomains, ids => retireDeploymentDomainsInTx(tx, { id: { in: ids } }, now), 4);
    }
    for (const [source, changes] of environmentChanges) {
        const accountIds = (audienceBySource.get(source) ?? []).filter(id => id !== accountId);
        for (const { environment, fields, environmentRemoved } of changes) {
            let revision = environment.revision;
            if (environmentRemoved && now) {
                const result = await removeAdmittedDeploymentEnvironmentInTx(tx, { environment, source, now,
                    knownAccountIds: accountIds, detachKeepRunning: true, retireDomains: true });
                if (typeof result !== 'number') throw new Error(result.error);
                revision = result;
                if (!fields.length) continue;
            }
            const changed = await tx.deploymentEnvironment.updateMany({ where: { id: environment.id, revision }, data: {
                ...Object.fromEntries(fields.map(field => [field, null])),
                ...(fields.includes('telemetryMachineId') ? { telemetryTokenHash: null, telemetryEventsEnabled: false,
                    analyticsPublicKeyHash: null, ...clearedDeploymentTelemetryPendingAssignment } : {}),
                ...(!environment.deletedAt && !environmentRemoved ? { revision: { increment: 1 } } : {}),
            } });
            if (changed.count !== 1) throw new TransactionReplayRequiredError('deployment-environment-revision-changed');
            if (!environment.deletedAt && !environmentRemoved) publications.push({ projectSourceId: source.id, environmentId: environment.id,
                revision: environment.revision + 1, activityChanged: true,
                accountIds });
        }
    }
    await publishDeploymentChangesBatchInTx(tx, publications);
    await forIds(linkPlacements, ids => tx.deploymentTargetLink.updateMany({
        where: { id: { in: ids }, machine: { is: { accountId } } },
        data: { machineId: null, installationId: null },
    }), 1);
    await forIds(liveLinkPlacements, ids => tx.deploymentTargetLink.updateMany({
        where: { id: { in: ids }, deletedAt: null, detachedAt: null, machine: { is: { accountId } } },
        data: { machineId: null, installationId: null, state: 'none', revision: { increment: 1 } },
    }), 4);
    await forIds(linkMemberships, ids => tx.deploymentTargetLinkMachine.deleteMany({
        where: { targetLinkId: { in: ids }, machine: { accountId } },
    }), 1);
    await forIds(linkMemberships, ids => tx.deploymentTargetLink.updateMany({
        where: { id: { in: ids }, deletedAt: null }, data: { revision: { increment: 1 } },
    }));
    const retiredContentWhere = (ids: string[]) => ({ id: { in: ids } });
    await forIds(retiredEnvironmentContent, ids => tx.deploymentEnvironment.updateMany({
        where: retiredContentWhere(ids), data: { contentArtifactId: null },
    }), 1);
    await forIds(retiredLinks, ids => tx.deploymentTargetLink.updateMany({
        where: retiredContentWhere(ids), data: { contentArtifactId: null },
    }), 1);
    await forIds(retiredDomains, ids => tx.deploymentDomain.updateMany({
        where: retiredContentWhere(ids), data: { contentArtifactId: null },
    }), 1);
    // All references are admitted as one graph. Break cycles, then remove
    // leaves before owners. No external side effects occur inside this Tx.
    await clearErasedAccountDeploymentEnvironmentReferencesInTx(tx, { accountId, environmentIds });
    // The preview CHECK applies until deletion, including to tombstones.
    // Clear the whole preview identity in the same write that changes purpose.
    await forIds(environmentIds, ids => tx.deploymentEnvironment.updateMany({ where: { id: { in: ids } }, data: {
        ...clearedPreview, runtimeTargetLinkId: null,
        previewCompanionOfEnvironmentId: null,
    } }), 8);
    await forIds([...retiredPreviews], ids => tx.deploymentEnvironment.updateMany({ where: { id: { in: ids } }, data: clearedPreview }), 5);
    await forIds([...retiredCompanions], ids => tx.deploymentEnvironment.updateMany({
        where: { id: { in: ids } }, data: { previewCompanionOfEnvironmentId: null } }), 1);
    await forIds([...retiredRuntimeSelections], ids => tx.deploymentEnvironment.updateMany({
        where: { id: { in: ids } }, data: { runtimeTargetLinkId: null } }), 1);
    for (const field of receiptHistoryFields) await forIds([...survivingReceiptHistory[field]], ids => tx.deployment.updateMany({
        where: { id: { in: ids } }, data: { [field]: null } }), 1);
    await forIds(linkIds, ids => tx.deploymentTargetLink.updateMany({ where: { id: { in: ids } }, data: { activeDeploymentId: null, predecessorTargetLinkId: null } }), 3);
    await forIds(receiptIds, ids => tx.deployment.updateMany({ where: { id: { in: ids } }, data: {
        predecessorDeploymentId: null, rollbackOfDeploymentId: null, promotedFromDeploymentId: null } }), 3);
    await forIds(environmentIds, ids => tx.deploymentDomain.deleteMany({ where: { environmentId: { in: ids } } }));
    await forIds(receiptIds, ids => tx.deployment.deleteMany({ where: { id: { in: ids } } }));
    await forIds(linkIds, ids => tx.deploymentTargetLinkMachine.deleteMany({ where: { targetLinkId: { in: ids } } }));
    await forIds(linkIds, ids => tx.deploymentTargetLink.deleteMany({ where: { id: { in: ids } } }));
    await forIds(environmentIds, ids => tx.deploymentEnvironmentDeployer.deleteMany({ where: { environmentId: { in: ids } } }));
    for (const environment of admitted.retiringEnvironments) {
        await recordHostedAnalyticsEnvironmentErasureInTx(tx, environment, process.env);
    }
    await forIds(environmentIds, ids => tx.deploymentEnvironment.deleteMany({ where: { id: { in: ids } } }));
    scheduleDeploymentPageFileCleanupInTx(tx, environmentIds);
    await publishAutomationAssignmentResidencyChangesInTx(tx, retiringEnvironmentControllerIds.map(machineId =>
        ({ machineId, excludingAccountId: accountId })));
    for (const [sourceId, artifactId] of retiringDefaults) {
        if (!ownedSourceIds.has(sourceId)) await clearProjectDeploymentDefaultsForErasedArtifactInTx(tx, sourceId, artifactId);
    }
    await forIds([...ownedSourceIds], ids => tx.projectSource.deleteMany({ where: { id: { in: ids } } }));
    return admitted;
}
