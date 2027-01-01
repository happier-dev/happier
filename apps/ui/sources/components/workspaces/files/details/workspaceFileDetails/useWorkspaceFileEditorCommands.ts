import type { WorkspaceFileEditStart } from './useWorkspaceFileEditorState';
import * as React from 'react';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import { useKeyboardShortcutLabel } from '@/keyboard/shortcutLabels';
import { useActiveUnsavedChangesGuard } from '@/utils/navigation/useActiveUnsavedChangesGuard';
import { promptUnsavedChangesAlert } from '@/utils/ui/promptUnsavedChangesAlert';
import { notifyFileEditorActionOwnersChanged, registerFileEditorActionOwner } from '@/sync/ops/actions/scopeActionFamily';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { Modal } from '@/modal';
import { t } from '@/text';
import type { ActiveUnsavedChangesGuard } from '@/utils/navigation/runGuardedNavigation';
import type { WorkspaceFileEditorState } from './useWorkspaceFileEditorState';
import type { WorkspaceFileEditorHeaderModel } from './workspaceFileEditorHeaderModel';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useDetailsTabNavigationKey } from '@/components/appShell/panes/details/workspace/detailsTabLifetime';

/** Mounted-owner, keyboard and departure adapters all call the same file hook. */
export function useWorkspaceFileEditorCommands(input: Readonly<{
    editor: WorkspaceFileEditorState;
    tabKey: string;
    serverId: string | null;
    accountId: string | null;
    file?: Readonly<{ scope: WorkspaceScopeBase; path: string }>;
    focused: boolean;
    unreachable?: boolean;
    onStart(at?: WorkspaceFileEditStart): void;
}>): WorkspaceFileEditorHeaderModel {
    const navigationKey = useDetailsTabNavigationKey(input.tabKey);
    // A pending Action or departure retains its admitted Home/Account binding.
    const latest = React.useMemo(() => ({ current: input }), [input.serverId, input.accountId, input.tabKey, input.editor.documentId]);
    latest.current = input;
    const dirty = React.useMemo(() => ({ current: input.editor.editorDirty }), [latest]);
    dirty.current = input.editor.editorDirty;
    const shortcutLabel = useKeyboardShortcutLabel('files.editor.save');
    const save = React.useCallback(() => { void latest.current.editor.saveFileEdits(); }, [latest]);
    const handlers = React.useMemo(() => input.focused && input.editor.isEditingFile && !input.editor.isSavingEdits
        ? { 'files.editor.save': save } : {}, [input.focused, input.editor.isEditingFile, input.editor.isSavingEdits, save]);
    useKeyboardShortcutHandlers(handlers);
    React.useEffect(() => {
        if (!input.editor.isEditingFile && !input.file) return;
        return registerFileEditorActionOwner(() => ({
            tabId: input.editor.documentId,
            legacyTabId: input.tabKey,
            serverId: input.serverId,
            accountId: input.accountId,
            editing: latest.current.editor.isEditingFile,
            ...(input.file ? { file: { ...input.file, read: () => {
                const editor = latest.current.editor;
                const snapshot = editor.readSnapshot();
                return { savedText: snapshot.savedText, unsaved: snapshot.dirty,
                    text: snapshot.isEditingFile ? editor.editorHandleRef.current?.getValue() ?? editor.getEditorText() : snapshot.savedText };
            } } } : {}),
            review: {
                read: resolution => latest.current.editor.readApprovalDraft(resolution),
                subscribe: listener => latest.current.editor.liveValue.subscribe(listener),
                execute: (snapshot, resolution) =>
                    latest.current.editor.executeApprovedDraft(snapshot, resolution),
                refuseStale: () => latest.current.editor.refuseStaleApproval(),
            },
            save: async () => {
                const editor = latest.current.editor;
                if (!editor.isEditingFile) return { status: 'unavailable' };
                if (editor.conflict) return { status: 'conflict' };
                if (!await editor.flushEditor()) return { status: 'unavailable' };
                const text = editor.editorHandleRef.current?.getValue() ?? editor.getEditorText();
                if (text === editor.editorOriginalText) return { status: 'clean' };
                const saved = await editor.saveFileEdits();
                const snapshot = editor.readSnapshot();
                if (saved) return { status: 'saved', ...(snapshot.hash ? { hash: snapshot.hash } : {}) };
                return { status: snapshot.conflict ? 'conflict' : 'unavailable' };
            },
            resolve: async resolution => {
                const editor = latest.current.editor;
                if (!editor.isEditingFile) return { status: 'unavailable' };
                if (resolution === 'discardDraft') editor.cancelEditingFile();
                else {
                    if (!editor.conflict) return { status: 'unavailable' };
                    await editor.resolveConflict(resolution);
                    if (editor.readSnapshot().conflict) return { status: 'unavailable' };
                }
                const snapshot = editor.readSnapshot();
                return { status: 'resolved', ...(snapshot.hash ? { hash: snapshot.hash } : {}) };
            },
        }));
    }, [input.editor.isEditingFile, input.editor.documentId, input.tabKey, input.serverId, input.accountId,
        input.file?.scope.serverId, input.file?.scope.machineId, input.file?.scope.rootPath, input.file?.path, latest]);
    React.useEffect(notifyFileEditorActionOwnersChanged, [input.editor.editorDirty, input.editor.editorOriginalHash, input.editor.conflict?.theirsHash, input.editor.isSavingEdits]);
    const tabId = useDestinationInstanceKey();
    const guard = React.useMemo<ActiveUnsavedChangesGuard>(() => ({
        tag: 'workspace-file-editor', tabId, isDirtyRef: dirty,
        preparePresentationTransfer: () => latest.current.editor.prepareEditorTransition(),
        prepareGuard: async () => {
            const editor = latest.current.editor;
            const pendingSave = editor.waitForPendingSave();
            if (pendingSave) await pendingSave;
            if (!await editor.flushEditor()) throw new Error('Cannot flush the file editor');
            dirty.current = editor.readSnapshot().dirty;
        },
        requestDecision: () => promptUnsavedChangesAlert((title, message, buttons) => Modal.alert(title, message, buttons), {
            title: t('common.discardChanges'), message: t('common.unsavedChangesWarning'), discardText: t('common.discardChanges'),
            saveText: t('common.save'), keepEditingText: t('common.keepEditing'),
        }),
        onSave: () => {
            const { editor, unreachable } = latest.current;
            const save = editor.saveFileEdits();
            // The editor owns the pending write. Release the departure guard so Close can still discard it.
            if (unreachable) {
                void save;
                return false;
            }
            return save;
        },
        onDiscard: () => latest.current.editor.cancelEditingFile(),
        continueOnSave: false,
    }), [dirty, latest, tabId]);
    useActiveUnsavedChangesGuard({ navigation: null, guard, tabId: navigationKey, focused: input.focused, enabled: input.editor.isEditingFile });
    return React.useMemo(() => ({ status: input.editor.editorStatus, saved: input.editor.savedAtMs !== null, savedAtMs: input.editor.savedAtMs,
        refusal: input.editor.refusal, conflict: input.editor.conflict, canSave: input.editor.editorDirty && !input.editor.isSavingEdits && !input.editor.conflict,
        shortcutLabel, draftPersistenceFailed: input.editor.draftPersistenceFailed, lineEndingNormalization: input.editor.lineEndingNormalization, onSave: save,
        onDone: input.editor.doneEditingFile, onCancel: input.editor.cancelEditingFile, onStart: input.onStart,
        onCompare: input.editor.startComparison, onResolve: choice => { void latest.current.editor.resolveConflict(choice); },
    }), [input.editor.editorStatus, input.editor.savedAtMs, input.editor.refusal, input.editor.conflict, input.editor.editorDirty,
        input.editor.isSavingEdits, input.editor.draftPersistenceFailed, input.editor.lineEndingNormalization, input.editor.doneEditingFile, input.editor.cancelEditingFile,
        input.editor.startComparison, input.onStart, save, shortcutLabel]);
}
