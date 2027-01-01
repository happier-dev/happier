import * as React from 'react';
import type { ComposerContentHandleV1} from '@happier-dev/protocol/runtime/input/composerContentV1';
import type { SessionAttachmentHandleV1 } from '@happier-dev/protocol/transfers/sessions/sessionAttachmentHandleV1';

import { resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { t } from '@/text';
import { useSessionWorkspacePreviewTarget } from '@/components/sessions/model/useSessionMachineTarget';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import {
    createBytesPreviewSource,
    createComposerStagedMediaPreviewSource,
    createSessionFilePreviewSource,
    createSessionAttachmentPreviewSource,
    type SessionFilePreviewSource,
} from '@/sync/domains/sessionFilePreviews/createSessionFilePreviewSource';
import { FILE_PREVIEW_MAX_BYTES, imagePreviewCache, resolveAttachmentPreviewCacheScopeId, resolveImagePreviewCacheKey, type ImagePreviewCacheProgress, type ImagePreviewCacheValue } from './imagePreviewCache';
import { buildWorkspacePreviewIdentity } from './buildWorkspacePreviewIdentity';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { classifyTransferFailure, readTransferFailureCode } from '@/sync/domains/transfers/runtime/transferRuntime';
import { subscribeMachineRpcRecovery, subscribeSessionRpcRecovery } from '@/sync/runtime/orchestration/serverScopedRpc/subscribeMachineRpcRecovery';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';

/** `text`: a small preview made of text (first lines, a page standing still). It is held like any other preview. */
export type ResourceFilePreviewBytes = Uint8Array | Readonly<{ bytes: Uint8Array; mimeType: string }>
    | Readonly<{ text: string; mimeType: string }> | Readonly<{ rawBytes: Uint8Array }>;

export type ResourceFilePreviewSource = Readonly<{
    kind: 'resource';
    /** Qualified resource/message/blob identity, including the owning Home and Account. */
    id: string;
    name: string;
    lifetime: Pick<ServerAccountScopeLifetime, 'isCurrent' | 'onRetire'>;
}> & (Readonly<{
    readBytes: (signal: AbortSignal) => Promise<ResourceFilePreviewBytes>;
}> | Readonly<{
    resolveWorkspaceFile: (signal: AbortSignal) => Promise<Readonly<{
        scope: WorkspaceScopeBase; filePath: string; accountScope: ServerAccountScope;
    }>>;
}>);

export type FilePreviewSource =
    | Readonly<{ kind: 'workspace'; scope: WorkspaceScopeBase; filePath: string }>
    | Readonly<{ kind: 'session'; sessionId: string; serverId?: string | null; filePath: string }>
    | Readonly<{ kind: 'attachment'; handle: SessionAttachmentHandleV1; fileName: string; serverId?: string | null; lifetime?: ServerAccountScopeLifetime }>
    | Readonly<{ kind: 'composerStage'; handle: ComposerContentHandleV1 }>
    | Readonly<{ kind: 'bytes'; bytes: Uint8Array; name: string }>
    | ResourceFilePreviewSource
    | Readonly<{ kind: 'uri'; uri: string }>;

export type UseFilePreviewSourceInput = Readonly<{
    enabled: boolean;
    source: FilePreviewSource;
    cacheKey?: string | null;
    /** Owner-allocated admitted read shared by dependent wells/stage, not a mutable file's version. */
    acquisitionKey?: string;
    /** Explicit consumer retry; restarts unkeyed reads and requests fresh keyed bytes. */
    retryCount?: number;
    cacheScopeId?: string | null;
    mimeType?: string | null;
    sizeBytes?: number | null;
    maxBytes?: number | null;
    /** Observe already materialized bytes; never starts a transfer or a bytes sink. */
    cacheOnly?: boolean;
}>;
/** The bytes of a preview still on its way: "Downloading 2.1 of 8.4 MB" (lab files FV6d, FV5l). */
export type FilePreviewProgress = Readonly<{ receivedBytes: number; totalBytes: number }>;

export type FilePreviewSourceState =
    | Readonly<{ status: 'disabled'; uri: null; error: null }>
    | Readonly<{ status: 'loading'; uri: null; error: null; progress?: FilePreviewProgress }>
    | Readonly<{ status: 'loaded'; uri: string; error: null; byteLength?: number; mimeType?: string; text?: string; bytes?: Uint8Array }>
    | Readonly<{ status: 'error'; uri: null; error: string; errorCode: string | null }>;

/** Progress re-renders only when what it shows moves: a tenth of a megabyte or half a percent of the bar. */
function sameShownProgress(previous: FilePreviewProgress, next: FilePreviewProgress): boolean {
    if (previous.totalBytes !== next.totalBytes) return false;
    if (next.receivedBytes >= next.totalBytes) return previous.receivedBytes >= previous.totalBytes;
    const step = Math.max(100_000, next.totalBytes / 200);
    return Math.floor(previous.receivedBytes / step) === Math.floor(next.receivedBytes / step);
}

function cleanupPreviewSource(source: SessionFilePreviewSource): () => void | Promise<void> {
    return source.kind === 'object-url' ? source.revoke : source.delete;
}

function previewState(value: ImagePreviewCacheValue, maxBytes: number | null): FilePreviewSourceState {
    if (value.status === 'error') return { status: 'error', uri: null, error: value.error, errorCode: value.errorCode ?? null };
    if (maxBytes !== null && typeof value.byteLength === 'number' && value.byteLength > maxBytes) {
        return { status: 'error', uri: null, error: t('files.imagePreviewTooLarge'), errorCode: 'too_large' };
    }
    return { status: 'loaded', uri: value.uri, error: null,
        ...(typeof value.byteLength === 'number' ? { byteLength: value.byteLength } : {}),
        ...(value.mimeType ? { mimeType: value.mimeType } : {}),
        ...(value.text === undefined ? {} : { text: value.text }),
        ...(value.bytes === undefined ? {} : { bytes: value.bytes }) };
}

export function useFilePreviewSource(input: UseFilePreviewSourceInput): FilePreviewSourceState {
    const source = input.source;
    const enabled = input.enabled === true;
    const cacheOnly = input.cacheOnly === true;
    const kind = source.kind;
    const sessionTarget = useSessionWorkspacePreviewTarget(
        enabled && source.kind === 'session' ? source.sessionId : null,
        enabled && source.kind === 'session' ? source.serverId : null,
    );
    const rawScope = source.kind === 'workspace' ? source.scope : sessionTarget?.status === 'ready' ? sessionTarget : null;
    const managedWorkspace = rawScope?.workspace;
    const scope = React.useMemo<WorkspaceScopeBase | null>(() => rawScope
        ? { serverId: rawScope.serverId, machineId: rawScope.machineId, rootPath: rawScope.rootPath,
            ...(managedWorkspace ? { workspace: managedWorkspace } : {}) } : null,
    [rawScope?.serverId, rawScope?.machineId, rawScope?.rootPath, managedWorkspace]);
    const stage = source.kind === 'composerStage' ? source.handle : null;
    const attachment = source.kind === 'attachment' ? source.handle : null;
    const bytes = source.kind === 'bytes' ? source.bytes : null;
    const directUri = source.kind === 'uri' ? source.uri : null;
    // A retained preview is private to the Account that opened it and leaves the shared cache with it. A resource
    // names its own lifetime; without an Account (signed out, or not signed in yet) nothing is retained.
    const boundLifetime = source.kind === 'resource' || source.kind === 'attachment' ? source.lifetime : undefined;
    const accountLifetime = useActiveServerAccountScopeLifetime(enabled && !boundLifetime && kind !== 'uri');
    const attachmentHome = usePreferredServerIdForSession({
        sessionId: attachment?.sessionId ?? '',
        serverId: source.kind === 'attachment' ? source.serverId : null,
    }, enabled && attachment !== null);
    const activeAttachmentLifetime = attachment && selectActiveServerAccountScopeForServer(accountLifetime?.scope ?? null, attachmentHome)
        ? accountLifetime : null;
    const { binding: attachmentBinding, resolution: attachmentResolution } = useServerCredentialAccountScopeBinding(
        enabled && attachment && !boundLifetime && !activeAttachmentLifetime ? attachmentHome : null,
    );
    const attachmentLifetime = source.kind === 'attachment'
        ? source.lifetime ?? activeAttachmentLifetime ?? attachmentBinding
        : null;
    const lifetime = attachment ? attachmentLifetime : boundLifetime ?? accountLifetime;
    const waitingForAttachmentScope = attachmentHome !== null && attachmentLifetime === null;
    const filePath = source.kind === 'workspace' || source.kind === 'session' ? source.filePath
        : source.kind === 'attachment' ? source.fileName
        : source.kind === 'composerStage' ? source.handle.name
        : source.kind === 'bytes' || source.kind === 'resource' ? source.name : source.uri;
    const sizeBytes = stage?.sizeBytes ?? bytes?.byteLength ?? input.sizeBytes ?? null;
    const viewer = resolveFileViewerKind({ path: filePath, mimeType: stage?.mimeType ?? input.mimeType });
    const mimeType = viewer.mimeType;
    const maxBytes = input.maxBytes !== undefined ? input.maxBytes : viewer.kind === 'video' ? null : FILE_PREVIEW_MAX_BYTES;
    const normalizedMaxBytes = maxBytes === null ? null : typeof maxBytes === 'number' && Number.isFinite(maxBytes) ? Math.max(0, maxBytes) : 0;
    const retryCount = input.retryCount ?? 0;
    const cacheScopeId = !enabled ? '' : input.cacheScopeId?.trim() || (source.kind === 'attachment'
        ? resolveAttachmentPreviewCacheScopeId(source.handle, attachmentLifetime?.scope ?? null, source.serverId)
        : stage ? JSON.stringify(['composer-stage', stage.executionTarget.serverId, stage.executionTarget.machineId, stage.owner.pluginId, stage.owner.localId, stage.id])
        : scope ? buildWorkspacePreviewIdentity(scope, filePath, sizeBytes, null).cacheScopeId
        : source.kind === 'session' ? source.serverId ? JSON.stringify([source.serverId, source.sessionId]) : source.sessionId
        : source.kind === 'resource' ? source.id : source.kind === 'bytes' ? 'bytes' : '');
    const revisionKey = enabled ? resolveImagePreviewCacheKey({ cacheScopeId, filePath,
        cacheKey: input.cacheKey ?? stage?.sha256, acquisitionKey: input.acquisitionKey, retryCount })?.signature ?? null : null;
    const cacheKey = lifetime ? revisionKey : null;
    const stageIdentity = enabled && stage ? JSON.stringify(stage) : null;
    const attachmentIdentity = enabled && attachment ? JSON.stringify(attachment) : null;
    // Disabled previews have no acquisition identity. A Review text row may carry a repository-sized
    // revision; only a consumer of preview bytes needs to prepare or serialize it.
    const identity = enabled ? JSON.stringify([kind, cacheScopeId, revisionKey, retryCount, filePath, mimeType, sizeBytes, normalizedMaxBytes, stageIdentity, attachmentIdentity]) : '';
    const [resource, setResource] = React.useState<Readonly<{ identity: string; bytes: Uint8Array | null; state: FilePreviewSourceState }> | null>(null);
    const [progress, setProgress] = React.useState<Readonly<{ identity: string; value: FilePreviewProgress }> | null>(null);
    const [, bumpCacheSync] = React.useReducer((value: number) => value + 1, 0);
    const sourceRef = React.useRef(source);
    sourceRef.current = source;

    const previewByteLimit = viewer.previewable ? normalizedMaxBytes : null;
    const tooLarge = previewByteLimit !== null && sizeBytes !== null && sizeBytes > previewByteLimit;
    const canServeFromCache = enabled && !tooLarge && directUri === null && lifetime?.isCurrent() !== false
        && cacheKey !== null && !((kind === 'workspace' || kind === 'session') && !scope);
    const peekedCacheValue = canServeFromCache
        ? imagePreviewCache.peek({ sessionId: cacheScopeId, signature: cacheKey, filePath })
        : null;
    const peekedPreviewState = React.useMemo(
        () => (peekedCacheValue ? previewState(peekedCacheValue, previewByteLimit) : null),
        [peekedCacheValue, previewByteLimit],
    );

    React.useEffect(() => {
        if (!enabled || kind === 'uri' || waitingForAttachmentScope || ((kind === 'workspace' || kind === 'session') && !scope)) {
            setResource(null);
            return;
        }
        let active = true;
        let retired = lifetime?.isCurrent() === false;
        const controller = new AbortController();
        const key = cacheKey && !tooLarge ? { sessionId: cacheScopeId, signature: cacheKey, filePath } : null;
        let uncached: ImagePreviewCacheValue | null = null;
        let stopRecovery: (() => void) | null = null;
        const endRecovery = () => {
            stopRecovery?.();
            stopRecovery = null;
        };
        const publish = (value: ImagePreviewCacheValue) => {
            if (active && !retired && lifetime?.isCurrent() !== false) setResource({ identity, bytes, state: previewState(value, previewByteLimit) });
        };
        const retirement = lifetime?.onRetire(() => {
            retired = true;
            endRecovery();
            controller.abort();
            imagePreviewCache.invalidateSession(cacheScopeId);
            if (active) { setResource(null); setProgress(null); bumpCacheSync(); }
        });
        if (retired) {
            imagePreviewCache.invalidateSession(cacheScopeId);
            setResource(null);
            return () => { active = false; retirement?.dispose(); };
        }
        let observedValue: ImagePreviewCacheValue | null = null;
        let initialValue = true;
        if (key) imagePreviewCache.retain(key);
        const stopValue = key ? imagePreviewCache.observeValue(key, value => {
            const previousValue = observedValue;
            observedValue = value;
            if (initialValue) {
                initialValue = false;
                // Render already served this exact value through peek.
                if (value === peekedCacheValue) return;
            }
            if (value) {
                endRecovery();
                publish(value);
            } else if (active && previousValue) {
                setResource(null);
                bumpCacheSync();
            }
        }) : null;
        if (cacheOnly || observedValue) {
            return () => {
                active = false;
                retirement?.dispose();
                stopValue?.();
                if (key) imagePreviewCache.release(key);
            };
        }
        const report = (value: ImagePreviewCacheProgress) => {
            if (!active) return;
            setProgress(previous => previous?.identity === identity && sameShownProgress(previous.value, value)
                ? previous : { identity, value });
        };
        const readResourcePreview = async (
            current: ResourceFilePreviewSource, signal: AbortSignal, onProgress: (value: ImagePreviewCacheProgress) => void,
        ) => {
            if ('resolveWorkspaceFile' in current) {
                const file = await current.resolveWorkspaceFile(signal);
                return createSessionFilePreviewSource({
                    ...file, mimeType, maxBytes: normalizedMaxBytes, expectedSizeBytes: sizeBytes, signal, onProgress,
                });
            }
            const resource = await current.readBytes(signal);
            if ('rawBytes' in resource) {
                signal.throwIfAborted();
                const bytes = resource.rawBytes;
                if (normalizedMaxBytes !== null && bytes.byteLength > normalizedMaxBytes) {
                    return { status: 'error', error: t('files.imagePreviewTooLarge'), errorCode: 'too_large' } as const;
                }
                return { status: 'loaded', uri: '', bytes, byteLength: bytes.byteLength } as const;
            }
            if ('text' in resource) {
                signal.throwIfAborted();
                return { status: 'loaded', uri: '', text: resource.text, mimeType: resource.mimeType, byteLength: resource.text.length * 2 } as const;
            }
            return createBytesPreviewSource({
                bytes: resource instanceof Uint8Array ? resource : resource.bytes,
                mimeType: resource instanceof Uint8Array ? mimeType : resource.mimeType,
                fileName: filePath,
                maxBytes: normalizedMaxBytes,
                signal,
            });
        };
        const load = async (signal: AbortSignal, onProgress: (value: ImagePreviewCacheProgress) => void): Promise<ImagePreviewCacheValue> => {
            const current = sourceRef.current;
            try {
                const result = current.kind === 'resource'
                    ? await readResourcePreview(current, signal, onProgress)
                    : current.kind === 'composerStage'
                    ? await createComposerStagedMediaPreviewSource({ handle: current.handle, maxBytes: normalizedMaxBytes, signal })
                    : current.kind === 'attachment'
                    ? await createSessionAttachmentPreviewSource({ handle: current.handle, lifetime: attachmentLifetime ?? undefined, fileName: filePath, mimeType, maxBytes: normalizedMaxBytes, expectedSizeBytes: sizeBytes, signal, onProgress })
                    : current.kind === 'bytes'
                    ? await createBytesPreviewSource({ bytes: current.bytes, fileName: filePath, mimeType, maxBytes: normalizedMaxBytes, signal })
                    : await createSessionFilePreviewSource({ scope: scope!, filePath, mimeType, maxBytes: normalizedMaxBytes, expectedSizeBytes: sizeBytes, signal, onProgress });
                if ('status' in result) return result;
                if (!result.ok) return { status: 'error', error: result.errorCode === 'too_large' ? t('files.imagePreviewTooLarge') : result.error || t('files.fileReadFailed'),
                    ...(result.errorCode ? { errorCode: result.errorCode } : {}) };
                return { status: 'loaded', uri: result.source.uri, byteLength: result.source.byteLength, mimeType: result.source.mimeType, cleanup: cleanupPreviewSource(result.source) };
            } catch (error) {
                // A resource may name its own reason, such as a copy this reader may not open.
                const errorCode = readTransferFailureCode(error)
                    ?? (error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined);
                return { status: 'error', error: error instanceof Error ? error.message : t('files.fileReadFailed'),
                    ...(errorCode ? { errorCode } : {}) };
            }
        };
        const stopObserving = key ? imagePreviewCache.observeProgress(key, report) : null;
        let reading = false;
        let retryOnRecovery = false;
        let recoveredWhileReading = false;
        const read = () => {
            reading = true;
            recoveredWhileReading = false;
            const pending = tooLarge
                ? Promise.resolve<ImagePreviewCacheValue>({ status: 'error', error: t('files.imagePreviewTooLarge'), errorCode: 'too_large' })
                : key ? imagePreviewCache.load(key, load, lifetime ?? undefined) : load(controller.signal, report).then(value => {
                    uncached = value;
                    if (!active && value.status === 'loaded') void Promise.resolve(value.cleanup?.()).catch(() => undefined);
                    return value;
                });
            void pending.then(value => {
                if (!active || retired) return;
                reading = false;
                const reason = value.status === 'error' ? classifyTransferFailure(value) : null;
                retryOnRecovery = reason === 'carrierUnavailable' || reason === 'carrierInterrupted' || reason === 'unreachable';
                if (!retryOnRecovery) endRecovery();
                if (retryOnRecovery && recoveredWhileReading) {
                    read();
                    return;
                }
                // Keyed successes arrive through the shared cache subscription.
                if (!key || value.status === 'error') publish(value);
            });
        };
        const recover = () => {
            if (!active || retired) return;
            if (reading) recoveredWhileReading = true;
            else if (retryOnRecovery) read();
        };
        const attachmentSessionId = sourceRef.current.kind === 'attachment' ? sourceRef.current.handle.sessionId : null;
        if (!tooLarge && attachmentSessionId && attachmentLifetime) {
            stopRecovery = subscribeSessionRpcRecovery({ sessionId: attachmentSessionId, lifetime: attachmentLifetime }, recover);
        } else if (!tooLarge && scope && accountLifetime
            && selectActiveServerAccountScopeForServer(accountLifetime.scope, scope.serverId)) {
            stopRecovery = subscribeMachineRpcRecovery({
                serverId: scope.serverId, machineId: scope.machineId, expectedAccountId: accountLifetime.scope.accountId,
            }, recover);
        }
        read();
        return () => {
            active = false;
            retirement?.dispose();
            endRecovery();
            stopObserving?.();
            stopValue?.();
            controller.abort();
            if (key) imagePreviewCache.release(key);
            else if (uncached?.status === 'loaded') void Promise.resolve(uncached.cleanup?.()).catch(() => undefined);
        };
    }, [enabled, cacheOnly, identity, kind, cacheScopeId, cacheKey, filePath, mimeType, sizeBytes, normalizedMaxBytes, previewByteLimit, scope, bytes, tooLarge, lifetime, accountLifetime, attachmentLifetime, waitingForAttachmentScope, attachment?.sessionId]);

    if (!enabled) return { status: 'disabled', uri: null, error: null };
    if (waitingForAttachmentScope && attachmentResolution.kind !== 'resolving') {
        return { status: 'error', uri: null, error: t('files.fileReadFailed'), errorCode: 'resource_unavailable' };
    }
    if (lifetime?.isCurrent() === false) return { status: 'error', uri: null, error: t('files.fileReadFailed'), errorCode: 'resource_unavailable' };
    if (directUri !== null) return { status: 'loaded', uri: directUri, error: null };
    if (resource?.identity === identity && resource.bytes === bytes) return resource.state;
    if (peekedPreviewState) return peekedPreviewState;
    if (cacheOnly) return { status: 'disabled', uri: null, error: null };
    if (sessionTarget?.status === 'unavailable') {
        return { status: 'error', uri: null, error: t('files.fileReadFailed'), errorCode: 'target_unavailable' };
    }
    return progress?.identity === identity
        ? { status: 'loading', uri: null, error: null, progress: progress.value }
        : { status: 'loading', uri: null, error: null };
}

