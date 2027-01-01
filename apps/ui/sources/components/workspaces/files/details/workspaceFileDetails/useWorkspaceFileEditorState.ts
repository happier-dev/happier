import * as React from 'react';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { FileEditorApprovalReview, ScopeActionOutputById } from '@happier-dev/protocol/actions/scopeActionFamily';
import type { FileEditorReviewSnapshot } from '@/sync/ops/actions/scopeActionFamily';
import { Platform } from 'react-native';
import { useWebLifecycleFlush } from '@/hooks/session/useWebLifecycleFlush';
import { workspaceWriteFile, classifyWorkspaceWriteFileFailure } from '@/sync/domains/workspaces/files/workspaceFileReadWrite';
import { restoreWorkspaceFileTextBom } from '@/sync/ops/workspaceFileSystem/workspaceFileTextDecoding';
import type { CodeEditorDocumentChange, EditorDocumentHistory, TextEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import { createEditorDocumentHistory } from '@/components/ui/code/editor/editorDocumentHistory';
import { createAdvancedDebounce } from '@/utils/timing/debounce';
import { buildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { readWorkspaceFileEditorDraft, type WorkspaceFileEditorDraft } from './workspaceFileEditorDraft';
import type { FileDisplayMode } from '@/components/workspaces/files/file/filePageModel';
import { deriveWorkspaceFileEditorConflict, type WorkspaceFileEditorConflict } from './workspaceFileEditorConflict';
import { publishPresentationNotice, readPresentationNotices, retirePresentationNotice, subscribePresentationNotices } from '@/components/sessions/presentation/presentationNotices';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { hapticsError, hapticsSuccess } from '@/components/ui/theme/haptics';
import { readRpcErrorCode } from '@/sync/runtime/rpcErrors';
import { useWorkspaceFileEditorComparison, type EditorComparisonResolution, type WorkspaceFileEditorComparisonController } from './useWorkspaceFileEditorComparison';
import type { SavedWorkspaceFileDetails } from './reconcileWorkspaceFileDetails';
import type { WorkspaceFileDetailsFileContent } from './refreshWorkspaceFileDetails';
import { useDeviceType } from '@/utils/platform/responsive';
import { subscribeAppStateChange } from '@/utils/runtime/isRuntimeActive';

/** Where Edit starts: the caret line and, from View, the row to keep at the top of the editor. */
export type WorkspaceFileEditStart = Readonly<{ line: number; top?: Readonly<{ line: number; offset: number }> }>;

export type WorkspaceFileEditorLiveValue = Readonly<{ get(): string; subscribe(listener: () => void): () => void }>;
export type WorkspaceFileEditorRefusal = Readonly<{ kind: 'unreachable' | 'unsupported' | 'awaitingApproval' | 'approvalStale' | 'failed'; message?: string }>;
type Encoding = NonNullable<WorkspaceFileDetailsFileContent['encoding']>;
type Base = Readonly<{ text: string | null; hash: string | null; encoding?: Encoding }>;
type SaveReceipt = Readonly<{ hash: string }>;
type ReviewedFileEditorResult = ScopeActionOutputById['file.editor.save' | 'file.editor.resolve'] | ActionExecuteFailure;
type SaveFailure = Readonly<{ error: string; errorCode: string; conflict?: boolean }>;
type ReviewedSave = Readonly<{ text: string; basis: Readonly<{ hash: string; encoding?: Encoding }> }>;
export type LiveFileEditorReview = FileEditorReviewSnapshot & Readonly<{
    base: FileEditorReviewSnapshot['base'] & Readonly<{ encoding?: Encoding }>;
    conflict: WorkspaceFileEditorConflict | null;
}>;
type SetAside = Readonly<{ kind: 'draft'; text: string; base: Base }> | Readonly<{ kind: 'disk'; text: string; hash: string; encoding?: Encoding }>;
type Input = Readonly<{
    scope: WorkspaceScopeBase; accountId: string | null; filePath: string; displayMode: FileDisplayMode;
    fileText: string | null; fileHash: string | null; encoding?: Encoding; unreachable?: boolean;
    fileWriteSupported: boolean; setFileWriteSupported(value: boolean): void;
    fileEditorFeatureEnabled: boolean; filesEditorWebMonacoEnabled: boolean; filesEditorNativeCodeMirrorEnabled: boolean;
    filesEditorAutoSave: boolean; filesEditorFormatOnSave?: boolean; filesEditorChangeDebounceMs: number; mountedRef: Readonly<{ current: boolean }>;
    refreshAll(options?: Readonly<{ background?: boolean; allowFileReuse?: boolean }>): Promise<void>; readFileForSave?(): Promise<WorkspaceFileDetailsFileContent | null>;
    publishSavedFile?(value: SavedWorkspaceFileDetails): void;
    persistedDraft?: WorkspaceFileEditorDraft | null;
    readPersistedDraft?(): unknown;
    persistDraft?(draft: WorkspaceFileEditorDraft | null, options?: Readonly<{ persist?: boolean }>): void;
    active?: boolean;
    /** Restore the selected mode without persisting a clean buffer as a dirty draft. */
    initialEditing?: boolean;
    onStopEditing?(): void;
    panePersistenceFailed?: boolean;
    /** The writing agent's display name, for the Undo notice's words only. */
    agentName?: string | null;
    requestApproval?(registration: ActionApprovalRegistration): void;
}>;

export type WorkspaceFileEditorState = Readonly<{
    documentId: string;
    editorSurfaceEnabled: boolean; isEditingFile: boolean; editorResetKey: number;
    editorOriginalText: string | null; editorOriginalHash: string | null; editorSeedText: string;
    editorHandleRef: React.MutableRefObject<TextEditorHandle | null>; onEditorChange(value: string, change?: CodeEditorDocumentChange): void; getEditorText(): string;
    history: EditorDocumentHistory;
    liveValue: WorkspaceFileEditorLiveValue; isSavingEdits: boolean; editorDirty: boolean;
    editorStatus: 'clean' | 'dirty' | 'saving' | 'conflict'; conflict: WorkspaceFileEditorConflict | null;
    refusal: WorkspaceFileEditorRefusal | null; draftPersistenceFailed: boolean; savedAtMs: number | null;
    lineEndingNormalization: 'lf' | 'crlf' | null;
    initialLine: number | undefined; onEditorReady(): void; startEditingFile(at?: WorkspaceFileEditStart): void;
    cancelEditingFile(): void; doneEditingFile(): Promise<void>; saveFileEdits(): Promise<boolean>;
    waitForPendingSave(): Promise<void> | undefined;
    /** Takes the engine's exact text. False only when the engine can't give it; a full device store only warns. */
    flushEditor(): Promise<boolean>;
    /** Also needs the draft on this device: the editor is about to close here and reopen elsewhere. */
    prepareEditorTransition(): Promise<boolean>;
    resolveConflict(choice: 'useMine' | 'useTheirs'): Promise<void>; undoSetAside(): Promise<void>;
    isComparing: boolean; startComparison(): void; backToEditing(): void;
    rebaseMergedDraft(text: string, shown?: Omit<EditorComparisonResolution, 'text'>): Promise<void>;
    readApprovalDraft(resolution: FileEditorApprovalReview['resolution']): LiveFileEditorReview | null;
    executeApprovedDraft(snapshot: LiveFileEditorReview, resolution: FileEditorApprovalReview['resolution']): Promise<ReviewedFileEditorResult>;
    refuseStaleApproval(): void;
    readSnapshot(): Readonly<{ isEditingFile: boolean; savedText: string | null; hash: string | null; encoding?: Encoding; dirty: boolean; conflict: WorkspaceFileEditorConflict | null }>;
}> & Pick<WorkspaceFileEditorComparisonController, 'comparison' | 'usePlaceMine' | 'usePlaceTheirs' | 'useAllMine' | 'useAllTheirs'>;

function createEditorWrite() {
    const controller = new AbortController();
    let pendingDeparture: Readonly<{ promise: Promise<void>; resolve(): void }> | undefined;
    const releaseDeparture = () => {
        pendingDeparture?.resolve();
        pendingDeparture = undefined;
    };
    return {
        controller,
        waitForDeparture() {
            if (controller.signal.aborted) return;
            if (pendingDeparture) return pendingDeparture.promise;
            let resolve!: () => void;
            const promise = new Promise<void>(ready => { resolve = ready; });
            pendingDeparture = { promise, resolve };
            controller.signal.addEventListener('abort', releaseDeparture, { once: true });
            return promise;
        },
        releaseDeparture() {
            controller.signal.removeEventListener('abort', releaseDeparture);
            releaseDeparture();
        },
    };
}

/** The shared words for a known cause, otherwise what the Machine said. */
function presentWriteFailure(failure: Readonly<{ error: string; errorCode?: string }>): string {
    return resolveActionExecutionFailureMessage({ ok: false, errorCode: failure.errorCode, error: failure.error }, failure.error) ?? failure.error;
}

/** Engines hold one kind of line ending, so a file with mixed ones comes back changed though nobody typed. */
function isSameEditorDocument(left: string, right: string): boolean {
    const lines = (value: string) => value.replace(/\r\n|\r/g, '\n');
    return left === right || lines(left) === lines(right);
}

function readEditingDraft(value: unknown, accountId: string | null): WorkspaceFileEditorDraft | null {
    const draft = readWorkspaceFileEditorDraft(value, accountId);
    return draft?.isEditingFile ? draft : null;
}

function readEditorBase(input: Input, draft: WorkspaceFileEditorDraft | null): Base {
    if (draft && draft.editorOriginalHash !== input.fileHash) return { text: null, hash: draft.editorOriginalHash };
    return { text: input.fileText, hash: input.fileHash, encoding: input.encoding };
}

export function useWorkspaceFileEditorState(input: Input): WorkspaceFileEditorState {
    const ownerKey = JSON.stringify([input.accountId, buildWorkspaceCacheKey(input.scope), input.filePath]);
    const latest = React.useRef(input);
    const previousInput = latest.current;
    latest.current = input;
    const currentOwner = React.useRef(ownerKey); currentOwner.current = ownerKey;
    const isCurrentOwner = React.useCallback(() => currentOwner.current === ownerKey, [ownerKey]);
    const [stateOwner, setStateOwner] = React.useState(ownerKey);
    const draft = readEditingDraft(input.persistedDraft, input.accountId);
    const [isEditingFile, setIsEditingFile] = React.useState(draft?.isEditingFile === true);
    const editing = React.useRef(isEditingFile);
    const hasDraftToClear = React.useRef(draft !== null);
    const initialBase = readEditorBase(input, draft);
    const [base, setBase] = React.useState<Base>(initialBase);
    const baseRef = React.useRef(base);
    const text = React.useRef(draft?.editorText ?? input.fileText ?? '');
    const [editorSeedText, setEditorSeedText] = React.useState(text.current);
    const [editorResetKey, setEditorResetKey] = React.useState(0);
    const [editorDirty, setEditorDirty] = React.useState(Boolean(draft && text.current !== initialBase.text));
    const [isSavingEdits, setIsSavingEdits] = React.useState(false);
    const [refusal, setRefusal] = React.useState<WorkspaceFileEditorRefusal | null>(draft && input.unreachable ? { kind: 'unreachable' } : null);
    const refusalRef = React.useRef(refusal);
    const [draftPersistenceFailed, setDraftPersistenceFailed] = React.useState(false);
    const [savedAtMs, setSavedAtMs] = React.useState<number | null>(null);
    const [initialLine, setInitialLine] = React.useState<number>();
    // The reader's top row when Edit started from View, so the editor opens on the same view (P4-R10).
    const initialTop = React.useRef<WorkspaceFileEditStart['top']>(undefined);
    const [pendingStart, setPendingStart] = React.useState(input.initialEditing === true && draft?.isEditingFile !== true);
    const editorHandleRef = React.useRef<TextEditorHandle | null>(null);
    const history = React.useMemo(() => createEditorDocumentHistory(), [ownerKey]);
    const saving = React.useRef<ReturnType<typeof createEditorWrite> | null>(null);
    const resumeWaitingSave = React.useRef<(() => void) | null>(null);
    const setAside = React.useRef<SetAside | null>(null);
    // An exact pre-write observation is superseded by the returned write version. No TTL.
    const supersededDisk = React.useRef<{ text: string | null; hash: string | null } | null>(null);
    // The disk version an open engine is taking in right now. Its own change report is not a person's edit.
    const incomingDisk = React.useRef<Base | null>(null);
    const adoptDiskRef = React.useRef<(() => Promise<void>) | null>(null);
    const noticeKey = 'file-editor:' + ownerKey;
    const retireUndo = React.useCallback(() => {
        if (!isCurrentOwner()) return;
        setAside.current = null; retirePresentationNotice(noticeKey);
    }, [isCurrentOwner, noticeKey]);
    const liveValue = React.useMemo(() => {
        let value = draft?.editorText ?? input.fileText ?? '';
        const listeners = new Set<() => void>();
        return { get: () => isCurrentOwner() ? text.current : '',
            subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
            publish(next: string) { if (value === next) return; value = next; for (const listener of listeners) listener(); } };
    }, [ownerKey, isCurrentOwner]);
    const updateBase = React.useCallback((next: Base) => { baseRef.current = next; setBase(next); }, []);
    const updateRefusal = React.useCallback((next: WorkspaceFileEditorRefusal | null) => { refusalRef.current = next; setRefusal(next); }, []);
    const persist = React.useCallback((persistToDevice = true) => {
        if (!isCurrentOwner() || !latest.current.accountId) return false;
        const dirty = editing.current && text.current !== baseRef.current.text;
        // A clean presenter can checkpoint the same pane as another editor.
        // Persist a deletion only for a draft this editor restored or wrote.
        if (!dirty && !hasDraftToClear.current) return true;
        if (dirty) hasDraftToClear.current = true;
        try {
            latest.current.persistDraft?.(dirty
                ? { accountId: latest.current.accountId, isEditingFile: true, editorOriginalHash: baseRef.current.hash, editorText: text.current } : null,
                { persist: persistToDevice });
            if (!dirty && persistToDevice) hasDraftToClear.current = false;
            setDraftPersistenceFailed(false);
            return true;
        } catch { setDraftPersistenceFailed(true); return false; }
    }, [isCurrentOwner]);
    const flushEditor = React.useCallback(async (requirePersistedDraft = false) => {
        if (!isCurrentOwner()) return false;
        const handle = editorHandleRef.current;
        try {
            await handle?.flushPendingChange();
            if (!isCurrentOwner() || editorHandleRef.current !== handle) return false;
            text.current = handle?.getValue() ?? text.current;
            liveValue.publish(text.current);
            setEditorDirty(editing.current && text.current !== baseRef.current.text);
            const persisted = persist();
            return persisted || !requirePersistedDraft;
        } catch {
            if (isCurrentOwner() && editorHandleRef.current === handle) {
                updateRefusal({ kind: 'failed', message: t('errors.operationFailed') });
            }
            return false;
        }
    }, [isCurrentOwner, liveValue, persist, updateRefusal]);
    const prepareEditorTransition = React.useCallback(() => flushEditor(true), [flushEditor]);
    const publishDebounce = React.useMemo(() => createAdvancedDebounce<string>(value => {
        if (!isCurrentOwner()) return;
        liveValue.publish(value);
    }, { delay: input.filesEditorChangeDebounceMs }), [input.filesEditorChangeDebounceMs, isCurrentOwner, liveValue]);
    const checkpoint = React.useCallback(() => {
        if (!isCurrentOwner()) return;
        // Engine callbacks may be debounced; lifecycle recovery takes the exact
        // current buffer, not the last callback's text.
        text.current = editorHandleRef.current?.getValue() ?? text.current;
        publishDebounce.flush();
        persist();
    }, [isCurrentOwner, persist, publishDebounce]);
    const deviceType = useDeviceType(editorDirty && input.readPersistedDraft !== undefined);
    // A Session editor can stay mounted while its replacement starts. Checkpoint
    // in the outgoing layout's commit while its engine still has the exact buffer.
    React.useLayoutEffect(() => checkpoint, [checkpoint, deviceType]);
    useWebLifecycleFlush(Platform.OS === 'web', checkpoint);
    React.useEffect(() => {
        if (Platform.OS === 'web') return;
        const subscription = subscribeAppStateChange(state => {
            if (state === 'inactive' || state === 'background') checkpoint();
            // An engine asleep in the background could not answer for a new disk version.
            else if (state === 'active') void adoptDiskRef.current?.();
        });
        return subscription;
    }, [checkpoint]);
    React.useEffect(() => { if (input.active === false) checkpoint(); }, [checkpoint, input.active]);
    const conflictNow = React.useCallback((draftText = text.current) => {
        const disk = latest.current;
        if (supersededDisk.current?.text === disk.fileText && supersededDisk.current.hash === disk.fileHash) return null;
        return deriveWorkspaceFileEditorConflict({ isEditingFile: editing.current, baseHash: baseRef.current.hash,
            diskHash: disk.fileHash, diskText: disk.fileText, draftText });
    }, []);
    const conflict = conflictNow();
    const saveRef = React.useRef<((automatic: boolean) => Promise<SaveReceipt | SaveFailure | false>) | null>(null);
    const autoSave = React.useMemo(() => createAdvancedDebounce<void>(() => {
        if (!isCurrentOwner() || !latest.current.filesEditorAutoSave || latest.current.unreachable || refusalRef.current || conflictNow()) return;
        void saveRef.current?.(true);
    }, { delay: input.filesEditorChangeDebounceMs, immediateCount: 0 }), [input.filesEditorChangeDebounceMs, isCurrentOwner, conflictNow]);

    const previousOwnerCheckpoint = React.useRef<Readonly<{ write: Input['persistDraft']; draft: WorkspaceFileEditorDraft }> | null>(null);
    if (stateOwner !== ownerKey) {
        const previousText = editorHandleRef.current?.getValue() ?? text.current;
        if (previousInput.accountId && editing.current && previousText !== baseRef.current.text) {
            previousOwnerCheckpoint.current = { write: previousInput.persistDraft,
                draft: { accountId: previousInput.accountId, isEditingFile: true,
                    editorOriginalHash: baseRef.current.hash, editorText: previousText } };
        }
        saving.current?.controller.abort(); saving.current = null; autoSave.cancel(); publishDebounce.cancel(); setStateOwner(ownerKey);
        hasDraftToClear.current = draft !== null;
        const nextBase = readEditorBase(input, draft);
        baseRef.current = nextBase; setBase(nextBase); text.current = draft?.editorText ?? input.fileText ?? '';
        editing.current = draft?.isEditingFile === true; setIsEditingFile(editing.current); setEditorSeedText(text.current);
        setEditorDirty(editing.current && text.current !== nextBase.text);
        editorHandleRef.current = null; supersededDisk.current = null; incomingDisk.current = null; setAside.current = null;
        refusalRef.current = draft && input.unreachable ? { kind: 'unreachable' } : null; setRefusal(refusalRef.current);
        setIsSavingEdits(false); setSavedAtMs(null); setDraftPersistenceFailed(false);
        setPendingStart(input.initialEditing === true && draft?.isEditingFile !== true);
        setInitialLine(undefined); initialTop.current = undefined; setEditorResetKey(key => key + 1);
    }
    React.useEffect(() => {
        const previous = previousOwnerCheckpoint.current;
        previousOwnerCheckpoint.current = null;
        // Use the captured old target, never the new Account's callback.
        if (previous) {
            try { previous.write?.(previous.draft, { persist: true }); }
            catch { setDraftPersistenceFailed(true); }
        }
    }, [ownerKey]);
    React.useEffect(() => { liveValue.publish(text.current); }, [liveValue, ownerKey]);
    React.useEffect(() => () => {
        saving.current?.controller.abort(); saving.current = null; autoSave.cancel(); publishDebounce.flush(); publishDebounce.cancel();
        setAside.current = null; retirePresentationNotice(noticeKey);
    }, [autoSave, noticeKey, publishDebounce]);
    React.useEffect(() => subscribePresentationNotices(() => {
        if (!readPresentationNotices().some(notice => notice.key === noticeKey && notice.undo)) setAside.current = null;
    }), [noticeKey]);
    React.useEffect(() => {
        if (savedAtMs === null) return;
        const timer = setTimeout(() => setSavedAtMs(null), 2000); return () => clearTimeout(timer);
    }, [savedAtMs]);
    React.useEffect(() => {
        if (input.unreachable) saving.current?.releaseDeparture();
        if (input.unreachable && editing.current) { updateRefusal({ kind: 'unreachable' }); autoSave.cancel(); }
        if (!input.unreachable) resumeWaitingSave.current?.();
    }, [autoSave, input.unreachable, isEditingFile, updateRefusal]);
    const reseed = React.useCallback((value: string) => {
        history.reset();
        text.current = value; setEditorSeedText(value); liveValue.publish(value); setEditorResetKey(key => key + 1);
        setEditorDirty(editing.current && value !== baseRef.current.text);
    }, [history, liveValue]);
    React.useLayoutEffect(() => {
        const target = latest.current;
        if (!target.readPersistedDraft) return;
        // A responsive replacement can render before the outgoing editor checkpoints.
        // Read once after that cleanup so an already-open editor keeps its own buffer.
        const rendered = readEditingDraft(target.persistedDraft, target.accountId);
        const current = readEditingDraft(target.readPersistedDraft(), target.accountId);
        if (current?.editorText === rendered?.editorText && current?.editorOriginalHash === rendered?.editorOriginalHash) return;
        hasDraftToClear.current = current !== null;
        editing.current = current !== null;
        setIsEditingFile(editing.current);
        updateBase(readEditorBase(target, current));
        reseed(current?.editorText ?? target.fileText ?? '');
        setPendingStart(target.initialEditing === true && !current);
        updateRefusal(current && target.unreachable ? { kind: 'unreachable' } : null);
    }, [ownerKey, reseed, updateBase, updateRefusal]);
    const rebaseMergedDraft = React.useCallback(async (value: string, shown?: Omit<EditorComparisonResolution, 'text'>) => {
        if (!editing.current || !await flushEditor() || !editing.current) return;
        const disk = latest.current;
        if (!shown && (disk.fileText === null || disk.fileHash === null)) return;
        const handle = editorHandleRef.current;
        if (handle?.runCommand) {
            try {
                handle.runCommand({ replaceDocument: value });
            } catch {
                updateRefusal({ kind: 'failed', message: t('errors.operationFailed') });
                return;
            }
            if (!await flushEditor() || !editing.current) return;
        }
        // A synchronous engine echo may already have recorded this replacement.
        const confirmed = handle?.getValue() ?? value;
        history.record(text.current, confirmed); text.current = confirmed;
        if (!handle?.runCommand) { setEditorSeedText(confirmed); setEditorResetKey(key => key + 1); }
        updateBase({ text: shown?.baseText ?? disk.fileText, hash: shown?.baseHash ?? disk.fileHash,
            encoding: shown ? shown.baseEncoding : disk.encoding });
        liveValue.publish(confirmed); setEditorDirty(confirmed !== baseRef.current.text);
        persist();
    }, [history, liveValue, persist, flushEditor, updateBase, updateRefusal]);
    const acceptComparison = React.useCallback((resolution: EditorComparisonResolution) => {
        void rebaseMergedDraft(resolution.text, resolution);
    }, [rebaseMergedDraft]);
    const comparisonController = useWorkspaceFileEditorComparison({ ownerKey, onAccept: acceptComparison });
    const { comparison, usePlaceMine, usePlaceTheirs, useAllMine, useAllTheirs, backToEditing } = comparisonController;
    const adoptDisk = React.useCallback(async () => {
        const input = latest.current;
        // One version enters the engine at a time; a newer one follows when it has settled.
        if (!isCurrentOwner() || typeof input.fileText !== 'string' || incomingDisk.current) return;
        // A save can normalize disk line endings without changing the editor's
        // admitted document or its undo stack. The returned raw-byte hash owns
        // that version; its later decoded read is not an external replacement.
        if (editing.current && input.fileHash !== null && input.fileHash === baseRef.current.hash) {
            // The saved-byte owner has caught up with our write. The preceding
            // version is no longer obsolete: Format or Undo may legitimately restore it.
            supersededDisk.current = null;
            if (baseRef.current.text === null) {
                // The first matching read completes a restored base, never the
                // live draft or the engine's undo stack.
                updateBase({ text: input.fileText, hash: input.fileHash, encoding: input.encoding });
                setEditorDirty(text.current !== input.fileText);
                persist();
            }
            return;
        }
        if (supersededDisk.current?.text === input.fileText && supersededDisk.current.hash === input.fileHash) return;
        supersededDisk.current = null;
        if (!editing.current || text.current === baseRef.current.text || text.current === input.fileText) {
            backToEditing();
            const incoming = { text: input.fileText, hash: input.fileHash, encoding: input.encoding };
            const engine = editing.current ? editorHandleRef.current : null;
            if (editing.current && text.current === input.fileText) {
                updateBase(incoming); setEditorDirty(false); persist();
                return;
            }
            if (!engine?.replaceDocumentIfCurrent) {
                updateBase(incoming); reseed(incoming.text); setEditorDirty(false);
                return;
            }
            // An engine reports typing only after a pause. It alone knows whether it still holds the old version.
            incomingDisk.current = incoming;
            const isCurrentIncoming = () => incomingDisk.current === incoming && editing.current;
            try {
                const effect = await engine.replaceDocumentIfCurrent({ expectedText: text.current, replacement: incoming.text });
                if (!isCurrentIncoming()) return;
                if (effect.ok) {
                    // Undo must not bring the older version back over the newer one.
                    history.reset(); updateBase(incoming); liveValue.publish(text.current);
                    setEditorDirty(text.current !== incoming.text); persist();
                    return;
                }
                // An engine that has not started yet holds no typing, so its refused flush changes nothing.
                if (effect.code === 'unavailable') await engine.flushPendingChange().catch(() => undefined);
                if (!isCurrentIncoming()) return;
                if (!isSameEditorDocument(editorHandleRef.current?.getValue() ?? text.current, baseRef.current.text ?? '')) return;
                updateBase(incoming); reseed(incoming.text); setEditorDirty(false);
            } catch {
                // No answer: the engine may hold typing nobody has seen, so its document stays.
            } finally {
                if (incomingDisk.current === incoming) {
                    incomingDisk.current = null;
                    if (latest.current.fileHash !== incoming.hash || latest.current.fileText !== incoming.text) void adoptDiskRef.current?.();
                }
            }
        }
    }, [backToEditing, history, isCurrentOwner, liveValue, updateBase, persist, reseed]);
    adoptDiskRef.current = adoptDisk;
    React.useEffect(() => { void adoptDisk(); }, [adoptDisk, input.fileText, input.fileHash, input.encoding]);
    React.useEffect(() => {
        if (input.filesEditorAutoSave && isEditingFile && editorDirty && !conflict && !refusal && !input.unreachable) autoSave.debounced();
        else autoSave.cancel();
        return () => autoSave.cancel();
    }, [autoSave, editorDirty, isEditingFile, input.filesEditorAutoSave, input.unreachable, conflict?.theirsHash, refusal]);
    const editorSurfaceEnabled = input.fileEditorFeatureEnabled && input.encoding?.editable !== false
        && (input.fileWriteSupported || input.unreachable === true)
        && (Platform.OS === 'web' ? input.filesEditorWebMonacoEnabled : input.filesEditorNativeCodeMirrorEnabled);
    const startEditingFile = React.useCallback((at?: WorkspaceFileEditStart) => {
        if (!isCurrentOwner() || !editorSurfaceEnabled) return;
        const line = at && Number.isFinite(at.line) ? Math.max(1, Math.trunc(at.line)) : undefined;
        const top = line !== undefined && at?.top && Number.isFinite(at.top.line) && Number.isFinite(at.top.offset) ? at.top : undefined;
        retireUndo(); if (line !== undefined) { setInitialLine(line); initialTop.current = top; }
        if (editing.current) {
            // View and Changes may unmount the engine while the draft stays open.
            // A returning engine must start from that retained draft, not the old seed.
            setEditorSeedText(text.current);
            if (line !== undefined) editorHandleRef.current?.revealLine?.(line, { focus: true, ...(top ? { top } : {}) });
            return;
        }
        if (latest.current.fileText === null || latest.current.displayMode !== 'file') { setPendingStart(true); return; }
        updateBase({ text: latest.current.fileText, hash: latest.current.fileHash, encoding: latest.current.encoding });
        editing.current = true; setIsEditingFile(true); reseed(latest.current.fileText); setEditorDirty(false); setPendingStart(false);
        if (latest.current.unreachable) updateRefusal({ kind: 'unreachable' });
    }, [editorSurfaceEnabled, isCurrentOwner, reseed, retireUndo, updateBase, updateRefusal]);
    React.useEffect(() => { if (pendingStart && input.displayMode === 'file' && input.fileText !== null) startEditingFile(); }, [pendingStart, input.displayMode, input.fileText, startEditingFile]);
    const onEditorReady = React.useCallback(() => {
        const top = initialTop.current;
        if (isCurrentOwner() && initialLine !== undefined) editorHandleRef.current?.revealLine?.(initialLine, { focus: true, ...(top ? { top } : {}) });
    }, [initialLine, isCurrentOwner]);
    const onEditorChange = React.useCallback((value: string, change?: CodeEditorDocumentChange) => {
        if (!isCurrentOwner()) return;
        const incoming = incomingDisk.current;
        if (typeof incoming?.text === 'string' && isSameEditorDocument(value, incoming.text)) {
            text.current = incoming.text; updateBase(incoming); setEditorDirty(false); autoSave.cancel();
            return;
        }
        if (!change?.history) history.record(text.current, value);
        const wasDirty = editing.current && text.current !== baseRef.current.text;
        backToEditing(); retireUndo(); text.current = value;
        if (latest.current.fileText === value && latest.current.fileHash !== null && latest.current.fileHash !== baseRef.current.hash) {
            updateBase({ text: value, hash: latest.current.fileHash, encoding: latest.current.encoding });
        }
        const dirty = editing.current && value !== baseRef.current.text;
        // Cross-tab writes need the dirty fact immediately, not every new text
        // version. Device persistence belongs to checkpoints, not keystrokes.
        if (dirty !== wasDirty) persist(false);
        setEditorDirty(previous => previous === dirty ? previous : dirty); publishDebounce.debounced(value);
        if (dirty && latest.current.filesEditorAutoSave && !latest.current.unreachable && !refusalRef.current && !conflictNow()) autoSave.debounced();
        else autoSave.cancel();
    }, [autoSave, backToEditing, conflictNow, history, isCurrentOwner, persist, publishDebounce, retireUndo, updateBase]);
    const getEditorText = React.useCallback(() => isCurrentOwner() ? text.current : '', [isCurrentOwner]);

    // Mounted result custody is shared by Save and its guarded inverse. The
    // filesystem Action remains the sole admission and write owner.
    const writeWithApproval = React.useCallback(async (target: Input, content: Uint8Array, expectedHash: string | null, signal: AbortSignal, confirmed?: true) => {
        return await workspaceWriteFile({ scope: target.scope, accountId: target.accountId, path: target.filePath, content, expectedHash, signal,
            ...(confirmed ? { confirmed } : target.requestApproval ? { onApprovalPending: registration => {
                updateRefusal({ kind: 'awaitingApproval' });
                target.requestApproval?.(registration);
            } } : {}),
        });
    }, [updateRefusal]);

    const saveEdits = React.useCallback(async (automatic: boolean, shown?: Readonly<{ hash: string; encoding?: Encoding }>,
        reviewed?: ReviewedSave): Promise<SaveReceipt | SaveFailure | false> => {
        if (!isCurrentOwner() || !editing.current || !editorSurfaceEnabled) return false;
        if (saving.current) return false;
        if (automatic && (latest.current.unreachable || refusalRef.current || conflictNow())) return false;
        backToEditing();
        // Explicit resolution already retired Undo and owns its pending snapshot.
        if (!shown) retireUndo();
        const operation = createEditorWrite();
        const identity = operation.controller;
        saving.current = operation;
        const isCurrentSave = () => saving.current === operation && !identity.signal.aborted && isCurrentOwner() && latest.current.mountedRef.current;
        setIsSavingEdits(true); let receipt: SaveReceipt | false = false;
        try {
            if (!reviewed && (!await flushEditor() || !isCurrentSave())) return false;
            if (!reviewed && latest.current.unreachable) {
                // Explicit Save waits before Action admission. The checkout's
                // pushed Machine reachability releases this same invocation;
                // owner replacement/unmount releases it through the save's abort.
                await new Promise<void>(resolve => {
                    const resume = () => {
                        identity.signal.removeEventListener('abort', resume);
                        if (resumeWaitingSave.current === resume) resumeWaitingSave.current = null;
                        resolve();
                    };
                    resumeWaitingSave.current = resume;
                    identity.signal.addEventListener('abort', resume, { once: true });
                    if (identity.signal.aborted) resume();
                });
                if (!isCurrentSave() || !editing.current) return false;
                // Editing continues during the wait, including engine changes
                // that have not yet reached the debounced document callback.
                if (!await flushEditor() || !isCurrentSave()) return false;
            }
            if (!reviewed && latest.current.filesEditorFormatOnSave && !shown) {
                await editorHandleRef.current?.formatDocument?.(); if (!isCurrentSave()) return false;
                if (!await flushEditor() || !isCurrentSave()) return false;
            }
            const sent = reviewed?.text ?? editorHandleRef.current?.getValue() ?? text.current;
            if (!reviewed) { text.current = sent; publishDebounce.flush(); }
            if (!reviewed && !shown && (conflictNow() || sent === baseRef.current.text)) return false;
            if (!reviewed && !shown && baseRef.current.text === null && baseRef.current.hash !== null && !baseRef.current.encoding) {
                const expectedHash = baseRef.current.hash;
                const observed = await latest.current.readFileForSave?.();
                if (!isCurrentSave()) return false;
                if (!observed || observed.isBinary || observed.partial || !observed.encoding?.editable || !observed.contentHash) {
                    updateRefusal({ kind: 'failed', message: t('files.fileReadFailed') });
                    return false;
                }
                // A different disk version belongs to the existing conflict
                // owner. Never serialize the old draft with its metadata.
                if (observed.contentHash !== expectedHash) return false;
                updateBase({ text: observed.content, hash: observed.contentHash, encoding: observed.encoding });
                setEditorDirty(text.current !== observed.content);
                persist();
                if (sent === observed.content) return false;
            }
            const encoding = reviewed ? reviewed.basis.encoding : shown ? shown.encoding : baseRef.current.encoding
                ?? (latest.current.fileHash === baseRef.current.hash ? latest.current.encoding : undefined);
            const normalized = encoding ? sent.replace(/\r\n|\r|\n/g, encoding.eol === 'crlf' ? '\r\n' : '\n') : sent;
            const content = new TextEncoder().encode(restoreWorkspaceFileTextBom(normalized, encoding));
            const expectedHash = reviewed?.basis.hash ?? shown?.hash ?? baseRef.current.hash;
            const target = latest.current;
            const response = await writeWithApproval(target, content, expectedHash, identity.signal, reviewed ? true : undefined);
            if (!isCurrentSave()) return false;
            if (!response.success) {
                if (Platform.OS !== 'web') void hapticsError();
                if (response.kind === 'conflict') {
                    void target.refreshAll().catch(() => undefined);
                    return reviewed ? { conflict: true, error: response.error, errorCode: response.errorCode ?? 'client_control_unavailable' } : false;
                }
                if (response.kind === 'unsupported') target.setFileWriteSupported(false);
                updateRefusal({ kind: response.kind === 'approval_required' ? 'awaitingApproval' : response.kind, message: presentWriteFailure(response) });
                return reviewed ? { error: response.error, errorCode: response.errorCode ?? 'client_control_unavailable' } : false;
            }
            supersededDisk.current = { text: latest.current.fileText, hash: latest.current.fileHash };
            const savedEncoding = encoding?.mixedEol ? { ...encoding, mixedEol: false } : encoding;
            updateBase({ text: sent, hash: response.hash, encoding: savedEncoding });
            const live = editorHandleRef.current?.getValue() ?? text.current;
            text.current = live; setEditorDirty(live !== sent); liveValue.publish(live);
            updateRefusal(null); setSavedAtMs(Date.now()); target.publishSavedFile?.({ text: normalized, hash: response.hash, sizeBytes: content.byteLength, encoding: savedEncoding });
            if (Platform.OS !== 'web') void hapticsSuccess();
            // The receipt settles the write slot in finally. Display reads have
            // their own abort/request-identity owner and must not delay another Save.
            persist(); receipt = { hash: response.hash };
            void target.refreshAll(target.publishSavedFile ? { allowFileReuse: true } : undefined).catch(() => undefined);
            return receipt;
        } catch (error) {
            if (receipt) return receipt;
            if (isCurrentSave()) {
                const failure = classifyWorkspaceWriteFileFailure({ success: false,
                    error: error instanceof Error ? error.message : String(error), errorCode: readRpcErrorCode(error) });
                updateRefusal({ kind: failure.kind === 'unreachable' ? 'unreachable' : 'failed', message: presentWriteFailure(failure) });
                if (Platform.OS !== 'web') void hapticsError();
            }
            return false;
        } finally {
            const current = isCurrentSave(); if (saving.current === operation) saving.current = null;
            if (current) { setIsSavingEdits(false); if (receipt && text.current !== baseRef.current.text && latest.current.filesEditorAutoSave) autoSave.debounced(); }
            operation.releaseDeparture();
        }
    }, [autoSave, backToEditing, conflictNow, editorSurfaceEnabled, isCurrentOwner, liveValue, persist, flushEditor, publishDebounce, retireUndo, updateBase, updateRefusal, writeWithApproval]);
    saveRef.current = saveEdits;
    const saveFileEdits = React.useCallback(async () => {
        const receipt = await saveEdits(false);
        return Boolean(receipt && 'hash' in receipt);
    }, [saveEdits]);
    const waitForPendingSave = React.useCallback(() => {
        if (!latest.current.unreachable) return saving.current?.waitForDeparture();
    }, [latest]);
    const undoSetAside = React.useCallback(async () => {
        if (!isCurrentOwner() || !latest.current.mountedRef.current || saving.current) return;
        const offered = readPresentationNotices().find(notice => notice.key === noticeKey && notice.undo);
        const snapshot = setAside.current;
        if (!offered || !snapshot) return;
        retireUndo();
        if (snapshot.kind === 'draft') { updateBase(snapshot.base); reseed(snapshot.text); persist(); return; }
        const target = latest.current;
        const operation = createEditorWrite();
        const identity = operation.controller;
        saving.current = operation; setIsSavingEdits(true);
        const isCurrentWrite = () => saving.current === operation && !identity.signal.aborted && isCurrentOwner() && target.mountedRef.current;
        const textAtUndo = text.current;
        // The disk still holds the other version's replacement, so the same guarded Undo can be pressed again.
        const offerAgain = (failure: Readonly<{ error: string; errorCode?: string }>) => {
            updateRefusal(null);
            const retry = text.current === textAtUndo ? offered?.undo : undefined;
            if (retry) setAside.current = snapshot;
            publishPresentationNotice({ key: noticeKey, severity: 'error', sticky: true, message: presentWriteFailure(failure),
                ...(retry ? { undo: retry } : {}) });
        };
        try {
            const content = new TextEncoder().encode(restoreWorkspaceFileTextBom(snapshot.text, snapshot.encoding));
            const response = await writeWithApproval(target, content, snapshot.hash, identity.signal);
            if (!isCurrentWrite()) return;
            if (!response.success) {
                if (response.kind === 'failed' || response.kind === 'unreachable') offerAgain(response);
                else if (response.kind === 'conflict') {
                    publishPresentationNotice({ key: noticeKey, severity: 'error', sticky: true, message: t('hunkReview.noticeUndoConflict') });
                } else updateRefusal({ kind: response.kind === 'approval_required' ? 'awaitingApproval' : response.kind, message: response.error });
                if (response.kind === 'unsupported') target.setFileWriteSupported(false);
                if (Platform.OS !== 'web') void hapticsError();
                void target.refreshAll().catch(() => undefined); return;
            }
            supersededDisk.current = { text: target.fileText, hash: target.fileHash };
            const mine = editorHandleRef.current?.getValue() ?? text.current;
            updateBase({ text: snapshot.text, hash: response.hash, encoding: snapshot.encoding }); reseed(snapshot.text);
            updateRefusal(null);
            if (offered?.undo && mine !== snapshot.text) {
                // The same place as after Use theirs: the person's own text is set aside, one press away.
                setAside.current = { kind: 'draft', text: mine, base: baseRef.current };
                publishPresentationNotice({ key: noticeKey, severity: 'info', sticky: true,
                    message: t('files.editing.editsSetAside'), undo: offered.undo });
            }
            target.publishSavedFile?.({ text: snapshot.text, hash: response.hash, sizeBytes: content.byteLength, encoding: snapshot.encoding }); persist();
            void target.refreshAll(target.publishSavedFile ? { allowFileReuse: true } : undefined).catch(() => undefined);
        } catch (error) {
            if (isCurrentWrite()) {
                const failure = classifyWorkspaceWriteFileFailure({ success: false,
                    error: error instanceof Error ? error.message : String(error), errorCode: readRpcErrorCode(error) });
                offerAgain(failure);
                if (Platform.OS !== 'web') void hapticsError();
            }
        } finally {
            const current = isCurrentWrite(); if (saving.current === operation) saving.current = null;
            if (current) setIsSavingEdits(false);
            operation.releaseDeparture();
        }
    }, [isCurrentOwner, noticeKey, persist, reseed, retireUndo, updateBase, updateRefusal, writeWithApproval]);
    const resolveConflict = React.useCallback(async (choice: 'useMine' | 'useTheirs',
        reviewed?: Readonly<{ snapshot: LiveFileEditorReview; save: ReviewedSave }>) => {
        if ((!reviewed && !await flushEditor()) || !isCurrentOwner() || !latest.current.mountedRef.current) return;
        const shown = reviewed ? reviewed.snapshot.conflict : conflictNow();
        if (!shown) return;
        backToEditing();
        const displaced: SetAside = {
            kind: 'draft', text: reviewed?.save.text ?? editorHandleRef.current?.getValue() ?? text.current, base: baseRef.current,
        };
        retireUndo();
        // Reuse the one Undo slot as this resolution's lifetime. Edits, notices
        // and cleanup retire it even while the successful save is refreshing.
        setAside.current = displaced;
        if (choice === 'useTheirs') {
            updateBase({ text: shown.theirsText, hash: shown.theirsHash, encoding: latest.current.encoding }); reseed(shown.theirsText); persist();
        } else {
            const encoding = latest.current.encoding;
            const receipt = await saveEdits(false, { hash: shown.theirsHash, encoding }, reviewed?.save);
            if (!receipt || !('hash' in receipt) || !isCurrentOwner() || !latest.current.mountedRef.current || setAside.current !== displaced) {
                if (setAside.current === displaced) setAside.current = null;
                return receipt;
            }
            setAside.current = { kind: 'disk', text: shown.theirsText, hash: receipt.hash, encoding };
        }
        const agentName = latest.current.agentName;
        publishPresentationNotice({ key: noticeKey, severity: 'info', sticky: true,
            message: choice === 'useTheirs' ? t('files.editing.editsSetAside')
                : agentName ? t('files.editing.agentVersionReplaced', { agent: agentName }) : t('files.editing.diskVersionReplaced'),
            undo: { label: t('common.undo'), run: () => { void undoSetAside(); } } });
        const hash = baseRef.current.hash;
        return hash ? { hash } : undefined;
    }, [backToEditing, conflictNow, isCurrentOwner, noticeKey, persist, flushEditor, reseed, retireUndo, saveEdits, undoSetAside, updateBase]);
    const cancelEditingFile = React.useCallback(() => {
        if (!isCurrentOwner()) return; retireUndo(); autoSave.cancel(); publishDebounce.cancel();
        if (resumeWaitingSave.current) { saving.current?.controller.abort(); saving.current = null; setIsSavingEdits(false); }
        editing.current = false; setIsEditingFile(false); setPendingStart(false); backToEditing();
        reseed(latest.current.fileText ?? baseRef.current.text ?? ''); setEditorDirty(false); updateRefusal(null); persist();
        latest.current.onStopEditing?.();
    }, [autoSave, backToEditing, isCurrentOwner, persist, publishDebounce, reseed, retireUndo, updateRefusal]);
    const doneEditingFile = React.useCallback(async () => {
        if (!isCurrentOwner() || !editing.current || saving.current) return;
        if (!await flushEditor()) return;
        if (!isCurrentOwner() || !editing.current || saving.current) return;
        onEditorChange(editorHandleRef.current?.getValue() ?? text.current);
        if (text.current !== baseRef.current.text) return;
        retireUndo(); editing.current = false; setIsEditingFile(false); persist();
        latest.current.onStopEditing?.();
    }, [isCurrentOwner, onEditorChange, persist, flushEditor, retireUndo]);
    const startComparison = React.useCallback(() => {
        void (async () => {
            if (!isCurrentOwner() || !editing.current) return;
            if (!await flushEditor()) return;
            const disk = latest.current;
            if (!isCurrentOwner() || !editing.current || disk.fileText === null || disk.fileHash === null) return;
            retireUndo(); autoSave.cancel();
            const mineText = editorHandleRef.current?.getValue() ?? text.current;
            text.current = mineText;
            comparisonController.startComparison({ baseText: baseRef.current.text, mineText, theirsText: disk.fileText,
                theirsHash: disk.fileHash, theirsEncoding: disk.encoding });
        })();
    }, [autoSave, comparisonController.startComparison, isCurrentOwner, flushEditor, retireUndo]);
    const resolveEditorConflict = React.useCallback(async (choice: 'useMine' | 'useTheirs') => {
        await resolveConflict(choice);
    }, [resolveConflict]);
    const readApprovalDraft = React.useCallback((resolution: FileEditorApprovalReview['resolution']): LiveFileEditorReview | null => {
        if (!isCurrentOwner() || !latest.current.mountedRef.current || !editing.current || saving.current) return null;
        const draft = editorHandleRef.current?.getValue() ?? text.current;
        if (draft === baseRef.current.text) return null;
        const conflict = conflictNow(draft);
        if (resolution === undefined ? conflict !== null : resolution !== 'discardDraft' && !conflict) return null;
        const basis = conflict
            ? { hash: conflict.theirsHash, text: conflict.theirsText, encoding: latest.current.encoding }
            : baseRef.current;
        if (basis.hash === null || basis.text === null) return null;
        return { path: latest.current.filePath, draft, base: { ...basis, hash: basis.hash, text: basis.text }, conflict };
    }, [conflictNow, isCurrentOwner]);
    const executeApprovedDraft = React.useCallback(async (
        snapshot: LiveFileEditorReview, resolution: FileEditorApprovalReview['resolution'],
    ): Promise<ReviewedFileEditorResult> => {
        if (resolution === 'discardDraft') {
            cancelEditingFile();
            return { status: 'resolved' };
        }
        const save = { text: snapshot.draft, basis: snapshot.base };
        const result = resolution ? await resolveConflict(resolution, { snapshot, save }) : await saveEdits(false, undefined, save);
        if (result && 'hash' in result) return { status: resolution ? 'resolved' : 'saved', hash: result.hash };
        if (result && result.conflict && !resolution) return { status: 'conflict' };
        return { ok: false, errorCode: result ? result.errorCode : 'client_control_unavailable',
            error: result ? result.error : 'client_control_unavailable' };
    }, [cancelEditingFile, resolveConflict, saveEdits]);
    const refuseStaleApproval = React.useCallback(() => {
        updateRefusal({ kind: 'approvalStale' });
    }, [updateRefusal]);
    const readSnapshot = React.useCallback(() => ({ isEditingFile: isCurrentOwner() && editing.current,
        savedText: isCurrentOwner() ? baseRef.current.text : null,
        hash: isCurrentOwner() ? baseRef.current.hash : null, encoding: isCurrentOwner() ? baseRef.current.encoding : undefined,
        dirty: isCurrentOwner() && editing.current && text.current !== baseRef.current.text,
        conflict: isCurrentOwner() ? conflictNow() : null }), [conflictNow, isCurrentOwner]);
    return { documentId: ownerKey, editorSurfaceEnabled, isEditingFile, editorResetKey, editorOriginalText: base.text, editorOriginalHash: base.hash,
        editorSeedText, editorHandleRef, onEditorChange, getEditorText, history, liveValue, isSavingEdits, editorDirty,
        editorStatus: conflict ? 'conflict' : isSavingEdits ? 'saving' : editorDirty ? 'dirty' : 'clean', conflict, refusal,
        draftPersistenceFailed: editorDirty && (draftPersistenceFailed || input.panePersistenceFailed === true),
        savedAtMs, initialLine, onEditorReady, startEditingFile, cancelEditingFile, doneEditingFile, flushEditor, prepareEditorTransition,
        lineEndingNormalization: editorDirty && base.encoding?.mixedEol ? base.encoding.eol : null,
        saveFileEdits, waitForPendingSave, resolveConflict: resolveEditorConflict, undoSetAside, isComparing: comparison !== null, comparison, startComparison,
        usePlaceMine, usePlaceTheirs, useAllMine, useAllTheirs, backToEditing, rebaseMergedDraft, readSnapshot, readApprovalDraft, executeApprovedDraft, refuseStaleApproval };
}
