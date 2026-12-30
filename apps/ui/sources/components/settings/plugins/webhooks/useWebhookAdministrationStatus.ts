import * as React from 'react';

import type { PluginWebhookAdministrationHttpClient } from '@/sync/api/plugins/webhooks/endpointActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { isWebhookAdministrationHomeAccountChange, subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { canPublishCatalogReceipt } from '@/sync/store/settings/wholeCatalogReceiptOrdering';

type AccountStatus = Awaited<ReturnType<PluginWebhookAdministrationHttpClient['readStatus']>>;
export type WebhookEndpointStatus = AccountStatus['endpoints'][number] & Readonly<{
    /** A local observation of an acknowledged revoke, never a fabricated server timestamp. */
    revocationAcknowledged?: true;
}>;
type AccountStatusObservation = Omit<AccountStatus, 'endpoints'> & Readonly<{
    scopeKey: string | null;
    endpoints: readonly WebhookEndpointStatus[];
}>;
export type WebhookEndpointAcknowledgement = Readonly<{
    revision: number;
    targetMaterialization?: WebhookEndpointStatus['targetMaterialization'];
    credentialRotation?: WebhookEndpointStatus['credentialRotation'];
    revocationAcknowledged?: true;
}>;
export type WebhookDeadLetterStatus = AccountStatus['deadLetters'][number];

export function useWebhookAdministrationStatus(
    client: PluginWebhookAdministrationHttpClient,
    scope: ServerAccountScope | null,
    enabled: boolean,
    includeBrokerVerifier = false,
) {
    const brokerVerifier = React.useMemo(() => includeBrokerVerifier ? { includeBrokerVerifier: true as const } : {},
        [includeBrokerVerifier]);
    const scopeKey = scope ? serverAccountScopeKeySuffix(scope) : null;
    const [status, setStatus] = React.useState<AccountStatusObservation | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [loadingMore, setLoadingMore] = React.useState(false);
    const [error, setError] = React.useState(false);
    const activeRead = React.useRef<object | null>(null);
    const loadedPages = React.useRef(1);
    const observedEndpoints = React.useRef<readonly WebhookEndpointStatus[] | undefined>(undefined);
    const acknowledgeDelivery = React.useCallback((deliveryId: string) => {
        activeRead.current = null;
        setLoading(true);
        setStatus(current => {
            if (current === null) return current;
            const deadLetters = current.deadLetters.filter(delivery => delivery.deliveryId !== deliveryId);
            return deadLetters.length === current.deadLetters.length ? current : { ...current, deadLetters };
        });
    }, []);
    const acknowledgeEndpoint = React.useCallback((endpointId: string, acknowledgement: WebhookEndpointAcknowledgement) => {
        activeRead.current = null;
        setLoading(true);
        setStatus(current => current === null ? current : {
            ...current,
            endpoints: current.endpoints.map(endpoint => endpoint.webhookEndpointId !== endpointId
                || !canPublishCatalogReceipt({ current: true, revision: acknowledgement.revision,
                    retainedRevision: endpoint.revision }) ? endpoint : { ...endpoint, ...acknowledgement }),
        });
    }, []);
    const refresh = React.useCallback(async () => {
        const request = {};
        activeRead.current = request;
        setLoading(true);
        setLoadingMore(false);
        try {
            const first = await client.readStatus({ ...brokerVerifier, pageSize: 100, deadLetterPageSize: 100 });
            const endpoints = [...first.endpoints];
            let cursor = first.nextEndpointCursor;
            // Refresh only the pages explicitly requested by the person.
            for (let page = 1; page < loadedPages.current && cursor; page += 1) {
                if (activeRead.current !== request) return;
                const next = await client.readStatus({ ...brokerVerifier, endpointCursor: cursor, pageSize: 100, deadLetterPageSize: 0 });
                endpoints.push(...next.endpoints);
                cursor = next.nextEndpointCursor;
            }
            if (activeRead.current !== request) return;
            observedEndpoints.current = endpoints;
            setStatus(current => retainDeep(current ?? undefined, { ...first, endpoints, nextEndpointCursor: cursor, scopeKey }));
            setError(false);
        } catch {
            if (activeRead.current === request) setError(true);
        } finally {
            if (activeRead.current === request) setLoading(false);
        }
    }, [brokerVerifier, client, scopeKey]);

    const loadMore = React.useCallback(async () => {
        if (loading || loadingMore || !status?.nextEndpointCursor) return;
        const request = {};
        activeRead.current = request;
        setLoadingMore(true);
        try {
            const next = await client.readStatus({
                ...brokerVerifier, endpointCursor: status.nextEndpointCursor, pageSize: 100, deadLetterPageSize: 0,
            });
            if (activeRead.current !== request) return;
            const endpoints = [...status.endpoints, ...next.endpoints];
            observedEndpoints.current = endpoints;
            loadedPages.current += 1;
            setStatus(current => current === null ? current : {
                ...current, endpoints, nextEndpointCursor: next.nextEndpointCursor,
            });
            setError(false);
        } catch {
            if (activeRead.current === request) setError(true);
        } finally {
            if (activeRead.current === request) setLoadingMore(false);
        }
    }, [brokerVerifier, client, loading, loadingMore, status]);

    React.useEffect(() => {
        if (!enabled) return;
        loadedPages.current = 1;
        observedEndpoints.current = undefined;
        const unsubscribe = scope ? subscribeHomeAccountChange(event => {
            if (isWebhookAdministrationHomeAccountChange(event, observedEndpoints.current)) void refresh();
        }, { serverIds: [scope.serverId], reconnect: 'refresh' }) : null;
        void refresh();
        return () => { activeRead.current = null; unsubscribe?.(); };
    }, [refresh, enabled, scope?.serverId, scope?.accountId]);

    return { status: status?.scopeKey === scopeKey ? status : null,
        loading, loadingMore, error, refresh, loadMore, acknowledgeDelivery, acknowledgeEndpoint };
}
