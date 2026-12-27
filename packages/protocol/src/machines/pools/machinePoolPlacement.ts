import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

import { sameScmHostingRepositoryIdentity, type ScmHostingRepositoryIdentityV1 } from '../../scm/hostingRepositoryIdentity.js';
import type { WorkspaceRefV1 } from '../../workspaces/workspaceRefV1.js';

import { isMachinePoolPresetMemberV1, type MachinePoolMemberStateV1, type MachinePoolMemberV1, type MachinePoolPlacementPurposeV1, type MachinePoolRoutingV1 } from './v1.js';

/** Derive advisory locality from already opened workspace entries; admission remains server-owned. */
export function deriveLocalRepositoryMachineIdsForRepositoryV1(
    workspaces: readonly Readonly<Pick<WorkspaceRefV1, 'machineId' | 'repositoryIdentity'>>[],
    repository: ScmHostingRepositoryIdentityV1,
): string[] {
    const machineIds = new Set<string>();
    for (const workspace of workspaces) {
        if (workspace.machineId !== undefined && sameScmHostingRepositoryIdentity(workspace.repositoryIdentity, repository)) {
            machineIds.add(workspace.machineId);
        }
    }
    return [...machineIds];
}

/** Saved membership; current presence and worker observations are separate, ephemeral facts. */
export interface MachinePoolSelectableMemberV1 {
    machineId: string;
    priorityTier: number;
    enabled: boolean;
    /** Set for a computer the Pool started from a saved setup. */
    presetId?: string;
}

export interface MachinePoolSelectionV1 {
    machineId: string;
    priorityTier: number;
}

/** Every computer a Pool has now: its own Machines and those it started from saved setups. */
export function machinePoolComputersV1(members: readonly MachinePoolMemberV1[]):
    Array<MachinePoolSelectableMemberV1 & Readonly<{ state: MachinePoolMemberStateV1 }>> {
    return members.flatMap((member) => isMachinePoolPresetMemberV1(member)
        ? member.machines.map(({ machineId, state }) => ({ machineId, state,
            priorityTier: member.priorityTier, enabled: member.enabled, presetId: member.presetId }))
        : [member]);
}

/** Tiers in order; inside a tier the person's own Machines come before computers started from a setup. */
export function machinePoolMembersByTier<T extends MachinePoolSelectableMemberV1>(members: readonly T[]): T[][] {
    const tiers = new Map<number, T[]>();
    for (const member of members) {
        const order = member.priorityTier * 2 + (member.presetId === undefined ? 0 : 1);
        const tier = tiers.get(order);
        if (tier) tier.push(member);
        else tiers.set(order, [member]);
    }
    return [...tiers].sort(([left], [right]) => left - right).map(([, tier]) => tier);
}

/** Advisory target facts. Eligibility includes capability/access/policy, never current fullness. */
export type MachinePoolWorkerObservationV1 = Readonly<{
    eligible: boolean;
    canStartNow?: boolean;
    load: Readonly<{
        state: 'known';
        running: number;
        queued?: number;
    }> | Readonly<{ state: 'unknown' }>;
    observedMemory?: Readonly<{
        totalBytes: number;
        availableBytes: number;
    }>;
}>;

const MEMORY_HEADROOM_BUCKET_BYTES = 256 * 1024 * 1024;
const MEMORY_HEADROOM_RATIO_BUCKETS = 20; // 5% buckets

function sanitizeObservedMemory(
    memory: MachinePoolWorkerObservationV1['observedMemory'],
): Readonly<{ totalBytes: number; availableBytes: number }> | undefined {
    if (!memory) return undefined;
    if (!Number.isFinite(memory.totalBytes) || !Number.isFinite(memory.availableBytes)) return undefined;
    if (memory.totalBytes < 0 || memory.availableBytes < 0) return undefined;
    return memory;
}

function memoryHeadroomBuckets(memory: Readonly<{ totalBytes: number; availableBytes: number }>): readonly [number, number] {
    const bytesBucket = Math.floor(Math.max(0, memory.availableBytes) / MEMORY_HEADROOM_BUCKET_BYTES);
    const ratioBucket = memory.totalBytes > 0
        ? Math.floor((Math.max(0, Math.min(memory.availableBytes, memory.totalBytes)) / memory.totalBytes) * MEMORY_HEADROOM_RATIO_BUCKETS)
        : 0;
    return [bytesBucket, ratioBucket];
}

