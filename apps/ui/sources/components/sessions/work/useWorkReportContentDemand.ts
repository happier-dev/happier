import * as React from 'react';

import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';

import type { WorkItem } from './workProjection';

const NO_SESSION_ADDRESSES: readonly SessionAddress[] = [];

/**
 * A presented Work surface acquires the content of the Session reports it displays. One that shows more than a list
 * names (which row of a Crew it is, what a helper asks) needs each Session's `wholeRecord`: the short copy a list keeps
 * to name it says neither, even when it arrived first. Records the App already holds are not read again.
 */
export function useWorkReportContentDemand(items: readonly Pick<WorkItem, 'open'>[] | undefined, serverId: string | null, active: boolean, wholeRecord = false): void {
    const addresses = React.useMemo(() => serverId && items ? items.flatMap(item =>
        item.open.kind === 'session' ? [{ serverId, sessionId: item.open.sessionId }] : [],
    ) : NO_SESSION_ADDRESSES, [items, serverId]);
    useSessionContentDemand(addresses, { tag: 'sessionWork.reportContent', hydrate: wholeRecord ? 'viewport' : 'unsettled', active });
}
