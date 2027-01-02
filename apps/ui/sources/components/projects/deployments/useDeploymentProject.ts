import * as React from 'react';
import { createDeploymentReadControllerV1, isDeploymentReadDemandActiveV1, type DeploymentReadControllerV1, type DeploymentReadDemandV1, type DeploymentCollectionQueryV1, type DeploymentEnvironmentReadCollectionV1 } from '@happier-dev/deployments';
import { readDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { isArtifactWakeAwaitingClassifiedFeed, subscribeHomeAccountChange, type HomeAccountChangeEvent } from '@/sync/runtime/orchestration/homeAccountChange';
import { homeAccountChangeAffectsArtifactKinds } from '@/sync/runtime/orchestration/changesPlanner';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useModalFocusEligibility } from '@/modal/context/ModalContentIdContext';
import type { DeploymentPosthogProjectV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import type { ConnectedReleaseKind, ConnectedReleaseRead } from './versions/connectedReleaseRead';
import { readDeploymentHomeWake } from './deploymentHomeWake';
import { createDeploymentActions, type DeploymentActions } from './deploymentActions';
import { createDeploymentReadTransport } from './deploymentReadTransport';
import { projectDeploymentEnvironmentTabResult, useDeploymentActivity, useDeploymentCollection } from './useDeploymentReads';

export interface DeploymentProjectOwner {
    readonly controller: DeploymentReadControllerV1;
    readonly actions: DeploymentActions | null;
    connectedReleaseRead(environmentId: string, kind: ConnectedReleaseKind, choice: DeploymentPosthogProjectV1 | null,
        create: () => ConnectedReleaseRead): ConnectedReleaseRead;
    start(): void;
    acquireDemand(): () => void;
    subscribeActivityWake(listener: () => void): () => void;
}
export interface DeploymentProjectHandle {
    readonly connectedReleaseRead: DeploymentProjectOwner['connectedReleaseRead'] | null;
    readonly controller: DeploymentReadControllerV1 | null;
    readonly actions: DeploymentActions | null;
}
export interface DeploymentProjectRouteHandle {
    readonly lifetime: ServerCredentialAccountScopeBinding | null;
    readonly resolution: ServerCredentialAccountScopeResolution;
    readonly scope: ServerAccountScope | null;
    readonly controller: DeploymentReadControllerV1 | null;
    readonly actions: DeploymentActions | null;
    readonly demand: DeploymentReadDemandV1;
}
const projects = new WeakMap<ServerAccountScopeLifetime, Map<string | undefined, DeploymentProjectOwner>>();
const databaseDiscoveryArtifactKinds = [DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1];

/** Off-route activity arrival watches wake only on explicit deployment activity changes, never generic Account/Source/Team notices. */
export function hasDeploymentActivityHomeWake(event: HomeAccountChangeEvent): boolean {
    if (event.changeKinds && !event.changeKinds.includes('account')) return false;
    return event.entityIds?.some(entityId =>
        readDeploymentAccountChangeV1({ kind: 'account', entityId })?.activityChanged === true) ?? false;
}

function findProjectOwner(lifetime: ServerAccountScopeLifetime | null, sourceId: string | undefined) {
    return lifetime?.isCurrent() ? projects.get(lifetime)?.get(sourceId) ?? null : null;
}

/**
 * Returns an already-loaded, complete, ready Environment collection for `projectSourceId` without
 * creating a controller or triggering network reads. Returns `null` when no complete single-page
 * collection is available (e.g. cold wizard, multi-page inventory, partial coverage, or names-only).
 */
export function readLoadedProjectEnvironmentCollection(
    lifetime: ServerAccountScopeLifetime | null,
    projectSourceId: string,
): DeploymentEnvironmentReadCollectionV1 | null {
    if (!lifetime?.isCurrent()) return null;
    const ownerLifetime = readServerAccountScopeOwnerLifetime(lifetime);
    const candidates = [
        findProjectOwner(ownerLifetime, projectSourceId)?.controller,
        findProjectOwner(ownerLifetime, undefined)?.controller,
    ];
    const queries: readonly DeploymentCollectionQueryV1[] = [{}, { includeDeleted: true }];
    for (const controller of candidates) {
        if (!controller) continue;
        for (const query of queries) {
            const snapshot = controller.getCollectionSnapshot(query);
            if (snapshot?.status !== 'ready' || !snapshot.value) continue;
            const collection = snapshot.value;
            if (collection.hasNextPage || collection.coverage === 'partial') continue;
            const hasRuntimeLinkMetadata = collection.items.every(item =>
                item.environment.projectSourceId !== projectSourceId
                || item.environment.deletedAtMs !== undefined
                || item.environment.runtimeTargetLinkId === undefined
                || item.runtimeTargetLink !== undefined,
            );
            if (hasRuntimeLinkMetadata) return collection;
        }
    }
    return null;
}

function getDeploymentProjectOwner(lifetime: ServerAccountScopeLifetime, projectSourceId: string | undefined) {
    lifetime = readServerAccountScopeOwnerLifetime(lifetime);
    let sources = projects.get(lifetime);
    if (!sources) { sources = new Map(); projects.set(lifetime, sources); }
    const previous = sources.get(projectSourceId);
    if (previous) return previous;
    const controller = createDeploymentReadControllerV1({
        scope: { serverId: getServerProfileById(lifetime.scope.serverId)?.serverIdentityId ?? lifetime.scope.serverId,
            accountId: lifetime.scope.accountId, projectSourceId },
        transport: createDeploymentReadTransport(lifetime),
        relatedReceiptController: source => sources?.get(source)?.controller,
    });
    let retired = false;
    let stopChanges: (() => void) | undefined;
    let presentedBorrowers = 0;
    const activityObservers = new Set<() => void>();
    const connectedReleases = new Map<string, { choiceKey: string; read: ConnectedReleaseRead }>();
    function retire() {
        if (retired) return;
        retired = true;
        stopChanges?.();
        controller.retire();
        for (const { read } of connectedReleases.values()) read.retire();
        connectedReleases.clear();
        activityObservers.clear();
        if (sources?.get(projectSourceId) === owner) sources.delete(projectSourceId);
    }
    const owner: DeploymentProjectOwner = {
        controller, actions: projectSourceId === undefined ? null : createDeploymentActions(lifetime, projectSourceId),
        connectedReleaseRead(environmentId, kind, choice, create) {
            const key = JSON.stringify([environmentId, kind]);
            const choiceKey = JSON.stringify(choice);
            const previous = connectedReleases.get(key);
            if (previous?.choiceKey === choiceKey) return previous.read;
            previous?.read.retire();
            const read = create();
            if (choice && !retired) connectedReleases.set(key, { choiceKey, read });
            else connectedReleases.delete(key);
            return read;
        },
        start() {
            if (retired || stopChanges || !lifetime.isCurrent()) return;
            stopChanges = subscribeHomeAccountChange(onChange);
            lifetime.onRetire(retire);
        },
        acquireDemand() {
            if (retired) return () => {};
            presentedBorrowers++;
            if (presentedBorrowers === 1) replaceChangeSubscription(true);
            return () => {
                presentedBorrowers--;
                if (!retired && presentedBorrowers === 0) replaceChangeSubscription(false);
            };
        },
        subscribeActivityWake(listener) {
            activityObservers.add(listener);
            return () => { activityObservers.delete(listener); };
        },
    };
    // Keep the content-free invalidation owner across navigation. The controller
    // records stale retained pages; only presented borrowers demand its Home transport.
    const onChange = (event: HomeAccountChangeEvent) => {
        if (retired || !lifetime.isCurrent() || !areServerProfileIdentifiersEquivalent(event.serverId, lifetime.scope.serverId)) return;
        if (event.changeKinds?.includes('savedSecretResource')) controller.invalidateSavedSecrets(event.entityIds);
        const wake = readDeploymentHomeWake(event);
        if (wake === 'all') void controller.refreshDemanded();
        else if (wake) controller.invalidate(wake);
        if (wake !== 'all' && event.changeKinds?.includes('artifact') && !isArtifactWakeAwaitingClassifiedFeed(event)
            && homeAccountChangeAffectsArtifactKinds(event, databaseDiscoveryArtifactKinds)) {
            controller.invalidateUnavailableDatabaseContent();
        }
        if (hasDeploymentActivityHomeWake(event)) {
            for (const observer of activityObservers) observer();
        }
    };
    // The focused Home's changes feed carries Deploy revisions and grant changes.
    // Runtime health has its own Machine watch and recovery.
    function replaceChangeSubscription(demanded: boolean) {
        stopChanges?.();
        stopChanges = subscribeHomeAccountChange(onChange, demanded ? { serverIds: [lifetime.scope.serverId] } : undefined);
    }
    sources.set(projectSourceId, owner);
    return owner;
}

export function readDeploymentProjectOwner(lifetime: ServerAccountScopeLifetime, projectSourceId: string | undefined): DeploymentProjectOwner {
    const owner = getDeploymentProjectOwner(lifetime, projectSourceId);
    owner.start();
    return owner;
}

/** Account-wide and selected-Source consumers share the same lifetime/push owner. */
function useDeploymentOwner(lifetime: ServerAccountScopeLifetime | null, projectSourceId: string | undefined,
    enabled: boolean, demand: DeploymentReadDemandV1): DeploymentProjectHandle {
    const scopeOwner = enabled && lifetime?.isCurrent() ? readServerAccountScopeOwnerLifetime(lifetime) : null;
    // Construct the shared controller before first commit. Only committed consumers
    // bind it to Home changes or acquire any read demand.
    const owner = scopeOwner ? getDeploymentProjectOwner(scopeOwner, projectSourceId) : null;
    const presented = isDeploymentReadDemandActiveV1(demand);
    React.useEffect(() => {
        owner?.start();
        if (presented) return owner?.acquireDemand();
    }, [owner, presented]);
    return { controller: owner?.controller ?? null, actions: owner?.actions ?? null,
        connectedReleaseRead: owner?.connectedReleaseRead ?? null };
}

const DISCOVERY_DEMAND = { mounted: true, visible: true, focused: true };

/** Off-state discovery retains the destination only for Accounts with accessible Environments. */
export function useDeploymentAccountHasEnvironments(lifetime: ServerAccountScopeLifetime | null): boolean {
    const { controller } = useDeploymentOwner(lifetime, undefined, true, DISCOVERY_DEMAND);
    const { snapshot } = useDeploymentActivity(controller, DISCOVERY_DEMAND);
    return (snapshot.value?.environmentCount ?? 0) > 0;
}

/** One Source shares its demand owner only within the captured Account lifetime. */
export function useDeploymentProject(lifetime: ServerAccountScopeLifetime | null, projectSourceId: string | null,
    demand: DeploymentReadDemandV1): DeploymentProjectHandle {
    return useDeploymentOwner(lifetime, projectSourceId ?? undefined, projectSourceId !== null, demand);
}

const UNBOUND_DEMAND: DeploymentReadDemandV1 = { mounted: false, visible: false, focused: false };

/** The Apps collections and addressed Sources borrow the same credential-owned deployment projections. */
export function useActiveDeploymentAccountLifetime(): ServerAccountScopeLifetime | null {
    const active = useActiveServerAccountScopeLifetime();
    const { binding } = useServerCredentialAccountScopeBinding(active?.scope.serverId ?? null);
    return active?.isCurrent() && binding?.isCurrent() && binding.scope.accountId === active.scope.accountId ? binding : null;
}

/** A remounted route can show the exact Account's admitted rows while its own credential binding settles. */
export function useDeploymentProjectRoute(serverId: string | null, projectSourceId: string | null, demand: DeploymentReadDemandV1): DeploymentProjectRouteHandle {
    const { binding, resolution } = useServerCredentialAccountScopeBinding(serverId);
    const lifetime = binding?.isCurrent() ? binding : null;
    const project = useDeploymentProject(lifetime, projectSourceId, demand);
    const displayLifetime = !lifetime && resolution.kind === 'resolving' && serverId && projectSourceId
        ? readCurrentServerCredentialAccountScopeLifetime(serverId) : null;
    return {
        lifetime, resolution,
        scope: lifetime?.scope ?? displayLifetime?.scope ?? null,
        controller: project.controller ?? findProjectOwner(displayLifetime, projectSourceId ?? undefined)?.controller ?? null,
        actions: project.actions,
        demand: lifetime ? demand : UNBOUND_DEMAND,
    };
}

function resolveEnvironmentOwnerSourceId(
    lifetime: ServerAccountScopeLifetime,
    environmentId: string | null | undefined,
): string | undefined {
    if (!environmentId) return undefined;
    const sources = projects.get(lifetime);
    if (!sources) return undefined;
    if (sources.get(undefined)?.controller.hasEnvironment(environmentId)) return undefined;
    for (const [sourceId, owner] of sources) {
        if (sourceId !== undefined && owner.controller.hasEnvironment(environmentId)) return sourceId;
    }
    return undefined;
}

/** The Account-wide owner alone, for a consumer that reads one known Environment (an API token's grant). */
export function useDeploymentAccountController(
    lifetime: ServerAccountScopeLifetime | null,
    enabled: boolean,
    demand: DeploymentReadDemandV1,
    environmentId?: string | null,
) {
    const scopeOwner = enabled && lifetime?.isCurrent() ? readServerAccountScopeOwnerLifetime(lifetime) : null;
    const projectSourceId = scopeOwner ? resolveEnvironmentOwnerSourceId(scopeOwner, environmentId) : undefined;
    return useDeploymentOwner(lifetime, projectSourceId, enabled, demand).controller;
}

/** Store Installed consumes one admitted page, with native coverage and explicit continuation. */
export function useDeploymentInventory(lifetime: ServerAccountScopeLifetime | null, demand: DeploymentReadDemandV1,
    query: DeploymentCollectionQueryV1 & Readonly<{ projectSourceId?: string }> = {}, visibleHealthOnly = false) {
    const { controller } = useDeploymentOwner(lifetime, query.projectSourceId, true, demand);
    const read = useDeploymentCollection(controller, demand, { machineId: query.machineId, cursor: query.cursor, environmentIds: query.environmentIds,
        namesOnly: query.namesOnly,
        previewRepositoryId: query.previewRepositoryId, previewPullRequestIds: query.previewPullRequestIds,
        previewTemplateEnvironmentId: query.previewTemplateEnvironmentId, includeDeleted: query.includeDeleted }, visibleHealthOnly);
    return React.useMemo(() => ({ ...read, controller }), [read, controller]);
}

/** Services reads live Environments for the sidebar, Apps list, and counts; deleted tombstones stay readable only in history. */
export function useServicesDeploymentInventory(lifetime: ServerAccountScopeLifetime | null, demand: DeploymentReadDemandV1) {
    // The blocking dialog owns the interaction while it is open. The retained inventory follows
    // Home invalidations and reconciles once when the rail or page becomes interactive again.
    const foreground = useModalFocusEligibility();
    return useDeploymentInventory(lifetime, { ...demand, focused: demand.focused && foreground }, {}, true);
}

/** Exact children of P44's admitted template relation, never an Account inventory scan. */
export function useDeploymentEnvironmentPreviews(lifetime: ServerAccountScopeLifetime | null, demand: DeploymentReadDemandV1,
    query: Readonly<{ previewTemplateEnvironmentId: string; cursor?: string }>) {
    const read = useDeploymentInventory(lifetime, demand, query);
    return { ...read, result: projectDeploymentEnvironmentTabResult(read.snapshot, read.snapshot.value?.items ?? [], read.refresh, read.snapshot.value?.coverage),
        retry: read.refresh };
}
