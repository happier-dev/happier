import * as React from 'react';

import { useProjectDashboardOwner } from '@/components/projects/overview/useProjectDashboardOwner';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readSessionPeerState, readSessionPeerWake, type SessionPeerWakeRead } from '@/sync/api/session/sessionPeerWakeApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';

export type SessionPeerWakePresentation = Readonly<{
    running: boolean;
    /** What sending does: it runs, it wakes, or the message waits for the owner. */
    effect: string;
    /** Who pays, only where the Home says so. */
    payer: string | null;
}>;

/**
 * What a message to one chosen colleague's Session will do, said before it is sent. The Home says it (`peerWake`).
 * Where it can't tell, as in an encrypted Account, the Session's own state and its computer give the rule instead.
 * It is read once for the chosen Session and again when an ordinary Session update shows that the Session started,
 * stopped or was marked anew.
 */
export function useSessionPeerWake(scope: ServerAccountScope | null, sessionId: string | null): SessionPeerWakePresentation | null {
    const address = scope && sessionId ? { serverId: scope.serverId, accountId: scope.accountId, sessionId } : null;
    // A Session named with @ may not be loaded here; then the answer itself carries its state.
    const loaded = useSessionSelector(address?.sessionId ?? '', address?.serverId, session => session && readSessionPeerState(session));
    const key = address && loaded !== 'none' ? JSON.stringify([address.serverId, address.accountId, address.sessionId]) : null;
    const presentation = useLayoutPresentationSignal();
    const [answer, setAnswer] = React.useState<Readonly<{ key: string; read: SessionPeerWakeRead | null }> | null>(null);
    React.useEffect(() => {
        if (key === null || !scope || !sessionId) return;
        return followSignal(presentation, presented => {
            if (!presented) return;
            const request = new AbortController();
            const settle = (read: SessionPeerWakeRead | null) => {
                if (request.signal.aborted) return;
                setAnswer(current => read === null && current?.key !== key ? current : { key, read });
            };
            // The earlier words stay until the new answer; a failed read clears previously displayed words.
            void readSessionPeerWake(scope, sessionId, request.signal).then(settle, () => settle(null));
            return () => request.abort();
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the scope and Session; `loaded` asks again
    }, [key, loaded, presentation]);
    const read = key !== null && answer?.key === key ? answer.read : null;
    const state = read ? loaded ?? read.state : 'none';
    const byRule = state !== 'none' && state !== 'running' && read?.wake === null;
    const presence = useMachinePresenceSummary(scope?.serverId ?? null, byRule ? read.machineId : null);
    // A cloud computer that sleeps until a message comes is as good as on.
    const computer = presence.nativeState === 'asleep' && presence.asleepWake === 'onSend' ? 'reachable' : presence.reachability;
    // A colleague's message asks for a start only while the computer answers; later only the owner resumes the Session.
    const waitsForOwner = read?.wake?.kind === 'held_by_person' || byRule && computer === 'unreachable';
    const owner = useProjectDashboardOwner(scope?.serverId ?? '', waitsForOwner ? read?.ownerAccountId ?? null : null);
    const ownerName = owner?.named ? owner.displayName : null;
    return React.useMemo(() => {
        if (!read || state === 'none') return null;
        const { wake } = read;
        const payer = wake && wake.kind !== 'held_by_person' && wake.payer === 'team_connection'
            ? t('session.pendingActivation.beforeSend.paidByTeam') : null;
        if (state === 'running') return { running: true, effect: t('session.pendingActivation.beforeSend.running'), payer };
        // It stopped after this answer; the next one is on its way.
        if (wake?.kind === 'running') return null;
        return {
            running: false,
            effect: wake?.kind === 'wakes_on_send' ? t('session.pendingActivation.beforeSend.wakes')
                : wake ? t('session.pendingActivation.beforeSend.held', { owner: ownerName })
                    : computer === 'reachable' ? t('session.pendingActivation.beforeSend.wakesUnlessStopped')
                        : computer === 'unreachable' ? t('session.pendingActivation.beforeSend.waitsForOwner', { owner: ownerName })
                            : t('session.pendingActivation.beforeSend.wakesIfComputerOn'),
            payer,
        };
    }, [computer, ownerName, read, state]);
}
