import * as React from 'react';
import { useSessionMachineDisplayTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { useStorage, useMachine, useServerScopedMachine } from '@/sync/domains/state/storage';
import { keepHyphenatedNameTogether, readDisplayedMachineName } from '@/utils/sessions/machineDisplayNames';
import { readSessionOwnerHostName } from '@/utils/sessions/sessionUtils';

const EMPTY_SESSIONS_SCOPE = Object.freeze({ sessions: Object.freeze([]) });

/**
 * The name of the Machine a Session runs on ("MacBook Pro"), for copy that says where agents run and
 * what they wait for. While the Machine's record is not loaded, or cannot give a name yet, it is the name the
 * Session recorded (the one its header and Work rows show); `null` only when neither is known, so copy falls
 * back to a sentence without a name rather than printing an id. The name keeps its hyphens unbroken (the label
 * owner's sentence rule), so a line wraps before "NLDW4-5-40-40" rather than inside it.
 */
export function useSessionMachineName(sessionId: string, serverId?: string | null, readEnabled?: boolean): string | null {
    // The binding, not the reachable target: a machine keeps its name while it sleeps or is out of reach.
    const machineId = useSessionMachineDisplayTarget(sessionId, serverId)?.machineId ?? '';
    const scopedName = useServerScopedMachine(serverId, serverId ? machineId : '', readDisplayedMachineName, readEnabled);
    const legacyMachine = useMachine(serverId ? '' : machineId);
    const sessionScope = React.useMemo(
        () => (sessionId ? { sessions: [sessionId] as const } : EMPTY_SESSIONS_SCOPE),
        [sessionId],
    );
    const recordedName = useStorage((state) => {
        if (!sessionId) return null;
        const session = state.sessions[sessionId];
        return session ? readSessionOwnerHostName(session) : null;
    }, sessionScope);
    // A record whose names are still loading, locked or unnamed has a placeholder title, not a name: copy that
    // says "on {machine}" keeps the name the Session recorded instead of printing "Loading…" or "Locked machine".
    const name = (serverId ? scopedName : readDisplayedMachineName(legacyMachine)) ?? recordedName;
    return name === null ? null : keepHyphenatedNameTogether(name);
}
