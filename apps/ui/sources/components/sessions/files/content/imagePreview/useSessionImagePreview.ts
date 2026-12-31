import * as React from 'react';

import { getImageMimeTypeFromPath } from '@/scm/utils/filePresentation';
import { t } from '@/text';
import { useSetting, useSocketLastConnectedAt } from '@/sync/domains/state/storage';
import {
    createSessionFilePreviewSource,
    SESSION_FILE_PREVIEW_SIZE_LIMIT_ERROR,
} from '@/sync/domains/sessionFilePreviews/createSessionFilePreviewSource';

import { ImagePreviewCache, type ImagePreviewCacheKey, type ImagePreviewCacheValue } from './imagePreviewCache';

export type SessionImagePreviewState =
    | Readonly<{ status: 'disabled'; uri: null; error: null }>
    | Readonly<{ status: 'loading'; uri: null; error: null }>
    | Readonly<{ status: 'loaded'; uri: string; svgXml: string | null; error: null }>
    | Readonly<{ status: 'error'; uri: null; error: string }>;

const imagePreviewCache = new ImagePreviewCache({
    maxEntries: 32,
    maxTotalBytes: 128 * 1024 * 1024,
    now: () => Date.now(),
});

function resolveImageMimeType(input: Readonly<{ filePath: string; mimeType?: string | null }>): string | null {
    const raw = typeof input.mimeType === 'string' && input.mimeType.trim().length > 0 ? input.mimeType.trim() : null;
    const resolved = raw ?? getImageMimeTypeFromPath(input.filePath);
    if (!resolved || !resolved.startsWith('image/')) return null;
    return resolved;
}

function readCachedPreview(
    key: ImagePreviewCacheKey,
    connectedAt: number | null,
): ImagePreviewCacheValue | null {
    const cached = imagePreviewCache.get(key);
    if (cached?.status !== 'error' || cached.failedOnConnection === undefined) return cached;
    return cached.failedOnConnection === connectedAt ? cached : null;
}

function runCleanup(cleanup: (() => void | Promise<void>) | null | undefined): void {
    if (typeof cleanup !== 'function') return;
    void Promise.resolve(cleanup()).catch(() => undefined);
}

