import type { Machine } from '@/sync/domains/state/storageTypes';
import type { MachineReachabilityScope } from '@/sync/domains/machines/reachability/machineReachability';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent, captureServerProfileScopeResolver, getServerProfileById, readServerProfileHomeName } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { leafFolderName } from '@/utils/path/pathUtils';
import { resolveMachineSpawnReadiness } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';
import { createOrderedPresenceProjection, type PresenceInventoryReplacement } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { isMachineVisibleForLaunchSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { resolveExactServerScopedMachine, type MachineInventoryState } from '@/sync/domains/machines/resolveServerScopedMachines';
import { normalizeLocalPathForComparison } from '@/utils/path/resolvePathRelativeToRoot';
import { formatSessionPath } from '@/utils/sessions/formatPathRelativeToHome';
import { resolveMachineDisplayNames, type MachineNameSource } from '@/utils/sessions/machineDisplayNames';

import type {
    SessionServerStartDraftSeed,
    SessionServerStartDraftTarget,
} from './serverStartDraftComposer';

type Candidate = NonNullable<SessionServerStartDraftSeed['candidates']>[number];
type PlacementInventory = Omit<MachineInventoryState<Machine>, 'machineId'>;

/**
 * The candidate the working directory currently stands for: same Home and Machine as the chosen target, same
 * folder. A folder typed or browsed to that no candidate names selects none, while the chosen Machine and Home stay
 * the target; the checkout rows never claim a directory the reader moved away from.
 */
export function findSessionServerStartCandidateForDirectory(params: Readonly<{
    candidates: readonly Candidate[] | undefined;
    target: SessionServerStartDraftTarget;
    directory: string;
}>): number {
    const directory = normalizeLocalPathForComparison(params.directory);
    if (directory === null || params.candidates === undefined) return -1;
    return params.candidates.findIndex((candidate) => (
        candidate.serverId === params.target.serverId
        && candidate.machineId === params.target.machineId
        && normalizeLocalPathForComparison(candidate.rootPath) === directory
    ));
}

export type SessionPlacementCandidateRow = Readonly<{
    candidate: Candidate;
    /** The candidate's position in the list it came from; rows are ordered by availability. */
    index: number;
    title: string;
    subtitle: string | undefined;
    availability: 'available' | 'unknown' | 'unavailable';
}>;

/** The words the Machine picker uses, sharper where a Machine is gone. An unlisted Machine's own name says why. */
function placementUnavailableReason(readiness: ReturnType<typeof resolveMachineSpawnReadiness>['status']): string | null {
    switch (readiness) {
        case 'offline': return t('status.offline');
        case 'revoked': return t('machine.removedMachine');
        case 'replaced': return t('machine.replacedMachine');
        case 'missing': return null;
        default: return t('common.unavailable');
    }
}

/**
 * What the saved-project rows say, for every New Session entry: which project, then line 2 with a reason that
 * leads when it cannot start there, the Machine (named as a set, as Sessions and Search do) and its folder. Live
 * rows come first. Raw Machine and Home ids are never shown. A list that has not answered claims nothing.
 *
 * A checkout on a removed or replaced Machine is never a launch choice, for every consumer (owner ruling 11-08); an
 * offline one stays, ranked after the live ones. `activeMachines` therefore carries the Home's full records so a
 * removed Machine is known as removed. The candidate a draft already names (`currentIndex`) stays as its current,
 * unavailable value, so the draft's choice is never swapped silently.
 */
type PlacementRowsInput = PlacementInventory & Readonly<{
    candidates: readonly Candidate[];
    accountScope?: MachineReachabilityScope | null;
    nowMs?: number;
    currentIndex?: number;
}>;

export function presentSessionPlacementCandidates(params: PlacementRowsInput): readonly SessionPlacementCandidateRow[] {
    return createSessionPlacementCandidateRowsReader(params.candidates, () => params)(params.nowMs ?? Date.now());
}

export function readSessionPlacementMachineTargets(candidates: readonly Candidate[]) {
    const idsByHome = new Map<string, Set<string>>();
    for (const candidate of candidates) {
        let ids = idsByHome.get(candidate.serverId);
        if (!ids) idsByHome.set(candidate.serverId, ids = new Set());
        ids.add(candidate.machineId);
    }
    return [...idsByHome].map(([serverId, ids]) => ({ serverId, machineIds: [...ids] }));
}

type PlacementMachineFacts = Readonly<{
    machine: Machine | null;
    nameSource: MachineNameSource;
    visible: boolean;
    answered: boolean;
    homeDir: string | undefined;
    readiness: ReturnType<typeof resolveMachineSpawnReadiness>['status'];
}>;

export function createSessionPlacementCandidateRowsReader(
    candidates: readonly Candidate[], readInputs: () => PlacementRowsInput,
) {
    const targets = readSessionPlacementMachineTargets(candidates);
    let params: PlacementRowsInput;
    const homes = targets.map(({ serverId, machineIds }) => ({
        serverId,
        indexByMachineId: new Map(machineIds.map((id, index) => [id, index])),
        read: createOrderedPresenceProjection<PlacementMachineFacts>(
            () => machineIds.map(machineId => resolveExactServerScopedMachine({ ...params, machineId, serverId })),
            [],
            (machine, previous, nowMs, _resolveScopeId, changed, index) => {
                const machineId = machineIds[index]!;
                const readiness = resolveMachineSpawnReadiness({ machine, selectedMachineId: machineId,
                    scope: selectActiveServerAccountScopeForServer(params.accountScope ?? null, serverId), nowMs }).status;
                if (changed && previous?.machine === machine && previous.readiness === readiness) return previous;
                const status = params.machineListStatusByServerId?.[serverId];
                const settled = serverId === params.activeServerId || status === 'idle' || params.machineListByServerId[serverId] != null;
                return {
                    machine,
                    visible: machine === null || isMachineVisibleForLaunchSelection(machine),
                    answered: machine !== null || (settled && (status === undefined || status === 'idle')),
                    nameSource: machine ? { id: machine.id, metadata: machine.metadata, access: machine.access,
                        managedMachineRef: machine.managedMachineRef, availability: machine.availability } : { id: machineId, absence: 'unlisted' },
                    homeDir: machine?.metadata?.homeDir,
                    readiness,
                };
            }),
        facts: [] as readonly PlacementMachineFacts[],
    }));
    const byHome = new Map(homes.map(home => [home.serverId, home] as const));
    let rows: readonly SessionPlacementCandidateRow[] = [];
    return (nowMs: number, changed?: ReadonlySet<Machine>, _inputs?: readonly unknown[], replacement?: PresenceInventoryReplacement<Machine>) => {
        if (!changed) params = readInputs();
        const resolveScopeId = captureServerProfileScopeResolver();
        let updated = !changed;
        for (const home of homes) {
            if (replacement && !areServerProfileIdentifiersEquivalent(home.serverId, replacement.serverId, resolveScopeId)) continue;
            const facts = home.read(nowMs, changed, undefined, replacement);
            updated ||= home.facts !== facts;
            home.facts = facts;
        }
        if (!updated) return rows;
        const namesByHome = new Map<string, Map<string, MachineNameSource>>();
        const visible = candidates.flatMap((candidate, index) => {
            const home = byHome.get(candidate.serverId)!;
            const facts = home.facts[home.indexByMachineId.get(candidate.machineId)!]!;
            if (!facts.visible && index !== params.currentIndex) return [];
            let names = namesByHome.get(candidate.serverId);
            if (!names) namesByHome.set(candidate.serverId, names = new Map());
            names.set(candidate.machineId, facts.nameSource);
            return [{ candidate, index, facts }];
        });
        const names = new Map([...namesByHome].map(([serverId, sources]) =>
            [serverId, resolveMachineDisplayNames([...sources.values()])] as const));
        rows = visible.map(({ candidate, index, facts }) => {
            const { readiness, answered, homeDir } = facts;
            const availability = !answered || readiness === 'unknown' ? 'unknown' : readiness === 'ready' ? 'available' : 'unavailable';
            const profile = homes.length > 1 ? getServerProfileById(candidate.serverId) : null;
            const subtitle = [
                availability === 'unavailable' ? placementUnavailableReason(readiness) : null,
                answered ? names.get(candidate.serverId)?.get(candidate.machineId) ?? null : null,
                formatSessionPath(candidate.rootPath, homeDir),
                profile ? readServerProfileHomeName(profile) : null,
            ].filter(Boolean).join(' · ');
            return {
                rank: availability === 'available' ? 0 : availability === 'unknown' ? 1 : readiness === 'offline' ? 2 : 3,
                row: {
                    candidate,
                    index,
                    title: candidate.label ?? leafFolderName(candidate.rootPath) ?? candidate.rootPath,
                    subtitle: subtitle || undefined,
                    availability,
                } satisfies SessionPlacementCandidateRow,
            };
        }).sort((left, right) => left.rank - right.rank).map(entry => entry.row);
        return rows;
    };
}
