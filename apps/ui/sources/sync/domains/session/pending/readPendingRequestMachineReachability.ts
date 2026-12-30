import { resolveCanonicalMachineId } from '@happier-dev/protocol/machines/identity/canonicalMachineId';

import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';
import type { SessionMachineReachability } from '@/sync/domains/machines/reachability/resolveSessionMachineReachability';
import type { StorageState } from '@/sync/store/types';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { isSessionStoppedOrArchived } from '@/sync/domains/session/control/sessionStopHold';
import { resolveSessionMachinesForServerId } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { readSessionListRenderableOwnerMetadataView, type SessionPresentationRecord } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';

export function hasPendingRequestMachineReachability(session: SessionPresentationRecord): boolean {
    const reasons = session.viewer?.attention.reasons;
    return session.active === false
        && (reasons?.includes('permission_required') === true || reasons?.includes('user_action_required') === true)
        && !isSessionStoppedOrArchived(session);
}

/** Reachability for the exact Home's current request projection. The Home owns Inbox admission. */
export function readPendingRequestMachineReachability(
    state: Pick<StorageState, 'machines'> & Partial<Pick<StorageState, 'machineListByServerId' | 'machineRecordsByServerId' | 'machineListStatusByServerId'>>,
    session: SessionPresentationRecord,
    serverId: string | null | undefined,
    scope: ServerAccountScope | null | undefined,
    nowMs?: number,
): SessionMachineReachability | undefined {
    if (!serverId || !hasPendingRequestMachineReachability(session)) return undefined;
    const metadata = 'agentState' in session ? readSessionOwnerMetadataView(session) : readSessionListRenderableOwnerMetadataView(session);
    const machineId = resolveSessionMachineId(metadata);
    if (!machineId) return 'unknown';
    const retained = resolveServerScopedMachine(state, serverId, machineId);
    if (!retained) return 'unknown';
    if (!retained.replacedByMachineId) {
        return retained.revokedAt ? 'unknown' : resolveMachineReachability(scope, retained, nowMs);
    }
    const replacement = resolveCanonicalMachineId(machineId, resolveSessionMachinesForServerId(state, serverId));
    if (replacement?.reason !== 'replacement') return 'unknown';
    const current = resolveServerScopedMachine(state, serverId, replacement.machineId);
    return current && !current.revokedAt ? resolveMachineReachability(scope, current, nowMs) : 'unknown';
}
