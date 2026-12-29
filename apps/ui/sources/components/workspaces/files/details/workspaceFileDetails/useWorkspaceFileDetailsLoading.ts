import * as React from 'react';
import { t } from '@/text';
import { getActiveServerAccountScope, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { subscribeAcknowledgedWorkspaceFileWrites } from '@/sync/domains/workspaces/files/workspaceFileAcknowledgements';
import { tryBuildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';
import { describeOversizeTextPreview, refreshWorkspaceFileDetails, type WorkspaceFileDetailsFileContent } from './refreshWorkspaceFileDetails';
import { publishSavedWorkspaceFileDetails, reconcileWorkspaceFileDetails, type SavedWorkspaceFileDetails } from './reconcileWorkspaceFileDetails';

type Input = Omit<Parameters<typeof refreshWorkspaceFileDetails>[0], 'scope' | 'signal'> & { scope: Parameters<typeof refreshWorkspaceFileDetails>[0]['scope'] | null } & Readonly<{ accountId?: string | null; isActive: boolean; refreshFingerprint: string; onCompletePreview?: () => void }>;

/** Owns retained details state and publication for the currently active request. */
export function useWorkspaceFileDetailsLoading(input: Input) {
    const { scope, filePath, diffMode, fileEntryKind, filePreviousPath, fileHasIncludedDelta, isBinaryContent,
        maxImagePreviewBytes, previewSlice, readAsText, readForEdit, includeDiff, includeFile, snapshotSignature, isActive, refreshFingerprint, onCompletePreview } = input;
    // Explicit callers own their captured Account; only legacy unscoped callers may capture the matching active Home.
    const accountId = input.accountId === undefined
        ? selectActiveServerAccountScopeForServer(getActiveServerAccountScope(), scope?.serverId ?? null)?.accountId ?? null
        : input.accountId;
    const wantsDiff = includeDiff !== false && !readAsText;
    const loadsDiffImmediately = wantsDiff && (!previewSlice || readForEdit === true);
    const [fileContent, setFileContent] = React.useState<WorkspaceFileDetailsFileContent | null>(null);
    const [diffContent, setDiffContent] = React.useState<string | null>(null);
    const [isDiffLoading, setIsDiffLoading] = React.useState(loadsDiffImmediately);
    const [isLoading, setIsLoading] = React.useState(true);
    const [failure, setFailure] = React.useState<Readonly<{ message: string; code?: string }> | null>(null);
    const [fileWriteSupported, setFileWriteSupported] = React.useState(true);
    const [staleSince, setStaleSince] = React.useState<number | null>(null);
    const [lastOwnWriteHash, setLastOwnWriteHash] = React.useState<string | null>(null);
    const [tooLarge, setTooLarge] = React.useState<NonNullable<Awaited<ReturnType<typeof refreshWorkspaceFileDetails>>['tooLarge']> | null>(null);
    const publication = React.useRef({ fileContent, diffContent, fileWriteSupported, staleSince, lastOwnWriteHash });
    publication.current = { fileContent, diffContent, fileWriteSupported, staleSince, lastOwnWriteHash };
    const hydrated = React.useRef(false);
    const request = React.useRef<object | null>(null);
    const transferAbort = React.useRef<AbortController | null>(null);
    const reusableFile = React.useRef<{ key: string; diffMode: Input['diffMode']; includeDiff: Input['includeDiff']; diffFresh: boolean; value: NonNullable<Input['reuseFile']> } | null>(null);
    const ackCounterRef = React.useRef(0);
    const publishedAckTokenRef = React.useRef(0);
    const workspaceKey = scope ? tryBuildWorkspaceCacheKey(scope) : null;
    const resourceKey = JSON.stringify([workspaceKey, accountId, filePath, readAsText === true]);
    const activeResource = React.useRef(resourceKey);
    activeResource.current = resourceKey;
    const [contentResource, setContentResource] = React.useState(resourceKey);
    if (contentResource !== resourceKey) {
        setContentResource(resourceKey);
        setFileContent(null);
        setDiffContent(null);
        setFailure(null);
        setIsLoading(true);
        setFileWriteSupported(true);
        setStaleSince(null);
        setLastOwnWriteHash(null);
        setTooLarge(null);
        publication.current = { fileContent: null, diffContent: null, fileWriteSupported: true, staleSince: null, lastOwnWriteHash: null };
        hydrated.current = false;
        reusableFile.current = null;
        request.current = null;
    }
    const fileFacts = JSON.stringify([resourceKey, snapshotSignature, refreshFingerprint, maxImagePreviewBytes, isBinaryContent, readForEdit === true]);
    const fileKey = JSON.stringify([fileFacts, previewSlice]);
    const diffResourceKey = JSON.stringify([resourceKey, diffMode, previewSlice]);
    const [diffResource, setDiffResource] = React.useState(diffResourceKey);
    if (diffResource !== diffResourceKey) {
        setDiffResource(diffResourceKey);
        // Clearing a settled preview keeps the bytes and patch just published by that read.
        if (previewSlice || reusableFile.current?.key !== fileKey || reusableFile.current.diffMode !== diffMode || !reusableFile.current.diffFresh) {
            setDiffContent(null);
            setIsDiffLoading(loadsDiffImmediately);
            publication.current = { ...publication.current, diffContent: null };
            request.current = null;
        }
    }

    const refreshAll = React.useCallback(async (options?: Readonly<{ background?: boolean; allowFileReuse?: boolean }>) => {
        if (!isActive || !scope) return;
        if (options?.allowFileReuse && includeFile === true && reusableFile.current?.key === fileKey
            && reusableFile.current.diffMode === diffMode
            && (includeDiff === false || (reusableFile.current.includeDiff === includeDiff && reusableFile.current.diffFresh))) return;
        if (!options?.allowFileReuse) reusableFile.current = null;
        transferAbort.current?.abort();
        const abort = new AbortController();
        transferAbort.current = abort;
        const current = {};
        request.current = current;
        setIsDiffLoading(loadsDiffImmediately);
        const heldFile = publication.current.fileContent;
        const loadingEditorText = readForEdit && (!heldFile || heldFile.partial);
        if (loadingEditorText || !hydrated.current || (!heldFile && !publication.current.diffContent)) setIsLoading(true);
        setFailure(null);
        try {
            const result = await refreshWorkspaceFileDetails({
                scope, filePath, diffMode, fileEntryKind, filePreviousPath, fileHasIncludedDelta, isBinaryContent,
                maxImagePreviewBytes, previewSlice, readAsText, readForEdit, includeDiff: wantsDiff, includeFile, snapshotSignature,
                signal: abort.signal,
                forceRefresh: options?.allowFileReuse !== true,
                reuseFile: options?.allowFileReuse && reusableFile.current?.key === fileKey
                    ? reusableFile.current.value : undefined,
                onDiffContent: (diff) => {
                    if (request.current !== current || !diff) return;
                    setDiffContent(diff);
                    setIsDiffLoading(false);
                    hydrated.current = true;
                    if (!loadingEditorText) setIsLoading(false);
                },
            });
            if (request.current !== current) return;
            const completePreview = Boolean(onCompletePreview && previewSlice && !readForEdit && !result.error
                && result.fileContent?.isBinary === false && !result.fileContent.partial);
            if (!result.error && result.fileContent) {
                reusableFile.current = { key: completePreview ? JSON.stringify([fileFacts, undefined]) : fileKey, diffMode, includeDiff, diffFresh: true, value: { fileContent: result.fileContent, fileWriteSupported: result.fileWriteSupported, tooLarge: result.tooLarge } };
            }
            if (result.error) reusableFile.current = null;
            const nextContent = result.fileContent ?? (includeFile === false && reusableFile.current?.key === fileKey
                ? reusableFile.current.value.fileContent : null);
            const next = reconcileWorkspaceFileDetails(publication.current, { ...result, fileContent: nextContent }, Date.now());
            publication.current = next;
            setFileContent(next.fileContent);
            setDiffContent(next.diffContent);
            setFileWriteSupported(next.fileWriteSupported);
            setStaleSince(next.staleSince);
            if (!result.error) setTooLarge(result.tooLarge ?? null);
            setFailure(result.error === null ? null : { message: result.error, code: result.errorCode });
            setIsDiffLoading(false);
            hydrated.current = true;
            setIsLoading(false);
            if (completePreview) onCompletePreview?.();
        } catch (err) {
            if (request.current !== current) return;
            reusableFile.current = null;
            setIsDiffLoading(false);
            const message = err instanceof Error ? err.message : t('files.fileReadFailed');
            setFailure({ message });
            const next = reconcileWorkspaceFileDetails(publication.current, { status: 'ready', error: message,
                fileContent: null, diffContent: null, fileWriteSupported: publication.current.fileWriteSupported }, Date.now());
            publication.current = next;
            setStaleSince(next.staleSince);
            setIsLoading(false);
        }
    }, [scope, filePath, diffMode, fileEntryKind, filePreviousPath, fileHasIncludedDelta, isBinaryContent, maxImagePreviewBytes, previewSlice, readAsText, readForEdit, includeDiff, wantsDiff, loadsDiffImmediately, includeFile, snapshotSignature, isActive, fileFacts, fileKey, onCompletePreview]);
    const readFileForSave = React.useCallback(async () => {
        if (activeResource.current !== resourceKey) return null;
        // Restored drafts have a byte hash, not serialization metadata. Reuse this
        // read owner; the editor verifies the returned version before writing.
        if (!publication.current.fileContent?.encoding) await refreshAll();
        return activeResource.current === resourceKey ? publication.current.fileContent : null;
    }, [refreshAll, resourceKey]);
    React.useEffect(() => {
        void refreshAll({ allowFileReuse: true });
        return () => {
            request.current = null;
            transferAbort.current?.abort();
            transferAbort.current = null;
        };
    }, [refreshAll, refreshFingerprint]);
    React.useEffect(() => {
        if (!scope || !accountId) return;
        let disposed = false;
        const unsubscribe = subscribeAcknowledgedWorkspaceFileWrites({ ...scope, accountId }, filePath, write => {
            if (activeResource.current !== resourceKey) return;
            // Neither cached bytes nor a read begun before this acknowledgement may publish again.
            reusableFile.current = null;
            request.current = null;
            transferAbort.current?.abort();
            const ackToken = ++ackCounterRef.current;
            publication.current = { ...publication.current, lastOwnWriteHash: write.hash };
            setLastOwnWriteHash(write.hash);
            // Defer the reread by one microtask so an in-tab editor save that immediately
            // publishes its acknowledged bytes/hash does not launch a duplicate file read.
            queueMicrotask(() => {
                if (disposed || activeResource.current !== resourceKey) return;
                if (publishedAckTokenRef.current === ackToken) return;
                // A hidden page retains its useful display, but refreshAll performs no IO until activation.
                void refreshAll();
            });
        });
        return () => {
            disposed = true;
            unsubscribe();
        };
    }, [scope, accountId, filePath, resourceKey, refreshAll]);
    const publishSavedFile = React.useCallback((value: SavedWorkspaceFileDetails) => {
        if (activeResource.current !== resourceKey) return;
        // A read started before this acknowledged write no longer owns publication.
        request.current = null;
        transferAbort.current?.abort();
        const next = publishSavedWorkspaceFileDetails(publication.current, value);
        publication.current = next;
        publishedAckTokenRef.current = ackCounterRef.current;
        const savedTooLarge = describeOversizeTextPreview(value.sizeBytes);
        reusableFile.current = next.fileContent?.encoding
            ? { key: fileKey, diffMode, includeDiff, diffFresh: false, value: { fileContent: next.fileContent, fileWriteSupported: true, tooLarge: savedTooLarge } }
            : null;
        hydrated.current = true;
        setFileContent(next.fileContent); setFileWriteSupported(true); setStaleSince(null); setFailure(null);
        setLastOwnWriteHash(next.lastOwnWriteHash);
        setTooLarge(savedTooLarge ?? null);
        setIsLoading(false); setIsDiffLoading(false);
    }, [diffMode, fileKey, includeDiff, resourceKey]);
    const previewContent = !readForEdit && tooLarge && !fileContent?.partial ? null : fileContent;
    return { fileContent: previewContent, diffContent, setDiffContent, isLoading, isDiffLoading, error: failure?.message ?? null,
        errorCode: failure?.code ?? null, fileWriteSupported, setFileWriteSupported, staleSince, lastOwnWriteHash, tooLarge,
        refreshAll, readFileForSave, publishSavedFile };
}
