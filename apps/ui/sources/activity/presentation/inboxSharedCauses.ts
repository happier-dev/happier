import type { SessionActivityAttention } from '@/activity/attention/activityAttentionTypes';
import type { InboxItem } from '@/components/inbox/inboxItems';
import type { InboxWorkGroup } from '@/activity/presentation/buildInboxWorkGroups';
import type { InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { sessionWorkStalledFromStatus } from '@/components/work/status/sessionWorkStatusFacts';
import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionListPresentationOwnerMetadataField } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';

type AffectedStanding = 'waiting' | 'resumed' | 'stopped' | 'needs_you' | 'unknown';
type AffectedSession = Readonly<{
    itemKey: string;
    address: Extract<InboxItemFocus, { kind: 'session' }>;
    titleSource: SessionAddress;
    standing: AffectedStanding;
}>;
/** One computer that went away under several workers. */
export type InboxMachineCause = Readonly<{
    kind: 'machine';
    machineId: string;
    key: string;
    serverId: string;
    sinceMs: number | null;
    standing: 'blocked' | 'repaired';
    repairedAtMs: number | null;
    /** All of the viewer's Sessions on it, and those that had nothing under way when it went away. */
    workerCount: number;
    idle: readonly SessionAddress[];
    affected: readonly AffectedSession[];
}>;
/** One signed-out connected account that ended the latest Turn of several Sessions. */
export type InboxAccountCause = Readonly<{
    kind: 'account';
    key: string;
    serverId: string;
    /** Qualified service key. */
    serviceId: string;
    profileId: string;
    sinceMs: number;
    affected: readonly (AffectedSession & Readonly<{
        /** The Turn the sign-in ended, and the pool this Session draws the account from. */
        turnId: string;
        groupId: string | null;
        /** Whether that is still its latest Turn: it goes on only with the account, whatever else it asks for. */
        held: boolean;
    }>)[];
}>;
export type InboxSharedCause = InboxMachineCause | InboxAccountCause;

type Worker = Readonly<{
    address: SessionAddress;
    candidate: SessionActivityAttention;
    turnId: string | null;
    inTurn: boolean;
    stalled: boolean;
}>;
type MachineWorkers = {
    key: string;
    serverId: string;
    machineId: string;
    workers: Worker[];
};
export type InboxMachinePresence = Readonly<{
    standing: 'online' | 'offline';
    sinceMs: number | null;
    onlineAtMs: number | null;
}>;
type ShownOutage = Readonly<{
    row: InboxMachineCause;
    interrupted: ReadonlyMap<string, string>;
}>;
export type InboxSharedCauseProjection = Readonly<{
    rows: readonly InboxMachineCause[];
    outages: ReadonlyMap<string, ShownOutage>;
}>;
export const EMPTY_INBOX_SHARED_CAUSES: InboxSharedCauseProjection = { rows: Object.freeze([]), outages: new Map() };

/** The Home Account a candidate belongs to, while the viewer owns the Session and still has it open. */
export function readOwnedSessionScope({ address, session }: SessionActivityAttention,
    audience: ReadonlyMap<string, ServerAccountScope>): ServerAccountScope | null {
    if (!address || session.archivedAt != null || !isSessionAccessOwner(session.access, session.accessLevel)) return null;
    const scope = audience.get(address.serverId);
    return scope && (!session.ownerAccountId || session.ownerAccountId === scope.accountId) ? scope : null;
}

