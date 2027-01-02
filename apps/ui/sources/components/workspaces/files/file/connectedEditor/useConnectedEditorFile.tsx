import * as React from 'react';
import { Platform } from 'react-native';
import { resolveAccountDisplayLabelV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import type { OfficeEditorOpenInput } from '@happier-dev/plugins-office-editor';

import type { PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { desktopHostKind } from '@/utils/platform/desktopHost';

import { showFilePageConnectedEditorReview, type FilePageConnectedEditorReview } from '../FilePageHeader';
import type { OfficeFile } from '../OfficeFilePicture';
import { useConnectedOfficeEditor, type ConnectedOfficeEditorSelection } from '../useConnectedOfficeEditor';
import { useConnectedOfficeEditorConnections } from '../useConnectedOfficeEditorConnections';
import { ConnectedEditorNewsLine } from './ConnectedEditorNewsLine';
import type { ConnectedEditorState } from './connectedEditorView';
import { useWorkspaceOfficeRecovery } from './useWorkspaceOfficeRecovery';

function readParentOrigin(serverId: string): string | null {
    if (Platform.OS === 'web' && desktopHostKind() === 'tauri' && globalThis.location?.protocol === 'tauri:') return 'tauri://localhost';
    const address = Platform.OS === 'web' ? globalThis.location?.origin : getServerProfileById(serverId)?.serverUrl;
    if (!address) return null;
    try {
        return new URL(address).origin;
    } catch {
        return null;
    }
}

/** One file's page and the person's own editor: a Project file's and a kept one's alike. */
export function useConnectedEditorFile(input: Readonly<{
    requester: ServerAccountScopeLifetime | null;
    /** The computer that hands the file to the editor. */
    machineId: string | null;
    source: OfficeEditorOpenInput['source'] | null;
    edition: OfficeEditorOpenInput['edition'] | null;
    /** What the page shows now; without it nothing can be opened. */
    file: OfficeFile | null;
    binding: PluginSurfaceOpenableContentBinding | null;
    onRefresh: () => Promise<void>;
    onDownload: () => void;
}>) {
    const { binding, edition, file, machineId, requester, source } = input;
    const origin = requester && readParentOrigin(requester.scope.serverId);
    const choices = useConnectedOfficeEditorConnections(source && requester ? requester.scope : null);
    const author = useShareViewerProfile(choices.length && requester ? requester.scope : null);
    // A phone's web view and the desktop App's keep no file that a frame offers.
    const canDownload = Platform.OS === 'web' && desktopHostKind() !== 'tauri';
    const authorName = author ? resolveAccountDisplayLabelV1(author) ?? undefined : undefined;
    const editor = useConnectedOfficeEditor(requester && machineId && edition && origin && source ? {
        ...requester.scope, machineId, source, edition, parentOrigin: origin, authorName, canDownload: canDownload || undefined,
    } : null);
    const [reviewed, setReviewed] = React.useState<{
        requester: typeof requester;
        connection: ConnectedOfficeEditorSelection;
        initialDigest: string;
    } | null>(null);
    const currentReview = reviewed?.requester === requester ? reviewed : null;
    const terminal = editor.state.kind === 'ended' ? editor.state : null;
    const pointer = terminal?.outcome.kind === 'refused' || terminal?.outcome.kind === 'stopped' ? terminal.outcome.recovery : undefined;
    const recover = useWorkspaceOfficeRecovery({
        requester: source ? requester : null, binding, source, machineId,
        hasEditorConnection: choices.length > 0, recoveryId: pointer?.id, onRefresh: input.onRefresh,
    });
    const { recovery } = recover;
    const pendingPointer = pointer && pointer.id !== recover.resolvedRecoveryId ? pointer : undefined;
    // A save's terminal result may arrive before the restored ordinary viewer reads the new bytes.
    const writesSaved = terminal?.outcome.kind === 'saved' || (terminal?.outcome.kind === 'stopped' && terminal.outcome.lastSave === 'saved');
    const waitingForEdition = writesSaved && currentReview?.initialDigest === edition?.sha256
        && terminal?.outcome.edition.sha256 !== edition?.sha256;
    const showsSaved = writesSaved && edition !== null && terminal?.outcome.edition?.sha256 === edition.sha256;
    const savedAt = React.useMemo(() => showsSaved ? Date.now() : null, [showsSaved, terminal]);

    const askedFor = React.useRef<AbortController | null>(null);
    const shownFile = source && edition && JSON.stringify(source.kind === 'artifact'
        ? [source.artifactId] : [source.workspaceId, source.machineId, source.path]);
    React.useEffect(() => {
        const shown = new AbortController();
        askedFor.current = shown;
        return () => shown.abort();
    }, [requester, shownFile]);
    // The question can stand while the computer goes off and comes back: its answer meets the editor as it is by then.
    const answer = useEventCallback((asker: typeof requester, connection: ConnectedOfficeEditorSelection, asked: Pick<OfficeEditorOpenInput, 'source' | 'edition'>) => {
        if (asker !== requester) return;
        setReviewed({ requester, connection, initialDigest: asked.edition.sha256 });
        void editor.open(connection, asked);
    });
    const reviews: readonly FilePageConnectedEditorReview[] = source && machineId && origin && edition && file && !waitingForEdition && !pendingPointer && !recovery
        && editor.state.kind !== 'openElsewhere' && editor.state.kind !== 'cancelling' ? choices.map(choice => ({
            id: JSON.stringify([choice.selection, choice.destination]), file, editor: choice.label, server: choice.destination,
            readAskedFor: () => askedFor.current?.signal,
            onOpen: () => answer(requester, { selection: choice.selection, title: choice.label, destination: choice.destination }, { source, edition }),
        })) : [];
    const choiceFailure = recover.error?.choiceFailure;
    const recoveryNotice = recover.error && <ConnectedEditorNewsLine
        news={choiceFailure ? { kind: 'choiceFailed', reason: choiceFailure, refusal: recover.error.refusal } : { kind: 'notSaved' }}
        onTryAgain={() => {}} onDownload={input.onDownload} />;
    const recovered = recovery && (editor.state.kind === 'idle' || editor.state.kind === 'ended') ? {
        kind: 'ended' as const,
        review: terminal?.review ?? recovery.draft.review ?? { title: '', destination: '' },
        outcome: terminal?.outcome.kind === 'stopped' && pointer?.id === recovery.draft.id ? terminal.outcome : {
            kind: 'refused' as const, edition: recovery.draft.opened, code: recovery.changed ? 'version_mismatch' : 'office_editor_save_refused',
            recovery: { id: recovery.draft.id },
        },
    } : null;
    const state: ConnectedEditorState = recovered ?? (pointer && pointer.id === recover.resolvedRecoveryId ? { kind: 'idle' } : editor.state);

    return {
        /** The person has an editor connected at all. */
        connected: choices.length > 0,
        reviews, savedAt, writesSaved, recover, recoveryNotice, choiceFailed: choiceFailure !== undefined,
        presenter: {
            state, selected: currentReview?.connection ?? null, readingSaved: waitingForEdition, canDownload,
            onClose: editor.close, onFrameEvent: editor.reportFrameEvent, onDownload: input.onDownload,
            onTryAgain: () => {
                const review = reviews.find(row => row.editor === currentReview?.connection.title && row.server === currentReview?.connection.destination);
                if (review) void showFilePageConnectedEditorReview(review);
            },
        },
    };
}
