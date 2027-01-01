import * as React from 'react';

import { describeAttachmentUploadFileSource, type AttachmentUploadSource, type AddWebAttachmentsOptions } from '@/sync/domains/attachments/attachmentsUploadFileSource';
import type { PickedAttachment, AttachmentFilePickerHandle } from '@/components/sessions/attachments/AttachmentFilePicker.types';
import type { AgentInputAttachment } from '@/components/sessions/agentInput/agentInputContracts';
import { Modal } from '@/modal';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { nativeReadClipboardImageAttachment } from '@/utils/files/nativeClipboardImageAttachment';
import { assertAttachmentDraftSourcesAvailable, readAttachmentDraftSourceId, readComposerAttachmentReferenceIds, removeSubmittedAttachmentDrafts, selectComposerAttachmentDrafts, type AttachmentDraft, type ComposerAttachmentReference } from './attachmentDraftModel';
import { areAttachmentDraftsLoadedForKey, flushAttachmentDraftsForKey, getAttachmentDraftsSnapshotForKey, isAttachmentDraftKeySettledEmpty, patchAttachmentDraftForKey, settleAttachmentDraftsForKey,
    retainAttachmentDraftsForKey, subscribeAttachmentDraftsForKey, writeAttachmentDraftsForKey } from './attachmentDraftMemoryStore';
import { admitAttachmentDraftSources, startEagerAttachmentDraftUploads, type AttachmentDraftEagerUploadTarget } from './attachmentDraftAdmission';
import { projectAttachmentDraftToAgentInputAttachment, resolveAttachmentMediaPresentation } from './attachmentDraftPresentation';
import { composerPictureStageEdit } from '@/components/sessions/composer/replaceComposerPicture';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

