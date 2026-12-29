import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useSessionMachineReachability } from '@/components/sessions/model/useSessionMachineReachability';
import { useSessionWorkspaceNotShared } from '@/components/sessions/model/useSessionMachineTarget';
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

function SessionFileScopeUnavailable(props: Pick<SessionFileDetailsViewProps, 'sessionId' | 'serverId'>) {
    const notShared = useSessionWorkspaceNotShared(props.sessionId, props.serverId);
    const { machineReachability } = useSessionMachineReachability(props.sessionId, props.serverId);
    return <SurfaceStateCard
        testID="file-details-scope-unavailable"
        kind={notShared ? 'denied' : 'unavailable'}
        title={t('common.unavailable')}
        reason={notShared ? t('errors.permissionDenied') : machineReachability === 'unreachable'
            ? t('errors.daemonUnavailableBody') : t('files.pane.workspaceUnavailableReason')}
    />;
}

export function SessionFileDetailsView(props: SessionFileDetailsViewProps) {
    const sessionId = props.sessionId;
    const scope = useSessionFileScope(sessionId, props.serverId, props.initialView?.rootPath);
    const navigation = useSessionFilePaneNavigation({ scopeId: props.scopeId, sessionId, serverId: scope?.serverId ?? props.serverId });

    if (!scope) return <SessionFileScopeUnavailable sessionId={sessionId} serverId={props.serverId} />;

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
