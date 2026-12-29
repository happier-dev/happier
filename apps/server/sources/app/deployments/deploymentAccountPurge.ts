import { recordHostedAnalyticsEnvironmentErasureInTx, type HostedAnalyticsEnvironmentScope } from './hostedAnalyticsService';
import { DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
    PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { readAccountNameFromLegacyProfileV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import type { AccountErasureDeploymentBlockerV1 } from '@happier-dev/protocol/home/governance';
import type { AccountErasurePreviewResponseV1 } from '@happier-dev/protocol/auth/accountErasureReview';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { hasDeploymentArtifactContentV1, type DeploymentArtifactContentReferenceV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { deploymentContentReference } from './deploymentStoredContent';
import type { Tx } from '@/storage/inTx';
import { publishAutomationAssignmentResidencyChangesInTx } from '@/app/automations/automationChangePublisher';
import { readEnvironmentReceiptLinkGranteesInTx } from '@/app/artifacts/artifactSourceReaders';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { resolveProjectSourceAudiencesInTx, sourceFromRow, sourceOwner } from '@/app/projects/sources/projectSourceService';
import { readAccountOwnedProjectSourceIdsInTx, readProjectSourceSetupIdsInTx } from '@/app/projects/sources/projectSourceQuery';
import { clearProjectDeploymentDefaultsForErasedArtifactInTx } from '@/app/projects/projectDeploymentDefaultsService';
import { projectSourceSetupContentReference, readProjectSourceContentReferencesInTx } from '@/app/projects/sources/projectSourceContentReferences';
import { deploymentInProgressStates, isOwnServerDeploymentTarget } from './deploymentAcceptedExecution';
import { readDeploymentTargetCleanupBlockerInTx } from './deploymentDispositionService';
import { projectDeploymentTargetHeader } from './deploymentTargetLinkService';
import { readDeploymentTeardownInstallationsInTx, selectLatestDeploymentTeardownFromRows, TEARDOWN_ATTEMPT_SELECT } from './deploymentTeardownProof';
import { clearErasedAccountDeploymentEnvironmentReferencesInTx } from '@/app/automations/automationDeploymentEnvironment';

type SharedEnvironment = AccountErasurePreviewResponseV1['sharedEnvironments'][number];
export type SharedEnvironmentPreview = 'counts' | 'details';
type SharedSource = Readonly<{
    source: ProjectSourceV1;
    environments: readonly (DeploymentArtifactContentReferenceV1 & { id: string })[];
}>;

async function describeErasedSharedEnvironmentsInTx(
    tx: Tx, accountId: string, shares: SharedSource[], mode: SharedEnvironmentPreview,
): Promise<SharedEnvironment[]> {
    const sourceAudiences = await resolveProjectSourceAudiencesInTx(tx, shares.map(entry => entry.source));
    const linkAudiences = await readEnvironmentReceiptLinkGranteesInTx(tx,
        shares.flatMap(({ environments }) => environments.map(({ id }) => id)));
    const shared = shares.flatMap(({ source, environments }, index) => environments.flatMap(({ id, ...content }) => {
        const members = new Set(sourceAudiences[index]);
        for (const audience of linkAudiences.get(id)?.values() ?? []) {
            for (const readerId of audience) members.add(readerId);
        }
        members.delete(accountId);
        return members.size ? [{ environmentId: id, projectName: source.name, content, members }] : [];
    }));
    const names = new Map<string, string>();
    if (mode === 'details') {
        const memberIds = [...new Set(shared.flatMap(({ members }) => [...members]))];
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
        return { environmentId, memberCount: members.size, ...content, ...details };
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
    previewSharedEnvironments?: SharedEnvironmentPreview;
}>): Promise<PurgeDecision> {
    const { accountId } = input;
    const busy = deploymentInProgressStates();
    // A requester can still have an in-flight operation on another Source.
    // Settled authorship is history and adds no Source to this Account's scope.
    const requested = await tx.deployment.findFirst({ where: { requestedByAccountId: accountId, state: { in: busy } },
        orderBy: { id: 'asc' }, select: { id: true } });
    if (requested) return refused('running_work', { deploymentId: requested.id });
    const artifacts = await tx.artifact.findMany({ where: { accountId }, select: { id: true } });
    const artifactIds = new Set(artifacts.map(row => row.id));
    const references = await readProjectSourceContentReferencesInTx(tx, { artifactIds: [...artifactIds] });
    const runningContent = references.find(ref => ref.deploymentReceiptState && busy.includes(ref.deploymentReceiptState));
    if (runningContent) return refused('running_work', { artifactId: runningContent.contentArtifactId });
    const receiptContentEnvironmentIds = new Set(references.flatMap(ref =>
        ref.expectedStoredKind === DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1 && ref.environmentId ? [ref.environmentId] : []));
    const authored = await tx.deploymentEnvironment.findMany({ where: { createdByAccountId: accountId },
        select: { projectSourceId: true } });
    const ownedSourceIds = new Set((await readAccountOwnedProjectSourceIdsInTx(tx, accountId)).map(row => row.id));
    const authoredSourceIds = new Set(authored.map(row => row.projectSourceId));
    const setupSourceIds = new Set(await readProjectSourceSetupIdsInTx(tx, [...artifactIds]));
    const retiringDefaults = new Map<string, string>();
    const graphSourceIds = new Set([...ownedSourceIds, ...authoredSourceIds]);
    for (const reference of references) {
        if (reference.expectedStoredKind === PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1) {
            retiringDefaults.set(reference.projectSourceId, reference.contentArtifactId);
        } else {
            graphSourceIds.add(reference.projectSourceId);
        }
    }
    const liveMachineEnvironmentIds = new Set<string>();
    const environmentMachineFields = ['controllerMachineId', 'buildMachineId', 'edgeMachineId', 'telemetryMachineId'] as const;
    const retiredEnvironmentMachines = new Map<(typeof environmentMachineFields)[number], string[]>();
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
                select: { id: true, projectSourceId: true, deletedAt: true } });
            for (const row of rows) {
                graphSourceIds.add(row.projectSourceId);
                if (!row.deletedAt) {
                    liveMachineEnvironmentIds.add(row.id);
                    continue;
                }
                const retiredIds = retiredEnvironmentMachines.get(field) ?? [];
                retiredIds.push(row.id);
                retiredEnvironmentMachines.set(field, retiredIds);
            }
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
                domains: true, automations: { select: { accountId: true, deletedAt: true } } } },
        } }));
    }
    const environments: (typeof sources)[number]['deploymentEnvironments'] = [];
    const sharedSources: SharedSource[] = [];
    const retiredEnvironmentContent: string[] = [];
    const retiredLinks: string[] = [];
    const retiredLinkPlacements: string[] = [];
    const retiredLinkMemberships: string[] = [];
    const retiredDomains: string[] = [];
    const retiringSetups = new Map<string, string>();
    const continuingTeamContentSources: ProjectSourceV1[] = [];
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
            if (input.previewSharedEnvironments) {
                const shared = source.deploymentEnvironments
                    .filter(row => row.deletedAt === null).filter(hasDeploymentArtifactContentV1)
                    .map(({ id, contentArtifactId, contentHeaderVersion, contentBodyVersion }) =>
                        ({ id, contentArtifactId, contentHeaderVersion, contentBodyVersion }));
                if (shared.length) sharedSources.push({ source: parsed.data, environments: shared });
            }
            continue;
        }
        const setup = projectSourceSetupContentReference(parsed.data);
        const authoredSetup = setup && artifactIds.has(setup.contentArtifactId) ? setup : null;
        const scope = authoredEnvironment || authoredDefaults || authoredSetup ? { projectSourceId: source.id } : {};
        const currentAuthoredDefaults = authoredDefaults && source.deploymentDefaults?.contentArtifactId === retiringDefaults.get(source.id);
        if (teamContinues && source.deletedAt === null && (authoredSetup || currentAuthoredDefaults)) {
            continuingTeamContentSources.push(parsed.data);
        }

        for (const environment of source.deploymentEnvironments) {
            if (environment.createdByAccountId === accountId) {
                if (owner.kind !== 'team') return refused('source_sharing', scope);
                if (!teamContinues && !environment.deletedAt) return refused('source_sharing', scope);
                if (environment.deletedAt) {
                    environments.push(environment);
                    continue;
                }
            }
            if (liveMachineEnvironmentIds.has(environment.id)) return refused('source_sharing', scope);
            if (teamContinues && !environment.deletedAt && receiptContentEnvironmentIds.has(environment.id)) {
                return refused('source_sharing', scope);
            }
            if (environment.contentArtifactId !== null && artifactIds.has(environment.contentArtifactId)) {
                if (!environment.deletedAt) return refused('source_sharing', scope);
                retiredEnvironmentContent.push(environment.id);
            }
            for (const link of environment.targetLinks) {
                const hasPlacement = link.machineId !== null && ownedMachines.has(link.machineId);
                const hasMember = link.machines.some(member => ownedMachines.has(member.machineId));
                if (!hasPlacement && !hasMember) continue;
                if (!link.deletedAt) return refused('source_sharing', scope);
                if (hasPlacement) retiredLinkPlacements.push(link.id);
                if (hasMember) retiredLinkMemberships.push(link.id);
            }
            for (const { children, retired } of [
                { children: environment.targetLinks, retired: retiredLinks },
                { children: environment.domains, retired: retiredDomains },
            ]) {
                for (const child of children) {
                    if (child.contentArtifactId !== null && artifactIds.has(child.contentArtifactId)) {
                        if (!child.deletedAt) return refused('source_sharing', scope);
                        retired.push(child.id);
                    }
                    if (!teamContinues && child.createdByAccountId === accountId
                        && !environment.deletedAt && !child.deletedAt) return refused('source_sharing', scope);
                }
            }
            if (!teamContinues && environment.deployments.some(receipt => busy.includes(receipt.state) && environment.targetLinks.some(link =>
                link.id === receipt.targetLinkId && link.createdByAccountId === accountId))) {
                return refused('running_work', scope);
            }
        }

        if (authoredSetup) retiringSetups.set(source.id, authoredSetup.contentArtifactId);
    }

    // Setup and defaults still referenced by a shared Team Source need surviving
    // custody before erasure can withdraw the Account's Artifacts.
    const continuingAudiences = await resolveProjectSourceAudiencesInTx(tx, continuingTeamContentSources);
    const sharedTeamContent = continuingTeamContentSources.find((_, index) =>
        continuingAudiences[index].some(id => id !== accountId));
    if (sharedTeamContent) return refused('source_sharing', { projectSourceId: sharedTeamContent.id });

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
        if (row.createdByAccountId !== accountId) {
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
        if (row.automations.some(automation => automation.accountId !== accountId && !automation.deletedAt)) {
            return refuseGraph('foreign_automation', scope);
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
    const retiringEnvironmentControllerIds = [...new Set(environments.flatMap(({ deletedAt, controllerMachineId }) =>
        deletedAt === null && controllerMachineId ? [controllerMachineId] : []))];
    const admitted = { status: 'ok' as const, retiringEnvironmentControllerIds, remainingDeployments: remaining, retiringSetups, retiringDefaults,
        retiringEnvironments: environments.map(({ id, projectSourceId, telemetryEventsEnabled, telemetryMachineId }) =>
            ({ id, projectSourceId, telemetryEventsEnabled, telemetryMachineId })) };
    if (input.preflight) return input.previewSharedEnvironments
        ? { ...admitted, sharedEnvironments: await describeErasedSharedEnvironmentsInTx(tx, accountId, sharedSources, input.previewSharedEnvironments) }
        : admitted;
    const retiredRowsWhere = (ids: string[]) => ({ id: { in: ids }, deletedAt: { not: null } });
    for (const [field, ids] of retiredEnvironmentMachines) {
        await forIds(ids.filter(id => !environmentSet.has(id)), chunk => tx.deploymentEnvironment.updateMany({
            where: retiredRowsWhere(chunk), data: { [field]: null },
        }));
    }
    await forIds(retiredLinkPlacements, ids => tx.deploymentTargetLink.updateMany({
        where: { ...retiredRowsWhere(ids), machine: { is: { accountId } } },
        data: { machineId: null, installationId: null },
    }), 1);
    await forIds(retiredLinkMemberships, ids => tx.deploymentTargetLinkMachine.deleteMany({
        where: { targetLinkId: { in: ids }, targetLink: { deletedAt: { not: null } }, machine: { accountId } },
    }), 1);
    const retiredContentWhere = (ids: string[]) => ({
        ...retiredRowsWhere(ids), contentArtifact: { is: { accountId } },
    });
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
    await publishAutomationAssignmentResidencyChangesInTx(tx, retiringEnvironmentControllerIds.map(machineId =>
        ({ machineId, excludingAccountId: accountId })));
    for (const [sourceId, artifactId] of retiringDefaults) {
        if (!ownedSourceIds.has(sourceId)) await clearProjectDeploymentDefaultsForErasedArtifactInTx(tx, sourceId, artifactId);
    }
    await forIds([...ownedSourceIds], ids => tx.projectSource.deleteMany({ where: { id: { in: ids } } }));
    return admitted;
}
