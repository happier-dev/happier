import { cancelHostedDeploymentVersionStepsForEnvironmentInTx } from '@/app/automations/deploymentVersionCloseOccurrence';
import { endDeploymentVersionsInTx } from './deploymentVersionLifecycle';
import { z } from 'zod/mini';
import { scheduleDeploymentPageFileCleanupInTx } from './deploymentPagePublication';
import { afterTx, TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { log } from '@/utils/logging/log';
import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import { removeUnusedManagedRepositoryWebhook } from '@/app/plugins/webhooks/removeUnusedManagedRepositoryWebhook';
import { GITHUB_EVENT_SETUP_ACTIONS_V1, GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/event-setup-result';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { DeploymentEnvironmentDeleteInputV1, DeploymentTargetUnlinkInputV1,
    DeploymentEnvironmentDeleteResultV1, DeploymentTargetUnlinkResultV1 } from '@happier-dev/protocol';
import type { DeploymentTargetLinkHeaderV1 } from '@happier-dev/protocol';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import { defaultRepeatKeyExpiresAt, deleteRepeatKeyExact, fetchRepeatKey, saveRepeatKey } from '@/storage/queue/repeatKey';
import { disableDeploymentEnvironmentAutomationsInTx } from '@/app/automations/automationDeploymentEnvironment';
import { publishAutomationAssignmentResidencyChangesInTx } from '@/app/automations/automationChangePublisher';
import { deploymentFailure, admitDeploymentDefinitionMachinesWithResultInTx, projectDeploymentDefinitionMachines,
    type DeploymentAuthentication, type DeploymentFailure } from './deploymentAdmission';
import { deploymentIntentDigest, environmentCreatedProjectRepeatKey, loadDeploymentEnvironmentInTx, lockDeploymentEnvironmentInTx,
    type DeploymentEnvironmentRow, type AdmittedDeploymentEnvironment } from './deploymentEnvironmentService';
import { DEPLOYMENT_SKIPPED_STATE_V1 } from '@happier-dev/protocol/deployments/deploymentStateV1';
import { buildDeploymentEnvironmentHrefV1, isUnstartedDeploymentFirstDeployFailureV1, selectHeldDeploymentPredecessorIdV1 } from '@happier-dev/deployments';
import { deploymentInProgressStates, isOwnServerDeploymentTarget } from './deploymentAcceptedExecution';
import { readDeploymentPendingContent } from './deploymentPendingService';
import { readDeploymentDomainInventoryInTx, retireDeploymentDomainsInTx } from './deploymentDomainService';
import { clearedDeploymentTelemetryPendingAssignment, publishDeploymentChangesInTx, publishDeploymentTelemetryMachinesInTx, readDeploymentTelemetryMachineAudiencesInTx } from './deploymentPublication';
import { machineSecretGrantStorageKey, withdrawEnvironmentSecretGrantsInTx } from './environmentSecretGrantRepository';
import { readDeploymentTeardownSubjectsInTx } from './deploymentTeardownSubjects';
import { readLatestDeploymentTeardownInTx, readLatestDeploymentTeardownsInTx,
    readDeploymentTeardownInstallationsInTx, hasCurrentDeploymentTeardownProofInTx, matchesDeploymentTeardownProof } from './deploymentTeardownProof';
import { loadDeploymentTargetRowsInTx, projectDeploymentTargetHeader, readDeploymentTargetLinkState } from './deploymentTargetLinkService';
import { captureDeploymentBindingSavedSecretRevisionsV1, isManagedDeploymentDataRoleBindingV1,
    readDeploymentBindingSavedSecretRevisionsV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { readPlainDeploymentEnvironmentContentInTx } from './deploymentStoredContent';
import { publishSavedSecretUsageChangesInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { prepareDeploymentAppMachineRevocationInTx } from './deploymentAppRevocation';
import { deleteProjectSourceInTx, resolveProjectSourceAudienceInTx } from '@/app/projects/sources/projectSourceService';
import { recordHostedAnalyticsEnvironmentErasureInTx } from './hostedAnalyticsService';
import { readDeploymentBrokerGrantClosesInTx } from './privateBroker/deploymentBrokerGrantClose';
import { DeploymentBrokerGrantCloseV1Schema, type DeploymentBrokerGrantCloseV1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';

type DispositionInput = Pick<DeploymentEnvironmentDeleteInputV1,
    'serverId' | 'environmentId' | 'expectedRevision' | 'requestKey' | 'detachKeepRunning'>;

type Link = NonNullable<Awaited<ReturnType<Tx['deploymentTargetLink']['findUnique']>>> & {
    machines: Awaited<ReturnType<Tx['deploymentTargetLinkMachine']['findMany']>>;
};

function targetDisposition(now: Date, disposition: 'keep-running' | 'transferred' | 'removed') {
    return {
        deletedAt: now,
        ...(disposition === 'keep-running' ? { detachedAt: now, state: 'detached' }
            : disposition === 'transferred' ? { state: 'none', activeDeploymentId: null } : {}),
        revision: { increment: 1 },
    };
}

export async function retireDeploymentTargetLinksInTx(tx: Tx,
    scope: { environmentId: string } | { id: { in: string[] } }, now: Date, detachKeepRunning: boolean,
) {
    await tx.deploymentTargetLink.updateMany({ where: { ...scope, deletedAt: null, ...('environmentId' in scope ? { detachedAt: null } : {}) },
        data: targetDisposition(now, detachKeepRunning ? 'keep-running' : 'removed') });
}

async function hasTransferredDeploymentCustodyInTx(tx: Tx, link: Link, runtimeTargetLinkId: string | null,
    knownLinks?: readonly DeploymentTargetLinkHeaderV1[], lineage?: Parameters<typeof readDeploymentTeardownSubjectsInTx>[5]) {
    return link.machines.length > 0
        && (await readDeploymentTeardownSubjectsInTx(tx, link, null, runtimeTargetLinkId, knownLinks, lineage)).length === 0;
}

const teardownRequired = () => ({ ok: false as const, error: 'deployment_teardown_required' as const });

/** The acknowledgement keeps the admitted Broker grant closes, so a replay settles the same obligations. */
function writeAcknowledgement(digest: string, revision: number, targetLinkRevision: number, detached: boolean,
    closes: readonly DeploymentBrokerGrantCloseV1[]) {
    const obligations = closes.length ? `:${Buffer.from(JSON.stringify(closes)).toString('base64url')}` : '';
    return `${digest}:${revision}:${targetLinkRevision}:${detached ? 1 : 0}${obligations}`;
}

function readAcknowledgement(value: string, digest: string) {
    const [originalDigest, revisionText, targetRevisionText, detached, obligations] = value.split(':');
    const revision = Number(revisionText), targetLinkRevision = Number(targetRevisionText);
    const closes = readAcknowledgedCloses(obligations);
    return originalDigest === digest && Number.isSafeInteger(revision) && revision > 0
        && Number.isSafeInteger(targetLinkRevision) && targetLinkRevision >= 0 && (detached === '0' || detached === '1') && closes
        ? { revision, targetLinkRevision, detached: detached === '1', closes } : null;
}

function readAcknowledgedCloses(obligations: string | undefined): DeploymentBrokerGrantCloseV1[] | null {
    if (obligations === undefined) return [];
    try {
        const parsed = z.array(DeploymentBrokerGrantCloseV1Schema).safeParse(JSON.parse(Buffer.from(obligations, 'base64url').toString('utf8')));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** Current proof is shared with Source custody; disposition additionally requires its supplied receipt ids. */
export async function hasCompleteTeardownInTx(tx: Tx, link: Link, teardownDeploymentIds: readonly string[] | undefined,
    runtimeTargetLinkId: string | null, knownLinks?: readonly DeploymentTargetLinkHeaderV1[],
    preloaded?: Readonly<{
        teardown?: Awaited<ReturnType<typeof readLatestDeploymentTeardownInTx>>;
        hasEarlierNonSkipped?: boolean;
        readInstallations?: () => ReturnType<typeof readDeploymentTeardownInstallationsInTx>;
    }>,
) {
    return (await readDeploymentTargetRemovalInTx(tx, link, teardownDeploymentIds, runtimeTargetLinkId, knownLinks, preloaded)) !== null;
}

/** Retained reads use the same disposition proof, with one capture for the whole Environment. */
export async function readCompleteTeardownTargetLinkIdsInTx(tx: Tx, environmentId: string, links: readonly Link[],
    runtimeTargetLinkId: string | null, knownLinks: readonly DeploymentTargetLinkHeaderV1[],
): Promise<string[]> {
    const awaitingProof: Link[] = [];
    const complete = new Set<string>();
    for (const link of links) {
        if (await hasTransferredDeploymentCustodyInTx(tx, link, runtimeTargetLinkId, knownLinks)) complete.add(link.id);
        else awaitingProof.push(link);
    }
    const teardowns = await readLatestDeploymentTeardownsInTx(tx, environmentId, awaitingProof.map(link => link.id));
    let installations: ReturnType<typeof readDeploymentTeardownInstallationsInTx> | undefined;
    const readInstallations = () => installations ??= readDeploymentTeardownInstallationsInTx(tx,
        [...teardowns.values()].flatMap(teardown => teardown.proof?.machines.map(member => member.machineId) ?? []));
    for (const link of awaitingProof) {
        const teardown = teardowns.get(link.id)!;
        if (await readDeploymentTeardownRemovalInTx(tx, link, undefined, runtimeTargetLinkId,
            teardown, knownLinks, undefined, readInstallations, teardown.hasEarlierNonSkipped)) complete.add(link.id);
    }
    return links.filter(link => complete.has(link.id)).map(link => link.id);
}

async function readDeploymentTargetRemovalInTx(tx: Tx, link: Link, teardownDeploymentIds: readonly string[] | undefined,
    runtimeTargetLinkId: string | null, knownLinks?: readonly DeploymentTargetLinkHeaderV1[],
    preloaded?: Readonly<{
        teardown?: Awaited<ReturnType<typeof readLatestDeploymentTeardownInTx>>;
        hasEarlierNonSkipped?: boolean;
        readInstallations?: () => ReturnType<typeof readDeploymentTeardownInstallationsInTx>;
    }>,
) {
    if (await hasTransferredDeploymentCustodyInTx(tx, link, runtimeTargetLinkId, knownLinks)) return 'transferred' as const;
    return readDeploymentTeardownRemovalInTx(tx, link, teardownDeploymentIds, runtimeTargetLinkId,
        preloaded?.teardown ?? await readLatestDeploymentTeardownInTx(tx, link), knownLinks, undefined,
        preloaded?.readInstallations, preloaded?.hasEarlierNonSkipped);
}

async function readDeploymentTargetRemovalsInTx(tx: Tx, environmentId: string, links: readonly Link[],
    teardownDeploymentIds: readonly string[] | undefined, runtimeTargetLinkId: string | null,
    knownLinks: readonly DeploymentTargetLinkHeaderV1[],
): Promise<Readonly<{ transferredLinkIds: string[]; associationOnly: boolean }> | null> {
    const transferredLinkIds: string[] = [];
    let retainedProviderResource = false;
    const awaitingProof: Link[] = [];
    for (const link of links) {
        if (await hasTransferredDeploymentCustodyInTx(tx, link, runtimeTargetLinkId, knownLinks)) transferredLinkIds.push(link.id);
        else awaitingProof.push(link);
    }
    if (awaitingProof.length > 0) {
        const teardowns = await readLatestDeploymentTeardownsInTx(tx, environmentId, awaitingProof.map(link => link.id));
        let installations: ReturnType<typeof readDeploymentTeardownInstallationsInTx> | undefined;
        const readInstallations = () => installations ??= readDeploymentTeardownInstallationsInTx(tx,
            [...teardowns.values()].flatMap(teardown => teardown.proof?.machines.map(member => member.machineId) ?? []));
        for (const link of awaitingProof) {
            const teardown = teardowns.get(link.id)!;
            const removal = await readDeploymentTeardownRemovalInTx(tx, link, teardownDeploymentIds, runtimeTargetLinkId,
                teardown, knownLinks, undefined, readInstallations, teardown.hasEarlierNonSkipped);
            if (!removal) return null;
            if (removal === 'retained-provider') retainedProviderResource = true;
        }
    }
    return { transferredLinkIds, associationOnly: transferredLinkIds.length === 0 && !retainedProviderResource };
}

/** Account erasure disclosure checks native absence and released management custody. */
export async function readDeploymentTargetCleanupBlockerInTx(tx: Tx, link: Link, runtimeTargetLinkId: string | null,
    hasManagedDomain: boolean,
    preloaded?: Readonly<{
        knownLinks?: readonly DeploymentTargetLinkHeaderV1[];
        teardown?: Awaited<ReturnType<typeof readLatestDeploymentTeardownInTx>>;
        hasEarlierNonSkipped?: boolean;
        readInstallations?: () => ReturnType<typeof readDeploymentTeardownInstallationsInTx>;
    }>,
) {
    const state = readDeploymentTargetLinkState(link);
    if (state === 'detached') return null;
    const teardown = preloaded?.teardown ?? await readLatestDeploymentTeardownInTx(tx, link);
    const { latest } = teardown;
    if (latest?.operation === 'teardown' && latest.startedAt && latest.state !== 'succeeded') return 'teardown_incomplete' as const;
    if (hasManagedDomain) return 'provider_resource' as const;
    // A relink after detach can tear down retained receipt history, but gives erasure no evidence that it has.
    if (await hasTransferredDeploymentCustodyInTx(tx, link, runtimeTargetLinkId, preloaded?.knownLinks, 'continuousCustody')) return null;
    if (state === 'provisioned' || state === 'deployed') return 'provider_resource' as const;
    return await readDeploymentTeardownRemovalInTx(tx, link, undefined, runtimeTargetLinkId, teardown, preloaded?.knownLinks,
        'accountCleanup', preloaded?.readInstallations, preloaded?.hasEarlierNonSkipped) ? null : 'provider_resource' as const;
}

async function readDeploymentTeardownRemovalInTx(tx: Tx, link: Link, teardownDeploymentIds: readonly string[] | undefined,
    runtimeTargetLinkId: string | null, teardown: Awaited<ReturnType<typeof readLatestDeploymentTeardownInTx>>,
    knownLinks?: readonly DeploymentTargetLinkHeaderV1[], purpose?: 'accountCleanup',
    readInstallations?: () => ReturnType<typeof readDeploymentTeardownInstallationsInTx>,
    hasEarlierNonSkipped?: boolean,
) {
    const state = readDeploymentTargetLinkState(link);
    if (teardownDeploymentIds === undefined && state === 'none' && link.deletedAt && !link.activeDeploymentId
        && link.sourceKind === 'host' && link.targetKind === 'ownServer' && link.machines.length > 0) return 'unused' as const;
    const { latest, proof } = teardown;
    if (state === 'configured' && !link.activeDeploymentId) {
        if (!latest) return 'unused' as const;
        // A native rollout must publish running before any build or activation.
        // A settled first-deploy refusal on a fresh link (including after Unlink -> Link,
        // where any predecessor was already unlinked/detached) never held native custody.
        let activePredecessorId = selectHeldDeploymentPredecessorIdV1(link.predecessorTargetLinkId, knownLinks ?? []);
        if (activePredecessorId && !knownLinks?.some(candidate => candidate.id === activePredecessorId)) {
            const predecessor = await tx.deploymentTargetLink.findFirst({
                where: { id: activePredecessorId, environmentId: link.environmentId, deletedAt: null, detachedAt: null },
                select: { id: true },
            });
            if (!predecessor) activePredecessorId = undefined;
        }
        if (isUnstartedDeploymentFirstDeployFailureV1({
            isOwnServer: isOwnServerDeploymentTarget(link),
            predecessorTargetLinkId: activePredecessorId,
            latest: { operation: latest.operation, state: latest.state,
                started: Boolean(latest.startedAt), settled: Boolean(latest.settledAt) },
            hasEarlierNonSkipped: false,
        })) {
            const earlier = hasEarlierNonSkipped !== undefined ? hasEarlierNonSkipped
                : Boolean(await tx.deployment.findFirst({ where: { environmentId: link.environmentId, targetLinkId: link.id,
                    id: { not: latest.id }, state: { not: DEPLOYMENT_SKIPPED_STATE_V1 } }, select: { id: true } }));
            if (!earlier) return 'unused' as const;
        }
    }
    if (!proof || link.activeDeploymentId
        || state !== 'detached' && state !== (proof.retainedProviderResource ? 'provisioned' : 'configured')) return null;
    // Signed settlement advances once; canonical unlink/delete advances once
    // more. Only a retained read consumes that disposition, never new admission.
    const subjects = await readDeploymentTeardownSubjectsInTx(tx, link, teardown.accepted, runtimeTargetLinkId, knownLinks);
    const dispositionRevision = teardownDeploymentIds === undefined && link.deletedAt !== null ? 1 : 0;
    const subject = { teardownDeploymentIds, targetLinkRevision: link.revision - 1 - dispositionRevision, machines: subjects };
    // Erasure consumes completed teardown proof whether tombstoned or not. Later
    // changes to the Machine installation cannot undo confirmed absence of the recorded subjects.
    const complete = purpose === 'accountCleanup' && !proof.retainedProviderResource
        ? matchesDeploymentTeardownProof(teardown, subject)
        : await hasCurrentDeploymentTeardownProofInTx(tx, teardown, subject, readInstallations);
    if (!complete) return null;
    return proof.retainedProviderResource ? 'retained-provider' as const : 'removed' as const;
}

function installations(links: readonly Link[]) {
    return links.flatMap(link => [...link.machines.map(member => ({ machineId: member.machineId, installationId: member.installationId })),
        ...(link.machineId && link.installationId ? [{ machineId: link.machineId, installationId: link.installationId }] : [])]);
}

async function readRetainedManagedDataGrantKeysInTx(tx: Tx, actorAccountId: string, loaded: AdmittedDeploymentEnvironment,
    survivingLinks: readonly Link[], admittedInstallations: ReadonlyMap<string, string | null>) {
    const { row, admission } = loaded;
    const keys = new Set<string>();
    const controllerId = row.controllerMachineId;
    const dataLinkIds = new Set(survivingLinks.filter(link => link.role === 'data' && link.sourceKind === 'plugin')
        .map(link => link.id));
    if (!controllerId || !dataLinkIds.size) return keys;

    let captures = readDeploymentBindingSavedSecretRevisionsV1(row.referencedSavedSecretRevisions) ?? [];
    if (captures.some(capture => !capture.requiredBindings || capture.requiredBindings.some(binding =>
        binding.purpose === 'dataRole' && binding.targetLinkId === undefined))) {
        const opened = await readPlainDeploymentEnvironmentContentInTx(tx, actorAccountId, admission.owner, row);
        if (opened.ok && opened.content) {
            captures = captureDeploymentBindingSavedSecretRevisionsV1(opened.content.bindings.filter(binding =>
                isManagedDeploymentDataRoleBindingV1(binding) && dataLinkIds.has(binding.targetLinkId)
                || binding.purpose === 'backupDestination' && binding.managedTargetLinkId !== undefined
                    && dataLinkIds.has(binding.managedTargetLinkId)));
        }
    }
    // Opaque role captures can omit the Link id. In that case the surviving managed
    // data relation and the exact controller/resource/revision identify the retained seal.
    const retained = captures.filter(capture => capture.requiredBindings?.some(binding =>
        binding.purpose === 'dataRole' && (binding.targetLinkId === undefined || dataLinkIds.has(binding.targetLinkId))
        || binding.purpose === 'backupDestination' && binding.managedTargetLinkId !== undefined
            && dataLinkIds.has(binding.managedTargetLinkId)));
    if (!retained.length) return keys;
    const installationId = admittedInstallations.has(controllerId) ? admittedInstallations.get(controllerId)
        : (await tx.machine.findUnique({ where: { id: controllerId }, select: { installationId: true } }))?.installationId;
    if (!installationId) return keys;
    for (const capture of retained) keys.add(machineSecretGrantStorageKey({ v: 1, kind: 'secret', environmentId: row.id,
        machineId: controllerId, installationId, resourceId: capture.resourceId, resourceRevision: capture.revision }));
    return keys;
}

async function admitDispositionInTx(tx: Tx, actorAccountId: string, input: DispositionInput,
    authentication: DeploymentAuthentication,
) {
    await lockDeploymentEnvironmentInTx(tx, input.environmentId);
    const loaded = await loadDeploymentEnvironmentInTx(tx, actorAccountId, input.serverId, input.environmentId, authentication);
    if (!loaded.ok) return loaded;
    if (!loaded.admission.canManage) return deploymentFailure('deployment_access_denied');
    return loaded;
}

async function admitDispositionMachinesInTx(tx: Tx, actorAccountId: string, loaded: AdmittedDeploymentEnvironment,
    associationOnly: boolean,
    activeLinks: readonly Link[],
): Promise<Readonly<{ ok: true; installations: ReadonlyMap<string, string | null> }> | DeploymentFailure> {
    const { row, admission: { owner } } = loaded;
    const machineInstallations = new Map<string, string | null>();
    if (associationOnly) {
        // A records-only unlink can still retain the builder's existing secret grants.
        if (row.buildMachineId) {
            const builder = await tx.machine.findUnique({ where: { id: row.buildMachineId }, select: { installationId: true } });
            if (builder) machineInstallations.set(row.buildMachineId, builder.installationId);
        }
        return { ok: true, installations: machineInstallations };
    }
    const machines = projectDeploymentDefinitionMachines(row, activeLinks);
    const admitted = await admitDeploymentDefinitionMachinesWithResultInTx(tx, actorAccountId, owner, machines);
    if (!admitted.ok) return admitted;
    for (const [id, admission] of admitted.admissions) {
        if (admission.kind === 'admitted') machineInstallations.set(id, admission.installationId);
    }
    return { ok: true, installations: machineInstallations };
}

async function dispositionDependenciesInTx(tx: Tx, input: DispositionInput,
    row: Extract<Awaited<ReturnType<typeof loadDeploymentEnvironmentInTx>>, { ok: true }>['row'],
) {
    const busy = await tx.deployment.findFirst({ where: { environmentId: input.environmentId,
        state: { in: deploymentInProgressStates() } }, select: { id: true }, orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }] });
    if (busy) return { ok: false as const, error: 'deployment_in_progress' as const, deploymentId: busy.id,
        href: buildDeploymentEnvironmentHrefV1({ serverId: input.serverId, projectSourceId: row.projectSourceId,
            environmentId: input.environmentId, deploymentId: busy.id }) };
    const pending = readDeploymentPendingContent(row);
    if (!pending.ok) return pending;
    return pending.pendingDeploy ? deploymentFailure('deployment_conflict') : null;
}

/**
 * Dispose only the association; native resources belong to the teardown owner. A Broker grant the
 * Link names is added to `grantCloses` for the caller to close after commit.
 */
export async function unlinkDeploymentTargetInTx(tx: Tx, actorAccountId: string,
    input: DeploymentTargetUnlinkInputV1,
    authentication: DeploymentAuthentication = {},
    grantCloses?: DeploymentBrokerGrantCloseV1[],
): Promise<DeploymentTargetUnlinkResultV1> {
    const loaded = await admitDispositionInTx(tx, actorAccountId, input, authentication);
    if (!loaded.ok) return loaded;
    const now = await readTransactionDatabaseTime(tx);
    const key = `deployments.targets.unlink:${actorAccountId}:${input.environmentId}:${input.requestKey}`;
    const digest = deploymentIntentDigest(input);
    const repeated = await fetchRepeatKey(tx, key, now);
    if (repeated) {
        const result = readAcknowledgement(repeated, digest);
        if (!result) return deploymentFailure('deployment_conflict');
        grantCloses?.push(...result.closes);
        return { ok: true as const, environmentId: input.environmentId, targetLinkId: input.targetLinkId,
            revision: result.revision, targetLinkRevision: result.targetLinkRevision, detached: result.detached };
    }
    if (loaded.row.deletedAt) return deploymentFailure('deployment_unavailable', { phase: 'deployment.target.unlink.environment', causeKind: 'already_deleted' });
    if (loaded.row.revision !== input.expectedRevision) return deploymentFailure('deployment_conflict');
    const allLinks = await loadDeploymentTargetRowsInTx(tx, input.environmentId);
    const activeLinks = allLinks.filter(row => !row.deletedAt && !row.detachedAt);
    const link = activeLinks.find(row => row.id === input.targetLinkId);
    if (!link) return deploymentFailure('deployment_unavailable', { phase: 'deployment.target.unlink.load', causeKind: 'not_found' });
    if (link.revision !== input.expectedTargetLinkRevision) return deploymentFailure('deployment_conflict');
    const removal = input.detachKeepRunning ? null : await readDeploymentTargetRemovalInTx(tx, link,
        input.teardownDeploymentId ? [input.teardownDeploymentId] : [], loaded.row.runtimeTargetLinkId,
        allLinks.map(projectDeploymentTargetHeader));
    const inventory = input.detachKeepRunning ? null
        : await readDeploymentDomainInventoryInTx(tx, actorAccountId, input, authentication, loaded, { targetLinkId: link.id });
    const domainFree = inventory?.ok === true && inventory.domains.length === 0;
    // Own-server unlink already admits its signed cleanup receipt without requiring another Machine grant.
    const confirmedOwnServerRemoval = isOwnServerDeploymentTarget(link) && (removal === 'removed' || removal === 'retained-provider');
    const associationOnly = input.detachKeepRunning === true || confirmedOwnServerRemoval
        || domainFree && (removal === 'unused' || removal === 'removed');
    const admittedMachines = await admitDispositionMachinesInTx(tx, actorAccountId, loaded, associationOnly, activeLinks);
    if (!admittedMachines.ok) return admittedMachines;
    const dependency = await dispositionDependenciesInTx(tx, input, loaded.row);
    if (dependency) return dependency;
    if (inventory) {
        if (!inventory.ok) return inventory;
        if (!domainFree || !removal) return teardownRequired();
    }
    const disposition = input.detachKeepRunning ? 'keep-running' : removal === 'transferred' ? 'transferred' : 'removed';
    const closes = grantCloses ? await readDeploymentBrokerGrantClosesInTx(tx, actorAccountId, {
        homeId: input.serverId, owner: loaded.admission.owner, projectSourceId: loaded.admission.source.id,
        environmentId: loaded.row.id }, [link]) : [];
    const selected = loaded.row.runtimeTargetLinkId === link.id;
    const remaining = !selected && loaded.row.runtimeTargetLinkId
        ? activeLinks.find(row => row.id === loaded.row.runtimeTargetLinkId) ?? null : null;
    const retained = installations(remaining ? [remaining] : []);
    if (!selected && loaded.row.buildMachineId) {
        const builderInstallationId = admittedMachines.installations.get(loaded.row.buildMachineId);
        if (builderInstallationId) retained.push({ machineId: loaded.row.buildMachineId, installationId: builderInstallationId });
    }
    const withdrawnInstallations = selected ? undefined : installations([link]);
    const retainedSubjectKeys = !withdrawnInstallations || withdrawnInstallations.length
        ? await readRetainedManagedDataGrantKeysInTx(tx, actorAccountId, loaded,
            activeLinks.filter(row => row.id !== link.id), admittedMachines.installations)
        : undefined;
    const sourceAudience = selected ? await resolveProjectSourceAudienceInTx(tx, [loaded.admission.source]) : undefined;
    const telemetryAudiences = selected && loaded.row.telemetryMachineId && loaded.row.telemetryPendingTokenHash !== null
        ? await readDeploymentTelemetryMachineAudiencesInTx(tx, [loaded.row.telemetryMachineId]) : undefined;
    if (selected) {
        await disableDeploymentEnvironmentAutomationsInTx(tx, loaded.row.id, {
            additionalAccountIds: [
                ...sourceAudience!,
                ...(telemetryAudiences ? [...telemetryAudiences.values()].flat() : []),
            ],
        });
    }
    await withdrawEnvironmentSecretGrantsInTx(tx, { environmentId: loaded.row.id,
        withdrawnInstallations, retainedInstallations: retained, retainedSubjectKeys });
    const changed = await tx.deploymentTargetLink.updateMany({ where: { id: link.id, revision: link.revision },
        data: targetDisposition(now, disposition) });
    if (changed.count !== 1) throw new Error('Locked deployment link changed during disposition');
    const environment = await tx.deploymentEnvironment.updateMany({ where: { id: loaded.row.id, revision: loaded.row.revision },
        data: { ...(selected ? { runtimeTargetLinkId: null, ...clearedDeploymentTelemetryPendingAssignment } : {}), revision: { increment: 1 } } });
    if (environment.count !== 1) throw new Error('Locked deployment Environment changed during disposition');
    if (selected) await endDeploymentVersionsInTx(tx, loaded.row.id, actorAccountId, now);
    const revision = loaded.row.revision + 1, targetLinkRevision = link.revision + 1;
    await saveRepeatKey(tx, key, writeAcknowledgement(digest, revision, targetLinkRevision, input.detachKeepRunning === true,
        closes), defaultRepeatKeyExpiresAt(now));
    if (telemetryAudiences) {
        await publishDeploymentTelemetryMachinesInTx(tx, [loaded.row.telemetryMachineId], telemetryAudiences);
    }
    await publishDeploymentChangesInTx(tx, loaded.admission, loaded.row.id, revision, undefined, false, sourceAudience);
    grantCloses?.push(...closes);
    return { ok: true as const, environmentId: loaded.row.id, revision, targetLinkId: link.id,
        targetLinkRevision, detached: input.detachKeepRunning === true };
}

/**
 * Tombstone an Environment only after every dependent association is admitted. Broker grants its
 * Links name are added to `grantCloses` for the caller to close after commit.
 */
export async function deleteDeploymentEnvironmentInTx(tx: Tx, actorAccountId: string,
    input: DeploymentEnvironmentDeleteInputV1,
    authentication: DeploymentAuthentication = {},
    forwardManagedWebhook?: ForwardManagedPluginWebhookOperation,
    grantCloses?: DeploymentBrokerGrantCloseV1[],
): Promise<DeploymentEnvironmentDeleteResultV1> {
    const loaded = await admitDispositionInTx(tx, actorAccountId, input, authentication);
    if (!loaded.ok) return loaded;
    const now = await readTransactionDatabaseTime(tx);
    const key = `deployments.environments.delete:${actorAccountId}:${input.environmentId}:${input.requestKey}`;
    const digest = deploymentIntentDigest(input);
    const repeated = await fetchRepeatKey(tx, key, now);
    if (repeated) {
        const result = readAcknowledgement(repeated, digest);
        if (!result) return deploymentFailure('deployment_conflict');
        grantCloses?.push(...result.closes);
        return { ok: true as const, environmentId: input.environmentId, revision: result.revision, detached: result.detached };
    }
    if (loaded.row.deletedAt) return deploymentFailure('deployment_unavailable', { phase: 'deployment.environment.delete', causeKind: 'already_deleted' });
    if (loaded.row.revision !== input.expectedRevision) return deploymentFailure('deployment_conflict');
    const links = await loadDeploymentTargetRowsInTx(tx, input.environmentId);
    const activeLinks = links.filter(link => !link.deletedAt && !link.detachedAt);
    // Retained intermediates carry lineage even though only active links need teardown.
    const removed = input.detachKeepRunning ? null : await readDeploymentTargetRemovalsInTx(tx, loaded.row.id,
        activeLinks, input.teardownDeploymentIds ?? [], loaded.row.runtimeTargetLinkId, links.map(projectDeploymentTargetHeader));
    const inventory = input.detachKeepRunning ? null
        : await readDeploymentDomainInventoryInTx(tx, actorAccountId, input, authentication, loaded);
    const domainFree = inventory?.ok === true && inventory.domains.length === 0;
    if (inventory && (!removed?.associationOnly || !domainFree)) {
        const admittedMachines = await admitDispositionMachinesInTx(tx, actorAccountId, loaded, false, activeLinks);
        if (!admittedMachines.ok) return admittedMachines;
    }
    const dependency = await dispositionDependenciesInTx(tx, input, loaded.row);
    if (dependency) return dependency;
    if (inventory) {
        if (!inventory.ok) return inventory;
        if (!domainFree || !removed) return teardownRequired();
    }
    const closes = grantCloses ? await readDeploymentBrokerGrantClosesInTx(tx, actorAccountId, {
        homeId: input.serverId, owner: loaded.admission.owner, projectSourceId: loaded.admission.source.id,
        environmentId: loaded.row.id }, activeLinks) : [];
    const revision = await removeAdmittedDeploymentEnvironmentInTx(tx, { environment: loaded.row,
        source: loaded.admission.source, now, detachKeepRunning: input.detachKeepRunning,
        transferredLinkIds: removed?.transferredLinkIds, forwardManagedWebhook });
    if (typeof revision !== 'number') return revision;
    grantCloses?.push(...closes);
    if (input.removeEmptyProject) {
        // Server authority: remove the Project only when this Environment's own create atomically minted it and no other active
        // Environment remains, through the canonical Project Source delete owner so cross-person and Team authority stay identical.
        const mintedByThisEnvironment = await deleteRepeatKeyExact(tx, environmentCreatedProjectRepeatKey(loaded.row.id),
            loaded.row.projectSourceId, now);
        if (mintedByThisEnvironment) {
            const remainingEnvironment = await tx.deploymentEnvironment.findFirst({
                where: { projectSourceId: loaded.row.projectSourceId, deletedAt: null },
                select: { id: true },
            });
            if (!remainingEnvironment) {
                const removedSource = await deleteProjectSourceInTx(tx, actorAccountId, {
                    serverId: input.serverId,
                    sourceId: loaded.row.projectSourceId,
                    expectedRevision: loaded.admission.source.revision,
                }, authentication);
                if (!removedSource.ok && removedSource.error !== 'source_unavailable'
                    && removedSource.error !== 'source_conflict' && removedSource.error !== 'source_access_denied') {
                    throw new Error(`Project Source cleanup failed: ${removedSource.error}`);
                }
            }
        }
    }
    await saveRepeatKey(tx, key, writeAcknowledgement(digest, revision, 0, input.detachKeepRunning === true, closes),
        defaultRepeatKeyExpiresAt(now));
    return { ok: true as const, environmentId: loaded.row.id, revision, detached: input.detachKeepRunning === true };
}


/** The existing disposition writer spends either ordinary delete admission or the captured teardown disposition. */
export async function removeAdmittedDeploymentEnvironmentInTx(tx: Tx, input: Readonly<{
    environment: DeploymentEnvironmentRow; source: AdmittedDeploymentEnvironment['admission']['source'];
    now: Date; detachKeepRunning?: boolean; knownAccountIds?: readonly string[];
    revokeAppMachines?: () => Promise<void>; transferredLinkIds?: readonly string[]; retireDomains?: true;
    forwardManagedWebhook?: ForwardManagedPluginWebhookOperation;
}>): Promise<number | DeploymentFailure> {
    const { environment, now } = input;
    const knownAccountIds = input.knownAccountIds ?? await resolveProjectSourceAudienceInTx(tx, [input.source]);
    const revokeAppMachines = input.revokeAppMachines ?? await prepareDeploymentAppMachineRevocationInTx(tx, {
        environmentId: environment.id,
        publicationAccountIds: knownAccountIds,
        disableEnvironmentAutomations: {}, environmentRemoval: { telemetryMachineId: environment.telemetryMachineId,
            savedSecretResourceIds: (readDeploymentBindingSavedSecretRevisionsV1(environment.referencedSavedSecretRevisions) ?? []).map(capture => capture.resourceId) },
    });
    await revokeAppMachines();
    const forward = input.forwardManagedWebhook;
    if (forward) {
        const consumers = await tx.automationTrigger.findMany({
            where: { deletedAt: null, webhookEndpointId: { not: null },
                eventPluginId: GITHUB_EVENT_SETUP_ACTIONS_V1.pluginId, eventLocalId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1,
                automation: { deploymentEnvironmentId: environment.id, deploymentPreviewRole: 'preview_admission', deletedAt: null } },
            distinct: ['webhookEndpointId'],
            select: { id: true, automationId: true, revision: true, kind: true, eventPluginId: true,
                eventLocalId: true, sourceSelectorId: true, definitionEnvelope: true, webhookEndpointId: true,
                automation: { select: { accountId: true } } },
        });
        if (consumers.length) afterTx(tx, () => {
            for (const { automation, ...consumer } of consumers) {
                void removeUnusedManagedRepositoryWebhook({ accountId: automation.accountId, consumer, forward }).then(result => {
                    if (result.kind === 'unavailable') {
                        log({ module: 'deployment', code: result.code }, 'Preview webhook cleanup was unconfirmed after Environment removal');
                    }
                });
            }
        });
    }
    const telemetryAudiences = environment.telemetryMachineId
        ? await readDeploymentTelemetryMachineAudiencesInTx(tx, [environment.telemetryMachineId]) : undefined;
    await disableDeploymentEnvironmentAutomationsInTx(tx, environment.id, {
        homeCheckAccountIds: knownAccountIds,
        additionalAccountIds: [
            ...knownAccountIds,
            ...(telemetryAudiences ? [...telemetryAudiences.values()].flat() : []),
        ],
    });
    await withdrawEnvironmentSecretGrantsInTx(tx, { environmentId: environment.id });
    if (!input.detachKeepRunning && environment.runtimeTargetLinkId) {
        let transferredLinkIds = input.transferredLinkIds;
        if (!transferredLinkIds) {
            // Signed settlement still has the selected Link and its lineage before tombstoning.
            const links = await loadDeploymentTargetRowsInTx(tx, environment.id);
            const knownLinks = links.map(projectDeploymentTargetHeader);
            const transferred: string[] = [];
            for (const link of links) {
                if (link.deletedAt || link.detachedAt) continue;
                if (await hasTransferredDeploymentCustodyInTx(tx, link, environment.runtimeTargetLinkId, knownLinks)) {
                    transferred.push(link.id);
                }
            }
            transferredLinkIds = transferred;
        }
        for (const ids of portableQueryChunks({ values: transferredLinkIds, bindingsPerValue: 1, fixedBindings: 6 })) {
            await tx.deploymentTargetLink.updateMany({
                where: { environmentId: environment.id, id: { in: [...ids] }, deletedAt: null, detachedAt: null },
                data: targetDisposition(now, 'transferred'),
            });
        }
    }
    await retireDeploymentTargetLinksInTx(tx, { environmentId: environment.id }, now, input.detachKeepRunning === true);
    if (input.retireDomains) await retireDeploymentDomainsInTx(tx, { environmentId: environment.id }, now);
    const changed = await tx.deploymentEnvironment.updateMany({ where: { id: environment.id, revision: environment.revision },
        data: { deletedAt: now, runtimeTargetLinkId: null, telemetryMachineId: null, telemetryTokenHash: null,
            telemetryEventsEnabled: false, analyticsPublicKeyHash: null, ...clearedDeploymentTelemetryPendingAssignment,
            revision: { increment: 1 } } });
    if (changed.count !== 1) throw new TransactionReplayRequiredError('deployment-environment-revision-changed');
    scheduleDeploymentPageFileCleanupInTx(tx, [environment.id]);
    await cancelHostedDeploymentVersionStepsForEnvironmentInTx(tx, environment.id);
    await tx.deploymentVersion.deleteMany({ where: { environmentId: environment.id } });
    await tx.deploymentVersionAudienceGroup.deleteMany({ where: { environmentId: environment.id } });
    await recordHostedAnalyticsEnvironmentErasureInTx(tx, environment, process.env);
    await publishSavedSecretUsageChangesInTx(tx,
        (readDeploymentBindingSavedSecretRevisionsV1(environment.referencedSavedSecretRevisions) ?? []).map(capture => capture.resourceId));
    const revision = environment.revision + 1;
    if (telemetryAudiences) {
        await publishDeploymentTelemetryMachinesInTx(tx, [environment.telemetryMachineId], telemetryAudiences);
    }
    if (environment.controllerMachineId) await publishAutomationAssignmentResidencyChangesInTx(tx, [environment.controllerMachineId]);
    await publishDeploymentChangesInTx(tx, input, environment.id, revision, undefined, true, knownAccountIds);
    return revision;
}

/** Admit all remaining association cleanup once, before this teardown can remove its Environment. */
export async function admitDeploymentTeardownEnvironmentRemovalInTx(tx: Tx, input: Readonly<{
    loaded: AdmittedDeploymentEnvironment; targetLinkId: string;
}>) {
    const links = await loadDeploymentTargetRowsInTx(tx, input.loaded.row.id);
    const knownLinks = links.map(projectDeploymentTargetHeader);
    const removed = await readDeploymentTargetRemovalsInTx(tx, input.loaded.row.id,
        links.filter(link => link.id !== input.targetLinkId && !link.deletedAt && !link.detachedAt),
        undefined, input.loaded.row.runtimeTargetLinkId, knownLinks);
    return removed ? null : teardownRequired();
}
