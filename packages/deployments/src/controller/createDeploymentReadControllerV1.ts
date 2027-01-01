import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListSelectionV1';
import { DeploymentReceiptHistoryV1Schema } from '@happier-dev/deployments/contracts/v1';
import { DeploymentActivityCursorV1Schema } from '@happier-dev/protocol/deployments/deploymentActivityPageV1';
import { readDeploymentActivityPageV1 } from '../projection/deploymentActivityPage.js';
import type { DeploymentCollectionQueryV1, DeploymentHistoryQueryV1 } from './deploymentReadControllerTypes.js';
import { withActionFailureDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import type { DeploymentEnvironmentHeaderV1, DeploymentEnvironmentDetailV1, DeploymentEnvironmentCollectionV1, DeploymentReceiptDetailV1, DeploymentReceiptHistoryV1, DeploymentReceiptPresentationV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import { projectDeploymentDatabaseDeclarations, readStoredComposeDatabases } from '../projection/deploymentComposeDatabases.js';
import { createDeploymentProjectionV1 } from '../projection/deploymentStore.js';
import { deriveDeploymentMemberVersionsV1 } from '../projection/deploymentStepProjection.js';
import { selectDeploymentRuntimeTargetLinkV1 } from '../projection/deploymentSelectors.js';
import { isDeploymentReadDemandActiveV1 } from './deploymentObservationDemand.js';
import { createDeploymentReadPageLease } from './deploymentReadPageLease.js';
import { createDeploymentRetainedHistoryLease } from './deploymentRetainedHistoryLease.js';
import { createDeploymentReadFactLeaseV1 } from './deploymentReadFactLease.js';
import { projectDeploymentChipV1 } from '../projection/deploymentSurfaceFacts.js';
import { projectDeploymentVersionChangesV1, type DeploymentVersionChangesPageV1 } from '../projection/deploymentVersionViews.js';
import { projectDeploymentReceiptFactsV1, projectDeploymentReceiptUrlFactsV1, projectDeploymentServingMembersV1, projectOpenedDeploymentHistoryEntryV1,
    readOpenedDeploymentHistoryReceiptV1, retainOpenedDeploymentHistoryReceiptV1 } from '../projection/deploymentReceiptFacts.js';
import { readDeploymentSecretRevisionFacts } from '../secrets/readDeploymentSecretRevisionFacts.js';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { deploymentInProgressStates } from '@happier-dev/protocol/deployments/deploymentStateV1';
import { reconcileDeploymentEnvironmentHealthObservationV1, retainDeploymentEnvironmentHealthV1,
    reconcileDeploymentDomainHealthObservationV1,
    stopDeploymentEnvironmentHealthObservationV1, type DeploymentEnvironmentHealthObservationV1 } from './deploymentEnvironmentHealthObservation.js';
import type {
    DeploymentReadControllerV1, DeploymentReadDemandV1, DeploymentReadFailureV1,
    DeploymentReadLeaseV1, DeploymentReadResultV1, DeploymentReadScopeV1,
    DeploymentReadSnapshotV1, DeploymentReadTransportV1, DeploymentHistoryPageV1, DeploymentEnvironmentHistoryPageV1,
    DeploymentEnvironmentReadDetailV1, DeploymentEnvironmentReadCollectionV1, DeploymentReceiptReadDetailV1,
    DeploymentCollectionReceiptV1, DeploymentObservedReceiptV1,
    DeploymentDomainReadPageV1, DeploymentAccountDomainReadPageV1, DeploymentDataServiceReadPageV1,
    DeploymentAccountDomainPageQueryV1, DeploymentDataServiceQueryV1, DeploymentAccountReadPageV1, DeploymentDataServiceReadItemV1,
} from './deploymentReadControllerTypes.js';

type Resource = Readonly<{
    key: string | symbol;
    kind: 'activity' | 'changes' | 'collection' | 'titles' | 'environment' | 'history' | 'environmentHistory' | 'receipt' | 'domains' | 'domainPage' | 'dataServicePage' | 'versionComparison';
    environmentId?: string;
    environmentIds?: ReadonlySet<string>;
    previewScopeKey?: string;
    previewPullRequestIds?: ReadonlySet<string>;
    deploymentId?: string;
    previousPage?: boolean;
    unfilteredAttemptsFirstPage?: boolean;
    read(signal: AbortSignal, publishInitial: (value: unknown) => void): Promise<DeploymentReadResultV1<unknown>>;
    admit(value: unknown): unknown;
}>;
type Entry = {
    resource: Resource;
    projection: ReturnType<typeof createDeploymentProjectionV1>;
    demands: Set<{ current: DeploymentReadDemandV1; consumeHealth: boolean | string }>;
    abort: AbortController | undefined;
    request: Promise<void> | undefined;
    healthObservation: DeploymentEnvironmentHealthObservationV1 | undefined;
    nextCursor: string | null;
    dirty: boolean;
    /** A newer read started by a wake while `request` is still in flight. */
    overlap: { abort: AbortController; request: Promise<void> } | undefined;
    /** A wake no read has started for yet, including while presentation is inactive. */
    pendingWake: boolean;
};
const invalidResponse: DeploymentReadFailureV1 = { code: 'invalid_response', retryable: false };
const unavailable: DeploymentReadFailureV1 = { code: 'deployment_read_failed', retryable: true };
const retiredSnapshot: DeploymentReadSnapshotV1<never> = { status: 'unavailable', value: null, failure: { code: 'authority_changed', retryable: false } };
const releasedSnapshot: DeploymentReadSnapshotV1<never> = { status: 'idle', value: null, failure: null };

function collectionRowHealthBasis(row: DeploymentEnvironmentCollectionV1['items'][number]): string {
    const { environment, runtimeTargetLink: link } = row;
    return JSON.stringify([environment.id, environment.protection,
        environment.ingress?.kind === 'edgeCaddy' ? [environment.controllerMachineId, environment.ingress.edgeMachineId] : null,
        link?.id, link?.revision, link?.targetKind, link?.activeDeploymentId,
        link?.members.filter(member => member.state === 'active')
            .map(member => JSON.stringify([member.machineId, member.installationId])).sort()]);
}

function collectionReadPosition(query: DeploymentCollectionQueryV1) {
    const { cursor: initialCursor, environmentIds: suppliedEnvironmentIds,
        previewPullRequestIds: suppliedPreviewPullRequestIds, ...filters } = query;
    const environmentIds = suppliedEnvironmentIds === undefined ? undefined : [...new Set(suppliedEnvironmentIds)].sort();
    const previewPullRequestIds = suppliedPreviewPullRequestIds === undefined ? undefined : [...new Set(suppliedPreviewPullRequestIds)].sort();
    const previewScopeKey = previewPullRequestIds !== undefined && filters.allPages === true && !filters.includeTotal && filters.findPreview === undefined
        ? JSON.stringify(['collection-preview', filters.machineId ?? null, environmentIds ?? null,
            filters.previewRepositoryId ?? null, filters.previewTemplateEnvironmentId ?? null,
            filters.previewRepository ?? null, filters.limit ?? null, filters.includeDeleted ?? false,
            filters.includeDatabaseMoveCandidates ?? false, filters.namesOnly ?? false, filters.includeNativePreviewAvailability ?? false])
        : undefined;
    const key = (cursor: string | undefined, option?: 'includeTotal') => JSON.stringify(['collection', cursor ?? null,
        filters.machineId ?? null, environmentIds ?? null, filters.previewRepositoryId ?? null, previewPullRequestIds ?? null,
        filters.previewTemplateEnvironmentId ?? null, filters.previewRepository ?? null, filters.allPages ?? false, filters.limit ?? null,
        filters.includeDeleted ?? false, filters.includeTotal ?? option ?? false, filters.includeDatabaseMoveCandidates ?? false,
        filters.namesOnly ?? false, filters.includeNativePreviewAvailability ?? false, filters.findPreview ?? null]);
    return { initialCursor, filters, environmentIds, previewPullRequestIds, previewScopeKey, key };
}

const attemptsOnly = { attemptsOnly: true } as const;
function historyKey(environmentId: string, query: Omit<DeploymentHistoryQueryV1, 'cursor'>, cursor?: string): string {
    return JSON.stringify(['history', environmentId, query.state ?? null, query.actorAccountId ?? null,
        query.operation ?? null, query.requestedAtFromMs ?? null, query.requestedAtToMs ?? null,
        query.attemptsOnly ?? null, query.headersOnly ?? null, query.limit ?? null, cursor ?? null]);
}

/** One authenticated Home/Account, optionally narrowed to a Source; no persistence or timer owner. */
export function createDeploymentReadControllerV1({ scope: suppliedScope, transport, relatedReceiptController }: Readonly<{
    scope: DeploymentReadScopeV1; transport: DeploymentReadTransportV1;
    relatedReceiptController?: (projectSourceId: string | undefined) => DeploymentReadControllerV1 | undefined;
}>): DeploymentReadControllerV1 {
    const scope = Object.freeze({ ...suppliedScope });
    const entries = new Map<Resource['key'], Entry>();
    const observeCollectionHealth = transport.observeEnvironmentCollectionHealth;
    let retired = false;
    const active = (entry: Entry) => !retired && [...entry.demands].some(demand => isDeploymentReadDemandActiveV1(demand.current));
    const environmentKey = (environmentId: string) => JSON.stringify(['environment', environmentId]);
    const receiptKey = (environmentId: string, deploymentId: string) => JSON.stringify(['receipt', environmentId, deploymentId]);
    const inProgressStates = deploymentInProgressStates();
    function hasEnvironment(environmentId: string): boolean {
        if (retired) return false;
        const entry = entries.get(environmentKey(environmentId));
        return entry !== undefined && (entry.projection.getSnapshot().status === 'ready' || entry.request !== undefined);
    }
    function hasActiveReceipt(environmentId: string, deploymentId: string): boolean {
        const entry = entries.get(receiptKey(environmentId, deploymentId));
        return entry !== undefined && active(entry);
    }
    function receiptReadNeedsRefresh(entry: Entry, revision: number | undefined): boolean {
        const snapshot = entry.projection.getSnapshot();
        return revision === undefined || snapshot.status !== 'ready'
            || revision > (snapshot.value as DeploymentReceiptReadDetailV1).deployment.revision;
    }
    function observedProgress(row: DeploymentEnvironmentReadCollectionV1['items'][number], deploymentId: string) {
        const receipt = row.currentDeployment;
        // The serving receipt also supplies the collection's live address.
        return receipt?.id === deploymentId && inProgressStates.includes(receipt.state)
            && row.runtimeTargetLink?.activeDeploymentId !== deploymentId ? receipt : null;
    }
    function receiveReceiptObservation(projectSourceId: string | undefined, environmentId: string, deploymentId: string,
        incoming: DeploymentObservedReceiptV1['deployment'] | null, presentation?: DeploymentCollectionReceiptV1) {
        if (retired) return;
        for (const entry of entries.values()) {
            if (entry.resource.kind !== 'collection') continue;
            const snapshot = entry.projection.getSnapshot();
            const page = snapshot.value as DeploymentEnvironmentReadCollectionV1 | null;
            const row = page?.items.find(item => item.environment.id === environmentId);
            if (!page || !row || (projectSourceId !== undefined && row.environment.projectSourceId !== projectSourceId)) continue;
            const previous = observedProgress(row, deploymentId);
            if (!previous || (incoming && incoming.revision <= previous.revision)) continue;
            // A settlement may change the serving link. A failed exact read requires the collection's own admission.
            if (!incoming || !presentation || incoming.state !== previous.state) {
                void revalidate(entry);
                continue;
            }
            entry.projection.publish({ ...snapshot, value: { ...page, items: page.items.map(item => item === row
                ? { ...item, currentDeployment: presentation, chip: projectDeploymentChipV1(presentation) } : item) } });
        }
    }
    function latestRunningAttempt(entry: Entry, deploymentId: string) {
        if (entry.request || entry.dirty) return null;
        const snapshot = entry.projection.getSnapshot() as DeploymentReadSnapshotV1<DeploymentHistoryPageV1>;
        const page = snapshot.value;
        const first = page?.items[0];
        return snapshot.status === 'ready' && page && page.coverage !== 'partial'
            && first?.id === deploymentId && inProgressStates.includes(first.state) ? { page, first } : null;
    }
    function receiveLatestAttemptObservation(environmentId: string, deploymentId: string, detail: DeploymentObservedReceiptV1 | null) {
        for (const entry of entries.values()) {
            if (entry.resource.kind !== 'history' || entry.resource.environmentId !== environmentId
                || entry.resource.unfilteredAttemptsFirstPage !== true) continue;
            const tracked = latestRunningAttempt(entry, deploymentId);
            if (!tracked) continue;
            if (detail && detail.deployment.revision <= tracked.first.revision) continue;
            const title = detail?.collectionReceipt?.title;
            if (!detail?.content || title === undefined || detail.deployment.state !== tracked.first.state) {
                void revalidate(entry);
                continue;
            }
            const { deployment, content } = detail;
            const row = projectOpenedDeploymentHistoryEntryV1({ deployment, content }, title);
            const { page } = tracked;
            entry.projection.publish({ status: 'ready', failure: null, value: { ...page, items: [row, ...page.items.slice(1)] } });
        }
    }
    function publishReceiptObservation(entry: Entry, detail: DeploymentObservedReceiptV1 | null) {
        const environmentId = entry.resource.environmentId!;
        const deploymentId = entry.resource.deploymentId!;
        const incoming = detail?.deployment ?? null;
        const presentation = detail?.collectionReceipt ?? (detail?.content === null ? detail.deployment : undefined);
        receiveLatestAttemptObservation(environmentId, deploymentId, detail);
        receiveReceiptObservation(scope.projectSourceId, environmentId, deploymentId, incoming, presentation);
        if (scope.projectSourceId !== undefined) {
            relatedReceiptController?.(undefined)?.receiveReceiptObservation(scope.projectSourceId, environmentId, deploymentId, incoming, presentation);
        }
    }
    function syncDomainHealth(entry: Entry, environmentId: string) {
        const selected = entries.get(environmentKey(environmentId));
        // Standalone Domain pickers keep the metadata-only read and never open the private Environment body.
        // A presented Environment owns the routing snapshot, including while its first read is still pending.
        const detail = selected && active(selected)
            ? selected.projection.getSnapshot().value as DeploymentEnvironmentReadDetailV1 | null
            : undefined;
        reconcileDeploymentDomainHealthObservationV1(entry, active(entry), scope, environmentId, transport, detail);
    }
    const syncHealthObservation = (entry: Entry) => {
        if (entry.resource.kind === 'environment') {
            const detail = entry.projection.getSnapshot().value as DeploymentEnvironmentReadDetailV1 | null;
            const servingId = detail?.runtimeTargetLink?.activeDeploymentId;
            const observe = !retired && [...entry.demands].some(({ current, consumeHealth }) =>
                (consumeHealth === true || consumeHealth === servingId) && isDeploymentReadDemandActiveV1(current));
            reconcileDeploymentEnvironmentHealthObservationV1(entry, observe ? detail : null, scope, transport, (healthFeed, healthAggregate) => {
                const snapshot = entry.projection.getSnapshot();
                const current = snapshot.value as DeploymentEnvironmentReadDetailV1 | null;
                if (current) entry.projection.publish({ ...snapshot, value: { ...current, healthFeed, healthAggregate } });
                if (!observeCollectionHealth) publishCollectionHealth(healthFeed.environmentId, healthAggregate, healthFeed.leadingCause);
            });
            for (const candidate of entries.values()) {
                if (candidate.resource.kind === 'domains' && candidate.resource.environmentId === entry.resource.environmentId) {
                    syncDomainHealth(candidate, entry.resource.environmentId!);
                }
            }
        }
        if (entry.resource.kind === 'collection') reconcileCollectionHealthObservation(entry);
        if (entry.resource.kind === 'domains') syncDomainHealth(entry, entry.resource.environmentId!);
        if (entry.resource.kind === 'dataServicePage' && entry.resource.environmentId) {
            const page = entry.projection.getSnapshot().value as DeploymentDataServiceReadPageV1 | null;
            const selected = page?.items[0]?.selected;
            const detail = active(entry) && selected?.address?.kind === 'selfHosted' && !selected.address.neverDeployed
                && selected.detail.content !== null ? selected.detail : null;
            reconcileDeploymentEnvironmentHealthObservationV1(entry, detail, scope, transport, (healthFeed, healthAggregate) => {
                const snapshot = entry.projection.getSnapshot();
                const current = snapshot.value as DeploymentDataServiceReadPageV1 | null;
                const first = current?.items[0];
                if (current && first?.selected) entry.projection.publish({ ...snapshot, value: { ...current,
                    items: [{ ...first, selected: { ...first.selected, detail: { ...first.selected.detail, healthFeed, healthAggregate } } },
                        ...current.items.slice(1)],
                } });
            });
        }
    };
    const environmentMatches = (row: DeploymentEnvironmentHeaderV1) => row.serverId === scope.serverId
        && (scope.projectSourceId === undefined || row.projectSourceId === scope.projectSourceId);
    function fail(entry: Entry, failure: DeploymentReadFailureV1) {
        const value = failure.retryable ? entry.projection.getSnapshot().value : null;
        entry.projection.publish({ status: 'unavailable', value, failure });
        if (value === null) stopDeploymentEnvironmentHealthObservationV1(entry);
        if (entry.resource.kind === 'environment') syncHealthObservation(entry);
        if (entry.resource.kind === 'receipt') {
            if (value === null) refreshMemberVersions(entry.resource.environmentId!);
            publishReceiptObservation(entry, null);
        }
    }
    function stopRead(entry: Entry) {
        entry.pendingWake = false;
        if (entry.request) entry.dirty = true;
        entry.overlap?.abort.abort();
        entry.overlap = undefined;
        entry.abort?.abort();
        entry.abort = undefined;
        entry.request = undefined;
        if (entry.projection.getSnapshot().status === 'loading') entry.projection.publish(releasedSnapshot);
    }
    /**
     * Withdrawn presentation starts no further reads, but a read in flight still answers for the record. Aborting it
     * on every hide or remount (viewport/theme changes, QA #63) discarded each completed read and held the page on
     * Loading; letting it land means the next borrower joins it and sees the admitted value.
     */
    function pauseRead(entry: Entry) {
        if (entry.resource.kind === 'receipt' && entry.pendingWake) publishReceiptObservation(entry, null);
    }
    function receipt(entry: Entry): DeploymentReceiptDetailV1 | null {
        if (entry.resource.kind !== 'receipt') return null;
        const detail = entry.projection.getSnapshot().value as DeploymentReceiptReadDetailV1 | null;
        return detail?.content ? detail : null;
    }
    function withMemberVersions(detail: DeploymentEnvironmentDetailV1,
        link: DeploymentTargetLinkHeaderV1 | null = selectDeploymentRuntimeTargetLinkV1(detail)): DeploymentEnvironmentReadDetailV1 {
        // History rows carry the receipts they were opened from. The link's pointer stays on the last uniform release, so
        // after a reload the newer attempt that moved some servers is known only from there.
        const byId = new Map<string, DeploymentReceiptDetailV1>();
        for (const entry of entries.values()) {
            if (entry.resource.environmentId !== detail.environment.id) continue;
            const opened = entry.resource.kind === 'history'
                ? (entry.projection.getSnapshot().value as DeploymentHistoryPageV1 | null)?.items.map(readOpenedDeploymentHistoryReceiptV1) ?? []
                : [receipt(entry)];
            for (const candidate of opened) {
                const known = candidate && byId.get(candidate.deployment.id);
                if (candidate && (!known || candidate.deployment.revision >= known.deployment.revision)) byId.set(candidate.deployment.id, candidate);
            }
        }
        const retained = [...byId.values()];
        const memberVersions = link ? deriveDeploymentMemberVersionsV1(link, retained,
            detail.targetLinks.map(item => item.targetLink)) : {};
        const serving = link && retained.find(receipt => receipt.deployment.id === link.activeDeploymentId
            && receipt.deployment.targetLinkId === link.id);
        const builtInUrls = serving ? projectDeploymentReceiptUrlFactsV1(serving.content).builtInUrls : null;
        const content = detail.content;
        const secretRevisions = content === null ? [] : Object.values(memberVersions).map(member => {
            const generation = member.uncertain ? undefined : retained.find(receipt => receipt.deployment.id === member.deploymentId);
            const runningBindings = generation?.content.ownServer?.approvedInputBasis?.bindings;
            return { machineId: member.machineId, installationId: member.installationId,
                facts: readDeploymentSecretRevisionFacts({ bindings: content.bindings,
                    ...(runningBindings === undefined ? {} : { runningBindings }),
                    ...(detail.savedSecretRevisions === undefined ? {} : { savedSecretRevisions: detail.savedSecretRevisions }) }) };
        });
        return { ...detail, runtimeTargetLink: link, builtInUrls, memberVersions, secretRevisions,
            ...(link?.source.kind === 'host' && link.members.length > 1
                ? { servingMembers: projectDeploymentServingMembersV1(memberVersions, retained) } : {}) };
    }
    function refreshMemberVersions(environmentId: string) {
        for (const entry of entries.values()) {
            if (entry.resource.kind !== 'environment' || entry.resource.environmentId !== environmentId || !active(entry)) continue;
            const snapshot = entry.projection.getSnapshot();
            if (snapshot.value) entry.projection.publish({ ...snapshot, value: withMemberVersions(snapshot.value as DeploymentEnvironmentDetailV1) });
        }
    }
    function currentEnvironmentHealth(environmentId: string) {
        const entry = [...entries.values()].find(candidate => candidate.resource.kind === 'environment'
            && candidate.resource.environmentId === environmentId);
        return entry?.projection.getSnapshot().value as DeploymentEnvironmentReadDetailV1 | null | undefined;
    }
    function collectionHealthFields(
        healthAggregate: DeploymentEnvironmentReadDetailV1['healthAggregate'],
        leadingCause: NonNullable<DeploymentEnvironmentReadDetailV1['healthFeed']>['leadingCause'],
    ) {
        return {
            ...(healthAggregate ? { healthAggregate } : {}),
            ...(leadingCause === undefined ? {} : { healthFeed: { leadingCause } }),
        };
    }
    function publishCollectionHealth(
        environmentId: string,
        healthAggregate: DeploymentEnvironmentReadDetailV1['healthAggregate'],
        leadingCause?: NonNullable<DeploymentEnvironmentReadDetailV1['healthFeed']>['leadingCause'],
    ) {
        for (const collection of entries.values()) {
            if (collection.resource.kind !== 'collection' || !active(collection)) continue;
            const snapshot = collection.projection.getSnapshot();
            const page = snapshot.value as DeploymentEnvironmentReadCollectionV1 | null;
            const row = page?.items.find(row => row.environment.id === environmentId);
            if (!page || !row || (row.healthAggregate === healthAggregate && row.healthFeed?.leadingCause === leadingCause)) continue;
            const items = page.items.map(row => {
                if (row.environment.id !== environmentId) return row;
                const { healthAggregate: _aggregate, healthFeed: _feed, ...withoutHealth } = row;
                return { ...withoutHealth, ...collectionHealthFields(healthAggregate, leadingCause) };
            });
            collection.projection.publish({ ...snapshot, value: { ...page, items } });
        }
    }
    function reconcileCollectionHealthObservation(entry: Entry) {
        const page = entry.projection.getSnapshot().value as DeploymentEnvironmentReadCollectionV1 | null;
        if (!observeCollectionHealth || !active(entry) || !page?.items.length) {
            stopDeploymentEnvironmentHealthObservationV1(entry);
            return;
        }
        const demands = [...entry.demands].filter(demand => isDeploymentReadDemandActiveV1(demand.current));
        const visibleIds = demands.some(demand => demand.current.healthEnvironmentIds === undefined) ? null
            : new Set(demands.flatMap(demand => demand.current.healthEnvironmentIds ?? []));
        const items = visibleIds === null ? page.items : page.items.filter(row => visibleIds.has(row.environment.id));
        if (items.length === 0) {
            stopDeploymentEnvironmentHealthObservationV1(entry);
            return;
        }
        const basis = JSON.stringify(items.map(collectionRowHealthBasis).sort());
        if (entry.healthObservation?.basis === basis) return;
        const previous = entry.healthObservation;
        const observation: DeploymentEnvironmentHealthObservationV1 = { basis, abort: new AbortController() };
        entry.healthObservation = observation;
        // Attach the new visible set before releasing the old one so an unchanged Machine watch stays open.
        const close = observeCollectionHealth(scope, items, (environmentId, aggregate, leadingCause) => {
            if (entry.healthObservation === observation) publishCollectionHealth(environmentId, aggregate, leadingCause);
        }, { signal: observation.abort.signal });
        if (observation.abort.signal.aborted) close();
        else observation.stop = close;
        previous?.abort.abort();
        previous?.stop?.();
    }
    function publishValue(entry: Entry, value: unknown, settled: boolean) {
        const observedReceipt = entry.resource.kind === 'receipt' ? value as DeploymentObservedReceiptV1 : null;
        if (settled && !entry.pendingWake) entry.dirty = false;
        if (entry.resource.kind === 'domains') {
            const page = value as DeploymentDomainReadPageV1;
            const previous = entry.projection.getSnapshot().value as DeploymentDomainReadPageV1 | null;
            const retained = new Map(previous?.items.map(item => [item.domain.id, item]));
            value = { ...page, items: page.items.map(item => {
                const prior = retained.get(item.domain.id);
                return prior?.domain.revision === item.domain.revision ? { ...item,
                    ...(prior.health ? { health: prior.health } : {}),
                    ...(prior.healthUnavailableReason ? { healthUnavailableReason: prior.healthUnavailableReason } : {}) } : item;
            }) };
        }
        if (observedReceipt) {
            const { collectionReceipt: _collectionReceipt, ...detail } = observedReceipt;
            value = { ...detail, chip: projectDeploymentChipV1(detail.deployment),
                facts: detail.content === null ? null : projectDeploymentReceiptFactsV1(detail) };
        }
        if (entry.resource.kind === 'collection') {
            const page = value as DeploymentEnvironmentCollectionV1;
            const previous = entry.projection.getSnapshot().value as DeploymentEnvironmentReadCollectionV1 | null;
            const previousById = new Map(previous?.items.map(row => [row.environment.id, row]));
            value = { ...page, items: page.items.map(row => {
                const prior = previousById.get(row.environment.id);
                const retained = prior?.healthAggregate && collectionRowHealthBasis(prior) === collectionRowHealthBasis(row)
                    ? prior : undefined;
                const health = retained ?? (observeCollectionHealth ? undefined : currentEnvironmentHealth(row.environment.id));
                return { ...row, chip: row.currentDeployment ? projectDeploymentChipV1(row.currentDeployment) : null,
                    ...collectionHealthFields(health?.healthAggregate, health?.healthFeed?.leadingCause) };
            }) };
        }
        if (entry.resource.kind === 'collection' || entry.resource.kind === 'history' || entry.resource.kind === 'environmentHistory'
            || entry.resource.kind === 'domains' || entry.resource.kind === 'domainPage' || entry.resource.kind === 'dataServicePage') {
            const { nextCursor, ...facts } = value as { nextCursor: string | null };
            // Even an equal page refresh replaces request state without publishing it.
            entry.nextCursor = nextCursor;
            value = { ...facts, hasNextPage: nextCursor !== null, hasPreviousPage: entry.resource.previousPage === true };
        }
        if (entry.resource.kind === 'environment') {
            const detail = withMemberVersions(value as DeploymentEnvironmentDetailV1);
            const previous = entry.projection.getSnapshot().value as DeploymentEnvironmentReadDetailV1 | null;
            value = retainDeploymentEnvironmentHealthV1(detail, previous);
        }
        if (entry.resource.kind === 'dataServicePage' && entry.resource.environmentId) {
            const page = value as DeploymentDataServiceReadPageV1;
            const first = page.items[0];
            const previous = entry.projection.getSnapshot().value as DeploymentDataServiceReadPageV1 | null;
            if (first?.selected) {
                const detail = retainDeploymentEnvironmentHealthV1(first.selected.detail, previous?.items[0]?.selected?.detail);
                value = { ...page, items: [{ ...first, selected: { ...first.selected, detail } }, ...page.items.slice(1)] };
            }
        }
        entry.projection.publish({ status: 'ready', value, failure: null });
        syncHealthObservation(entry);
        if (entry.resource.kind === 'history' && entry.resource.environmentId) refreshMemberVersions(entry.resource.environmentId);
        if (observedReceipt) {
            refreshMemberVersions(entry.resource.environmentId!);
            publishReceiptObservation(entry, observedReceipt);
        }
    }
    function refresh(entry: Entry, supersede = false): Promise<void> {
        if (!active(entry)) return Promise.resolve();
        if (entry.request && !supersede) return entry.request;
        if (supersede) {
            entry.abort?.abort();
            entry.overlap?.abort.abort();
            entry.overlap = undefined;
            stopDeploymentEnvironmentHealthObservationV1(entry);
        }
        const abort = new AbortController();
        entry.abort = abort;
        const previous = entry.projection.getSnapshot().value;
        if (previous === null || entry.resource.kind === 'versionComparison') {
            entry.projection.publish({ status: 'loading', value: previous, failure: null });
        }
        const request = startRead(entry, abort);
        entry.request = request;
        return request;
    }
    function startRead(entry: Entry, abort: AbortController): Promise<void> {
        entry.pendingWake = false;
        const current = () => !retired && !abort.signal.aborted && (entry.abort === abort || entry.overlap?.abort === abort);
        /** The newer read speaks for the record: an older one still running is abandoned, never published later. */
        const settle = () => {
            if (entry.overlap?.abort === abort) {
                entry.abort?.abort();
                entry.abort = abort;
                entry.request = entry.overlap.request;
                entry.overlap = undefined;
            }
        };
        const perform = async () => {
            try {
                const response = await entry.resource.read(abort.signal, value => {
                    // The admitted page can render while optional enrichment shares this request's lifetime.
                    if (current() && active(entry) && entry.projection.getSnapshot().value === null) {
                        publishValue(entry, value, false);
                    }
                });
                if (!current()) return;
                // A failed older read says nothing while the newer one can still answer.
                if (!response.ok && entry.abort === abort && entry.overlap) return;
                settle();
                if (!response.ok) { fail(entry, response.failure); return; }
                let value: unknown;
                try { value = entry.resource.admit(response.value); }
                catch { fail(entry, invalidResponse); return; }
                publishValue(entry, value, entry.overlap === undefined);
            } catch {
                if (!current() || (entry.abort === abort && entry.overlap)) return;
                settle();
                fail(entry, unavailable);
            }
        };
        return perform().finally(() => {
            if (entry.abort !== abort) return;
            // The newer read that was overlapping this one now owns the record.
            if (entry.overlap) { entry.abort = entry.overlap.abort; entry.request = entry.overlap.request; entry.overlap = undefined; return; }
            entry.abort = undefined; entry.request = undefined;
            if (entry.pendingWake) void refresh(entry);
        });
    }
    /**
     * A wake says something may have changed, not that the read in flight is wrong. Aborting it let wakes arriving
     * faster than a read completes (a reconnecting socket, QA #60/#62) keep a page on Loading or a stale value. So a
     * wake starts one newer read beside it: whichever settles first publishes, and a stalled older read cannot hold
     * recovery back or speak after the newer one. Further wakes coalesce into one re-read when those settle.
     */
    function revalidate(entry: Entry): Promise<void> {
        entry.dirty = true;
        entry.pendingWake = true;
        if (!active(entry)) return Promise.resolve();
        if (!entry.request) return refresh(entry);
        if (entry.overlap) return entry.overlap.request;
        const abort = new AbortController();
        const overlap: NonNullable<Entry['overlap']> = { abort, request: Promise.resolve() };
        entry.overlap = overlap;
        overlap.request = startRead(entry, abort);
        return overlap.request;
    }
    function readOnDemand(entry: Entry, wasActive: boolean) {
        // A clean ready record needs no read on return. A pending wake can race a pre-wake request.
        if (!wasActive && entry.pendingWake) {
            void revalidate(entry);
            return;
        }
        const status = entry.projection.getSnapshot().status;
        // Computers retain restore results independently of Home invalidations. Returning to History
        // revalidates the visible page through the same demand owner while retaining its admitted rows.
        if (status === 'idle' || (!wasActive && (entry.dirty || status !== 'ready' || entry.resource.kind === 'environmentHistory' || entry.resource.kind === 'versionComparison'))) {
            void refresh(entry);
        }
    }
    function acquire<T>(resource: Resource, initialDemand: DeploymentReadDemandV1, consumeHealth: boolean | string = false): DeploymentReadLeaseV1<T> {
        let entry = entries.get(resource.key);
        if (!entry) {
            entry = { resource, projection: createDeploymentProjectionV1(), demands: new Set(), abort: undefined, request: undefined,
                healthObservation: undefined,
                nextCursor: null, dirty: true, overlap: undefined, pendingWake: false };
            entries.set(resource.key, entry);
        }
        const held = entry;
        const wasActive = active(held);
        const demand = { current: { ...initialDemand }, consumeHealth };
        const subscriptions = new Map<() => void, () => void>();
        let released = false;
        held.demands.add(demand);
        if (retired) held.projection.publish(retiredSnapshot);
        else if (active(held)) readOnDemand(held, wasActive);
        syncHealthObservation(held);
        return {
            getSnapshot: () => (released ? releasedSnapshot : held.projection.getSnapshot()) as DeploymentReadSnapshotV1<T>,
            subscribe(listener) {
                if (released) return () => {};
                const unsubscribe = held.projection.subscribe(() => {
                    // A visible peer may share this record. Hidden borrowers do
                    // no presentation work, but must still withdraw denied data.
                    if (isDeploymentReadDemandActiveV1(demand.current)
                        || held.projection.getSnapshot().failure?.retryable === false) listener();
                });
                subscriptions.set(unsubscribe, listener);
                return () => { subscriptions.delete(unsubscribe); unsubscribe(); };
            },
            refresh(options) {
                if (released || !isDeploymentReadDemandActiveV1(demand.current)) return Promise.resolve();
                // A consumer of a change can join the read it triggered without issuing a new one.
                if (options?.pendingOnly) return held.overlap?.request ?? held.request ?? Promise.resolve();
                return refresh(held, options?.supersede);
            },
            setDemand(next) {
                if (released) return;
                const wasActive = isDeploymentReadDemandActiveV1(demand.current);
                const entryWasActive = active(held);
                demand.current = { ...next };
                syncHealthObservation(held);
                if (!active(held)) {
                    if (entryWasActive) pauseRead(held);
                } else if (!wasActive && isDeploymentReadDemandActiveV1(next)) {
                    // Deliver the current shared value when presentation resumes,
                    // even if the following read returns an equal ready snapshot.
                    for (const listener of subscriptions.values()) listener();
                    readOnDemand(held, entryWasActive);
                }
            },
            release() {
                if (released) return;
                released = true;
                for (const unsubscribe of subscriptions.keys()) unsubscribe();
                subscriptions.clear();
                const entryWasActive = active(held);
                held.demands.delete(demand);
                syncHealthObservation(held);
                // Records stay with this Home/Source controller so a remount shows the admitted value while it
                // re-reads (QA #63, #64). A retained receipt only adds to member versions, which take the newest first.
                if (entryWasActive && !active(held)) pauseRead(held);
            },
        };
    }
    /** An Environment holds databases when its definition declares data services (the Databases page's rows). */
    function acquireAccountPage<T extends DeploymentAccountDomainReadPageV1 | DeploymentDataServiceReadPageV1>(
        kind: 'domainPage' | 'dataServicePage', query: DeploymentAccountDomainPageQueryV1 & DeploymentDataServiceQueryV1, demand: DeploymentReadDemandV1,
    ) {
        const domainIds = kind === 'domainPage' && query.domainIds !== undefined ? [...new Set(query.domainIds)].sort() : undefined;
        const key = (cursor: string | undefined) => JSON.stringify([kind, cursor ?? null, query.limit ?? null,
            domainIds ?? null, query.environmentId ?? null, query.database ?? null, query.operationalFacts ?? null]);
        return createDeploymentReadPageLease<T>({ initialCursor: query.cursor, demand,
            nextCursor: cursor => entries.get(key(cursor))?.nextCursor ?? null,
            acquire: (cursor, pageDemand) => acquire<T>({ key: key(cursor), kind, previousPage: cursor !== undefined,
                ...(query.environmentId !== undefined ? { environmentId: query.environmentId } : {}),
                read: async (signal, publishInitial) => {
                    const unavailable = { ok: false as const,
                        failure: withActionFailureDiagnostic({ code: 'deployment_unavailable', retryable: false },
                            { phase: `deployment.read.${kind}`, causeKind: 'client_required' }) };
                    if (kind === 'domainPage') {
                        if (domainIds !== undefined && domainIds.length === 0) return { ok: true as const, value: { items: [], nextCursor: null } };
                        return await transport.listDomainPage?.(scope, { ...query,
                            ...(domainIds === undefined ? {} : { domainIds }), cursor }, { signal }) ?? unavailable;
                    }
                    const read = transport.listDataServicePage;
                    if (!read) return unavailable;
                    const prior = entries.get(key(cursor))?.projection.getSnapshot().value as DeploymentDataServiceReadPageV1 | undefined;
                    if (query.environmentId !== undefined) {
                        const projectSelected = (page: DeploymentAccountReadPageV1<DeploymentDataServiceReadItemV1>) => ({
                            ...page,
                            items: page.items.map(({ selected, ...item }) =>
                                selected ? { ...item, selected: { ...selected,
                                    detail: withMemberVersions(selected.detail, selected.detail.runtimeTargetLink) } } : item),
                        });
                        const environmentEntry = entries.get(environmentKey(query.environmentId));
                        const environmentDetail = environmentEntry && !environmentEntry.dirty
                            && environmentEntry.projection.getSnapshot().status === 'ready'
                            ? environmentEntry.projection.getSnapshot().value as DeploymentEnvironmentReadDetailV1 | null
                            : null;
                        const result = await read(scope, query, {
                            signal,
                            ...(prior ? { previousItems: prior.items } : { onAdmittedPage: page => {
                                if (page.items.length > 0) publishInitial(projectSelected(page));
                            } }),
                            ...(environmentDetail ? { environmentDetail } : {}),
                        });
                        if (!result.ok) return result;
                        return { ...result, value: projectSelected(result.value) };
                    }
                    // The Databases page lists the Environments that hold databases. Their contents are end-to-end
                    // encrypted, so the Home pages every Environment: a page of none is read past here, and a page is
                    // empty only when no Environment after it holds one (owner D3, 11-16).
                    let at = cursor;
                    let partial = false;
                    for (;;) {
                        // The early page and its measurements carry the same opened definitions.
                        const storedReads = new Map<Parameters<typeof readStoredComposeDatabases>[0], ReturnType<typeof readStoredComposeDatabases>>();
                        async function project(page: DeploymentAccountReadPageV1<DeploymentDataServiceReadItemV1>) {
                            const items = await Promise.all(page.items.map(async item => {
                                const definition = item.content?.definition;
                                let storedRead;
                                if (definition?.kind === 'stored') {
                                    storedRead = storedReads.get(definition);
                                    if (!storedRead) {
                                        storedRead = readStoredComposeDatabases(definition);
                                        storedReads.set(definition, storedRead);
                                    }
                                }
                                return { ...item, databaseDeclarations: projectDeploymentDatabaseDeclarations(item.content, storedRead ? await storedRead : []) };
                            }));
                            return { ...page, items: items.filter(item => item.databaseDeclarations.length > 0),
                                ...(partial ? { coverage: 'partial' as const } : {}) };
                        }
                        let admitted: Promise<void> | undefined;
                        const result = await read(scope, { ...query, cursor: at }, { signal,
                            ...(prior ? { previousItems: prior.items } : { onAdmittedPage: page => {
                                admitted = project(page).then(projected => {
                                    if (projected.items.length > 0) publishInitial(projected);
                                });
                            } }),
                        });
                        await admitted;
                        if (!result.ok) return result;
                        const value = await project(result.value);
                        if (value.items.length > 0 || value.nextCursor === null) return { ok: true, value };
                        partial ||= value.coverage === 'partial';
                        at = value.nextCursor;
                    }
                },
                // Typed host transport owns wire and opened Artifact admission.
                admit: value => value,
            }, pageDemand) });
    }
    function historyPages(environmentId: string, query: DeploymentHistoryQueryV1, demand: DeploymentReadDemandV1) {
        const { cursor: initialCursor, ...filters } = query;
        const unfilteredAttempts = filters.attemptsOnly === true && !filters.headersOnly && filters.state === undefined
            && filters.actorAccountId === undefined && filters.operation === undefined
            && filters.requestedAtFromMs === undefined && filters.requestedAtToMs === undefined;
        const key = (cursor: string | undefined) => historyKey(environmentId, filters, cursor);
        return { initialCursor, demand,
            nextCursor: (cursor: string | undefined) => entries.get(key(cursor))?.nextCursor ?? null,
            acquire: (cursor: string | undefined, pageDemand: DeploymentReadDemandV1) => acquire<DeploymentHistoryPageV1>({
                key: key(cursor), kind: 'history', environmentId, previousPage: cursor !== undefined,
                ...(cursor === undefined && unfilteredAttempts ? { unfilteredAttemptsFirstPage: true } : {}),
                read: signal => transport.listHistory(scope, environmentId,
                    { ...filters, ...(cursor === undefined ? {} : { cursor }) }, { signal }),
                admit(value) {
                    const page = value as DeploymentReceiptHistoryV1;
                    if (!page.items.every(row => row.environmentId === environmentId)) throw new Error('Foreign receipt');
                    return page;
                },
            }, pageDemand) };
    }
    function findCoveringPreviewCollection(previewScopeKey: string, requestedIds: readonly string[]): Entry | undefined {
        for (const candidate of entries.values()) {
            if (candidate.resource.kind !== 'collection') continue;
            if (candidate.resource.previewScopeKey !== previewScopeKey) continue;
            const covered = candidate.resource.previewPullRequestIds;
            if (covered === undefined || !requestedIds.every(id => covered.has(id))) continue;
            if (active(candidate) || candidate.request !== undefined
                || (!candidate.dirty && candidate.projection.getSnapshot().status === 'ready')) {
                return candidate;
            }
        }
        return undefined;
    }
    function filterPreviewCollectionSnapshot(
        snapshot: DeploymentReadSnapshotV1<DeploymentEnvironmentReadCollectionV1>,
        previewIds: ReadonlySet<string>,
    ): DeploymentReadSnapshotV1<DeploymentEnvironmentReadCollectionV1> {
        if (snapshot.value === null) return snapshot;
        const filtered = snapshot.value.items.filter(item => item.environment.previewPullRequestId !== undefined
            && previewIds.has(item.environment.previewPullRequestId));
        if (filtered.length === snapshot.value.items.length) return snapshot;
        return { ...snapshot, value: { ...snapshot.value, items: filtered } };
    }
    const controller: DeploymentReadControllerV1 = {
        scope,
        acquireDomainPage: (query, demand) => acquireAccountPage<DeploymentAccountDomainReadPageV1>('domainPage', query, demand),
        acquireDataServicePage: (query, demand) => acquireAccountPage<DeploymentDataServiceReadPageV1>('dataServicePage', query, demand),
        acquireDomains(environmentId, query, demand) {
            const key = (cursor: string | undefined) => JSON.stringify(['domains', environmentId, cursor ?? null]);
            return createDeploymentReadPageLease<DeploymentDomainReadPageV1>({ initialCursor: query.cursor, demand,
                nextCursor: cursor => entries.get(key(cursor))?.nextCursor ?? null,
                acquire: (cursor, pageDemand) => acquire<DeploymentDomainReadPageV1>({
                    key: key(cursor), kind: 'domains', environmentId, previousPage: cursor !== undefined,
                    read: signal => transport.listDomains?.(scope, environmentId, cursor === undefined ? {} : { cursor }, { signal })
                        ?? Promise.resolve({ ok: false, failure: withActionFailureDiagnostic({ code: 'deployment_unavailable', retryable: false },
                            { phase: 'deployment.read.domains', causeKind: 'client_required' }) }),
                    // Domain wire/content admission belongs to the typed host transport.
                    admit: value => value,
                }, pageDemand) });
        },
        getCollectionSnapshot(query) {
            if (retired) return retiredSnapshot;
            const { initialCursor, previewPullRequestIds, previewScopeKey, key } = collectionReadPosition(query);
            const entry = entries.get(key(initialCursor));
            if (entry) return entry.projection.getSnapshot() as DeploymentReadSnapshotV1<DeploymentEnvironmentReadCollectionV1>;
            if (initialCursor === undefined && previewScopeKey !== undefined && previewPullRequestIds !== undefined && previewPullRequestIds.length > 0) {
                const covering = findCoveringPreviewCollection(previewScopeKey, previewPullRequestIds);
                if (covering) {
                    const snapshot = covering.projection.getSnapshot() as DeploymentReadSnapshotV1<DeploymentEnvironmentReadCollectionV1>;
                    return filterPreviewCollectionSnapshot(snapshot, new Set(previewPullRequestIds));
                }
            }
            return null;
        },
        acquireCollection(query, demand) {
            const { initialCursor, filters, environmentIds, previewPullRequestIds, previewScopeKey, key } = collectionReadPosition(query);
            const previewIds = new Set(previewPullRequestIds);
            return createDeploymentReadPageLease<DeploymentEnvironmentReadCollectionV1, 'includeTotal'>({
                initialCursor, demand,
                nextCursor: (cursor, option) => entries.get(key(cursor, option))?.nextCursor ?? null,
                acquire: (cursor, pageDemand, option) => {
                    if (cursor === undefined && option === undefined && previewScopeKey !== undefined
                        && previewPullRequestIds !== undefined && previewPullRequestIds.length > 0 && !entries.has(key(cursor, option))) {
                        const covering = findCoveringPreviewCollection(previewScopeKey, previewPullRequestIds);
                        if (covering) {
                            const borrowed = acquire<DeploymentEnvironmentReadCollectionV1>(covering.resource, pageDemand);
                            let lastRaw: DeploymentReadSnapshotV1<DeploymentEnvironmentReadCollectionV1> | undefined;
                            let lastProjected: DeploymentReadSnapshotV1<DeploymentEnvironmentReadCollectionV1> | undefined;
                            return {
                                ...borrowed,
                                getSnapshot() {
                                    const raw = borrowed.getSnapshot();
                                    if (raw === lastRaw && lastProjected !== undefined) return lastProjected;
                                    lastRaw = raw;
                                    lastProjected = filterPreviewCollectionSnapshot(raw, previewIds);
                                    return lastProjected;
                                },
                            };
                        }
                    }
                    // A navigation opt-in applies to the visible continuation read once. Push reconciliation
                    // can run after the count line is hidden, so it follows the collection's ordinary query.
                    let includeTotalOnRead = option === 'includeTotal';
                    return acquire<DeploymentEnvironmentReadCollectionV1>({
                        key: key(cursor, option), kind: 'collection',
                        ...(environmentIds === undefined ? {} : { environmentIds: new Set(environmentIds) }),
                        ...(previewScopeKey === undefined ? {} : { previewScopeKey, previewPullRequestIds: previewIds }),
                        previousPage: cursor !== undefined,
                        read(signal) {
                            const includeTotal = includeTotalOnRead || filters.includeTotal;
                            includeTotalOnRead = false;
                            return transport.listEnvironments(scope, { ...filters,
                                ...(includeTotal ? { includeTotal } : {}),
                                ...(environmentIds === undefined ? {} : { environmentIds }),
                                ...(previewPullRequestIds === undefined ? {} : { previewPullRequestIds }),
                                ...(cursor === undefined ? {} : { cursor }) }, { signal });
                        },
                        admit(value) {
                            // Typed host transport owns wire and opened Artifact admission.
                            const page = value as DeploymentEnvironmentCollectionV1;
                            if (!page.items.every(row => environmentMatches(row.environment))) throw new Error('Foreign Environment');
                            if ((filters.previewRepositoryId !== undefined || filters.previewRepository !== undefined)
                                && !page.items.every(({ environment }) => environment.purpose === 'preview'
                                    && (filters.previewRepositoryId === undefined || environment.previewRepositoryId === filters.previewRepositoryId)
                                    && previewIds.has(environment.previewPullRequestId!))) throw new Error('Foreign preview');
                            if (filters.previewTemplateEnvironmentId !== undefined && !page.items.every(({ environment }) => environment.purpose === 'preview'
                                && environment.previewTemplateEnvironmentId === filters.previewTemplateEnvironmentId)) throw new Error('Foreign preview template');
                            return page;
                        },
                    }, pageDemand);
                },
            });
        },
        acquireEnvironmentTitles(environmentIds, demand) {
            const key = Symbol('environment-titles');
            const resource = (suppliedIds: readonly string[]): Resource => {
                const ids = [...new Set(suppliedIds)].sort();
                const selected = new Set(ids);
                return { key, kind: 'titles', environmentIds: selected,
                    read: signal => ids.length === 0
                        ? Promise.resolve({ ok: true, value: { items: [], nextCursor: null } })
                        : transport.listEnvironments(scope, { environmentIds: ids, namesOnly: true }, { signal }),
                    admit(value) {
                        const page = value as DeploymentEnvironmentCollectionV1;
                        if (!page.items.every(({ environment }) => selected.has(environment.id) && environmentMatches(environment))) {
                            throw new Error('Foreign Environment title');
                        }
                        return page;
                    },
                };
            };
            const lease = acquire<DeploymentEnvironmentCollectionV1>(resource(environmentIds), demand);
            return {
                ...lease,
                select(nextIds) {
                    const entry = entries.get(key);
                    if (retired || !entry) return;
                    const next = resource(nextIds);
                    const selected = next.environmentIds!;
                    const current = entry.resource.environmentIds!;
                    if (current.size === selected.size && [...selected].every(id => current.has(id))) return;
                    const previous = lease.getSnapshot();
                    const overlap = previous.status === 'ready' || previous.status === 'loading'
                        ? previous.value?.items.filter(row => selected.has(row.environment.id)) : undefined;
                    stopRead(entry);
                    entry.resource = next;
                    entry.dirty = true;
                    entry.projection.publish({ status: 'loading', failure: null,
                        value: overlap?.length ? { items: overlap, nextCursor: null } : null });
                    void refresh(entry);
                },
                release() {
                    lease.release();
                    const entry = entries.get(key);
                    if (!entry) return;
                    stopRead(entry);
                    entries.delete(key);
                },
            };
        },
        acquireEnvironment(environmentId, demand, options) {
            return acquire<DeploymentEnvironmentReadDetailV1>({
                key: environmentKey(environmentId), kind: 'environment', environmentId,
                read: signal => transport.readEnvironment(scope, environmentId, { signal }),
                admit(value) {
                    const detail = value as DeploymentEnvironmentDetailV1;
                    if (!environmentMatches(detail.environment) || detail.environment.id !== environmentId
                        || !detail.targetLinks.every(link => link.targetLink.environmentId === environmentId)) throw new Error('Foreign Environment');
                    const aggregate = detail.healthAggregate;
                    if (aggregate && (aggregate.environmentId !== detail.environment.id
                        || aggregate.targetLinkId !== (detail.environment.runtimeTargetLinkId ?? null)
                        || aggregate.protection !== detail.environment.protection
                        || (aggregate.targetLinkId !== null && !detail.targetLinks.some(link => link.targetLink.id === aggregate.targetLinkId)))) throw new Error('Foreign health aggregate');
                    return detail;
                },
            }, demand, options?.health);
        },
        acquireActivity(demand) {
            return acquire({ key: 'activity', kind: 'activity',
                read: signal => transport.readActivity?.(scope, { signal }) ?? Promise.resolve({ ok: false,
                    failure: withActionFailureDiagnostic({ code: 'deployment_unavailable', retryable: false },
                        { phase: 'deployment.read.activity', causeKind: 'client_required' }) }),
                admit: value => value,
            }, demand);
        },
        acquireChanges(demand) {
            return acquire({ key: 'changes', kind: 'changes',
                read: async signal => {
                    const { projectSourceId } = scope;
                    if (projectSourceId === undefined || !transport.listVersionRows) return { ok: false,
                        failure: withActionFailureDiagnostic({ code: 'deployment_unavailable', retryable: false },
                            { phase: 'deployment.read.changes', causeKind: 'client_required' }) };
                    const result = await transport.listVersionRows({ ...scope, projectSourceId }, { signal });
                    if (!result.ok) return result;
                    const { items, drafts = [], closedEnvironmentIds = [], askableVersionsByEnvironment, coverage } = result.value;
                    return { ok: true, value: { items: projectDeploymentVersionChangesV1(projectSourceId, items), drafts, closedEnvironmentIds,
                        ...(askableVersionsByEnvironment ? { askableVersionsByEnvironment } : {}), coverage } };
                },
                admit: value => value,
            }, demand);
        },
        getChangesSnapshot() {
            if (retired) return retiredSnapshot;
            return (entries.get('changes')?.projection.getSnapshot() as DeploymentReadSnapshotV1<DeploymentVersionChangesPageV1> | undefined) ?? null;
        },
        refreshChanges() {
            const entry = entries.get('changes');
            if (!entry || retired) return Promise.resolve();
            entry.dirty = true;
            return refresh(entry, true);
        },
        acquireHistory(environmentId, query, demand) {
            return createDeploymentReadPageLease(historyPages(environmentId, query, demand));
        },
        acquireVersionComparison(environmentId, source, comparison, read, demand) {
            return acquire({
                key: JSON.stringify(['versionComparison', environmentId, source, comparison]),
                kind: 'versionComparison',
                environmentId,
                read: signal => read(comparison, signal),
                admit: value => value,
            }, demand);
        },
        acquireEnvironmentHistory(environment, filters, machineIds, readOperations, demand) {
            const environmentId = environment.id;
            const key = (cursor: string | undefined) => JSON.stringify(['environmentHistory', environmentId,
                filters.state, filters.actorAccountId, filters.operation, machineIds, cursor]);
            const unwrap = <T>(result: DeploymentReadResultV1<T>): T => {
                if (!result.ok) throw Object.assign(new Error(result.failure.code), result.failure);
                return result.value;
            };
            return createDeploymentReadPageLease<DeploymentEnvironmentHistoryPageV1>({ initialCursor: undefined, demand,
                nextCursor: cursor => entries.get(key(cursor))?.nextCursor ?? null,
                acquire: (cursor, pageDemand) => acquire<DeploymentEnvironmentHistoryPageV1>({
                    key: key(cursor), kind: 'environmentHistory', environmentId, previousPage: cursor !== undefined,
                    async read(signal) {
                        const operations = readOperations(signal);
                        const page = await readDeploymentActivityPageV1({ scope, machineIds, signal,
                            query: { environmentId, actorAccountId: filters.actorAccountId,
                                limit: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1,
                                ...(cursor === undefined ? {} : { cursor: DeploymentActivityCursorV1Schema.parse(JSON.parse(cursor)) }) },
                            history: { ...filters, readOperation: operations.readOperation },
                            owners: {
                                listEnvironments: async () => ({ items: [environment], nextCursor: null }),
                                listReceipts: async (id, receiptCursor, receiptFilters) => {
                                    const listed = unwrap(await transport.listHistory(
                                        scope, id, { ...receiptFilters, cursor: receiptCursor }, { signal }));
                                    const page = DeploymentReceiptHistoryV1Schema.parse(listed);
                                    // Parsing copies each row; an opened one keeps its receipt.
                                    page.items.forEach((item, index) => retainOpenedDeploymentHistoryReceiptV1(
                                        (listed as DeploymentReceiptHistoryV1).items[index]!, item));
                                    if (!page.items.every(receipt => receipt.environmentId === id)) throw new Error('Foreign receipt');
                                    return { ...page, coverage: page.coverage ?? 'complete' };
                                },
                                readReceiptHeader: async (id, deploymentId) => {
                                    const result = await transport.readReceiptHeader?.(scope, id, deploymentId, { signal });
                                    return !result || (!result.ok && result.failure.code === 'deployment_unavailable') ? null : unwrap(result);
                                },
                                listOperations: operations.listOperations,
                                // The exact Environment path supplies its already-opened receipts.
                                listReceiptHeadersBatch: async () => [],
                                openReceipts: async receipts => ({ items: receipts }),
                            },
                        });
                        const environmentFailure = page.unavailableSources.find(source => source.kind === 'environment');
                        if (environmentFailure?.code === 'deployment_access_denied') return { ok: false,
                            failure: { code: environmentFailure.code, retryable: false } };
                        const { nextCursor, ...value } = page;
                        return { ok: true, value: { ...value, nextCursor: nextCursor === null ? null : JSON.stringify(nextCursor) } };
                    },
                    admit: value => value,
                }, pageDemand),
            });
        },
        acquireRetainedHistory(environmentId, demand) {
            return createDeploymentRetainedHistoryLease(historyPages(environmentId, attemptsOnly, demand));
        },
        acquireReceipt(environmentId, deploymentId, demand) {
            return acquire<DeploymentReceiptReadDetailV1>({
                key: receiptKey(environmentId, deploymentId), kind: 'receipt', environmentId, deploymentId,
                read: signal => transport.readReceipt(scope, environmentId, deploymentId, { signal }),
                admit(value) {
                    const detail = value as DeploymentReceiptPresentationV1;
                    if (detail.deployment.environmentId !== environmentId || detail.deployment.id !== deploymentId) throw new Error('Foreign receipt');
                    return detail;
                },
            }, demand);
        },
        acquireReceiptChip(environmentId, deploymentId, demand) {
            return createDeploymentReadFactLeaseV1(controller.acquireReceipt(environmentId, deploymentId, demand), detail => detail.chip);
        },
        hasEnvironment,
        hasActiveReceipt,
        receiveReceiptObservation,
        invalidate(change) {
            if (retired) return;
            const hints = ('environmentId' in change ? [change] : change).filter(hint =>
                scope.projectSourceId === undefined || hint.projectSourceId === undefined
                    || hint.projectSourceId === scope.projectSourceId);
            if (hints.length === 0) return;
            const isTrackedActiveReceipt = (
                hint: { projectSourceId?: string; environmentId: string; deploymentId?: string },
                page: DeploymentEnvironmentReadCollectionV1 | null,
            ): boolean => {
                if (hint.deploymentId === undefined || page === null) return false;
                const row = page.items.find(item => item.environment.id === hint.environmentId);
                if (!row || !observedProgress(row, hint.deploymentId)) return false;
                if (hasActiveReceipt(hint.environmentId, hint.deploymentId)) return true;
                return scope.projectSourceId === undefined && hint.projectSourceId === row.environment.projectSourceId
                    && relatedReceiptController?.(hint.projectSourceId)?.hasActiveReceipt(hint.environmentId, hint.deploymentId) === true;
            };
            const historyNeedsReceiptRefresh = (entry: Entry, environmentId: string, deploymentId: string, revision: number | undefined) => {
                const tracked = entry.resource.unfilteredAttemptsFirstPage === true ? latestRunningAttempt(entry, deploymentId) : null;
                if (!tracked) return true;
                if (revision !== undefined && revision <= tracked.first.revision) return false;
                // A receipt that already admitted this wake won't publish another observation for a stale History row.
                const exact = entries.get(receiptKey(environmentId, deploymentId));
                return exact === undefined || !active(exact) || !receiptReadNeedsRefresh(exact, revision);
            };
            for (const entry of entries.values()) {
                const resource = entry.resource;
                const collection = resource.kind === 'collection'
                    ? entry.projection.getSnapshot().value as DeploymentEnvironmentReadCollectionV1 | null : null;
                // Receipt stages also feed the collection's latest-attempt row.
                // Only pages containing that Environment need the header refresh,
                // and an active receipt lease supplies progress for that exact row.
                const affected = hints.some(hint => resource.kind === 'activity' ? hint.activityChanged === true
                    : resource.kind === 'changes' ? hint.activityChanged === true || hint.deploymentId === undefined
                    : hint.activityChanged === true ? false : resource.kind === 'domainPage' || resource.kind === 'dataServicePage'
                        ? hint.deploymentId === undefined && (resource.environmentId === undefined || resource.environmentId === hint.environmentId)
                        : resource.kind === 'titles' ? hint.deploymentId === undefined && resource.environmentIds!.has(hint.environmentId)
                        : resource.kind === 'collection'
                    ? resource.environmentIds !== undefined
                        ? hint.deploymentId === undefined && resource.environmentIds.has(hint.environmentId)
                        : hint.deploymentId === undefined || collection === null
                            || (!isTrackedActiveReceipt(hint, collection)
                                && collection.items.some(row => row.environment.id === hint.environmentId))
                    : resource.environmentId === hint.environmentId && (hint.deploymentId === undefined
                        ? resource.kind === 'environment' || resource.kind === 'domains' || resource.kind === 'environmentHistory'
                        : resource.kind === 'environmentHistory' ? true
                        : resource.kind === 'history' ? historyNeedsReceiptRefresh(entry, hint.environmentId, hint.deploymentId, hint.revision)
                            : resource.kind === 'receipt' && resource.deploymentId === hint.deploymentId
                                && receiptReadNeedsRefresh(entry, hint.revision)));
                if (affected) void revalidate(entry);
            }
        },
        invalidateUnavailableDatabaseContent() {
            for (const entry of entries.values()) {
                if (entry.resource.kind !== 'dataServicePage' || entry.resource.environmentId === undefined || !active(entry)) continue;
                const snapshot = entry.projection.getSnapshot() as DeploymentReadSnapshotV1<DeploymentDataServiceReadPageV1>;
                // The exact discovery may have started before the content became readable and report its failure after this wake.
                if (snapshot.status === 'loading' || snapshot.failure?.code === 'deployment_content_unavailable'
                    || snapshot.value?.items.some(item => item.databaseSubjectFailure?.code === 'deployment_content_unavailable')) {
                    void revalidate(entry);
                }
            }
        },
        invalidateSavedSecrets(resourceIds) {
            if (retired) return;
            const ids = resourceIds === undefined ? undefined : new Set(resourceIds);
            for (const entry of entries.values()) {
                if (entry.resource.kind !== 'environment') continue;
                const detail = entry.projection.getSnapshot().value as DeploymentEnvironmentDetailV1 | null;
                // An initial read has no binding evidence yet; its existing demand still owns reconciliation.
                if (detail && (!detail.content || !detail.content.bindings.some(binding => {
                    if (binding.source.kind !== 'secret') return false;
                    const reference = parseSavedSecretRefV1(binding.source.ref);
                    return reference.kind === 'shared_resource' && (ids === undefined || ids.has(reference.resourceId));
                }))) continue;
                void revalidate(entry);
            }
        },
        refreshDemanded: () => Promise.all([...entries.values()].map(entry => revalidate(entry))).then(() => {}),
        retire() {
            if (retired) return;
            retired = true;
            for (const entry of entries.values()) {
                stopRead(entry);
                stopDeploymentEnvironmentHealthObservationV1(entry);
                entry.projection.publish(retiredSnapshot);
            }
        },
    };
    return controller;
}
