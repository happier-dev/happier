import * as React from 'react';
import { Platform } from 'react-native';
import { readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { resolveAccountDisplayLabelV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import { revisionFromWorkspaceStat } from '@happier-dev/protocol/plugins/openableContent';
import { OFFICE_EDITOR_FORMATS } from '@happier-dev/plugins-office-editor';
import { randomUUID } from '@/platform/randomUUID';

import type { PluginDetailsFilePageRender } from '@/components/appShell/panes/details/surfaces/pluginDetailsDestination';
import {
    deriveWorkspaceFileOpenableContentKind,
    readMountedWorkspaceFileViewerLaunch,
    type PluginSurfaceOpenableContentBinding,
} from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';
import { PluginSurfaceCompanionContext } from '@/components/plugins/shared/pluginSurfaceInteractionAvailability';
import { resolvePluginSurfaceTarget, usePluginSurfaceProjectContext } from '@/components/plugins/surfaces/pluginSurfaceContext';
import type { WorkspaceFileOpenableContentViewerHost } from '@/components/workspaces/files/details/WorkspaceFileDetailsView';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { readSessionCheckoutLookup } from '@/sync/domains/session/sessionAcceptedWorkspace';
import { useStorage } from '@/sync/domains/state/storage';
import { readProjectAccountCensusLookup } from '@/sync/domains/workspaces/projectAccountRows';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { desktopHostKind } from '@/utils/platform/desktopHost';

import { useCheckoutReachability } from '@/components/workspaces/reachability/checkoutReachabilityModel';
import { OfficeComputerAwayLine, OfficeComputerAwayState } from '../OfficeComputerAway';
import { OfficeFileLookupFailedState, OfficeFileToReadLine } from '../OfficeFileToRead';
import { OfficeFileComputerAway } from '../OfficeFileComputerChoice';
import { showFilePageConnectedEditorReview, type FilePageConnectedEditorReview } from '../FilePageHeader';
import { useConnectedOfficeEditor, type ConnectedOfficeEditorSelection } from '../useConnectedOfficeEditor';
import { ConnectedEditorPresenter } from './ConnectedEditorPresenter';
import { ConnectedEditorTwoVersions } from './ConnectedEditorTwoVersions';
import { ConnectedEditorNewsLine } from './ConnectedEditorNewsLine';
import { useWorkspaceOfficeRecovery } from './useWorkspaceOfficeRecovery';
import { useConnectedOfficeEditorConnections } from '../useConnectedOfficeEditorConnections';

const noEdition = () => null;
const noSubscription = () => () => {};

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

export function WorkspaceConnectedEditor(props: Readonly<{
    binding: PluginSurfaceOpenableContentBinding;
    scope: WorkspaceScopeBase;
    host: WorkspaceFileOpenableContentViewerHost;
    sessionId?: string | null;
    workspaceRefId?: string | null;
    filePath: string;
    render: PluginDetailsFilePageRender;
    chrome: Readonly<{
        header: (editors: readonly FilePageConnectedEditorReview[], savedInEditorAt?: number | null) => React.ReactNode;
        download: () => void;
        /** What is on screen, to be changed as a copy on another computer. */
        readCopyToChange?: React.ComponentProps<typeof OfficeFileComputerAway>['readCopySource'];
    }>;
    onLeave?: () => void;
}>) {
    const { binding, chrome, filePath, host, render, scope } = props;
    const fileName = filePath.split(/[\\/]/u).at(-1) ?? filePath;
    const kind = deriveWorkspaceFileOpenableContentKind(fileName);
    const format = OFFICE_EDITOR_FORMATS.find(candidate => kind.extension === `.${candidate}`);
    const enabled = Boolean(binding.save && format);
    const active = useActiveServerAccountScopeLifetime();
    const reader = active && areServerAccountScopesEqual(active.scope, { serverId: scope.serverId, accountId: active.scope.accountId }) ? active : null;
    const requester = enabled ? reader : null;
    const sessionId = host.targetKind === 'session' ? props.sessionId : null;
    const project = usePluginSurfaceProjectContext({
        serverId: scope.serverId, sessionId, projectRefId: host.targetKind === 'project' ? props.workspaceRefId : null,
        projectContext: host.projectContext, enabled: reader !== null,
    })?.target;
    const target = resolvePluginSurfaceTarget({ targetKind: host.targetKind, sessionId, project });
    const mounted = target.resolved ? readMountedWorkspaceFileViewerLaunch({
        target: target.target, account: reader?.scope, file: binding.workspaceFile, allowNestedRoot: true,
    }) : undefined;
    const source = mounted ? { kind: 'workspaceFile' as const, ...mounted.workspaceFile } : null;
    const onServer = binding.workspaceFile?.target.kind === 'managed';
    const lookup = useStorage(state => {
        if (source !== null || onServer || !reader) return null;
        return sessionId
            ? readSessionCheckoutLookup(selectHomeQualifiedSession(state, sessionId, scope.serverId, reader.scope.serverId), reader.scope, state)
            : readProjectAccountCensusLookup(state);
    }, { sessions: sessionId ? [sessionId] : [], projectAccountRows: true, profileScope: true });
    const withoutCheckout = source === null && active !== null && (onServer || reader === null || lookup === 'read');
    const lookupFailed = lookup === 'failed';
    const toRead = React.useMemo(() => withoutCheckout ? { binding: { ...binding, withoutCheckout } } : undefined, [binding, withoutCheckout]);
    const origin = requester && readParentOrigin(requester.scope.serverId);
    const opened = React.useSyncExternalStore(binding.watchOpenedEdition ?? noSubscription, binding.readOpenedEdition ?? noEdition, noEdition);
    const edition = opened && { revision: revisionFromWorkspaceStat(opened.bytes.byteLength, opened.sha256), sha256: opened.sha256 };
    const reachability = useCheckoutReachability(scope);
    const choices = useConnectedOfficeEditorConnections(source && requester ? requester.scope : null);
    const author = useShareViewerProfile(choices.length && requester ? requester.scope : null);
    // A phone's web view and the desktop App's keep no file that a frame offers.
    const canDownload = Platform.OS === 'web' && desktopHostKind() !== 'tauri';
    const authorName = author ? resolveAccountDisplayLabelV1(author) ?? undefined : undefined;
    const editor = useConnectedOfficeEditor(requester && edition && origin && source ? {
        ...requester.scope, machineId: source.machineId, source, edition, parentOrigin: origin, authorName, canDownload: canDownload || undefined,
    } : null);
    const [reviewed, setReviewed] = React.useState<{
        requester: typeof requester;
        connection: ConnectedOfficeEditorSelection;
        initialDigest: string;
    } | null>(null);
    const currentReview = reviewed?.requester === requester ? reviewed : null;
    const [viewerEpoch, setViewerEpoch] = React.useState(0);
    const refresh = React.useCallback(async () => { setViewerEpoch(epoch => epoch + 1); }, []);
    const terminal = editor.state.kind === 'ended' ? editor.state : null;
    const pointer = terminal?.outcome.kind === 'refused' || terminal?.outcome.kind === 'stopped' ? terminal.outcome.recovery : undefined;
    const recover = useWorkspaceOfficeRecovery({
        requester: source ? requester : null, binding, source, machineId: source?.machineId ?? null,
        hasEditorConnection: choices.length > 0, recoveryId: pointer?.id, onRefresh: refresh,
    });
    const { recovery } = recover;
    const pendingPointer = pointer && pointer.id !== recover.resolvedRecoveryId ? pointer : undefined;
    const draftId = recovery?.draft.id;
    const draftRef = React.useMemo(() => ({ kind: 'workspaceFile' as const, handle: `workspace_${randomUUID()}` }), [draftId]);
    // A save's terminal result may arrive before the restored ordinary viewer reads the new bytes.
    const writesSaved = terminal?.outcome.kind === 'saved' || (terminal?.outcome.kind === 'stopped' && terminal.outcome.lastSave === 'saved');
    const waitingForEdition = writesSaved && currentReview?.initialDigest === edition?.sha256
        && terminal?.outcome.edition.sha256 !== edition?.sha256;
    const showsSaved = writesSaved && edition !== null && terminal?.outcome.edition?.sha256 === edition.sha256;
    const savedAt = React.useMemo(() => showsSaved ? Date.now() : null, [showsSaved, terminal]);

    const reviews: readonly FilePageConnectedEditorReview[] = source && origin && opened && edition && format && !waitingForEdition && !pendingPointer && !recovery
        && editor.state.kind !== 'openElsewhere' && editor.state.kind !== 'cancelling' ? choices.map(choice => ({
            id: JSON.stringify([choice.selection, choice.destination]), file: { name: fileName, format, bytes: opened.bytes }, editor: choice.label, server: choice.destination,
            onOpen: () => {
                const connection = { selection: choice.selection, title: choice.label, destination: choice.destination };
                setReviewed({ requester, connection, initialDigest: edition.sha256 });
                void editor.open(connection);
            },
        })) : [];
    const away = reachability.unreachable;
    // A file that wasn't open yet starts by itself once its computer is back. A removed computer keeps nothing on the page.
    const waits = away && binding.readOpenedEdition !== undefined && (opened === null || reachability.gone);
    const awayLine = !away || waits || reachability.gone ? null : format && chrome.readCopyToChange
        ? <OfficeFileComputerAway reachability={reachability} scope={scope} readCopySource={chrome.readCopyToChange} />
        : <OfficeComputerAwayLine computer={reachability.machineName} />;
    const ordinary = (notice: React.ReactNode) => render.frame(
        <>{chrome.header(reviews, savedAt)}{awayLine ?? (withoutCheckout && !waits ? <OfficeFileToReadLine onServer={onServer} /> : null)}{notice}</>,
        waits ? <OfficeComputerAwayState reachability={reachability} />
            : lookupFailed ? <OfficeFileLookupFailedState fileName={fileName} />
            // The line above says it for the file; the viewer doesn't say it again.
            : <PluginSurfaceCompanionContext.Provider value={awayLine !== null}>{render.viewer(toRead, String(viewerEpoch), true)}</PluginSurfaceCompanionContext.Provider>,
    );
    const choiceFailure = recover.error?.choiceFailure;
    const recoveryNotice = recover.error && <ConnectedEditorNewsLine
        news={choiceFailure ? { kind: 'choiceFailed', reason: choiceFailure } : { kind: 'notSaved' }}
        onTryAgain={() => {}} onDownload={chrome.download} />;
    const persistedReview = recovery?.draft.review;
    const recovered = recovery && (editor.state.kind === 'idle' || editor.state.kind === 'ended') ? {
        kind: 'ended' as const,
        review: terminal?.review ?? persistedReview ?? { title: '', destination: '' },
        outcome: terminal?.outcome.kind === 'stopped' && pointer?.id === draftId ? terminal.outcome : {
            kind: 'refused' as const, edition: recovery.draft.opened, code: recovery.changed ? 'version_mismatch' : 'office_editor_save_refused',
            recovery: { id: recovery.draft.id },
        },
    } : null;
    const state = recovered ?? (pointer && pointer.id === recover.resolvedRecoveryId ? { kind: 'idle' as const } : editor.state);

    return <ConnectedEditorPresenter
        fileName={fileName} state={state} selected={currentReview?.connection ?? null} readingSaved={waitingForEdition}
        awayComputer={away && !reachability.gone ? reachability.machineName : undefined} canDownload={canDownload}
        onClose={editor.close} onLeave={props.onLeave ?? editor.close} onFrameEvent={editor.reportFrameEvent}
        onTryAgain={() => {
            const review = reviews.find(row => row.editor === currentReview?.connection.title && row.server === currentReview?.connection.destination);
            if (!review) return;
            void showFilePageConnectedEditorReview(review);
        }}
        onDownload={chrome.download}
        viewer={notice => ordinary(notice ?? recoveryNotice)}
        twoVersions={({ changed, stopped }) => {
            if (!recovery || !source) return ordinary(recoveryNotice);
            const { bytesBase64 } = recovery.draft;
            const sizeBytes = readCanonicalPaddedBase64DecodedLength(bytesBase64);
            if (sizeBytes === null) return ordinary(recoveryNotice);
            const revision = recovery.draft.id;
            const draft: PluginSurfaceOpenableContentBinding = {
                ref: draftRef,
                watch: noSubscription, // Retained bytes are immutable for this mount.
                stat: async () => ({ status: 'ready', ...kind, sizeBytes, revision }),
                read: async request => request.expectedRevision !== revision ? { status: 'changed' }
                    : sizeBytes > request.maxBytes ? { status: 'tooLarge', sizeBytes }
                        : { status: 'ready', revision, content: { kind: 'base64', base64: bytesBase64 } },
            };
            return render.frame(<>{chrome.header([])}{choiceFailure && recoveryNotice}</>,
                <ConnectedEditorTwoVersions changed={changed} stopped={stopped}
                    yours={render.viewer({ binding: draft, launchInput: { ref: draftRef, workspaceFile: source, readOnlySnapshot: true } }, draftRef.handle)}
                    newest={render.viewer(undefined, String(viewerEpoch))}
                    onSaveCopy={recover.saveCopy} onUseNewest={recover.useNewest} />);
        }} />;
}
