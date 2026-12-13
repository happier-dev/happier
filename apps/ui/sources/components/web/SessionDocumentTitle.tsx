import * as React from 'react';
import { useGlobalSearchParams, useSegments } from 'expo-router';

import { selectSessionRecordForRouteState } from '@/components/sessions/shell/sessionViewStableSession';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useSessionRouteServerScope } from '@/hooks/session/sessionRouteServerScope';
import { resolveSessionListCacheServerId } from '@/sync/domains/session/listing/sessionListPresentation';
import { storage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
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
    const missing = storage(state => sessionId !== null && state.deletedSessionIds[sessionId] === true);
    const metadata = storage(state => sessionId && !missing
        ? selectSessionRecordForRouteState(state, sessionId, serverId)?.metadata ?? null
        : null);
    const cachedMetadata = storage(state => sessionId && !serverId && !metadata && !missing
        ? state.sessionListRenderables[sessionId]?.metadata ?? null
        : null);
    const scopedRows = storage(state => {
        if (!sessionId || !serverId || metadata || missing) return null;
        const rowsByServer = state.sessionListViewDataByServerId;
        const cacheKey = resolveSessionListCacheServerId(rowsByServer, serverId);
        return cacheKey ? rowsByServer[cacheKey] ?? null : null;
    });
    const name = React.useMemo(() => {
        if (!sessionId || missing) return null;
        const scopedRow = scopedRows?.find(row => row.type === 'session' && row.session.id === sessionId);
        const currentMetadata = metadata ?? cachedMetadata ?? (scopedRow?.type === 'session' ? scopedRow.session.metadata : null);
        return currentMetadata ? getSessionName({ id: sessionId, metadata: currentMetadata }) : null;
    }, [sessionId, missing, metadata, cachedMetadata, scopedRows]);

    const routeKey = sessionId && !missing
        ? JSON.stringify([generation, account?.serverId, account?.accountId, serverId, sessionId])
        : null;
    const lastTitle = React.useRef<{ routeKey: string; title: string } | null>(null);
    React.useLayoutEffect(() => {
        if (!routeKey) {
            lastTitle.current = null;
        } else if (name) {
            lastTitle.current = { routeKey, title: t('navigation.sessionDocumentTitle', { name }) };
        } else if (lastTitle.current?.routeKey !== routeKey) {
            lastTitle.current = null;
        }
        if (typeof document !== 'undefined') document.title = lastTitle.current?.title ?? APP_TITLE;
    }, [routeKey, name]);
    React.useLayoutEffect(() => () => {
        if (typeof document !== 'undefined') document.title = APP_TITLE;
    }, []);

    return null;
}
