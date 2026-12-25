import * as React from 'react';

import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';

import type { WorkItem } from './workProjection';

const NO_SESSION_ADDRESSES: readonly SessionAddress[] = [];

/**
 * A presented Work surface acquires the content of the Session reports it displays. A Crew's list also needs each
 * member's own record (`membersOfCrew`): only that says which row it is, never the short copy a list keeps to name it.
 * Records the App already holds are not read again.
 */
export function useWorkReportContentDemand(items: readonly WorkItem[] | undefined, serverId: string | null, active: boolean, membersOfCrew = false): void {
    const addresses = React.useMemo(() => serverId && items ? items.flatMap(item =>
        item.open.kind === 'session' ? [{ serverId, sessionId: item.open.sessionId }] : [],
    ) : NO_SESSION_ADDRESSES, [items, serverId]);
    useSessionContentDemand(addresses, { tag: 'sessionWork.reportContent', hydrate: membersOfCrew ? 'viewport' : 'unsettled', active });
}
