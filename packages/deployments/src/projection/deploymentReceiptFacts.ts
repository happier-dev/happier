import type { DeploymentMachineResultV1, DeploymentImageV1, DeploymentReceiptDetailV1, DeploymentReceiptFailureV1, DeploymentStepV1, DeploymentReceiptHeaderV1, DeploymentTargetLinkHeaderV1, DeploymentReceiptHistoryV1 } from '@happier-dev/deployments/contracts/v1';
import { DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { DeploymentReviewRevisionV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import type { ActionActorV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { DeploymentLogsReadInputV1 } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import { hasDeploymentReceiptContentV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { deploymentRevisionShortLabelV1, deploymentSettledReceiptStateV1, readDeploymentReceiptArtifactV1 } from '@happier-dev/deployment-protocol/v1';
import type { DeploymentArtifactDocumentV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { getDeploymentTargetLinkLineageV1, isDeploymentRollbackSourceEligibleV1, OWN_SERVER_DATABASE_RESTORE_STEP_ID_V1 } from '@happier-dev/deployments/contracts/v1';
import { areDeploymentSourceLabelsEqualV1, projectDeploymentDowntimeClassV1, projectDeploymentReviewRevisionV1 } from '@happier-dev/protocol/deployments/deploymentReviewV1';

import type { HostedDeploymentReviewV1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import type { DeploymentServerJoinV1 } from '../controller/deploymentDetailContracts.js';
import { deriveDeploymentMemberVersionsV1 } from './deploymentStepProjection.js';

export type { DeploymentServerJoinV1 } from '../controller/deploymentDetailContracts.js';

type Version = Readonly<{ deploymentId: string; revision: DeploymentReviewRevisionV1 }>;
type ServingVersion = Readonly<{ deploymentId: string; revision: DeploymentReviewRevisionV1 | null; requestedAtMs: number }>;
type ServingMember = Readonly<{ version: ServingVersion | null; health: DeploymentMachineResultV1['health'] }>;
type HostedPrior = NonNullable<HostedDeploymentReviewV1['priorDeployment']>;
type RetainedRollbackTarget = (Version & Readonly<{ hostedPrior?: HostedPrior }>)
    | Readonly<{ deploymentId: string; revision: null; hostedPrior: HostedPrior }>;

export function deploymentRevisionLabelV1(value: DeploymentReviewRevisionV1 | Version | RetainedRollbackTarget): string {
    if ('kind' in value) return deploymentRevisionShortLabelV1(value);
    return value.revision === null ? value.hostedPrior.providerDeploymentId : deploymentRevisionShortLabelV1(value.revision);
}
/** Shared with native release retention: eligible settled receipts, newest first, within the authored policy. */
export function selectDeploymentRetainedPreviousV1<T extends DeploymentReceiptHeaderV1>(receipts: readonly T[],
    activeDeploymentId: string | undefined, retainPreviousDeployments: number | undefined): readonly T[] {
    // A removal settles as succeeded too, but it left no release to go back to.
    return receipts.filter(row => row.id !== activeDeploymentId && row.operation !== 'teardown'
        && isDeploymentRollbackSourceEligibleV1(row.state))
        .sort((left, right) => right.requestedAtMs - left.requestedAtMs || right.id.localeCompare(left.id))
        .slice(0, retainPreviousDeployments);
}

export type DeploymentReceiptRetainedHistoryV1 = Readonly<{
    receipt: DeploymentReceiptHeaderV1;
    /** The opened content of `receipt`, whose own row can be outside the loaded history. */
    content?: DeploymentReceiptDetailV1['content'] | null;
    items: DeploymentReceiptHistoryV1['items'];
    complete: boolean;
    runtime: DeploymentTargetLinkHeaderV1;
    controllerMachineId?: string | null;
    targetLinks: readonly DeploymentTargetLinkHeaderV1[];
    retainPreviousDeployments: number;
    placement: DeploymentReceiptFactsV1['placement'];
}>;

type RetainedHistoryFacts = Pick<DeploymentReceiptFactsV1, 'previousVersion' | 'servingVersion' | 'servingMembers' | 'retainedPreviousCount'
    | 'retainedRollbackTarget' | 'retainedRollbackContentMissing' | 'releasePruned' | 'automaticRecovery'>;

/** Every displayed retained-history fact comes from the same opened history prefix. */
export function selectDeploymentReceiptRetainedHistoryV1(input: DeploymentReceiptRetainedHistoryV1):
    RetainedHistoryFacts {
    return projectDeploymentReceiptRetainedHistoryV1(input).facts;
}

function areDeploymentImageSetsDistinctV1(
    left: readonly DeploymentImageV1[] | undefined,
    right: readonly DeploymentImageV1[] | undefined,
): boolean {
    if (!left?.length || !right?.length) return false;
    if (left.length !== right.length) return true;
    const key = (image: DeploymentImageV1) => JSON.stringify([image.service, image.platform, image.configDigest, image.manifestDigest]);
    const rightKeys = new Set(right.map(key));
    return left.some(image => !rightKeys.has(key(image)));
}

export function projectDeploymentReceiptRetainedHistoryV1(input: DeploymentReceiptRetainedHistoryV1):
    Readonly<{ facts: RetainedHistoryFacts; needsOlderPages: boolean }> {
    const lineage = getDeploymentTargetLinkLineageV1(input.runtime, input.targetLinks);
    const entries = input.items.filter(row => row.environmentId === input.receipt.environmentId && lineage.has(row.targetLinkId));
    const retained = selectDeploymentRetainedPreviousV1(entries, input.runtime.activeDeploymentId,
        input.placement === 'machine' ? input.retainPreviousDeployments : undefined);
    const isOlder = (row: DeploymentReceiptHeaderV1) => row.requestedAtMs < input.receipt.requestedAtMs
        || row.requestedAtMs === input.receipt.requestedAtMs && row.id.localeCompare(input.receipt.id) < 0;
    const previous = retained.find(isOlder);
    // What this release replaced is history: retention decides what can be rolled back to, never what came before.
    const replaced = previous ?? selectDeploymentRetainedPreviousV1(entries, input.runtime.activeDeploymentId, undefined).find(isOlder);
    const released = isDeploymentRollbackSourceEligibleV1(input.receipt.state);
    const join = input.content != null ? projectDeploymentServerJoinV1({ deployment: input.receipt, content: input.content }) : undefined;
    // Adding a server to the serving release replaced no version.
    const previousVersion = !released || join ? undefined
        : replaced ? replaced.source ? { deploymentId: replaced.id, revision: replaced.source } : undefined
            : input.complete ? null : undefined;
    const active = entries.find(row => row.id === input.runtime.activeDeploymentId);
    const activeReceipt = active && openedHistoryReceipts.get(active);
    const activeProviderDeploymentId = activeReceipt?.content.platform?.observation.providerDeploymentId;
    const failed = input.receipt.state === 'failed' || input.receipt.state === 'outcome_unknown';
    // A native health failure can leave the attempted version running without becoming a successful release.
    const latest = entries[0];
    const activation = readFailedDeploymentActivationV1(input.runtime, latest);
    const serving = activation ? activation.runningDeploymentId ? latest : undefined
        : active?.id === input.receipt.id ? undefined : active;
    const servingMembers = failed && input.runtime.source.kind === 'host' && input.runtime.members.length > 1
        ? projectFleetServingMembers(input.runtime, entries, input.targetLinks) : undefined;
    const versions = servingMembers && Object.values(servingMembers);
    const uniform = versions?.[0]?.version;
    const servingVersion = versions
        ? uniform && versions.every(member => member.version?.deploymentId === uniform.deploymentId) ? uniform : undefined
        : failed && serving && (serving.source || serving === active && activeProviderDeploymentId)
            ? { deploymentId: serving.id, revision: serving.source ?? null, requestedAtMs: serving.requestedAtMs } : undefined;
    const usesPrevious = input.receipt.id === input.runtime.activeDeploymentId || !released;
    // The latest failure can leave the recorded active release displaced or no workload running.
    // A partly failed fleet no longer runs it everywhere either.
    const displaced = latest?.id === input.receipt.id
        && !join && (activation || versions?.some(member => member.version?.deploymentId !== active?.id))
        && active && active.id === input.receipt.predecessorDeploymentId
        && openedHistoryReceipts.get(latest)?.content.ownServer?.rollbackTarget?.deploymentId === active.id
        && active.operation !== 'teardown' && isDeploymentRollbackSourceEligibleV1(active.state) ? active : undefined;
    // Without a displaced incumbent to restore, retry the same release this rollback attempted.
    const retryId = !displaced && input.receipt.state === 'failed' && input.receipt.operation === 'rollback'
        ? input.receipt.rollbackOfDeploymentId : undefined;
    // Home accepts rollout history from the current runtime Link. Earlier Links still explain what was replaced.
    const hosted = input.placement === 'platform' && input.controllerMachineId === null;
    const rollbackRows = hosted ? retained.filter(row => row.targetLinkId === input.runtime.id) : retained;
    const candidate = (hosted ? undefined : displaced) ?? (retryId !== undefined
        ? rollbackRows.find(row => row.id === retryId)
        : join ? undefined : usesPrevious ? rollbackRows.find(isOlder) : rollbackRows.find(row => row.id === input.receipt.id));
    const source = candidate?.source;
    const targetReceipt = candidate && openedHistoryReceipts.get(candidate);
    const providerDeploymentId = targetReceipt?.content.platform?.observation.providerDeploymentId;
    // Provider release IDs identify platform versions even when their source labels match or are missing.
    const distinctVersion = providerDeploymentId && activeProviderDeploymentId
        ? providerDeploymentId !== activeProviderDeploymentId
        : areDeploymentSourceLabelsEqualV1(source, active?.source) === false
            || areDeploymentImageSetsDistinctV1(targetReceipt?.content.images, activeReceipt?.content.images);
    const eligible = candidate && (hosted ? providerDeploymentId : source || providerDeploymentId)
        && (retryId !== undefined || displaced || active && candidate.id !== active.id && distinctVersion) ? candidate : null;
    const available = eligible && hasDeploymentReceiptContentV1(eligible) ? eligible : null;
    const missingContent = retryId !== undefined
        ? !available && (candidate !== undefined || input.complete && retryId !== input.runtime.activeDeploymentId
            && (!hosted || !retained.some(row => row.id === retryId))) ? retryId : undefined
        : eligible && !available ? eligible.id : undefined;
    const completeMachineHistory = input.placement === 'machine' && input.complete;
    const releasePruned = completeMachineHistory && released && !join && active !== undefined
        && active.id !== input.receipt.id && lineage.has(input.receipt.targetLinkId) && candidate === undefined;
    const recoveryRequestKey = input.placement === 'machine' && input.receipt.operation === 'deploy' && input.receipt.state === 'failed'
        ? `${DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1}:${input.receipt.id}` : null;
    const recovery = recoveryRequestKey === null ? undefined
        : entries.find(row => row.operation === 'rollback' && row.requestKey === recoveryRequestKey);
    const automaticRecovery: DeploymentReceiptFactsV1['automaticRecovery'] = recovery ? {
        deploymentId: recovery.id,
        data: recovery.steps?.find(step => step.id === OWN_SERVER_DATABASE_RESTORE_STEP_ID_V1)?.state,
        code: recovery.failure?.phase === 'restore' ? 'skipped' : recovery.state,
    } : undefined;
    // The automatic rollback is requested after this deploy; older pages cannot contain it.
    const oldest = input.items.at(-1);
    const needsOlderPages = !input.complete && (
        (recoveryRequestKey !== null && !recovery && (!oldest || oldest.requestedAtMs >= input.receipt.requestedAtMs))
        || (input.runtime.activeDeploymentId !== undefined && !active)
        || (released && !replaced)
        || (input.placement === 'machine' ? retained.length < input.retainPreviousDeployments
            : !candidate && (!!active || retryId !== undefined)));
    const hostedPrior = available && providerDeploymentId ? { environmentId: available.environmentId,
        deploymentId: available.id, expectedRevision: available.revision, providerDeploymentId } : undefined;
    const retainedRollbackTarget: RetainedRollbackTarget | null = available
        ? source ? { deploymentId: available.id, revision: source, ...(hostedPrior ? { hostedPrior } : {}) }
            : hostedPrior ? { deploymentId: available.id, revision: null, hostedPrior } : null
        : null;
    return { needsOlderPages, facts: { previousVersion,
        // A full retention is counted: older pages can't add to it.
        retainedPreviousCount: !(released && join) && (completeMachineHistory
            || input.placement === 'machine' && retained.length >= input.retainPreviousDeployments) ? retained.length : null,
        retainedRollbackTarget,
        ...(releasePruned ? { releasePruned: true } : {}),
        ...(servingVersion ? { servingVersion } : {}),
        ...(servingMembers ? { servingMembers } : {}),
        ...(automaticRecovery ? { automaticRecovery } : {}),
        ...(missingContent ? { retainedRollbackContentMissing: missingContent } : {}) } };
}

function projectFleetServingMembers(
    runtime: DeploymentTargetLinkHeaderV1,
    entries: DeploymentReceiptHistoryV1['items'],
    targetLinks: readonly DeploymentTargetLinkHeaderV1[],
): Readonly<Record<string, ServingMember>> {
    const receipts = entries.flatMap(row => openedHistoryReceipts.get(row) ?? []);
    return projectDeploymentServingMembersV1(deriveDeploymentMemberVersionsV1(runtime, receipts, targetLinks), receipts);
}

/** What each server is known to serve: its proven version while its health does not contradict it, else none. */
export function projectDeploymentServingMembersV1(
    members: ReturnType<typeof deriveDeploymentMemberVersionsV1>,
    receipts: readonly DeploymentReceiptDetailV1[],
): Readonly<Record<string, ServingMember>> {
    const opened = new Map(receipts.map(receipt => [receipt.deployment.id, receipt]));
    return Object.fromEntries(Object.values(members).map(member => {
        const health = member.health ?? 'unknown';
        const serving = !member.uncertain && member.deploymentId && (health === 'healthy' || health === 'unverified')
            ? opened.get(member.deploymentId) : undefined;
        const version = serving ? { deploymentId: serving.deployment.id,
            revision: projectDeploymentReceiptSourceFactsV1(serving.content).source ?? null,
            requestedAtMs: serving.deployment.requestedAtMs } : null;
        return [member.machineId, { health, version }];
    }));
}

/** Exact operands for the existing deployments.logs.read stage-log owner. */
export type DeploymentReceiptLogFactV1 = Readonly<{
    scope: 'operation';
    reference: Readonly<Omit<Extract<DeploymentLogsReadInputV1, { kind: 'build' }>, 'serverId' | 'cursor' | 'tail' | 'ref'>>;
    excerpt: Readonly<{ text: string; truncated: boolean }> | null;
}>;
export type DeploymentReceiptStepLogFactV1 = Readonly<{
    ref: string; range: Readonly<{ start: number; end: number | null }>;
    reference: DeploymentReceiptLogFactV1['reference'] & Readonly<{ ref: string }>;
}>;
export type DeploymentReceiptFactsV1 = Readonly<{
    /**
     * Where the release ran, from the target kind: a Machine (Docker images kept by its own retention) or a platform
     * that keeps its own releases. Machine wording ("Ran on", "Kept for rollback", "cleaned up") is for Machines only.
     */
    placement: 'machine' | 'platform';
    /** The Machine that ran the deploy and can follow a platform's build log, which names no Machine itself. */
    controllerMachineId?: string;
    actor: ActionActorV1 | null;
    failure: DeploymentReceiptFailureV1 | null;
    /** Historical restoration evidence, including whether health was verified. */
    restoration: Readonly<{ kind: 'not_attempted' | 'failed' | 'outcome_unknown' }>
        | Readonly<{ kind: 'succeeded'; health: 'healthy' | 'unverified' }>;
    /**
     * Another server, added or refused. Nothing changed on the servers already serving, so nothing was put back and
     * there is nothing to roll back to. `machineIds` is empty when it was refused before any server was touched.
     */
    serverJoin?: DeploymentServerJoinV1;
    serverRemovalMachineIds?: readonly string[];
    commitSubject: string | null;
    source: DeploymentReviewRevisionV1 | null;
    /** undefined = not captured; null = admitted first deploy without an incumbent. Display only. */
    rollbackTarget: Readonly<{ deploymentId: string; revision: DeploymentReviewRevisionV1 }> | null | undefined;
    previousVersion: Version | null | undefined;
    /** The target's currently serving release beside a failed attempt, with its source label when captured. */
    servingVersion?: ServingVersion;
    /** For a failed fleet, settled evidence by current Machine. A null version means serving was not established. */
    servingMembers?: Readonly<Record<string, ServingMember>>;
    /** The rollback requested by this failed deploy, as recorded on the rollback receipt. */
    automaticRecovery?: Readonly<{
        deploymentId: string;
        data: DeploymentStepV1['state'] | undefined;
        code: DeploymentReceiptHeaderV1['state'];
    }>;
    retainedPreviousCount: number | null;
    retainedRollbackTarget: RetainedRollbackTarget | null;
    /** Complete Machine history places this previous receipt outside the retention policy. */
    releasePruned?: true;
    /** Exact previous release that would be offered for rollback if it still had its definition. */
    retainedRollbackContentMissing?: string;
    logs: readonly DeploymentReceiptLogFactV1[];
    steps: readonly (DeploymentStepV1 & Readonly<{ machineId?: string; logs: readonly DeploymentReceiptLogFactV1[];
        stageLogs: readonly DeploymentReceiptStepLogFactV1[] }>)[];
    stageLogs: readonly DeploymentReceiptStepLogFactV1[];
    /** null = not captured; [] = provider explicitly observed no URLs. Native Domains have their own owner. */
    urls: readonly string[] | null;
    /** Provider-observed built-in routing addresses, separate from unique deployment/preview URLs. */
    builtInUrls: readonly string[] | null;
    urlsObservedAtMs: number | null;
    publicAddressFailure: NonNullable<NonNullable<DeploymentReceiptDetailV1['content']['platform']>['observation']['publicAddressFailure']> | null;
    /** Historical receipt evidence, never a claim about current service health. */
    health: Readonly<{ source: 'receipt'; members: DeploymentReceiptDetailV1['content']['machineResults'] }>;
    downtime: 'stopThenStart' | null;
}>;

/** The small history projection avoids preparing unconsumed step/log trees for every visible attempt.
 * The title names what was deployed; the recorded failure stays a typed fact for the client's own words. */
export function projectDeploymentReceiptHistoryEntryV1({ content, deployment }: DeploymentReceiptDetailV1):
    Readonly<{ actor: ActionActorV1 | null; source: DeploymentReceiptFactsV1['source']; historyTitle: string | null; failure: DeploymentReceiptFailureV1 | null;
        machineIds: readonly string[]; steps: readonly (DeploymentStepV1 & Readonly<{ machineId?: string }>)[] }> {
    const { actor, source, commitSubject } = projectDeploymentReceiptSourceFactsV1(content);
    const historyTitle = [source ? deploymentRevisionLabelV1(source) : null, commitSubject]
        .filter(Boolean).join(' · ') || null;
    const execution = deployment.acceptedExecution;
    const machineIds = [...new Set([...content.machines,
        ...(content.buildMachineId ? [content.buildMachineId] : []),
        ...(execution ? [execution.controller.machineId, ...(execution.builder ? [execution.builder.machineId] : [])] : [])])];
    return { actor, source, historyTitle, failure: content.failure ?? null, machineIds,
        steps: [...content.steps, ...content.machineResults.flatMap(member =>
            member.steps.map(step => ({ ...step, machineId: member.machineId })))] };
}

const openedHistoryReceipts = new WeakMap<object, DeploymentReceiptDetailV1>();
const openedHistoryFacts = new WeakMap<object, DeploymentReceiptFactsV1>();

/** Preserve the admitted private receipt when structural retention merges its History row. */
export function retainOpenedDeploymentHistoryReceiptV1(incoming: object, retained: object): void {
    const detail = openedHistoryReceipts.get(incoming);
    if (detail) openedHistoryReceipts.set(retained, detail);
}

/** The private receipt an opened History row was projected from; null for a header-only row. */
export function readOpenedDeploymentHistoryReceiptV1(item: object): DeploymentReceiptDetailV1 | null {
    return openedHistoryReceipts.get(item) ?? null;
}

/** The same fact for an opened History row, without its step and log trees. */
export function readDeploymentServerJoinV1(item: object): DeploymentServerJoinV1 | null {
    const detail = openedHistoryReceipts.get(item);
    return detail ? projectDeploymentServerJoinV1(detail) ?? null : null;
}

/** The servers removed by an already-opened History receipt. */
export function readDeploymentServerRemovalV1(item: object): readonly string[] | undefined {
    const detail = openedHistoryReceipts.get(item);
    return detail ? projectDeploymentServerRemovalV1(detail) : undefined;
}

/** Lazily projects full receipt facts from an already-opened history item without a second Home read. */
export function readOpenedDeploymentHistoryReceiptFactsV1(
    item: DeploymentReceiptHistoryV1['items'][number] | null | undefined,
): DeploymentReceiptFactsV1 | null {
    if (!item) return null;
    const cached = openedHistoryFacts.get(item);
    if (cached) return cached;
    const detail = openedHistoryReceipts.get(item);
    if (!detail) return null;
    const facts = projectDeploymentReceiptFactsV1(detail);
    openedHistoryFacts.set(item, facts);
    return facts;
}

/** Current single-machine activation evidence from the already-opened latest attempt. */
export function readFailedDeploymentActivationV1(link: DeploymentTargetLinkHeaderV1 | null,
    latest: DeploymentReceiptHistoryV1['items'][number] | null | undefined): Readonly<{ runningDeploymentId: string | null | undefined }> | null {
    if (!link || link.source.kind !== 'host' || link.members.length !== 1 || latest?.targetLinkId !== link.id
        || latest.environmentId !== link.environmentId || latest.state !== 'failed') return null;
    const receipt = openedHistoryReceipts.get(latest);
    const member = link.members[0]!;
    const observed = receipt?.content.machineResults.find(result => result.machineId === member.machineId
        && result.installationId === member.installationId);
    if (!observed || observed.restoration !== undefined || observed.health !== 'unhealthy') return null;
    if (observed.activation === 'failed') {
        if (observed.incumbentStopped && !observed.currentDeploymentId) return { runningDeploymentId: null };
        const failure = receipt?.content.failure;
        if (failure?.phase === 'activate' && failure.failureCause?.errorCode === 'deployment_health_check_failed') {
            // The member can still carry the previous deployment ID after Compose reached
            // candidate health. The failed receipt does not establish a serving version.
            return { runningDeploymentId: undefined };
        }
    }
    if (observed.activation !== 'succeeded') return null;
    return { runningDeploymentId: observed.currentDeploymentId === latest.id ? latest.id : null };
}

/** Use the same row and opened facts when History or an exact receipt carries its content. */
export function projectOpenedDeploymentHistoryEntryV1(
    detail: DeploymentReceiptDetailV1, title: string,
): DeploymentReceiptHistoryV1['items'][number] {
    const facts = projectDeploymentReceiptHistoryEntryV1(detail);
    const entry = { ...detail.deployment, actor: detail.content.actor ?? null, title: facts.historyTitle ?? title,
        source: facts.source, failure: facts.failure, machineIds: [...facts.machineIds], steps: [...facts.steps] };
    openedHistoryReceipts.set(entry, detail);
    return entry;
}

/** Project the opened rows once for Fleet Activity and Environment history. */
export function projectDeploymentReceiptHistoryPageV1(
    page: Readonly<{ items: readonly DeploymentReceiptHeaderV1[]; nextCursor: string | null }>,
    documents: readonly (DeploymentArtifactDocumentV1 | null | undefined)[],
): DeploymentReceiptHistoryV1 {
    const items: DeploymentReceiptHistoryV1['items'] = [];
    let coverage: DeploymentReceiptHistoryV1['coverage'];
    for (const [index, row] of page.items.entries()) {
        const { requiredFact: _requiredFact, remedy: _remedy, ...receipt }:
            typeof row & { requiredFact?: string; remedy?: string } = row;
        if (!hasDeploymentReceiptContentV1(receipt)) {
            items.push(receipt);
            continue;
        }
        const opened = readDeploymentReceiptArtifactV1(receipt, documents[index] ?? null);
        if (!opened.ok) { coverage = 'partial'; continue; }
        items.push(projectOpenedDeploymentHistoryEntryV1({ deployment: receipt, content: opened.content }, opened.title));
    }
    return { ok: true, ...page, items, ...(coverage === undefined ? {} : { coverage }) };
}

/** Private source presentation from the opened receipt, without execution step/log trees. */
export function projectDeploymentReceiptSourceFactsV1(content: DeploymentReceiptDetailV1['content']):
    Pick<DeploymentReceiptFactsV1, 'actor' | 'commitSubject' | 'source'> {
    const source = projectDeploymentReviewRevisionV1(content);
    const commitSubject = content.sourceIntent?.kind === 'repository'
        ? (source?.kind === 'repository' ? source.subject : undefined) : content.commitSubject;
    return { actor: content.actor ?? null, commitSubject: commitSubject ?? null, source };
}

/** Observed address facts without preparing unconsumed execution step/log trees. */
export function projectDeploymentReceiptUrlFactsV1(content: DeploymentReceiptDetailV1['content']):
    Pick<DeploymentReceiptFactsV1, 'urls' | 'builtInUrls' | 'urlsObservedAtMs' | 'publicAddressFailure'> {
    return { urls: content.platform?.observation.urls ?? null, builtInUrls: content.platform?.observation.builtInUrls ?? null,
        urlsObservedAtMs: content.platform?.observation.observedAtMs ?? null,
        publicAddressFailure: content.platform?.observation.publicAddressFailure ?? null };
}

/** Historical evidence comes from the receipt; optional current retention facts share the opened history page. */
export function projectDeploymentReceiptFactsV1(receipt: DeploymentReceiptDetailV1,
    retainedHistory?: Omit<DeploymentReceiptRetainedHistoryV1, 'placement' | 'content'>): DeploymentReceiptFactsV1 {
    const { deployment, content } = receipt;
    const retainedStageLogs = content.platform?.stageLogs ?? content.ownServer?.stageLogs ?? [];
    const logs: DeploymentReceiptLogFactV1[] = retainedStageLogs.map(log => ({
        scope: 'operation', reference: { kind: 'build', environmentId: deployment.environmentId, deploymentId: deployment.id,
            targetLinkId: deployment.targetLinkId, machineId: log.machineId, installationId: log.installationId },
        excerpt: log.excerpt ?? null,
    }));
    const observation = content.platform?.observation;
    // A controller-built upload keeps its captured build log. Its remote deploy ID identifies publication, not a provider build.
    if (observation?.providerDeploymentId && observation.uploadProvenance?.build.location !== 'controller') logs.push({
        scope: 'operation', reference: { kind: 'build', environmentId: deployment.environmentId, deploymentId: deployment.id,
            targetLinkId: deployment.targetLinkId },
        excerpt: null,
    });
    const memberLogs = new Map(logs.map(log => [JSON.stringify([
        log.reference.machineId, log.reference.installationId,
    ]), [log]]));
    const stageLogs = retainedStageLogs.flatMap((log, index) => (log.steps ?? []).map(step => ({
        ...step, reference: { ...logs[index]!.reference, ref: step.ref },
    })));
    const byStep = new Map<string, typeof stageLogs>();
    for (const log of stageLogs) for (const machineId of [undefined, log.reference.machineId]) {
        const key = JSON.stringify([log.ref, machineId]);
        const selected = byStep.get(key) ?? [];
        selected.push(log); byStep.set(key, selected);
    }
    const forStep = (step: DeploymentStepV1, machineId?: string) => byStep.get(JSON.stringify([step.streamRef ?? step.id, machineId])) ?? [];
    const rollout = content.ownServer?.approvedInputBasis.ownServer?.rollout;
    const placement = content.platform !== undefined ? 'platform' as const : 'machine' as const;
    const serverJoin = projectDeploymentServerJoinV1(receipt);
    const serverRemovalMachineIds = projectDeploymentServerRemovalV1(receipt);
    return {
        ...(retainedHistory ? selectDeploymentReceiptRetainedHistoryV1({ ...retainedHistory, content, placement })
            : { previousVersion: undefined, retainedPreviousCount: null, retainedRollbackTarget: null }),
        placement,
        ...(deployment.acceptedExecution ? { controllerMachineId: deployment.acceptedExecution.controller.machineId } : {}),
        failure: content.failure ?? null,
        ...(serverJoin ? { serverJoin } : {}),
        ...(serverRemovalMachineIds ? { serverRemovalMachineIds } : {}),
        restoration: serverJoin ? { kind: 'not_attempted' } : projectRestoration(content),
        ...projectDeploymentReceiptSourceFactsV1(content), rollbackTarget: content.ownServer?.rollbackTarget,
        logs, stageLogs, steps: [
            ...content.steps.map(step => ({ ...step, logs, stageLogs: forStep(step) })),
            ...content.machineResults.flatMap(member => {
                const logs = memberLogs.get(JSON.stringify([member.machineId, member.installationId])) ?? [];
                return member.steps.map(step => ({ ...step, machineId: member.machineId, logs, stageLogs: forStep(step, member.machineId) }));
            }),
        ],
        ...projectDeploymentReceiptUrlFactsV1(content),
        health: { source: 'receipt', members: content.machineResults },
        // The servers that already ran it never stopped.
        downtime: serverJoin ? null : projectDeploymentDowntimeClassV1(rollout, content.ownServer?.rollbackTarget != null) ?? null,
    };
}

/** A settled teardown that removed only part of its pre-removal server placement. */
export function projectDeploymentServerRemovalV1({ deployment, content }: Readonly<{
    deployment: Pick<DeploymentReceiptHeaderV1, 'state' | 'operation'>; content: DeploymentReceiptDetailV1['content'];
}>): readonly string[] | undefined {
    if (deployment.operation !== 'teardown' || deployment.state !== 'succeeded' || !content.teardown) return undefined;
    const placement = new Set(content.machines);
    const removed = content.teardown.machines.map(({ machineId }) => machineId);
    return removed.length > 0 && removed.length < placement.size && removed.every(machineId => placement.has(machineId))
        ? removed : undefined;
}

/**
 * A joining server first restores the release its siblings serve, so its receipt records `restore` and `restoration`
 * although no version was ever taken away. A real put-back follows an activation, and a rollback that restores its
 * backup records that step.
 */
export function projectDeploymentServerJoinV1({ deployment, content }: Readonly<{
    deployment: Pick<DeploymentReceiptHeaderV1, 'state' | 'operation'>; content: DeploymentReceiptDetailV1['content'];
}>): DeploymentServerJoinV1 | undefined {
    const rows = content.machineResults;
    const state = deploymentSettledReceiptStateV1(deployment.state);
    if (state !== 'failed' && state !== 'succeeded' || deployment.operation === 'teardown' || content.platform !== undefined
        || content.machines.length < 2 || rows.some(row => row.activation !== 'pending')
        || [...content.steps, ...rows.flatMap(row => row.steps)].some(step => step.id === OWN_SERVER_DATABASE_RESTORE_STEP_ID_V1)) return undefined;
    const joining = rows.filter(row => row.restoration !== undefined);
    if ((state === 'succeeded' || content.failure?.phase !== 'restore') && joining.length === 0) return undefined;
    const refused = state === 'succeeded' ? [] : joining.filter(row => row.restoration !== 'succeeded' || row.health === 'unhealthy' || row.health === 'unknown');
    const serving = content.ownServer?.rollbackTarget;
    return {
        outcome: state,
        machineIds: (refused.length > 0 ? refused : joining).map(row => row.machineId),
        servingMachineIds: serving ? rows.filter(row => row.restoration === undefined
            && row.currentDeploymentId === serving.deploymentId && row.health !== 'unhealthy').map(row => row.machineId) : [],
        sameRelease: serving != null
            && areDeploymentSourceLabelsEqualV1(projectDeploymentReviewRevisionV1(content), serving.revision) === true,
    };
}

function projectRestoration(content: DeploymentReceiptDetailV1['content']): DeploymentReceiptFactsV1['restoration'] {
    const restored = content.machineResults.filter(member => member.restoration !== undefined);
    if (content.failure?.phase === 'restore' || restored.some(member => member.restoration === 'failed'
        || member.restoration === 'unreachable' || member.restoration === 'succeeded' && member.health === 'unhealthy')) return { kind: 'failed' };
    if (!restored.length) return { kind: 'not_attempted' };
    const restoredMachines = new Set(restored.map(member => member.machineId));
    if (restored.some(member => member.restoration !== 'succeeded' || member.health === 'unknown')
        || content.machines.some(machineId => !restoredMachines.has(machineId))) {
        return { kind: 'outcome_unknown' };
    }
    return { kind: 'succeeded', health: restored.some(member => member.health === 'unverified') ? 'unverified' : 'healthy' };
}
