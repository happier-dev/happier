import * as React from 'react';

import { useMachinePresenceSummary, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';

import type { MachinePageTarget } from './useMachinePageTarget';

type MachinePageStatus = Pick<MachinePresenceSummary, 'reachability' | 'presenceOnline' | 'lastSeenAt'>;
const MachinePageOnlineContext = React.createContext<boolean | null>(null);
const MachinePageStatusContext = React.createContext<MachinePageStatus>({ reachability: 'unknown' });

function readOnline(reachability: MachinePageStatus['reachability']): boolean | null {
    return reachability === 'unknown' ? null : reachability === 'reachable';
}

function sameStatus(left: MachinePageStatus, right: MachinePageStatus): boolean {
    return left.reachability === right.reachability && left.presenceOnline === right.presenceOnline
        && left.lastSeenAt === right.lastSeenAt;
}

/** One exact observer for the page. Last-seen changes only reach consumers that display status. */
export function MachinePagePresenceProvider(props: React.PropsWithChildren<Readonly<{ serverId: string; machineId: string }>>) {
    const status = useMachinePresenceSummary(props.serverId, props.machineId, undefined, sameStatus);
    return (
        <MachinePageOnlineContext.Provider value={readOnline(status.reachability)}>
            <MachinePageStatusContext.Provider value={status}>{props.children}</MachinePageStatusContext.Provider>
        </MachinePageOnlineContext.Provider>
    );
}

export function useMachinePageOnline(): boolean | null {
    return React.useContext(MachinePageOnlineContext);
}

export function useMachinePageStatus(): MachinePageStatus {
    return React.useContext(MachinePageStatusContext);
}

/**
 * The Machine's presence for a tab whose daemon read owns the request verdict and its Retry
 * (`useMachineDaemonReadTarget`): a failed request is not "offline" there. Without a page presence it is `online`.
 */
export function useMachinePagePresenceOnline(online: boolean | null): boolean | null {
    const { presenceOnline } = React.useContext(MachinePageStatusContext);
    return typeof presenceOnline === 'boolean' ? presenceOnline : online;
}

export type MachinePagePresenceTarget = MachinePageTarget & Readonly<{ online: boolean | null }>;

/** A separately routed subpage owns its own exact read. */
export function useMachinePagePresenceTarget(target: MachinePageTarget): MachinePagePresenceTarget {
    const { reachability } = useMachinePresenceSummary(target.serverId, target.machineId);
    const online = readOnline(reachability);
    return React.useMemo(() => ({ ...target, online }), [target, online]);
}
