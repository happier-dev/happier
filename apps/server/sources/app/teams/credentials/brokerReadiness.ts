import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { DaemonProviderConnectionsDescribeResponseV1Schema, DaemonProviderTeamCredentialBrokerEligibilityResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { parseProviderContributionIdentityV1 } from '@happier-dev/protocol/providers/contribution-identity';
import { SHARED_CONNECTION_REFUSAL_CODES_V1 } from '@happier-dev/protocol/providers/sharedConnectionRefusalV1';
import type { TeamCredentialResourceCatalogEntryV1, TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { z } from 'zod/mini';
import type { TeamCredentialResourceReadinessV1 } from '@happier-dev/protocol/teams/credentials/readinessV1';

import type { Fastify } from '@/app/api/types';
import { getMachineDaemonPresenceInventory, type MachineDaemonPresenceInventory } from '@/app/machines/machineDaemonPresence';
import { inReadSnapshot } from '@/storage/inTx';
import { getMachinePoolCandidateSnapshots, type MachinePoolCandidateSnapshot } from '@/app/machines/pools/machinePoolService';

import { groupTeamCredentialBrokerPlacementResources, readTeamCredentialBrokerPlacement, resolveTeamCredentialBrokerPlacementInTx,
    type TeamCredentialBrokerPlacementResource } from './brokerPlacementResolver';
import { readBrokerMachinesForReadinessInTx } from './brokerMachineEligibility';
import type { readTeamCredentialCatalogInTx } from './resourceRead';
import { readTeamCredentialBrokerRefusalReason } from './resourceRequestPolicySupport';

type CatalogRead = Extract<Awaited<ReturnType<typeof readTeamCredentialCatalogInTx>>, { ok: true }>;
type BrokerReadinessObservation = Readonly<{
    unavailable: ReadonlyMap<string, TeamCredentialResourceReadinessV1>;
    presenceByAccount: ReadonlyMap<string, MachineDaemonPresenceInventory>;
    poolSnapshots: ReadonlyMap<string, MachinePoolCandidateSnapshot>;
}>;
export type TeamCredentialCatalogReadinessProjection = CatalogRead & Readonly<{ brokerReadiness: BrokerReadinessObservation }>;

export type TeamCredentialBrokerEligibility = z.infer<typeof DaemonProviderTeamCredentialBrokerEligibilityResponseV1Schema>;

export async function readTeamCredentialBrokerSourceEligibility(
    app: Fastify,
    input: Readonly<{
        custodianAccountId: string;
        machineIds: readonly string[];
        teamId: string | null;
        resourceId: string;
        resourceRevision: number;
        source: TeamCredentialSourceBindingV1;
    }>,
): Promise<readonly Readonly<{ machineId: string; eligibility: TeamCredentialBrokerEligibility | null }>[]> {
    return await Promise.all(input.machineIds.map(async machineId => {
        const rpc = await app.forwardRpcForUser({
            userId: input.custodianAccountId,
            method: `${machineId}:${RPC_METHODS.DAEMON_PROVIDERS_TEAM_CREDENTIAL_BROKER_ELIGIBILITY}`,
            params: {
                machineId,
                teamId: input.teamId,
                resourceId: input.resourceId,
                expectedResourceRevision: input.resourceRevision,
                source: input.source,
                // A pool, like an account shared without a Provider purpose, is asked about itself. Asking whether
                // the model broker can serve it would call every service that broker does not know missing.
                scope: input.source.kind === 'connected_pool'
                    || (input.source.kind === 'connected_account' && !input.source.providerPurpose)
                    ? 'source_credential'
                    : 'source_any',
            },
        });
        if (!rpc.ok) return { machineId, eligibility: null };
        const parsed = DaemonProviderTeamCredentialBrokerEligibilityResponseV1Schema.safeParse(rpc.result);
        return { machineId, eligibility: parsed.success ? parsed.data : null };
    }));
}

/** Whether the connection on its owner's computer still is the one that was shared, and what names its Provider. */
export async function readTeamCredentialProviderConnectionPresentation(
    app: Fastify,
    input: Readonly<{
        custodianAccountId: string;
        machineId: string;
        source: Extract<TeamCredentialSourceBindingV1, { kind: 'provider_connection' }>;
    }>,
) {
    const rpc = await app.forwardRpcForUser({
        userId: input.custodianAccountId,
        method: `${input.machineId}:${RPC_METHODS.DAEMON_PROVIDERS_CONNECTIONS_DESCRIBE}`,
        params: { machineId: input.machineId, connectionId: input.source.connectionId },
    });
    if (!rpc.ok) return { status: 'unknown' } as const;
    const parsed = DaemonProviderConnectionsDescribeResponseV1Schema.safeParse(rpc.result);
    if (!parsed.success || parsed.data.status !== 'success') return { status: 'unknown' } as const;
    const connection = parsed.data.connections.find(candidate => candidate.connectionId === input.source.connectionId);
    if (!connection) return { status: 'changed' } as const;
    const offer = connection.teamCredentialSourceOffer;
    if (offer === null
        || offer.connectionId !== input.source.connectionId
        || offer.connectionSecurityFingerprint !== input.source.connectionSecurityFingerprint
        || offer.credentialSlotId !== input.source.credentialSlotId) {
        return { status: 'changed' } as const;
    }
    // A provider set up by hand has no plugin declaration. It is as current as a declared one.
    if (connection.contributionKey === null) {
        return { status: 'current', sourcePresentation: { kind: 'provider' as const, provider: null } } as const;
    }
    const contribution = parseProviderContributionIdentityV1(connection.contributionKey);
    if (contribution === null) return { status: 'unknown' } as const;
    return {
        status: 'current',
        sourcePresentation: {
            kind: 'provider' as const,
            provider: { identity: contribution.identity, definitionRevision: 1 as const },
        },
    } as const;
}

/**
 * What the sharer's computers answered about one source. Its owner's page and a member's page read this one decision.
 * `readiness` is null while the answers name no fault of the source itself.
 */
export function decideTeamCredentialBrokerSource(
    source: TeamCredentialSourceBindingV1,
    eligibility: readonly Readonly<{ eligibility: TeamCredentialBrokerEligibility | null }>[],
    presentations: readonly Awaited<ReturnType<typeof readTeamCredentialProviderConnectionPresentation>>[],
) {
    const isConnection = source.kind === 'provider_connection';
    const eligible = eligibility.some(candidate => candidate.eligibility?.status === 'eligible');
    const current = presentations.find(presentation => presentation.status === 'current');
    const changed = !current && presentations.some(presentation => presentation.status === 'changed');
    const refusal = projectTeamCredentialBrokerSourceRefusal(eligibility);
    return {
        ready: eligible && (!isConnection || current !== undefined),
        sourcePresentation: current?.sourcePresentation ?? null,
        // A Provider connection can still match its offer while the broker has no usable model.
        readiness: isConnection && changed ? refusal ?? { kind: 'source_unavailable' as const }
            : isConnection && refusal?.reason === undefined ? null : refusal,
        unavailableReason: readTeamCredentialBrokerRefusalReason(eligibility.map(({ eligibility }) => (
            eligibility?.status === 'unavailable' ? eligibility.reason : null
        ))),
        unanswered: eligibility.some(candidate => candidate.eligibility === null)
            || (eligible && isConnection && !current && !changed),
    };
}

/** Every computer of the sharer reads the same record, so one answer that the person has to share again settles it. */
export function projectTeamCredentialShareRefusal(
    answers: readonly (Readonly<{ status: string; reason?: string }> | null)[],
): Extract<TeamCredentialResourceReadinessV1, { kind: 'source_unavailable' }> | null {
    const reason = (['share_again_required', 'share_record_unavailable', ...SHARED_CONNECTION_REFUSAL_CODES_V1] as const)
        .find(refusal => answers.some(answer => answer?.status === 'unavailable' && answer.reason === refusal));
    return reason ? { kind: 'source_unavailable', reason } : null;
}

export function projectTeamCredentialBrokerSourceRefusal(
    candidates: readonly Readonly<{ eligibility: TeamCredentialBrokerEligibility | null }>[],
): Extract<TeamCredentialResourceReadinessV1, { kind: 'source_unavailable' }> | null {
    // Pool candidates can disagree. A working source takes precedence, and an
    // unanswered observation cannot establish that the source is unavailable.
    if (candidates.length === 0 || candidates.some(({ eligibility }) => eligibility?.status !== 'unavailable')) return null;
    if (candidates.every(({ eligibility }) => eligibility?.status === 'unavailable'
        && eligibility.reason === 'connected_service_credential_reconnect_required')) {
        return { kind: 'source_unavailable', reason: 'connected_service_credential_reconnect_required' };
    }
    const shareRefusal = projectTeamCredentialShareRefusal(candidates.map(({ eligibility }) => eligibility));
    if (shareRefusal) return shareRefusal;
    return candidates.every(({ eligibility }) => eligibility?.status === 'unavailable'
        && (eligibility.reason === 'source_changed' || eligibility.reason === 'source_unavailable'))
        ? { kind: 'source_unavailable' }
        : null;
}

/**
 * Generic and application-specific reads consume launch's placement decision.
 * Source/model eligibility may further restrict a reachable route; it cannot
 * turn an offline broker into an available one. Direct delivery is independent.
 */
export async function readTeamCredentialBrokerReadiness(
    app: Fastify,
    resources: readonly TeamCredentialBrokerPlacementResource[],
    currentPresence?: ReadonlyMap<string, MachineDaemonPresenceInventory>,
    wholeAccountIds: ReadonlySet<string> = new Set(),
    currentPoolSnapshots?: ReadonlyMap<string, MachinePoolCandidateSnapshot>,
): Promise<BrokerReadinessObservation & Readonly<{ candidateMachineIds: ReadonlyMap<string, readonly string[]> }>> {
    // One observation for resources sharing the same placement; resource ids
    // do not change exact-Machine admission or Pool candidate discovery.
    const demands = groupTeamCredentialBrokerPlacementResources(resources);
    const machineIdsByAccount = new Map<string, Set<string>>();
    const poolIdsByAccount = new Map<string, Set<string>>();
    for (const { resource } of demands) {
        const read = readTeamCredentialBrokerPlacement(resource);
        if (!read.ok || read.placement === null) continue;
        if (read.placement.kind === 'machine') {
            const ids = machineIdsByAccount.get(resource.custodianAccountId) ?? new Set<string>();
            ids.add(read.placement.machineId);
            machineIdsByAccount.set(resource.custodianAccountId, ids);
        } else {
            const ids = poolIdsByAccount.get(resource.custodianAccountId) ?? new Set<string>();
            ids.add(read.placement.poolId);
            poolIdsByAccount.set(resource.custodianAccountId, ids);
        }
    }
    for (const accountId of wholeAccountIds) if (!machineIdsByAccount.has(accountId)) machineIdsByAccount.set(accountId, new Set());
    const presencePromise = currentPresence
        ? Promise.resolve(currentPresence)
        : Promise.all([...machineIdsByAccount].map(async ([accountId, machineIds]) => (
            [accountId, await getMachineDaemonPresenceInventory({ accountId,
                ...(wholeAccountIds.has(accountId) ? {} : { machineIds: [...machineIds] }), io: app.machineDaemonPresence })] as const
        ))).then((entries) => new Map(entries));
    const unavailable = new Map<string, TeamCredentialResourceReadinessV1>();
    const candidateMachineIds = new Map<string, readonly string[]>();
    const poolSnapshots = new Map(currentPoolSnapshots);
    const poolEntries = currentPoolSnapshots ? [] : [...poolIdsByAccount];
    const [presenceByAccount, poolSnapshotResults] = await Promise.all([
        presencePromise,
        Promise.all(poolEntries.map(async ([accountId, poolIds]) => {
            // Pool acquisition owns roster changes during discovery and exact room
            // demand. Only an actual Direct read needs the whole Account inventory.
            const snapshots = await getMachinePoolCandidateSnapshots({ accountId, poolIds: [...poolIds],
                ...(wholeAccountIds.has(accountId)
                    ? { presence: (await presencePromise).get(accountId)! }
                    : { io: app.machineDaemonPresence }) });
            return [accountId, snapshots] as const;
        })),
    ]);
    for (const [accountId, snapshots] of poolSnapshotResults) {
        for (const [poolId, snapshot] of snapshots) poolSnapshots.set(`${accountId}\u0000${poolId}`, snapshot);
    }
    if (demands.length === 0) return { unavailable, presenceByAccount, poolSnapshots, candidateMachineIds };
    await inReadSnapshot(async tx => {
        const machineTargets = [...machineIdsByAccount].flatMap(([custodianAccountId, ids]) =>
            [...ids].map(brokerMachineId => ({ custodianAccountId, brokerMachineId })),
        );
        const prefetchedMachines = await readBrokerMachinesForReadinessInTx(tx, machineTargets);
        for (const { resource, group } of demands) {
            const machineKey = resource.brokerMachineId !== null && resource.brokerPoolId === null
                ? `${resource.custodianAccountId}\u0000${resource.brokerMachineId}`
                : null;
            const placement = await resolveTeamCredentialBrokerPlacementInTx(tx, {
                resource, presence: presenceByAccount.get(resource.custodianAccountId) ?? { state: 'unavailable' },
                requestKey: `credential-catalog\u0000${resource.id}`,
                ...(resource.brokerPoolId && poolSnapshots.has(`${resource.custodianAccountId}\u0000${resource.brokerPoolId}`)
                    ? { poolSnapshotForProjection: poolSnapshots.get(`${resource.custodianAccountId}\u0000${resource.brokerPoolId}`)! } : {}),
                ...(machineKey !== null ? { prefetchedBrokerMachine: prefetchedMachines.get(machineKey) ?? null } : {}),
            });
            if (placement.ok && placement.poolSnapshot && resource.brokerPoolId) {
                poolSnapshots.set(`${resource.custodianAccountId}\u0000${resource.brokerPoolId}`, placement.poolSnapshot);
            }
            const refusal: TeamCredentialResourceReadinessV1 | null = !placement.ok
                ? placement.error === 'update_required' ? { kind: 'update_required' }
                    : placement.error === 'resource_unavailable' ? { kind: 'resource_corrupt' }
                    : { kind: 'broker_unavailable', ...('refusalReason' in placement
                        && placement.refusalReason === 'broker_presence_unknown' ? { reason: 'projection_unavailable' as const } : {}) }
                : placement.broker === null && placement.candidateMachineIds.length === 0
                    ? { kind: 'broker_unavailable', ...(placement.poolSnapshot?.presenceState !== 'known'
                        ? { reason: 'projection_unavailable' as const } : {}) } : null;
            if (refusal) {
                for (const member of group) unavailable.set(member.id, refusal);
            } else if (placement.ok) {
                const machineIds = placement.candidateMachineIds.length > 0
                    ? placement.candidateMachineIds
                    : placement.broker ? [placement.broker.machineId] : [];
                for (const member of group) candidateMachineIds.set(member.id, machineIds);
            }
        }
    });
    return { unavailable, presenceByAccount, poolSnapshots, candidateMachineIds };
}

export async function projectTeamCredentialCatalogBrokerReadiness(app: Fastify, result: CatalogRead): Promise<TeamCredentialCatalogReadinessProjection> {
    const brokerReadiness = await readTeamCredentialBrokerReadiness(app,
        result.brokerReadinessRequests.map(request => request.resource), undefined,
        new Set(result.projectionRequests.filter(request => request.deliveryMode === 'direct').map(request => request.custodianAccountId)));
    const unavailable = new Map(brokerReadiness.unavailable);
    const observed = new Map<string, Pick<TeamCredentialResourceCatalogEntryV1, 'readiness' | 'recoveryAction' | 'sourcePresentation'>>();
    await Promise.all(result.brokerReadinessRequests.map(async request => {
        const { resource, credentialSource } = request;
        // Provider applications own their own model and connection observations. A read of one exact
        // resource without an application asks the connection itself (`observeSource`).
        // An unqualified Connected Account uses the same source observation as administration.
        if (!credentialSource) return;
        const { source } = credentialSource;
        if (request.hasCurrentDirectMaterial && source.kind !== 'provider_connection') return;
        const machineIds = brokerReadiness.candidateMachineIds.get(resource.id) ?? [];
        // Someone who holds the key can use it with every computer of its owner off.
        if (machineIds.length === 0 && !request.hasCurrentDirectMaterial) return;
        const [observations, presentations] = await Promise.all([
            readTeamCredentialBrokerSourceEligibility(app, {
                ...credentialSource, resourceId: resource.id, custodianAccountId: resource.custodianAccountId, machineIds,
            }),
            source.kind !== 'provider_connection' ? [] : Promise.all(machineIds.map(machineId =>
                readTeamCredentialProviderConnectionPresentation(app, { custodianAccountId: resource.custodianAccountId, machineId, source }))),
        ]);
        if (source.kind === 'provider_connection') {
            const decided = decideTeamCredentialBrokerSource(source, observations, presentations);
            // A question its owner's computer leaves open says nothing against the key this person already holds.
            const usable = decided.ready || request.hasCurrentDirectMaterial;
            const reason = decided.unavailableReason ?? (decided.unanswered ? 'projection_unavailable' as const : null);
            observed.set(resource.id, {
                sourcePresentation: decided.sourcePresentation ?? (usable && !decided.readiness ? { kind: 'provider', provider: null } : null),
                readiness: decided.readiness ?? (usable ? { kind: 'available' }
                    : { kind: 'broker_unavailable', ...(reason === null ? {} : { reason }) }),
                recoveryAction: decided.readiness ? 'source_owner_action' : usable ? null : 'retry',
            });
            return;
        }
        const refusal = projectTeamCredentialBrokerSourceRefusal(observations);
        if (refusal) unavailable.set(resource.id, refusal);
    }));
    const directResourceIds = new Set(result.brokerReadinessRequests.filter(request => request.hasCurrentDirectMaterial).map(request => request.resource.id));
    return {
        ...result,
        brokerReadiness,
        projectionRequests: result.projectionRequests.filter(request => request.deliveryMode !== 'brokered' || !unavailable.has(request.resourceId)),
        page: { ...result.page, resources: result.page.resources.map(resource => {
            const source = observed.get(resource.id);
            if (source) {
                // A working source never clears the allowance this person has used up.
                return source.readiness.kind === 'available' && resource.usageLimit
                    ? { ...resource, ...source, recoveryAction: 'retry' as const, readiness: { kind: 'limit_reached' as const,
                        metric: resource.usageLimit.metric, resetsAtUtc: resource.usageLimit.resetsAtUtc } }
                    : { ...resource, ...source };
            }
            const refusal = unavailable.get(resource.id);
            if (!refusal || resource.readiness.kind === 'source_unavailable') return resource;
            // An unavailable-only row keeps its configured choice for recovery.
            // When Direct remains ready, withdraw only the unavailable brokered
            // choice so resource-wide readiness cannot admit that route.
            const connectedServiceSelections = directResourceIds.has(resource.id)
                ? resource.connectedServiceSelections.filter(selection => selection.deliveryMode !== 'brokered')
                : resource.connectedServiceSelections;
            if (directResourceIds.has(resource.id)
                || (resource.readiness.kind !== 'available' && resource.readiness.kind !== 'broker_unavailable')) return { ...resource, connectedServiceSelections };
            if (refusal.kind === 'source_unavailable') return {
                ...resource, readiness: refusal, connectedServiceSelections: [], recoveryAction: 'source_owner_action' as const,
            };
            return { ...resource, readiness: refusal, connectedServiceSelections,
                recoveryAction: refusal.kind === 'update_required' ? 'update_required' as const
                    : refusal.kind === 'resource_corrupt'
                        || (refusal.kind === 'broker_unavailable' && refusal.reason === undefined)
                        ? 'source_owner_action' as const : 'retry' as const };
        }) },
    };
}
