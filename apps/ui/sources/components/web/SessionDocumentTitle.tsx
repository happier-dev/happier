import * as React from 'react';
import { useGlobalSearchParams, useSegments } from 'expo-router';

import { selectSessionRecordForRouteState } from '@/components/sessions/shell/sessionViewStableSession';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useSessionRouteServerScope } from '@/hooks/session/sessionRouteServerScope';
import { resolveSessionListCacheServerId } from '@/sync/domains/session/listing/sessionListPresentation';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';
import { storage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { StorageState } from '@/sync/store/types';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';

const APP_TITLE = 'Happier';

export function SessionDocumentTitle({ enabled }: Readonly<{ enabled: boolean }>): null {
    const segments: readonly string[] = useSegments();
    const params = useGlobalSearchParams<{ id?: string | string[]; serverId?: string | string[] }>();
    const routeScope = useSessionRouteServerScope(params);
    const { generation } = useActiveServerSnapshot();
    const account = useActiveServerAccountScope();
    const isSessionRoute = segments[0] === '(app)' && segments[1] === 'session' && segments[2] === '[id]';
    const rawId = Array.isArray(params.id) ? params.id[0] : params.id;
    const sessionId = enabled && isSessionRoute ? rawId?.trim() || null : null;
    const { serverId } = routeScope;
    const routeKey = sessionId
        ? JSON.stringify([generation, account?.serverId, account?.accountId, serverId, sessionId])
        : null;
    const [refusedRouteKey, setRefusedRouteKey] = React.useState<string | null>(null);
    React.useLayoutEffect(() => {
        if (!sessionId || !routeKey) return;
        return sync.subscribeToSessionRouteHydration(sessionId, serverId, result => {
            if (result.kind === 'missing') setRefusedRouteKey(routeKey);
            if (result.kind === 'available') setRefusedRouteKey(current => current === routeKey ? null : current);
        });
    }, [routeKey, sessionId, serverId]);
    const deleted = storage(state => sessionId !== null && state.deletedSessionIds[sessionId] === true);
    const missing = deleted || (routeKey !== null && refusedRouteKey === routeKey);
    const metadata = storage(state => sessionId && !missing
        ? selectSessionRecordForRouteState(state, sessionId, serverId)?.metadata ?? null
        : null);
    const cachedMetadata = storage(state => sessionId && !serverId && !metadata && !missing
        ? state.sessionListRenderables[sessionId]?.metadata ?? null
        : null);
    const needsScopedFallback = Boolean(sessionId && serverId && !metadata && !missing);
    const selectScopedName = React.useMemo(() => {
        // The list owner publishes immutable arrays. Reuse the result across store updates
        // and subscribe to the name so a change to an unrelated row cannot rerender the title.
        let previousRows: readonly SessionListViewItem[] | null = null;
        let cachedName: string | null = null;
        return (state: StorageState): string | null => {
            if (!needsScopedFallback || !sessionId || !serverId) return null;
            const rowsByServer = state.sessionListViewDataByServerId;
            const cacheKey = resolveSessionListCacheServerId(rowsByServer, serverId);
            const rows = cacheKey ? rowsByServer[cacheKey] ?? null : null;
            if (rows !== previousRows) {
                const row = rows?.find(item => item.type === 'session' && item.session.id === sessionId);
                cachedName = row?.type === 'session' && row.session.metadata ? getSessionName(row.session) : null;
                previousRows = rows;
            }
            return cachedName;
        };
    }, [sessionId, serverId, needsScopedFallback]);
    const scopedName = storage(selectScopedName);
    const name = React.useMemo(() => {
        if (!sessionId || missing) return null;
        const currentMetadata = metadata ?? cachedMetadata;
        return currentMetadata ? getSessionName({ id: sessionId, metadata: currentMetadata }) : scopedName;
    }, [sessionId, missing, metadata, cachedMetadata, scopedName]);

    const lastTitle = React.useRef<{ routeKey: string; title: string } | null>(null);
    React.useLayoutEffect(() => {
        if (!routeKey || missing) {
            lastTitle.current = null;
        } else if (name) {
            lastTitle.current = { routeKey, title: t('navigation.sessionDocumentTitle', { name }) };
        } else if (lastTitle.current?.routeKey !== routeKey) {
            lastTitle.current = null;
        }
        if (typeof document !== 'undefined') document.title = lastTitle.current?.title ?? APP_TITLE;
    }, [routeKey, name, missing]);
    React.useLayoutEffect(() => () => {
        if (typeof document !== 'undefined') document.title = APP_TITLE;
    }, []);

    return null;
}
