import * as React from 'react';

import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';

import type { WorkItem } from './workProjection';

const NO_SESSION_ADDRESSES: readonly SessionAddress[] = [];

/** A presented Work surface acquires the content of the Session reports it displays. */
export function useWorkReportContentDemand(items: readonly WorkItem[] | undefined, serverId: string | null, active: boolean): void {
    const addresses = React.useMemo(() => serverId && items ? items.flatMap(item =>
        item.open.kind === 'session' ? [{ serverId, sessionId: item.open.sessionId }] : [],
    ) : NO_SESSION_ADDRESSES, [items, serverId]);
    useSessionContentDemand(addresses, { tag: 'sessionWork.reportContent', hydrate: 'unsettled', active });
}
