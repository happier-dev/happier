import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';

import { findSessionListLookupSession } from '@/sync/domains/session/listing/sessionListLookupState';
import { readSessionListRenderableOwnerMetadataView } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import {
    captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope, type ServerCredentialAccountScopeResolution,
} from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storageStore';
import { readManagedCreationScopeRule } from '@/sync/ops/actions/managedCreationScopeBinding';
import { t } from '@/text';
import { readManagedLaunchName } from '@/utils/sessions/machineDisplayNames';
import { joinList } from '@/utils/text/joinList';

import type { SessionActionTarget } from './sessionActionTypes';

type SessionManagedEnd = Readonly<{ sessionId: string } & (
    { effect: 'stop' | 'delete'; name: string } | { effect: 'unknown' }
)>;

/** The birth record survives handoff. Current Machine placement cannot identify what ends here. */
function mayEndManagedComputer(
    state: ReturnType<ReturnType<typeof getStorage>['getState']>,
    serverId: string,
    sessionId: string,
    snapshot?: SessionActionTarget['session'],
): boolean {
    const held = state.sessions[sessionId];
    const session = snapshot ?? (held && areServerProfileIdentifiersEquivalent(held.serverId, serverId)
        ? held : findSessionListLookupSession(state, { serverId, sessionId })?.session);
    if (!session) return true;
    if (session.archivedAt != null) return false;
    const metadata = 'agentState' in session
        ? readSessionOwnerMetadataView(session)
        : readSessionListRenderableOwnerMetadataView(session);
    const birth = readSessionCreationCorrespondence(metadata)?.recipe;
    // The creation request derives its managed birth from either of these arms.
    return !birth || birth.managedCreation !== undefined || birth.inPlaceWorkspace !== undefined;
}

/** One owner inventory for all the requested birth Sessions on this Home. */
export async function readSessionManagedEnds(
    serverId: string,
    sessionIds: readonly string[],
    options?: Readonly<{
        binding?: ServerCredentialAccountScopeResolution;
        lead?: SessionActionTarget['session'];
    }>,
): Promise<readonly SessionManagedEnd[]> {
    const homeId = getServerProfileById(serverId)?.serverIdentityId;
    if (!homeId) return [];
    const state = getStorage().getState();
    const targets = new Set(sessionIds.filter(sessionId =>
        mayEndManagedComputer(state, serverId, sessionId, options?.lead?.id === sessionId ? options.lead : undefined)));
    if (targets.size === 0) return [];
    const unknown = (): SessionManagedEnd[] => Array.from(targets, sessionId => ({ sessionId, effect: 'unknown' }));
    try {
        const binding = options?.binding ?? await resolveServerCredentialAccountScope(serverId);
        if (binding.kind !== 'bound') return unknown();
        const { readManagedMachineInventoryOnce } = await import('@/components/settings/machines/managed/useManagedMachineInventory');
        const machines = await readManagedMachineInventoryOnce(captureServerCredentialAccountScopeLifetime(binding), homeId);
        if (!machines) return unknown();
        const ends: SessionManagedEnd[] = [];
        for (const machine of machines) {
            if (machine.archivedAt !== undefined || machine.creationState !== 'active') continue;
            const rule = readManagedCreationScopeRule(machine);
            const source = rule?.binding.source;
            if (!rule || rule.waiting || source?.kind !== 'session' || !targets.has(source.sessionId)) continue;
            ends.push({ sessionId: source.sessionId, effect: rule.effect, name: readManagedLaunchName(machine) ?? machine.id });
        }
        return ends;
    } catch {
        return unknown();
    }
}

/** Show a single warning for the captured selection, even when it spans Homes. */
export async function readSelectedSessionManagedEnds(
    targets: readonly Readonly<{ serverId?: string | null; sessionId: string }>[],
): Promise<readonly SessionManagedEnd[]> {
    const sessionsByHome = new Map<string, string[]>();
    for (const { serverId, sessionId } of targets) {
        if (!serverId) continue;
        const sessions = sessionsByHome.get(serverId);
        if (sessions) sessions.push(sessionId);
        else sessionsByHome.set(serverId, [sessionId]);
    }
    return (await Promise.all(Array.from(sessionsByHome, ([serverId, sessionIds]) =>
        readSessionManagedEnds(serverId, sessionIds)))).flat();
}

export function needsSessionManagedArchiveConfirmation(ends: readonly SessionManagedEnd[]): boolean {
    return ends.some(end => end.effect === 'delete' || end.effect === 'unknown');
}

export function describeSessionManagedEnds(ends: readonly SessionManagedEnd[]): readonly string[] {
    const deletions = ends.flatMap(end => end.effect === 'delete' ? [end.name] : []);
    const stops = ends.flatMap(end => end.effect === 'stop' ? [end.name] : []);
    return [
        ...(deletions.length ? [t(deletions.length === 1 ? 'sessionInfo.endsComputerDelete' : 'sessionInfo.endsComputersDelete',
            { name: joinList(deletions) })] : []),
        ...(stops.length ? [t(stops.length === 1 ? 'sessionInfo.endsComputerStop' : 'sessionInfo.endsComputersStop',
            { name: joinList(stops) })] : []),
        ...(ends.some(end => end.effect === 'unknown') ? [t('sessionInfo.computerEndSetting')] : []),
    ];
}