export function useAttachmentDraftManager(params: Readonly<{
    enabled: boolean;
    maxFileBytes: number;
    imagesOnly?: boolean;
    initialDrafts?: readonly AttachmentDraft[];
    /** Existing Account/draft/occurrence address; this manager binds the shared memory owner. */
    memoryKey?: string | null;
    isCurrent?: () => boolean;
    eagerUpload?: AttachmentDraftEagerUploadTarget;
    /** Picked uploads mention the exact drafts admitted by this intake owner. */
    onPickedDrafts?: (drafts: readonly AttachmentDraft[]) => boolean | void;
    references?: readonly ComposerAttachmentReference[];
    /** Keep admitted rows visible after Send takes the matching chips out of the editor. */
    submittedSourceIds?: ReadonlySet<string> | null;
    /** The mounted document owner removes exact chip occurrences in the same user action. */
    onRemoveDraft?: (id: string) => void;
    /** The mounted document supplies its existing scoped Action address for image edits. */
    pictureEditAddress?: () => Readonly<{ scope: ServerAccountScope; ref: ComposerRefV1 }> | null;
}>): Readonly<{
    filePickerRef: React.RefObject<AttachmentFilePickerHandle | null>;
    drafts: readonly AttachmentDraft[];
    /** Files this composer still holds, including inline drafts hidden until their chip is restored. */
    attachmentDraftIds: readonly string[];
    sendableDrafts: readonly AttachmentDraft[];
    /** This device's stored files are still being read, so `drafts` may not be complete. */
    draftsLoading: boolean;
    getDraftsSnapshot: () => readonly AttachmentDraft[];
    hasSettledEmptyDrafts: () => boolean;
    retainDraftsForSubmit: () => () => void;
    /** While a Send uploads, a file's x stops that Send and keeps the file; `signal` ends with `parent` too. */
    beginSendUpload: (parent?: AbortSignal) => Readonly<{ signal: AbortSignal; finish: () => void }>;
    loadDraftsForSubmit: () => Promise<readonly AttachmentDraft[]>;
    prepareDraftsForSubmit: (references?: readonly ComposerAttachmentReference[]) => Promise<readonly AttachmentDraft[]>;
    /** Process-local mutation revision for compare-and-restore consumers. */
    getDraftRevisionSnapshot: () => number;
    hasSendableAttachments: boolean;
    agentInputAttachments: readonly AgentInputAttachment[];
    addWebFiles: (files: readonly File[], options?: AddWebAttachmentsOptions) => readonly AttachmentDraft[];
    addPickedAttachments: (picked: readonly PickedAttachment[]) => void;
    /** Native "Paste image": the clipboard picture joins the tray as a picked attachment. */
    pasteClipboardImage: () => void;
    removeDraft: (id: string) => void;
    removeSubmittedDrafts: (submitted: readonly AttachmentDraft[]) => readonly AttachmentDraft[];
    clearDrafts: () => void;
    replaceDrafts: (drafts: readonly AttachmentDraft[]) => void;
    applyDraftPatch: (id: string, patch: Partial<Omit<AttachmentDraft, 'id' | 'source'>>, expectedSource?: AttachmentUploadSource) => void;
}> {
    const filePickerRef = React.useRef<AttachmentFilePickerHandle | null>(null);
    const memoryKey = params.memoryKey ?? null;
    const activeMemoryKey = React.useRef(memoryKey);
    const mounted = React.useRef(true);
    const currentAdmission = React.useRef(params.isCurrent);
    currentAdmission.current = params.isCurrent;
    const [drafts, setDrafts] = React.useState<AttachmentDraft[]>(() => [...(params.initialDrafts
        ?? (memoryKey ? getAttachmentDraftsSnapshotForKey(memoryKey) : []))]);
    const [draftsLoading, setDraftsLoading] = React.useState(() => memoryKey !== null && !areAttachmentDraftsLoadedForKey(memoryKey));
    const draftsRef = React.useRef<AttachmentDraft[]>(drafts);
    const draftRevisionRef = React.useRef(0);
    const onRemoveDraftRef = React.useRef(params.onRemoveDraft);
    onRemoveDraftRef.current = params.onRemoveDraft;
    const onPickedDraftsRef = React.useRef(params.onPickedDrafts);
    onPickedDraftsRef.current = params.onPickedDrafts;
    const pictureEditAddressRef = React.useRef(params.pictureEditAddress);
    pictureEditAddressRef.current = params.pictureEditAddress;
    const eagerUploadRef = React.useRef(params.eagerUpload);
    eagerUploadRef.current = params.eagerUpload;
    const [eagerUploadsRef] = React.useState(() => ({ current: new Map<string, AbortController>() }));

    const [webPreviewUrlsRef] = React.useState(() => ({ current: new Map<string, Readonly<{ file: File; url: string }>>() }));
    const [webPreviewUrlsVersion, setWebPreviewUrlsVersion] = React.useState(0);

    const getDraftsSnapshot = React.useCallback(() => activeMemoryKey.current !== memoryKey || !mounted.current
        ? memoryKey ? getAttachmentDraftsSnapshotForKey(memoryKey) : [] : draftsRef.current, [memoryKey]);
    const hasSettledEmptyDrafts = React.useCallback(() => (
        memoryKey ? isAttachmentDraftKeySettledEmpty(memoryKey) : draftsRef.current.length === 0
    ), [memoryKey]);
    const getDraftRevisionSnapshot = React.useCallback(() => draftRevisionRef.current, []);
    const retainDraftsForSubmit = React.useCallback(() => memoryKey ? retainAttachmentDraftsForKey(memoryKey) : () => {}, [memoryKey]);
    const loadDraftsForSubmit = React.useCallback(async () => {
        if (memoryKey) await flushAttachmentDraftsForKey(memoryKey);
        return memoryKey ? getAttachmentDraftsSnapshotForKey(memoryKey) : draftsRef.current;
    }, [memoryKey]);
    const prepareDraftsForSubmit = React.useCallback(async (references?: readonly ComposerAttachmentReference[]) => {
        const current = selectComposerAttachmentDrafts(await loadDraftsForSubmit(), references);
        assertAttachmentDraftSourcesAvailable(current);
        return current;
    }, [loadDraftsForSubmit]);

    const commitDrafts = React.useCallback((updater: (previous: AttachmentDraft[]) => AttachmentDraft[]) => {
        if (!mounted.current || activeMemoryKey.current !== memoryKey) return;
        // Keep this side effect outside React's updater: Strict Mode may replay
        // updater functions, but one public mutation call gets exactly one
        // currentness revision.
        draftRevisionRef.current += 1;
        // This manager is the process-local draft owner. Advance its snapshot
        // synchronously so an immediate Send observes the attachment even
        // before React commits the visual row. Using the ref as the input also
        // preserves multiple same-turn mutations without updater replay side
        // effects in Strict Mode.
        const next = updater(draftsRef.current);
        draftsRef.current = next;
        if (memoryKey) writeAttachmentDraftsForKey(memoryKey, next);
        setDrafts(next);
    }, [memoryKey]);

    React.useLayoutEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    React.useEffect(() => {
        if (!params.references || !drafts.some(draft => !draft.inline)) return;
        const ids = readComposerAttachmentReferenceIds(params.references);
        if (draftsRef.current.some(draft => !draft.inline && ids.has(draft.id))) {
            // Older local records did not distinguish tray-only rows. Remember a real chip
            // when we observe one, and keep the original bytes for undo or draft reconciliation.
            commitDrafts(current => current.map(draft => !draft.inline && ids.has(draft.id)
                ? { ...draft, inline: true } : draft));
        }
    }, [commitDrafts, drafts, params.references]);

    React.useEffect(() => {
        return () => {
            const map = webPreviewUrlsRef.current;
            const urlApi = globalThis.URL;
            for (const preview of map.values()) {
                try { urlApi?.revokeObjectURL?.(preview.url); } catch { }
            }
            map.clear();
        };
    }, []);

    const applyDraftPatch = React.useCallback((id: string, patch: Partial<Omit<AttachmentDraft, 'id' | 'source'>>, expectedSource?: AttachmentUploadSource) => {
        if (memoryKey) { patchAttachmentDraftForKey(memoryKey, id, patch, expectedSource); return; }
        if (expectedSource && !draftsRef.current.some((draft) => draft.id === id && draft.source === expectedSource)) return;
        commitDrafts((prev) => prev.map((d) => d.id === id ? ({ ...d, ...patch } as AttachmentDraft) : d));
    }, [commitDrafts, memoryKey]);

    const startEagerUploads = React.useCallback((added: readonly AttachmentDraft[]) => {
        startEagerAttachmentDraftUploads({ drafts: added, target: eagerUploadRef.current,
            activeUploads: eagerUploadsRef.current, applyDraftPatch });
    }, [applyDraftPatch]);

    React.useEffect(() => () => {
        for (const controller of eagerUploadsRef.current.values()) controller.abort();
        eagerUploadsRef.current.clear();
    }, [params.eagerUpload?.sessionId, params.eagerUpload?.sessionTarget?.serverId, params.eagerUpload?.sessionTarget?.accountId]);

    const isCurrent = React.useCallback(() => mounted.current && activeMemoryKey.current === memoryKey
        && currentAdmission.current?.() !== false, [memoryKey]);

    const admitSources = React.useCallback((sources: readonly AttachmentUploadSource[]): readonly AttachmentDraft[] => {
        if (!params.enabled || !isCurrent()) return [];
        const eligible = params.imagesOnly ? sources.filter(source => source.kind !== 'folder'
            && describeAttachmentUploadFileSource(source).mimeType?.startsWith('image/')) : sources;
        if (eligible.length !== sources.length) {
            Modal.alert(t('common.error'), t('files.transfers.uploadUnavailable'));
        }
        const { drafts: next, skippedOversizeCount } = admitAttachmentDraftSources({ sources: eligible, maxFileBytes: params.maxFileBytes });

        if (skippedOversizeCount > 0) {
            Modal.alert(
                t('attachments.alerts.fileTooLargeTitle'),
                t('attachments.alerts.fileTooLargeBody', { count: skippedOversizeCount }),
            );
        }
        return next;
    }, [isCurrent, params.enabled, params.imagesOnly, params.maxFileBytes]);

    const stageSources = React.useCallback((added: readonly AttachmentDraft[], inline: boolean): readonly AttachmentDraft[] => {
        if (added.length === 0) return [];
        const next = inline ? added.map(draft => ({ ...draft, inline: true as const })) : added;
        commitDrafts((prev) => [...prev, ...next]);
        startEagerUploads(next);
        return next;
    }, [commitDrafts, startEagerUploads]);

    const pastedTextHistory = React.useCallback((position: number, before?: AttachmentDraft, after?: AttachmentDraft) =>
        (direction: 'undo' | 'redo'): readonly string[] => {
            if (!mounted.current || activeMemoryKey.current !== memoryKey) return [];
            const [from, to] = direction === 'undo' ? [after, before] : [before, after];
            const current = draftsRef.current;
            const index = from ? current.findIndex(draft => draft.id === from.id && draft.source === from.source)
                : Math.min(position, current.length);
            if (index < 0 || (to && current.some(draft => draft.id === to.id))) return [];
            commitDrafts(previous => {
                const next = [...previous];
                next.splice(index, from ? 1 : 0, ...(to ? [to] : []));
                return next;
            });
            return to ? [to.id] : [];
        }, [commitDrafts, memoryKey]);

    const preparePastedTextEdit = React.useCallback((id: string, source?: Extract<AttachmentUploadSource, { kind: 'web' | 'memory' }>) => {
        if (!isCurrent()) return null;
        const position = draftsRef.current.findIndex(draft => draft.id === id);
        const original = draftsRef.current[position];
        if (!original || (original.source.kind !== 'web' && original.source.kind !== 'memory')
            || original.source.pastedTextNumber === undefined) return null;
        const replacement = source && admitSources([{ ...source, pastedTextNumber: original.source.pastedTextNumber }]).map(draft => ({ ...draft, inline: true as const }))[0];
        if (source && !replacement) return null;
        return {
            replacementId: replacement?.id,
            history: pastedTextHistory(position, original, replacement),
        };
    }, [admitSources, isCurrent, pastedTextHistory]);

    const addWebFiles = React.useCallback((files: readonly File[], options?: AddWebAttachmentsOptions) => {
        const sources = options?.sources ?? files.map((file) => ({ kind: 'web' as const, file }));
        const paste = options?.pastedText;
        if (!paste) return stageSources(admitSources(sources), options?.inline === true);
        const source = sources[0];
        if (!source || (source.kind !== 'web' && source.kind !== 'memory')) return [];
        const admitted = admitSources([{ ...source, pastedTextNumber: paste.number }]);
        const [draft] = admitted;
        if (!draft) return [];
        const inlineDraft = { ...draft, inline: true as const };
        paste.bindHistory(pastedTextHistory(draftsRef.current.length, undefined, inlineDraft));
        return [inlineDraft];
    }, [admitSources, pastedTextHistory, stageSources]);

    const addPickedAttachments = React.useCallback((picked: readonly PickedAttachment[]) => {
        const added = admitSources(picked);
        if (added.length === 0) return;
        stageSources(added, onPickedDraftsRef.current?.(added) === true);
    }, [admitSources, stageSources]);

    const pasteClipboardImage = React.useCallback(() => {
        const unavailable = () => Modal.alert(t('attachments.alerts.noClipboardImageTitle'), t('attachments.alerts.noClipboardImageBody'));
        fireAndForget((async () => {
            const picked = await nativeReadClipboardImageAttachment();
            if (picked.length === 0) { unavailable(); return; }
            addPickedAttachments(picked);
        })(), { onError: unavailable });
    }, [addPickedAttachments]);

    const [sendUpload, setSendUpload] = React.useState<AbortController | null>(null);
    const beginSendUpload = React.useCallback((parent?: AbortSignal) => {
        const controller = new AbortController();
        const merged = mergeAbortSignals([parent, controller.signal]);
        setSendUpload(controller);
        return { signal: merged.signal ?? controller.signal, finish: () => {
            merged.dispose();
            setSendUpload((current) => current === controller ? null : current);
        } };
    }, []);

    const removeDraft = React.useCallback((id: string) => {
        if (!mounted.current || activeMemoryKey.current !== memoryKey) return;
        eagerUploadsRef.current.get(id)?.abort();
        onRemoveDraftRef.current?.(id);
        commitDrafts((prev) => prev.filter((d) => d.id !== id));
    }, [commitDrafts, memoryKey]);

    const removeSubmittedDrafts = React.useCallback((submitted: readonly AttachmentDraft[]) => {
        // Source objects are immutable through manager patches; upload checkpoints
        // retain their identity, while a replacement source must survive acceptance.
        if (memoryKey) return settleAttachmentDraftsForKey(memoryKey, submitted);
        const current = draftsRef.current;
        const remaining = removeSubmittedAttachmentDrafts(current, submitted);
        if (remaining.length !== current.length) commitDrafts(() => [...remaining]);
        return draftsRef.current;
    }, [commitDrafts, memoryKey]);

    const clearDrafts = React.useCallback(() => {
        commitDrafts(() => []);
    }, [commitDrafts]);

    const replaceDrafts = React.useCallback((nextDrafts: readonly AttachmentDraft[]) => {
        commitDrafts(() => [...nextDrafts]);
    }, [commitDrafts]);

    React.useLayoutEffect(() => {
        const changed = activeMemoryKey.current !== memoryKey;
        activeMemoryKey.current = memoryKey;
        if (changed) replaceDrafts(memoryKey ? getAttachmentDraftsSnapshotForKey(memoryKey) : []);
        else if (memoryKey && draftsRef.current.length > 0) writeAttachmentDraftsForKey(memoryKey, draftsRef.current);
        if (!memoryKey) { setDraftsLoading(false); return; }
        const follow = () => {
            if (!mounted.current || activeMemoryKey.current !== memoryKey) return;
            setDraftsLoading(!areAttachmentDraftsLoadedForKey(memoryKey));
            const next = getAttachmentDraftsSnapshotForKey(memoryKey);
            if (next.length === draftsRef.current.length && next.every((draft, index) => draft === draftsRef.current[index])) return;
            replaceDrafts(next);
        };
        const unsubscribe = subscribeAttachmentDraftsForKey(memoryKey, follow);
        follow();
        return unsubscribe;
    }, [memoryKey, replaceDrafts]);

    React.useEffect(() => {
        const map = webPreviewUrlsRef.current;
        const urlApi = globalThis.URL;
        let changed = false;

        const activeFiles = new Map(drafts.flatMap(draft => draft.source.kind === 'web' && resolveAttachmentMediaPresentation(draft.source)
            ? [[draft.id, draft.source.file] as const] : []));
        for (const [id, preview] of map) {
            // A draft can replace its source without changing identity. Only
            // the current File owns a preview, including across upload patches.
            if (activeFiles.get(id) === preview.file) continue;
            try { urlApi?.revokeObjectURL?.(preview.url); } catch { }
            map.delete(id);
            changed = true;
        }

        for (const [id, file] of activeFiles) {
            if (map.has(id)) continue;
            if (typeof urlApi?.createObjectURL !== 'function') continue;
            try {
                const url = urlApi.createObjectURL(file);
                map.set(id, { file, url });
                changed = true;
            } catch {
                // ignore
            }
        }

        if (changed) {
            setWebPreviewUrlsVersion((v) => v + 1);
        }
    }, [drafts]);

    const attachmentProjectionRef = React.useRef<Readonly<{
        rows: ReadonlyMap<string, Readonly<{ draft: AttachmentDraft; uri: string | undefined; item: AgentInputAttachment }>>;
        getDraftsSnapshot: typeof getDraftsSnapshot;
        replaceDrafts: typeof replaceDrafts;
        removeDraft: typeof removeDraft;
        sendUpload: typeof sendUpload;
        preparePastedTextEdit: typeof preparePastedTextEdit;
    }> | null>(null);
    const attachmentDraftIdsRef = React.useRef<readonly string[] | undefined>(undefined);
    const attachmentDraftIds = React.useMemo(() => attachmentDraftIdsRef.current = retainShallow(
        attachmentDraftIdsRef.current, drafts.map(draft => draft.id),
    ), [drafts]);
    const sendableDrafts = React.useMemo(() => selectComposerAttachmentDrafts(drafts, params.references), [drafts, params.references]);
    const agentInputAttachments = React.useMemo<readonly AgentInputAttachment[]>(() => {
        void webPreviewUrlsVersion;
        const webUrls = webPreviewUrlsRef.current;
        const published = attachmentProjectionRef.current;
        const previous = published?.getDraftsSnapshot === getDraftsSnapshot && published.replaceDrafts === replaceDrafts
            && published.removeDraft === removeDraft && published.sendUpload === sendUpload && published.preparePastedTextEdit === preparePastedTextEdit ? published.rows : null;
        const rows = new Map<string, Readonly<{ draft: AttachmentDraft; uri: string | undefined; item: AgentInputAttachment }>>();
        const sendable = sendableDrafts === drafts ? null : new Set(sendableDrafts);
        const visibleDrafts = sendable ? drafts.filter(draft => sendable.has(draft) || draft.status === 'uploading'
            || params.submittedSourceIds?.has(readAttachmentDraftSourceId(draft))) : drafts;
        const items = visibleDrafts.map((d) => {
            const uri = webUrls.get(d.id)?.url;
            const retained = previous?.get(d.id);
            const item = retained?.draft === d && retained.uri === uri ? retained.item : projectAttachmentDraftToAgentInputAttachment(d, {
                webPreviewUri: uri,
                ...(sendUpload && d.status === 'uploading'
                    ? { onRemove: () => sendUpload.abort(), removeAccessibilityLabel: t('attachments.upload.cancel') }
                    : { onRemove: () => removeDraft(d.id) }),
                preparePastedTextEdit: replacement => preparePastedTextEdit(d.id, replacement),
                stageEdit: composerPictureStageEdit({ kind: 'picked', attachmentId: d.id, getDraftsSnapshot, replaceDrafts },
                    pictureEditAddressRef.current ? () => pictureEditAddressRef.current?.() ?? null : undefined),
            });
            rows.set(d.id, { draft: d, uri, item });
            return item;
        });
        attachmentProjectionRef.current = { rows, getDraftsSnapshot, replaceDrafts, removeDraft, sendUpload, preparePastedTextEdit };
        return items;
    }, [drafts, removeDraft, sendUpload, webPreviewUrlsVersion, getDraftsSnapshot, replaceDrafts, preparePastedTextEdit, sendableDrafts, params.submittedSourceIds]);

    // Referential stability contract: memoized consumers (composer, transcript rows) receive
    // this manager or its callbacks as props; a fresh object per render would re-render them
    // on every parent commit.
    return React.useMemo(() => ({
        filePickerRef,
        drafts,
        attachmentDraftIds,
        draftsLoading,
        getDraftsSnapshot,
        hasSettledEmptyDrafts,
        retainDraftsForSubmit,
        beginSendUpload,
        loadDraftsForSubmit,
        prepareDraftsForSubmit,
        getDraftRevisionSnapshot,
        hasSendableAttachments: sendableDrafts.length > 0,
        sendableDrafts,
        agentInputAttachments,
        addWebFiles,
        addPickedAttachments,
        pasteClipboardImage,
        removeDraft,
        removeSubmittedDrafts,
        clearDrafts,
        replaceDrafts,
        applyDraftPatch,
    }), [
        addPickedAttachments,
        pasteClipboardImage,
        addWebFiles,
        agentInputAttachments,
        applyDraftPatch,
        clearDrafts,
        drafts,
        attachmentDraftIds,
        draftsLoading,
        getDraftRevisionSnapshot,
        getDraftsSnapshot,
        hasSettledEmptyDrafts,
        retainDraftsForSubmit,
        beginSendUpload,
        loadDraftsForSubmit,
        prepareDraftsForSubmit,
        removeDraft,
        removeSubmittedDrafts,
        replaceDrafts,
        sendableDrafts,
    ]);
}