/** The viewer's workers by Machine, and which ones were interrupted, their Machine readable yet or not. */
export function collectInboxMachineWorkers(
    candidates: readonly SessionActivityAttention[],
    audience: ReadonlyMap<string, ServerAccountScope>,
): Readonly<{ groups: readonly MachineWorkers[]; interrupted: readonly SessionAddress[] }> {
    const groups = new Map<string, MachineWorkers>();
    const interrupted: SessionAddress[] = [];
    for (const candidate of candidates) {
        const { address, presentationSource, session } = candidate;
        const scope = readOwnedSessionScope(candidate, audience);
        if (!address || !scope || !readSessionManagerSessionIdV1(presentationSource?.relations ?? session)) continue;
        if ((presentationSource?.baseSession?.runtimePlacement ?? session.runtimePlacement)?.kind === 'home') continue;
        const turn = presentationSource?.lifecycle ?? session;
        const inTurn = turn.latestTurnStatus === 'in_progress';
        const stalled = inTurn && sessionWorkStalledFromStatus(turn, { awareness: candidate.awareness });
        if (stalled) interrupted.push(address);
        const machineId = (presentationSource
            ? readSessionListPresentationOwnerMetadataField(presentationSource, 'machineId')
            : 'agentState' in session ? readSessionOwnerMetadataView(session)?.machineId : null)?.trim();
        if (!machineId) continue;
        const key = serverAccountScopedResourceKey(scope, 'machine', machineId);
        let group = groups.get(key);
        if (!group) {
            group = { key, serverId: address.serverId, machineId, workers: [] };
            groups.set(key, group);
        }
        group.workers.push({ address, candidate, turnId: turn.latestTurnId ?? null, inTurn, stalled });
    }
    return { groups: [...groups.values()], interrupted };
}

export function hasIndependentRequest(worker: Pick<Worker, 'candidate'>): boolean {
    return worker.candidate.personalAttention.reasons.some(reason => reason === 'permission_required' || reason === 'user_action_required');
}

function workerStanding(worker: Worker, interruptedTurn: string, blocked: boolean,
    outageAtMs: number | null, repairedAtMs: number | null, previous: AffectedStanding | undefined): AffectedStanding {
    const { session, presentationSource } = worker.candidate;
    if (previous === 'stopped') return 'stopped';
    const turn = presentationSource?.lifecycle ?? session;
    const sameTurn = turn.latestTurnId === interruptedTurn;
    if (sameTurn && (turn.latestTurnStatus === 'cancelled' || turn.latestTurnStatus === 'failed')) return 'stopped';
    if (hasIndependentRequest(worker)) return 'needs_you';
    if (blocked) return sameTurn && worker.stalled ? 'waiting' : 'unknown';
    if (previous === 'resumed' && sameTurn) return 'resumed';
    if (!sameTurn) return 'unknown';
    // A waking Machine's Session often ends its turn at Home before the Machine itself is announced as back.
    if (outageAtMs !== null && turn.latestTurnStatus === 'completed' && (turn.latestTurnStatusObservedAt ?? 0) > outageAtMs) return 'resumed';
    if (repairedAtMs === null) return 'unknown';
    const input = session.latestTurnAuthorityInput;
    const hydratedInput = presentationSource?.baseSession?.latestTurnAuthorityInput;
    if ((input?.turnId === interruptedTurn && input.observedAt > repairedAtMs)
        || (hydratedInput?.turnId === interruptedTurn && hydratedInput.observedAt > repairedAtMs)) return 'resumed';
    return 'unknown';
}

