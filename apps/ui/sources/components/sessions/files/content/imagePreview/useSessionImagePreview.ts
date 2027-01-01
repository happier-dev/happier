import * as React from 'react';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { getImageMimeTypeFromPath } from '@/scm/utils/filePresentation';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScope, useSetting, useSocketLastConnectedAt } from '@/sync/domains/state/storage';
import {
    createSessionFilePreviewSource,
    resolveSessionFilePreviewMaxBytes,
} from '@/sync/domains/sessionFilePreviews/createSessionFilePreviewSource';
import {
    peekServerReachabilityState,
    subscribeServerReachabilityState,
} from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { peekConcurrentHomeSocketConnectedAt, subscribeConcurrentHomeSocket } from '@/sync/runtime/orchestration/concurrentSessionCache';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';
import { t } from '@/text';

import { ImagePreviewCache, type ImagePreviewCacheKey } from './imagePreviewCache';

export type SessionImagePreviewState =
    | Readonly<{ status: 'disabled'; uri: null; error: null }>
    | Readonly<{ status: 'loading'; uri: null; error: null }>
    | Readonly<{ status: 'loaded'; uri: string; svgXml: string | null; error: null }>
    | Readonly<{ status: 'error'; uri: null; error: string }>;

const DISABLED = { status: 'disabled', uri: null, error: null } as const;
const LOADING = { status: 'loading', uri: null, error: null } as const;

const imagePreviewCache = new ImagePreviewCache({
    maxEntries: 32,
    maxTotalBytes: 128 * 1024 * 1024,
    now: () => Date.now(),
});

function resolveImageMimeType(input: Readonly<{ filePath: string; mimeType?: string | null }>): string | null {
    const resolved = input.mimeType?.trim() || getImageMimeTypeFromPath(input.filePath);
    return resolved?.startsWith('image/') ? resolved : null;
}

function useSessionPreviewConnection(serverId: string | null, enabled: boolean): number | null {
    const activeServerId = useActiveServerSnapshot().serverId;
    const usesActiveSocket = !serverId || areServerProfileIdentifiersEquivalent(serverId, activeServerId);
    const activeConnectedAt = useSocketLastConnectedAt(enabled && usesActiveSocket);
    const scopedServerUrl = enabled && serverId && !usesActiveSocket
        ? getServerProfileById(serverId)?.serverUrl
        : null;

    const subscribe = React.useCallback((listener: () => void) => {
        if (!serverId || !scopedServerUrl) return () => {};
        const stopSocket = subscribeConcurrentHomeSocket(serverId, listener);
        const stopReachability = subscribeServerReachabilityState(scopedServerUrl, () => {
            if (peekConcurrentHomeSocketConnectedAt(serverId) === undefined) listener();
        });
        return () => { stopSocket(); stopReachability(); };
    }, [scopedServerUrl, serverId]);
    const getSnapshot = React.useCallback(() => {
        if (!serverId || !scopedServerUrl) return null;
        const connectedAt = peekConcurrentHomeSocketConnectedAt(serverId);
        // Homes outside the concurrent selection acquire their RPC socket on demand.
        return connectedAt === undefined
            ? peekServerReachabilityState(scopedServerUrl)?.lastConnectedAt ?? null
            : connectedAt;
    }, [scopedServerUrl, serverId]);
    const scopedConnectedAt = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    return usesActiveSocket ? activeConnectedAt : scopedConnectedAt;
}

export function useSessionImagePreview(input: Readonly<{
    sessionId: string;
    filePath: string;
    enabled: boolean;
    cacheKey?: string | null;
    mimeType?: string | null;
    sizeBytes?: number | null;
}>): SessionImagePreviewState {
    const { sessionId, filePath, enabled } = input;
    const revision = input.cacheKey?.trim() || null;
    const acquisition = React.useId();
    const mime = resolveImageMimeType({ filePath, mimeType: input.mimeType });
    const serverId = usePreferredServerIdForSession(sessionId);
    const accountId = useActiveServerAccountScope()?.accountId ?? null;

    const maxEntries = useSetting('filesImagePreviewCacheMaxEntries');
    const maxTotalBytes = useSetting('filesImagePreviewCacheMaxTotalBytes');
    const maxPreviewBytes = resolveSessionFilePreviewMaxBytes(useSetting('filesImagePreviewMaxBytes'));
    const sizeBytes = input.sizeBytes;
    const tooLarge = maxPreviewBytes !== null && typeof sizeBytes === 'number'
        && Number.isFinite(sizeBytes) && sizeBytes > maxPreviewBytes;
    const admitted = !!(enabled && mime && sessionId && filePath && !tooLarge);

    React.useEffect(() => {
        imagePreviewCache.setLimits({ maxEntries, maxTotalBytes });
    }, [maxEntries, maxTotalBytes]);

    const key = React.useMemo<ImagePreviewCacheKey | null>(() => admitted ? {
        sessionId,
        filePath,
        signature: JSON.stringify([serverId, accountId, mime, revision, revision ? null : acquisition]),
        transient: revision === null,
    } : null, [accountId, acquisition, admitted, filePath, mime, revision, serverId, sessionId]);
    const subscribe = React.useCallback((listener: () => void) => key
        ? imagePreviewCache.subscribe(key, listener)
        : () => {}, [key]);
    const getSnapshot = React.useCallback(() => key ? imagePreviewCache.peek(key) : null, [key]);
    const value = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const needsConnection = value === null || (value.status === 'error' && value.failedOnConnection !== undefined);
    const connectedAt = useSessionPreviewConnection(serverId, admitted && needsConnection);

    React.useEffect(() => {
        if (!key || !mime) return;
        imagePreviewCache.load(key, { connectedAt, maxBytes: maxPreviewBytes }, async (signal, maxBytes) => {
            try {
                const result = await createSessionFilePreviewSource({
                    sessionId,
                    filePath,
                    mimeType: mime,
                    maxBytes,
                    signal,
                });
                if (result.ok) return { status: 'loaded', ...result.source };
                return {
                    status: 'error',
                    error: result.error.trim() || t('files.fileReadFailed'),
                    reason: result.reason ?? 'connection',
                };
            } catch (error) {
                return {
                    status: 'error',
                    error: error instanceof Error ? error.message : t('files.fileReadFailed'),
                    reason: 'connection',
                };
            }
        });
    }, [connectedAt, filePath, key, maxPreviewBytes, mime, sessionId]);

    if (!enabled || !mime) return DISABLED;
    if (tooLarge || (value?.status === 'loaded' && maxPreviewBytes !== null
        && value.sizeBytes !== undefined && value.sizeBytes > maxPreviewBytes)) {
        return { status: 'error', uri: null, error: t('files.imagePreviewTooLarge') };
    }
    if (value?.status === 'loaded') return { status: 'loaded', uri: value.uri, svgXml: value.svgXml ?? null, error: null };
    if (value?.status === 'error') return { status: 'error', uri: null, error: value.error };
    return LOADING;
}
