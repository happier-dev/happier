import * as React from 'react';

import { buildSessionListServerScopedRowKey } from '@/sync/domains/session/listing/sessionListKeyNormalization';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { useSessionListRowRenderablesForItems } from '@/sync/domains/state/storage';
import type { ActiveSignal } from '@/utils/react/activeGatedExternalStore';

/** One presented row's live, bodyless input, addressed through the existing list projection. */
export function useSessionListRowViewModelInput(
    item: Extract<SessionListIndexItem, { type: 'session' }> | undefined,
    gate: ActiveSignal,
) {
    const items = React.useMemo(() => item ? [item] : undefined, [item]);
    const rowRenderableByKey = useSessionListRowRenderablesForItems(items, gate);
    const rowKey = item ? buildSessionListServerScopedRowKey(item.serverId, item.sessionId) : null;
    return { rowRenderableByKey, rowKey, session: rowKey ? rowRenderableByKey.get(rowKey) ?? null : null };
}