/**
 * One pure placement owner. With room, the smallest eligible tier wins. Sessions prefer a computer that
 * already has the repository, then the least or (fill_first) most Sessions. In a full Pool, fewer
 * Sessions take precedence across all running computers and repository locality breaks ties.
 * The final tie-break is the SHA-256 order of
 * the JSON tuple [requestKey, machineId]. Worker placement prefers confirmed immediate admission,
 * then lowest known total depth (running + queued; highest among the ready ones for fill_first), then coarse memory
 * headroom buckets when all tied candidates report memory, then deterministic SHA-256 tiebreak.
 * Unknown load remains eligible only when no known-load candidate exists in that tier. No
 * admission, wake, reservation or persisted decision happens here; the exact target revalidates.
 */
export function selectMachinePoolCandidate(input: Readonly<{
    members: readonly Readonly<MachinePoolSelectableMemberV1>[];
    availableMachineIds: ReadonlySet<string>;
    requestKey: string;
    purpose: MachinePoolPlacementPurposeV1;
    observations?: ReadonlyMap<string, MachinePoolWorkerObservationV1>;
    repositoryPresentMachineIds?: ReadonlySet<string>;
    /** Active Sessions per Machine; a Machine without an entry has none. */
    sessionCounts?: ReadonlyMap<string, number>;
    routing?: MachinePoolRoutingV1;
    overfull?: boolean;
}>): MachinePoolSelectionV1 | null {
    const overfull = input.purpose === 'session' && input.overfull === true;
    const fillFirst = !overfull && input.routing === 'fill_first';
    const eligible = input.members.filter((member) => member.enabled
        && input.availableMachineIds.has(member.machineId)
        && (input.purpose === 'session' || input.observations?.get(member.machineId)?.eligible === true));
    let candidates = overfull ? eligible : machinePoolMembersByTier(eligible)[0];
    if (!candidates?.length) return null;
    if (input.purpose === 'session') {
        const preferRepository = (members: typeof eligible) => {
            const present = members.filter((member) => input.repositoryPresentMachineIds?.has(member.machineId));
            return present.length > 0 ? present : members;
        };
        if (!overfull) candidates = preferRepository(candidates);
        const counts = input.sessionCounts;
        if (counts) {
            const values = candidates.map((member) => counts.get(member.machineId) ?? 0);
            const target = values.reduce((best, value) => fillFirst ? Math.max(best, value) : Math.min(best, value));
            candidates = candidates.filter((_, index) => values[index] === target);
        }
        if (overfull) candidates = preferRepository(candidates);
    } else {
        const ready = candidates.filter((member) => input.observations?.get(member.machineId)?.canStartNow === true);
        if (ready.length > 0) candidates = ready;
        const known = candidates.flatMap((member) => {
            const observation = input.observations?.get(member.machineId);
            const load = observation?.load;
            if (load?.state !== 'known') return [];
            if (!Number.isFinite(load.running)) return [];
            if (load.queued !== undefined && !Number.isFinite(load.queued)) return [];
            const running = Math.max(0, load.running);
            const queued = Math.max(0, load.queued ?? 0);
            const depth = running + queued;
            const observedMemory = sanitizeObservedMemory(observation?.observedMemory);
            return [{ member, depth, observedMemory }];
        });
        if (known.length > 0) {
            const pick = fillFirst && ready.length > 0 ? Math.max : Math.min;
            const targetDepth = known.reduce((best, candidate) => pick(best, candidate.depth), known[0]!.depth);
            let ranked = known.filter((candidate) => candidate.depth === targetDepth);
            if (ranked.length > 1 && ranked.every((candidate) => candidate.observedMemory !== undefined)) {
                let bestBytes = -1;
                let bestRatio = -1;
                for (const candidate of ranked) {
                    const [bytesBucket, ratioBucket] = memoryHeadroomBuckets(candidate.observedMemory!);
                    if (bytesBucket > bestBytes || (bytesBucket === bestBytes && ratioBucket > bestRatio)) {
                        bestBytes = bytesBucket;
                        bestRatio = ratioBucket;
                    }
                }
                ranked = ranked.filter((candidate) => {
                    const [bytesBucket, ratioBucket] = memoryHeadroomBuckets(candidate.observedMemory!);
                    return bytesBucket === bestBytes && ratioBucket === bestRatio;
                });
            }
            candidates = ranked.map((candidate) => candidate.member);
        }
    }

    let selected: Readonly<MachinePoolSelectableMemberV1> | null = null;
    let selectedOrder = '';
    for (const member of candidates) {
        const order = bytesToHex(sha256(utf8ToBytes(JSON.stringify([input.requestKey, member.machineId]))));
        if (selected === null || order < selectedOrder || (order === selectedOrder && member.machineId < selected.machineId)) {
            selected = member;
            selectedOrder = order;
        }
    }
    return selected === null ? null : { machineId: selected.machineId, priorityTier: selected.priorityTier };
}
