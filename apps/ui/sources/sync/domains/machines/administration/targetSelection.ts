import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import {
    MachineAdministrationTargetV1Schema,
    type MachineAdministrationTargetV1,
} from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import type { MachineInventoryReadStatus, ServerMachineInventorySnapshotV1 } from '../machineInventorySnapshots';
import { isFleetMemberCurrent } from './fleetUnion';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

type MachineAdministrationRouteParamV1 = string | readonly string[] | undefined;

export type MachineAdministrationTargetRouteParamsV1 = Readonly<{
    serverIdentityId?: MachineAdministrationRouteParamV1;
    machineId?: MachineAdministrationRouteParamV1;
}>;

function readSingleRouteParam(value: MachineAdministrationRouteParamV1): string | null {
    if (Array.isArray(value)) {
        return value.length === 1 ? readSingleRouteParam(value[0]) : null;
    }
    return typeof value === 'string' ? value : null;
}

/**
 * Admits only the complete Account-portable Administration identity from a
 * route handoff. A machine id by itself can collide across servers and never
 * carries selection authority.
 */
export function readMachineAdministrationTargetRouteParams(
    params: MachineAdministrationTargetRouteParamsV1,
): MachineAdministrationTargetV1 | null {
    const parsed = MachineAdministrationTargetV1Schema.safeParse({
        serverIdentityId: readSingleRouteParam(params.serverIdentityId),
        machineId: readSingleRouteParam(params.machineId),
    });
    return parsed.success ? Object.freeze(parsed.data) : null;
}

export function buildMachineAdministrationTargetRouteParams(
    target: MachineAdministrationTargetV1,
): Readonly<{ serverIdentityId: string; machineId: string }> {
    return Object.freeze({
        serverIdentityId: target.serverIdentityId,
        machineId: target.machineId,
    });
}

export type MachineAdministrationCandidateAvailabilityV1 =
    | 'online'
    | 'offline'
    | 'unknown'
    | 'locked'
    | 'missing'
    | 'replaced'
    | 'revoked';

export type MachineAdministrationCandidateV1 = Readonly<{
    target: MachineAdministrationTargetV1;
    displayName: string;
    /** `displayName` in its two parts: the Machine's own name and the suffix that tells it apart from a same-named one. */
    displayNameParts?: Readonly<{ name: string; hint: string | null }>;
    serverLabel: string;
    availability: MachineAdministrationCandidateAvailabilityV1;
    observation: 'live' | 'stale';
    observedAt: number | null;
    replacementTarget?: MachineAdministrationTargetV1;
}>;

export type MachineAdministrationTargetStateV1 =
    | Readonly<{ kind: 'unselected'; candidates: readonly MachineAdministrationCandidateV1[] }>
    | Readonly<{ kind: 'online'; target: MachineAdministrationTargetV1; machine: MachineAdministrationCandidateV1 }>
    | Readonly<{ kind: 'offline'; target: MachineAdministrationTargetV1; snapshot: MachineAdministrationCandidateV1 }>
    | Readonly<{ kind: 'locked'; target: MachineAdministrationTargetV1; snapshot: MachineAdministrationCandidateV1 }>
    | Readonly<{
        kind: 'missing';
        target: MachineAdministrationTargetV1;
        snapshot: MachineAdministrationCandidateV1 | null;
        /**
         * `false` when there is no settled list from the target's Home:
         * the machine is absent from what is known, not known to be gone. Absent when
         * the Home's list was read. Either way the target stays unusable (fail closed).
         */
        inventoryKnown?: false;
        inventoryStatus?: Exclude<MachineInventoryReadStatus, 'idle'>;
    }>
    | Readonly<{
        kind: 'replaced';
        target: MachineAdministrationTargetV1;
        snapshot: MachineAdministrationCandidateV1;
        replacementTarget?: MachineAdministrationTargetV1;
    }>
    | Readonly<{ kind: 'revoked'; target: MachineAdministrationTargetV1; snapshot: MachineAdministrationCandidateV1 }>;

/**
 * Explicit changes may only name a currently live executable candidate.
 * Tombstones remain displayable through the selected target state, but they
 * can never be promoted into a new persisted authority.
 */
export function isMachineAdministrationCandidateSelectable(
    candidate: MachineAdministrationCandidateV1,
): boolean {
    return isFleetMemberCurrent(candidate);
}

/**
 * Which candidates an explicit choice may name. `live` (the default) admits only a live online
 * machine. `lastKnown` is for consumers that show a machine's last known state and disable its
 * operations while it is away: they may also choose an offline machine, never a locked one.
 */
