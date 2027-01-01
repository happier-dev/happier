import * as React from 'react';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useSessionMachineReachability } from '@/components/sessions/model/useSessionMachineReachability';
import { useSessionWorkspaceNotShared, useSessionWorkspacePreviewTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { FileLoadingState } from '@/components/workspaces/files/file/FileScreenState';
import { useSessionReferenceTarget } from '@/sync/store/hooks';
import { t } from '@/text';
import { useSessionFilePaneNavigation } from '@/components/sessions/panes/useSessionFileDetailsOpener';
import type { ReviewCommentAnchor, ReviewCommentSource } from '@/sync/domains/input/reviewComments/reviewCommentTypes';
import {
    WorkspaceFileDetailsView,
    type WorkspaceFileOpenableContentViewerHost,
} from '@/components/workspaces/files/details/WorkspaceFileDetailsView';

import { useSessionFileScope } from './useSessionFileScope';
import type { FileFindSeed } from '@/components/appShell/panes/fileFindSeedHandoff';
import type { WorkspaceFileLinkView } from '@/utils/url/sessionFileDeepLink';
import type { SessionScmReviewComparison } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';

export type SessionFileDeepLinkAnchor = Readonly<{
    source: ReviewCommentSource;
    anchor: ReviewCommentAnchor;
}>;

export type SessionFileDetailsViewProps = Readonly<{
    sessionId: string;
    serverId?: string | null;
    scopeId: string;
    filePath: string;
    initialView?: WorkspaceFileLinkView;
    initialChanges?: SessionScmReviewComparison;
    deepLinkAnchor?: SessionFileDeepLinkAnchor | null;
    findSeed?: FileFindSeed | null;
    onFindSeedConsumed?: () => void;
    presentation?: 'screen' | 'panel';
    onStartEditingFile?: () => void;
    openableContentViewer?: WorkspaceFileOpenableContentViewerHost;
}>;

/** No folder to read from: either the Session and its computer are still being read, or the file can't be reached. */
function SessionFileWithoutScope(props: Pick<SessionFileDetailsViewProps, 'sessionId' | 'serverId' | 'filePath'> & Readonly<{ notShared: boolean }>) {
    const loading = useSessionWorkspacePreviewTarget(props.sessionId, props.serverId)?.status === 'loading';
    const { notShared } = props;
    const { machineReachability } = useSessionMachineReachability(props.sessionId, props.serverId);
    if (loading && !notShared) return <FileLoadingState filePath={props.filePath} />;
    return <SurfaceStateCard
        testID="file-details-scope-unavailable"
        kind={notShared ? 'denied' : 'unavailable'}
        title={t('common.unavailable')}
        reason={notShared ? t('errors.permissionDenied') : machineReachability === 'unreachable'
            ? t('errors.daemonUnavailableBody') : t('files.pane.workspaceUnavailableReason')}
    />;
}

/**
 * The place an open file is read from. Its computer can count as offline for a moment, and a Session that wakes up
 * can be read again: a file that is drawn already stays then, and the next answer about its place takes over quietly.
 * A Session that was withdrawn or deleted keeps nothing; one that is only not loaded does not count as that.
 */
function useOpenedFileScope({ sessionId, serverId, initialView }: SessionFileDetailsViewProps, notShared: boolean) {
    const current = useSessionFileScope(sessionId, serverId, initialView?.rootPath);
    const { deleted } = useSessionReferenceTarget(sessionId, serverId);
    const place = JSON.stringify([sessionId, serverId ?? null, initialView?.rootPath ?? null]);
    const [opened, keep] = React.useState({ place, scope: current });
    if (opened.place !== place || ((current || deleted) && opened.scope !== current)) keep({ place, scope: current });
    return current ?? (opened.place === place && !notShared && !deleted ? opened.scope : null);
}

export function SessionFileDetailsView(props: SessionFileDetailsViewProps) {
    const sessionId = props.sessionId;
    const notShared = useSessionWorkspaceNotShared(sessionId, props.serverId);
    const scope = useOpenedFileScope(props, notShared);
    const navigation = useSessionFilePaneNavigation({ scopeId: props.scopeId, sessionId, serverId: scope?.serverId ?? props.serverId });

    if (!scope) return <SessionFileWithoutScope sessionId={sessionId} serverId={props.serverId} filePath={props.filePath} notShared={notShared} />;

    return (
        <WorkspaceFileDetailsView
            onRevealInFilesTree={navigation.revealInFilesTree}
            onOpenChanges={navigation.openChanges}
            scopeId={props.scopeId}
            scope={scope}
            targetKind="session"
            requiresManagedTarget={scope.requiresManagedTarget}
            filePath={props.filePath}
            initialView={props.initialView}
            initialChanges={props.initialChanges}
            deepLinkAnchor={props.deepLinkAnchor ?? null}
            findSeed={props.findSeed}
            onFindSeedConsumed={props.onFindSeedConsumed}
            presentation={props.presentation}
            sessionIdForAugmentation={sessionId}
            onStartEditingFile={props.onStartEditingFile}
            openableContentViewer={props.openableContentViewer}
        />
    );
}