export function projectInboxSharedCauses(
    groups: readonly MachineWorkers[],
    presence: readonly (InboxMachinePresence | null)[],
    items: readonly InboxItem[],
    previous: InboxSharedCauseProjection,
): InboxSharedCauseProjection {
    const itemKeyBySession = new Map<string, string>();
    for (const item of items) {
        if (item.focus.kind === 'session' && item.view === 'needs_you') {
            itemKeyBySession.set(sessionAddressKey({ serverId: item.focus.serverId, sessionId: item.focus.id }), item.key);
        }
    }
    const outages = new Map<string, ShownOutage>();
    const rows: InboxMachineCause[] = [];
    groups.forEach(({ key, serverId, machineId, workers }, index) => {
        const machine = presence[index];
        if (!machine) return;
        const before = previous.outages.get(key);
        if (machine.standing === 'online' && !before) return;
        const blocked = machine.standing === 'offline';
        const sameOutage = before && (!blocked || before.row.standing === 'blocked');
        let interrupted = before?.interrupted ?? new Map<string, string>();
        if (blocked) {
            const stalled = new Map(sameOutage ? before.interrupted : undefined);
            for (const worker of workers) {
                const addressKey = sessionAddressKey(worker.address);
                // Home says at once that a Machine dropped again; its Sessions read as connected a while longer. One still in
                // the Turn it was cut off in is held up either way.
                const heldAgain = worker.inTurn && before?.interrupted.get(addressKey) === worker.turnId;
                if (worker.turnId && (worker.stalled || heldAgain) && !stalled.has(addressKey)) stalled.set(addressKey, worker.turnId);
            }
            if (stalled.size < 2) return;
            interrupted = stalled;
        }
        const repairedAtMs = blocked ? null : before?.row.repairedAtMs ?? machine.onlineAtMs;
        const priorStanding = new Map(sameOutage ? before.row.affected.map(entry =>
            [sessionAddressKey({ serverId, sessionId: entry.address.id }), entry.standing] as const) : []);
        const sinceMs = sameOutage ? before.row.sinceMs : machine.sinceMs;
        const idle: SessionAddress[] = [];
        const byWorker = new Map<string, AffectedSession>();
        for (const worker of workers) {
            const addressKey = sessionAddressKey(worker.address);
            const turnId = interrupted.get(addressKey);
            if (!turnId) {
                if (worker.candidate.awareness.operational.primary === 'ready' || !worker.turnId
                    && !hasIndependentRequest(worker)) idle.push(worker.address);
                continue;
            }
            byWorker.set(addressKey, {
                itemKey: itemKeyBySession.get(addressKey) ?? addressKey,
                address: { kind: 'session' as const, serverId, id: worker.address.sessionId },
                titleSource: worker.address,
                standing: workerStanding(worker, turnId, blocked, sinceMs ?? repairedAtMs, repairedAtMs, priorStanding.get(addressKey)),
            });
        }
        // The order of the interruption, so nobody moves while the Machine comes back.
        const affected = [...interrupted.keys()].flatMap(addressKey => byWorker.get(addressKey) ?? []);
        if (!affected.length) return;
        const row = { key, kind: 'machine' as const, serverId, machineId, sinceMs,
            standing: blocked ? 'blocked' as const : 'repaired' as const, repairedAtMs,
            workerCount: workers.length, idle, affected };
        outages.set(key, { row, interrupted });
        rows.push(row);
    });
    return { rows: retainKeyedRows(previous.rows, rows, row => row.key), outages };
}

/** A cause's row already says what each Session it holds up does, so none of them reads as stalled or failed a second time. */
export function withoutCausedStalls(items: readonly InboxItem[], workGroups: readonly InboxWorkGroup[], causes: readonly InboxSharedCause[]): readonly InboxItem[] {
    if (causes.length === 0) return items;
    const affected = new Set(causes.flatMap(cause => cause.affected.map(({ address }) =>
        sessionAddressKey({ serverId: address.serverId, sessionId: address.id }))));
    const caused = new Set(workGroups.flatMap(group => group.items.flatMap(item => item.kind === 'stalled' && item.session.serverId
        && affected.has(sessionAddressKey({ serverId: item.session.serverId, sessionId: item.session.id })) ? [item.key] : [])));
    const signedOut = new Set(causes.flatMap(cause => cause.kind === 'account' ? cause.affected.flatMap(session =>
        session.held ? [session.itemKey] : []) : []));
    for (const item of items) {
        // A request of its own is a type of its own; only the failure itself is said by the account's row.
        if (item.focus.kind === 'session' && item.type === 'update'
            && signedOut.has(sessionAddressKey({ serverId: item.focus.serverId, sessionId: item.focus.id }))) caused.add(item.key);
    }
    return caused.size === 0 ? items : items.filter(item => !caused.has(item.key));
}