export type MachineAdministrationExplicitSelectionPolicy = 'live' | 'lastKnown';

export function isMachineAdministrationCandidateExplicitlySelectable(
    candidate: MachineAdministrationCandidateV1,
    policy: MachineAdministrationExplicitSelectionPolicy,
): boolean {
    if (isMachineAdministrationCandidateSelectable(candidate)) return true;
    return policy === 'lastKnown' && (candidate.availability === 'online' || candidate.availability === 'offline');
}

export function machineAdministrationTargetKey(target: MachineAdministrationTargetV1): string {
    return JSON.stringify([target.serverIdentityId, target.machineId]);
}

export function machineAdministrationTargetsEqual(
    left: MachineAdministrationTargetV1,
    right: MachineAdministrationTargetV1,
): boolean {
    return left.serverIdentityId === right.serverIdentityId && left.machineId === right.machineId;
}

/**
 * The name a person gave the machine, or null when the inventory only knows its id (the candidate
 * projection falls back to the id). Presentation says "Unnamed machine" instead of an opaque id.
 */
export function readMachineAdministrationCandidateName(candidate: MachineAdministrationCandidateV1): string | null {
    const name = candidate.displayName.trim();
    return name && name !== candidate.target.machineId ? name : null;
}

/**
 * How the picker names the machine and server a target points at.
 *
 * A confirmation for an irreversible machine-scoped change must say which
 * machine and which server it lands on: the same wording against a different
 * selection is a different action. The candidate inventory owns those labels,
 * so callers reuse them instead of inventing a second naming rule. A target
 * that is no longer in the inventory still resolves its Home through the Home label owner.
 */
export function resolveMachineAdministrationTargetLabel(params: Readonly<{
    target: MachineAdministrationTargetV1 | null;
    candidates: readonly MachineAdministrationCandidateV1[];
}>): Readonly<{ machine: string; machineParts: Readonly<{ name: string; hint: string | null }>; server: string }> | null {
    const target = params.target;
    if (!target) return null;
    const candidate = params.candidates.find((entry) => (
        machineAdministrationTargetsEqual(entry.target, target)
    )) ?? null;
    const machine = candidate?.displayName ?? getMachineDisplayName({ id: target.machineId, absence: 'unlisted' });
    return Object.freeze({
        machine,
        machineParts: candidate?.displayNameParts ?? { name: machine, hint: null },
        server: candidate?.serverLabel ?? resolveHomeDisplayLabel(getServerProfileById(target.serverIdentityId), target.serverIdentityId),
    });
}

function compareCandidates(left: MachineAdministrationCandidateV1, right: MachineAdministrationCandidateV1): number {
    const serverOrder = left.target.serverIdentityId.localeCompare(right.target.serverIdentityId);
    return serverOrder !== 0 ? serverOrder : left.target.machineId.localeCompare(right.target.machineId);
}

/**
 * Whether every Home that can supply machines has answered, so a sole live machine is really the only one.
 * A Home this device never identified has no sign-in here (credentials are keyed by identity) and can
 * supply none, so it does not hold the decision open.
 */
export function areMachineAdministrationInventoriesKnown(snapshots: readonly ServerMachineInventorySnapshotV1[]): boolean {
    return snapshots.every((snapshot) => snapshot.kind === 'resolved' || snapshot.kind === 'missingIdentity');
}

/** Domain eligibility and preference for automatic selection; named targets remain authoritative. */
export type MachineAdministrationAutomaticSelectionPolicy = Readonly<{
    isEligible: (candidate: MachineAdministrationCandidateV1) => boolean;
    compare: (left: MachineAdministrationCandidateV1, right: MachineAdministrationCandidateV1) => number;
}>;

/**
 * Administration's initial target decision. Ordinary scopes start on the sole
 * live online candidate: machines that are away cannot run anything, so they
 * leave no choice to make yet (two live machines still ask). A stored target
 * remains authoritative while unavailable.
 */
