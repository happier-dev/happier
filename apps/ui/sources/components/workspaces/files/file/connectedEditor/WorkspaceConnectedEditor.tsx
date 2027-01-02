import * as React from 'react';
import { readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { revisionFromWorkspaceStat } from '@happier-dev/protocol/plugins/openableContent';
import { OFFICE_EDITOR_FORMATS } from '@happier-dev/plugins-office-editor';
import { randomUUID } from '@/platform/randomUUID';

import type { PluginDetailsFilePageRender } from '@/components/appShell/panes/details/surfaces/pluginDetailsDestination';
import {
    deriveWorkspaceFileOpenableContentKind,
    readMountedWorkspaceFileViewerLaunch,
    type PluginSurfaceOpenableContentBinding,
} from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { PluginSurfaceCompanionContext } from '@/components/plugins/shared/pluginSurfaceInteractionAvailability';
import { resolvePluginSurfaceTarget, usePluginSurfaceProjectContext } from '@/components/plugins/surfaces/pluginSurfaceContext';
import type { WorkspaceFileOpenableContentViewerHost } from '@/components/workspaces/files/details/WorkspaceFileDetailsView';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { readSessionCheckoutLookup } from '@/sync/domains/session/sessionAcceptedWorkspace';
import { useStorage } from '@/sync/domains/state/storage';
import { readProjectAccountCensusLookup } from '@/sync/domains/workspaces/projectAccountRows';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';

import { useCheckoutReachability } from '@/components/workspaces/reachability/checkoutReachabilityModel';
import { OfficeComputerAwayLine, OfficeComputerAwayState } from '../OfficeComputerAway';
import { OfficeFileLookupFailedState, OfficeFileToReadLine } from '../OfficeFileToRead';
import { OfficeFileComputerAway } from '../OfficeFileComputerChoice';
import type { FilePageConnectedEditorReview } from '../FilePageHeader';
import { ConnectedEditorPresenter } from './ConnectedEditorPresenter';
import { ConnectedEditorTwoVersions } from './ConnectedEditorTwoVersions';
import { useConnectedEditorFile } from './useConnectedEditorFile';

const noEdition = () => null;
const noSubscription = () => () => {};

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
    const opened = React.useSyncExternalStore(binding.watchOpenedEdition ?? noSubscription, binding.readOpenedEdition ?? noEdition, noEdition);
    const edition = opened && { revision: revisionFromWorkspaceStat(opened.bytes.byteLength, opened.sha256), sha256: opened.sha256 };
    const reachability = useCheckoutReachability(scope);
    const [viewerEpoch, setViewerEpoch] = React.useState(0);
    const refresh = React.useCallback(async () => { setViewerEpoch(epoch => epoch + 1); }, []);
    const { presenter, recover, recoveryNotice, choiceFailed, reviews, savedAt } = useConnectedEditorFile({
        requester, machineId: source?.machineId ?? null, source, edition, binding,
        file: opened && format ? { name: fileName, format, bytes: opened.bytes } : null,
        onRefresh: refresh, onDownload: chrome.download,
    });
    const { recovery } = recover;
    const draftId = recovery?.draft.id;
    const draftRef = React.useMemo(() => ({ kind: 'workspaceFile' as const, handle: `workspace_${randomUUID()}` }), [draftId]);
    const away = reachability.unreachable;
    // A file that wasn't open yet starts by itself once its computer is back. A removed computer keeps nothing on the page.
    const waits = away && binding.readOpenedEdition !== undefined && (opened === null || reachability.gone);
    const awayLine = !away || waits || reachability.gone ? null : format && chrome.readCopyToChange
        ? <OfficeFileComputerAway reachability={reachability} scope={scope} readCopySource={chrome.readCopyToChange} />
        : <OfficeComputerAwayLine reachability={reachability} />;
    const ordinary = (notice: React.ReactNode) => render.frame(
        <>{chrome.header(reviews, savedAt)}{awayLine ?? (withoutCheckout && !waits ? <OfficeFileToReadLine onServer={onServer} /> : null)}{notice}</>,
        waits ? <OfficeComputerAwayState reachability={reachability} />
            : lookupFailed ? <OfficeFileLookupFailedState fileName={fileName} />
            // The line above says it for the file; the viewer doesn't say it again.
            : <PluginSurfaceCompanionContext.Provider value={awayLine !== null}>{render.viewer(toRead, String(viewerEpoch), true)}</PluginSurfaceCompanionContext.Provider>,
    );
    return <ConnectedEditorPresenter
        {...presenter} fileName={fileName} onLeave={props.onLeave ?? presenter.onClose}
        awayComputer={away && !reachability.gone ? reachability.machineName : undefined}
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
            return render.frame(<>{chrome.header([])}{choiceFailed && recoveryNotice}</>,
                <ConnectedEditorTwoVersions changed={changed} stopped={stopped}
                    yours={render.viewer({ binding: draft, launchInput: { ref: draftRef, workspaceFile: source, readOnlySnapshot: true } }, draftRef.handle)}
                    newest={render.viewer(undefined, String(viewerEpoch))}
                    onApplyAgain={recovery.changed ? undefined : recover.applyAgain}
                    onSaveCopy={recover.saveCopy} onUseNewest={recover.useNewest} />);
        }} />;
}
