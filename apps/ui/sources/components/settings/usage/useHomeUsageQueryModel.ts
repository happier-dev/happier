import * as React from 'react';
import { getUsageQueryKey, type UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { USAGE_QUERY_ACTION_ID_V1 } from '@happier-dev/protocol/usage/usageActionIdsV1';

import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { getUsageQueryResourceStore, resolveUiUsageQueryAccountContext } from '@/sync/api/account/usageQueryResource';

import { useUsageWidgetQueryModel, type UsageWidgetBodyModel, type UsageWidgetResource } from './useUsageWidgetResource';

type UsageRead = Pick<UsageWidgetResource, 'entry' | 'lifetime'>;

/**
 * One usage query of the viewer's own Account on an exact Home, outside a Usage page: a Session's figures, or what a
 * member shares with a Team. `query` keeps its identity while it asks the same thing.
 */
export function useHomeUsageQueryModel(input: Readonly<{
    serverId: string;
    /** Reads only while the Home's signed-in Account is this one. */
    accountId?: string;
    query: UsageQuery | null;
    instanceId: string;
}>): UsageWidgetBodyModel {
    const { serverId, accountId, query, instanceId } = input;
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const rows = React.useMemo(() => query ? [{ query, key: getUsageQueryKey(query) }] as const : [], [query]);
    const [read, setRead] = React.useState<{ request: object; resource: UsageRead } | null>(null);
    // One request per credential binding and query. Live demand follows presentation inside the query model
    // (`useUsageWidgetResourceSubscription`), so a tab or focus change keeps the shown value and reads nothing again.
    const request = React.useMemo(() => query && binding && (accountId === undefined || accountId === binding.accountId)
        ? { binding, query } : null,
    [accountId, binding, query]);
    React.useEffect(() => {
        if (!request) return;
        let current = true;
        void resolveUiUsageQueryAccountContext(request.binding.scope).then(context => {
            if (!current || !context || !request.binding.isCurrent()) return;
            const entry = getUsageQueryResourceStore(context).getEntry({
                hostRead: USAGE_QUERY_ACTION_ID_V1,
                input: projectNativeJsonValueForTransport({ queries: [request.query] }),
            });
            setRead({ request, resource: { entry, lifetime: context.accountLifetime } });
        }, () => { if (current) setRead(null); });
        return () => { current = false; };
    }, [request]);
    return useUsageWidgetQueryModel(request && read?.request === request ? read.resource : null, instanceId, rows);
}