export function resolveMachineAdministrationTargetState(params: Readonly<{
    storedTarget: MachineAdministrationTargetV1 | null;
    candidates: readonly MachineAdministrationCandidateV1[];
    allowSoleCandidate?: boolean;
    canAutomaticallySelect?: (target: MachineAdministrationTargetV1) => boolean;
    /** Choose the preferred eligible live candidate instead of requiring a sole live candidate. */
    automaticSelection?: MachineAdministrationAutomaticSelectionPolicy;
    /** Whether a Home's machine list has been read and is current; without it no Home counts as read. */
    isInventoryKnown?: (serverIdentityId: string) => boolean;
    readInventoryStatus?: (serverIdentityId: string) => MachineInventoryReadStatus | undefined;
}>): MachineAdministrationTargetStateV1 {
    const candidates = [...params.candidates].sort(compareCandidates);
    if (params.storedTarget === null) {
        const automaticSelection = params.automaticSelection;
        const live = candidates.filter((candidate) => isMachineAdministrationCandidateSelectable(candidate)
            && (params.canAutomaticallySelect?.(candidate.target) ?? true)
            && (!automaticSelection || automaticSelection.isEligible(candidate)));
        if (automaticSelection) live.sort((left, right) => automaticSelection.compare(left, right) || compareCandidates(left, right));
        const only = live[0];
        if (params.allowSoleCandidate === false || (!automaticSelection && live.length !== 1) || !only) {
            return Object.freeze({ kind: 'unselected', candidates: Object.freeze(candidates) });
        }
        return projectCandidateState(only.target, only);
    }

    const selected = candidates.find((candidate) => (
        machineAdministrationTargetsEqual(candidate.target, params.storedTarget!)
    ));
    if (!selected) {
        // A saved machine is "gone" only when its Home's settled list lacks it; unread is not removed.
        const inventoryStatus = params.readInventoryStatus?.(params.storedTarget.serverIdentityId);
        const inventoryKnown = inventoryStatus === undefined
            ? params.isInventoryKnown?.(params.storedTarget.serverIdentityId) ?? false
            : inventoryStatus === 'idle';
        return Object.freeze({
            kind: 'missing',
            target: params.storedTarget,
            snapshot: null,
            ...(inventoryKnown ? {} : { inventoryKnown: false as const }),
            ...(inventoryStatus !== undefined && inventoryStatus !== 'idle' ? { inventoryStatus } : {}),
        });
    }
    return projectCandidateState(params.storedTarget, selected);
}

function projectCandidateState(
    target: MachineAdministrationTargetV1,
    candidate: MachineAdministrationCandidateV1,
): MachineAdministrationTargetStateV1 {
    if (candidate.observation === 'stale' && candidate.availability === 'online') {
        return Object.freeze({ kind: 'offline', target, snapshot: candidate });
    }
    switch (candidate.availability) {
        case 'online':
            return Object.freeze({ kind: 'online', target, machine: candidate });
        case 'offline':
            return Object.freeze({ kind: 'offline', target, snapshot: candidate });
        case 'unknown':
            return Object.freeze({ kind: 'missing', target, snapshot: candidate, inventoryKnown: false });
        case 'locked':
            return Object.freeze({ kind: 'locked', target, snapshot: candidate });
        case 'missing':
            return Object.freeze({ kind: 'missing', target, snapshot: candidate });
        case 'replaced':
            return Object.freeze({
                kind: 'replaced',
                target,
                snapshot: candidate,
                ...(candidate.replacementTarget ? { replacementTarget: candidate.replacementTarget } : {}),
            });
        case 'revoked':
            return Object.freeze({ kind: 'revoked', target, snapshot: candidate });
    }
}

/**
 * What a page scoped to one Machine still needs before it can act, from this selection alone: nothing (a target is
 * chosen; its own state says whether it can run), the Home's list (still loading), a first Machine (the settled list is
 * empty), a choice (the list has Machines but none is chosen), or the list's typed refusal.
 */
export type MachineAdministrationTargetNeedV1 =
    | Readonly<{ kind: 'selected' }>
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'noMachine' }>
    | Readonly<{ kind: 'choose' }>
    | Readonly<{ kind: 'refused'; status: Exclude<MachineInventoryReadStatus, 'idle' | 'loading'> }>;

export function readMachineAdministrationTargetNeed(
    selection: Readonly<{ state: MachineAdministrationTargetStateV1; candidates: readonly MachineAdministrationCandidateV1[];
        inventoryStatus?: MachineInventoryReadStatus }>,
): MachineAdministrationTargetNeedV1 {
    if (selection.state.kind !== 'unselected') return { kind: 'selected' };
    const status = selection.inventoryStatus ?? 'loading';
    if (status === 'loading') return { kind: 'loading' };
    if (status !== 'idle') return { kind: 'refused', status };
    return selection.candidates.length === 0 ? { kind: 'noMachine' } : { kind: 'choose' };
}