export function useSessionImagePreview(input: Readonly<{
    sessionId: string;
    filePath: string;
    enabled: boolean;
    cacheKey?: string | null;
    mimeType?: string | null;
    sizeBytes?: number | null;
}>): SessionImagePreviewState {
    const sessionId = input.sessionId;
    const filePath = input.filePath;
    const enabled = input.enabled === true;
    const cacheKey =
        typeof input.cacheKey === 'string' && input.cacheKey.trim().length > 0
            ? input.cacheKey.trim()
            : null;
    const sizeBytes =
        typeof input.sizeBytes === 'number' && Number.isFinite(input.sizeBytes)
            ? Math.max(0, input.sizeBytes)
            : null;

    const mime = React.useMemo(() => resolveImageMimeType({ filePath, mimeType: input.mimeType }), [filePath, input.mimeType]);
    const canCache = Boolean(cacheKey);
    const connectedAt = useSocketLastConnectedAt();
    const connectedAtRef = React.useRef(connectedAt);
    connectedAtRef.current = connectedAt;

    const cacheMaxEntriesSetting = useSetting('filesImagePreviewCacheMaxEntries');
    const cacheMaxTotalBytesSetting = useSetting('filesImagePreviewCacheMaxTotalBytes');
    const maxPreviewBytesSetting = useSetting('filesImagePreviewMaxBytes');

    const cacheLimits = React.useMemo(() => {
        const maxEntries = typeof cacheMaxEntriesSetting === 'number' && Number.isFinite(cacheMaxEntriesSetting)
            ? Math.max(0, cacheMaxEntriesSetting)
            : 0;
        const maxTotalBytes = typeof cacheMaxTotalBytesSetting === 'number' && Number.isFinite(cacheMaxTotalBytesSetting)
            ? Math.max(0, cacheMaxTotalBytesSetting)
            : 0;
        return { maxEntries, maxTotalBytes };
    }, [cacheMaxEntriesSetting, cacheMaxTotalBytesSetting]);

    const maxPreviewBytes = React.useMemo(() => {
        const raw = typeof maxPreviewBytesSetting === 'number' && Number.isFinite(maxPreviewBytesSetting) ? maxPreviewBytesSetting : 0;
        return Math.max(0, raw);
    }, [maxPreviewBytesSetting]);

    const lastAppliedLimitsRef = React.useRef<typeof cacheLimits | null>(null);
    React.useEffect(() => {
        const last = lastAppliedLimitsRef.current;
        if (last && last.maxEntries === cacheLimits.maxEntries && last.maxTotalBytes === cacheLimits.maxTotalBytes) {
            return;
        }
        imagePreviewCache.setLimits(cacheLimits);
        lastAppliedLimitsRef.current = cacheLimits;
    }, [cacheLimits]);

    const [state, setState] = React.useState<SessionImagePreviewState>(() => {
        if (!enabled || !mime) return { status: 'disabled', uri: null, error: null };
        if (canCache) {
            const cached = readCachedPreview({ sessionId, signature: cacheKey!, filePath }, connectedAt);
            if (cached?.status === 'loaded') return { status: 'loaded', uri: cached.uri, svgXml: cached.svgXml ?? null, error: null };
            if (cached?.status === 'error') return { status: 'error', uri: null, error: cached.error };
        }
        return { status: 'loading', uri: null, error: null };
    });
    // The connection the shown failure happened on. Undefined when reading again cannot help.
    const failedOnConnectionRef = React.useRef<number | null | undefined>(undefined);
    const [retryCount, retry] = React.useReducer((count: number) => count + 1, 0);
    const lastRunRef = React.useRef({ sessionId, filePath, cacheKey, retryCount });
    const transientCleanupRef = React.useRef<(() => void | Promise<void>) | null>(null);

    const clearTransientPreview = React.useCallback(() => {
        const cleanup = transientCleanupRef.current;
        transientCleanupRef.current = null;
        runCleanup(cleanup);
    }, []);

    React.useEffect(() => {
        const lastRun = lastRunRef.current;
        lastRunRef.current = { sessionId, filePath, cacheKey, retryCount };
        // Another picture opened in the same render as the retry starts from its own loading state.
        const isRetry = lastRun.retryCount !== retryCount
            && lastRun.sessionId === sessionId
            && lastRun.filePath === filePath
            && lastRun.cacheKey === cacheKey;
        failedOnConnectionRef.current = undefined;

        if (!enabled || !mime) {
            clearTransientPreview();
            setState({ status: 'disabled', uri: null, error: null });
            return;
        }

        const tooLarge =
            maxPreviewBytes > 0 &&
            sizeBytes != null &&
            sizeBytes > maxPreviewBytes;
        if (tooLarge) {
            const errorMessage = t('files.imagePreviewTooLarge');
            if (canCache) {
                imagePreviewCache.set(
                    { sessionId, signature: cacheKey!, filePath },
                    { status: 'error', error: errorMessage },
                );
            }
            clearTransientPreview();
            setState({ status: 'error', uri: null, error: errorMessage });
            return;
        }

        if (canCache) {
            const cached = readCachedPreview({ sessionId, signature: cacheKey!, filePath }, connectedAtRef.current);
            if (cached?.status === 'loaded') {
                clearTransientPreview();
                setState({ status: 'loaded', uri: cached.uri, svgXml: cached.svgXml ?? null, error: null });
                return;
            }
            if (cached?.status === 'error') {
                clearTransientPreview();
                failedOnConnectionRef.current = cached.failedOnConnection;
                setState({ status: 'error', uri: null, error: cached.error });
                return;
            }
        }

        let cancelled = false;
        const readConnectedAt = connectedAtRef.current;
        // Another view of the same picture may have loaded it meanwhile. Replacing its entry would
        // delete the file that view is showing.
        const showPictureLoadedElsewhere = (): boolean => {
            const cached = canCache ? imagePreviewCache.get({ sessionId, signature: cacheKey!, filePath }) : null;
            if (cached?.status !== 'loaded') return false;
            setState({ status: 'loaded', uri: cached.uri, svgXml: cached.svgXml ?? null, error: null });
            return true;
        };
        const reportFailure = (error: string) => {
            if (showPictureLoadedElsewhere()) return;
            const canReadAgain = error !== SESSION_FILE_PREVIEW_SIZE_LIMIT_ERROR;
            if (canReadAgain && readConnectedAt !== connectedAtRef.current) {
                // Cut off by a connection that has been replaced since: not a failure to show, read it again.
                retry();
                return;
            }
            const failedOnConnection = canReadAgain ? readConnectedAt : undefined;
            if (canCache) {
                imagePreviewCache.set(
                    { sessionId, signature: cacheKey!, filePath },
                    { status: 'error', error, failedOnConnection },
                );
            }
            failedOnConnectionRef.current = failedOnConnection;
            setState({ status: 'error', uri: null, error });
        };
        clearTransientPreview();
        // A retry keeps showing what is on screen until the picture arrives.
        if (!isRetry) setState({ status: 'loading', uri: null, error: null });

        void (async () => {
            try {
                const res = await createSessionFilePreviewSource({
                    sessionId,
                    filePath,
                    mimeType: mime,
                    maxBytes: maxPreviewBytes > 0 ? maxPreviewBytes : undefined,
                });
                if (!res.ok) {
                    if (cancelled) return;
                    reportFailure(res.error.trim().length > 0 ? res.error : t('files.fileReadFailed'));
                    return;
                }

                const source = res.source;
                if (cancelled || showPictureLoadedElsewhere()) {
                    runCleanup(source.cleanup);
                    return;
                }

                if (canCache) {
                    imagePreviewCache.set(
                        { sessionId, signature: cacheKey!, filePath },
                        {
                            status: 'loaded',
                            uri: source.uri,
                            svgXml: source.svgXml,
                            cacheSizeBytes: source.cacheSizeBytes,
                            cleanup: source.cleanup,
                        },
                    );
                } else {
                    transientCleanupRef.current = source.cleanup;
                }
                setState({ status: 'loaded', uri: source.uri, svgXml: source.svgXml, error: null });
            } catch (err) {
                if (cancelled) return;
                reportFailure(err instanceof Error ? err.message : t('files.fileReadFailed'));
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [cacheKey, canCache, clearTransientPreview, enabled, filePath, maxPreviewBytes, mime, retryCount, sessionId, sizeBytes]);

    // A dropped connection cuts off whatever was being read. Read it once more on each newer connection.
    React.useEffect(() => {
        const failedOnConnection = failedOnConnectionRef.current;
        if (state.status !== 'error' || failedOnConnection === undefined) return;
        if (failedOnConnection !== connectedAt) retry();
    }, [connectedAt, state]);

    React.useEffect(() => () => {
        clearTransientPreview();
    }, [clearTransientPreview]);

    return state;
}
