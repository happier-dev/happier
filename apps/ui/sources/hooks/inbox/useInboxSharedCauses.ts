import * as React from 'react';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { EMPTY_INBOX_ACCOUNT_CAUSES, inboxAccountCauseKey, projectInboxAccountCauses } from '@/activity/presentation/inboxAccountCauses';
import type { SessionActivityAttention } from '@/activity/attention/activityAttentionTypes';
import {
    collectInboxMachineWorkers,
    EMPTY_INBOX_SHARED_CAUSES,
    projectInboxSharedCauses,
    type InboxMachinePresence,
} from '@/activity/presentation/inboxSharedCauses';
import type { InboxItem } from '@/components/inbox/inboxItems';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readMachineActivity } from '@/sync/domains/machines/machineActivity';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveMachinePresence } from '@/sync/domains/machines/reachability/machinePresence';
import { useOrderedMachinePresence } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { connectedAccountNeedsSignIn } from '@/sync/domains/connectedServices/connectedAccountsNeedingSignIn';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storage';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { useActiveServerAccountScope, useProfile } from '@/sync/store/hooks';

type Target = Readonly<{ key: string; serverId: string; machineId: string }>;
const NOTHING_COLLECTED: ReturnType<typeof collectInboxMachineWorkers> = { groups: [], interrupted: [] };
const NO_SESSIONS: readonly SessionAddress[] = [];
type Presence = (InboxMachinePresence & Readonly<{ key: string }>) | null;

export function useInboxSharedCauses(
    candidates: readonly SessionActivityAttention[],
    audience: ReadonlyMap<string, ServerAccountScope> | undefined,
    items: readonly InboxItem[],
) {
    const presented = useLayoutPresentationActive();
    const previous = React.useRef(EMPTY_INBOX_SHARED_CAUSES);
    const previousAccounts = React.useRef(EMPTY_INBOX_ACCOUNT_CAUSES);
    const collected = React.useMemo(() => presented && audience ? collectInboxMachineWorkers(candidates, audience) : NOTHING_COLLECTED,
        [candidates, audience, presented]);
    // An App opened on the Inbox knows that a worker was interrupted before it has read on which Machine.
    useSessionContentDemand(collected.interrupted.length >= 2 ? collected.interrupted : NO_SESSIONS,
        { tag: 'inbox.hydrateInterruptedWorkers', hydrate: 'unsettled', contentDemand: 'list-display', active: presented });
    const groups = React.useMemo(() => collected.groups
        .filter(group => previous.current.outages.has(group.key) || group.workers.filter(worker => worker.stalled && worker.turnId).length >= 2),
        [collected]);
    const heldTargets = React.useRef<readonly Target[]>([]);
    const targets = React.useMemo(() => retainDeep(heldTargets.current,
        groups.map(({ key, serverId, machineId }) => ({ key, serverId, machineId }))), [groups]);
    const readMachines = React.useCallback(() => {
        const state = getStorage().getState();
        return targets.map(({ serverId, machineId }) => resolveServerScopedMachine(state, serverId, machineId));
    }, [targets]);
    const projectPresence = React.useCallback<Parameters<typeof useOrderedMachinePresence<Presence>>[2]>(
        (machine, prior, now, _scope, _changed, index) => {
            if (!machine || machine.revokedAt) return null;
            const standing = resolveMachinePresence(machine, now);
            if (standing === 'unknown') return null;
            const { key } = targets[index];
            const previousPresence = prior?.key === key ? prior : undefined;
            const { offline, online } = machine.presenceTransitions ?? {};
            return retainDeep(previousPresence, {
                key, standing, sinceMs: offline?.occurredAt ?? null,
                onlineAtMs: standing === 'offline' ? null : online && online.revision > (offline?.revision ?? 0)
                    ? online.occurredAt : previousPresence?.onlineAtMs ?? readMachineActivity(machine).activeAt ?? null,
            });
        }, [targets]);
    const presence = useOrderedMachinePresence(readMachines, targets, projectPresence);
    const next = React.useMemo(() => presented
        ? projectInboxSharedCauses(groups, presence, items, previous.current) : EMPTY_INBOX_SHARED_CAUSES,
    [groups, items, presence, presented]);
    const scope = useActiveServerAccountScope();
    const signedOutKeys = useProfile(profile => scope ? (profile.connectedAccountsV4 ?? [])
        .filter(({ status }) => connectedAccountNeedsSignIn(status))
        .map(({ ref }) => inboxAccountCauseKey(scope, buildQualifiedPluginContributionKey(ref.service), ref.accountId)) : [], ['connectedAccountsV4']);
    const accounts = React.useMemo(() => presented && audience
        ? projectInboxAccountCauses(candidates, audience, new Set(signedOutKeys), previousAccounts.current) : EMPTY_INBOX_ACCOUNT_CAUSES,
    [audience, candidates, presented, signedOutKeys]);
    React.useLayoutEffect(() => {
        heldTargets.current = targets;
        previous.current = next;
        previousAccounts.current = accounts;
    }, [accounts, next, targets]);
    return React.useMemo(() => accounts.length ? [...accounts, ...next.rows] : next.rows, [accounts, next.rows]);
}
