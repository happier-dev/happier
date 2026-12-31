import * as React from 'react';
import { ScrollView } from 'react-native';

import { useDetailsTabChrome } from '@/components/appShell/panes/details/workspace/detailsTabChrome';
import { useSessionMachineReachability } from '@/components/sessions/model/useSessionMachineReachability';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useSessionScmDraft } from '@/hooks/session/sourceControl/useSessionScmDraft';
import { useSessionProjectScmSnapshot, useSessionProjectScmSnapshotError } from '@/sync/domains/state/storage';
import { scmStatusSync } from '@/scm/scmStatusSync';
import { SourceControlUnavailableState } from '@/components/workspaces/scm/states';
import { t } from '@/text';
import { useSessionAddressForSessionId } from '@/components/sessions/plugins/useSessionPluginRuntime';
import { SessionScmPullRequestSurface } from '@/components/workspaces/scm/update/ScmPullRequestSurface';

import { GitPullRequestCard } from './GitPullRequestCard';
import { GitPullRequestForm, type GitPullRequestCreated } from './GitPullRequestForm';
import { resolveGitPullRequestCardModel } from './gitPullRequestCardModel';
import {
    closeGitPullRequestForm,
    moveGitPullRequestForm,
    readGitPullRequestFormState,
    useGitPullRequestFormState,
} from './gitPullRequestFormState';

/**
 * The "New pull request" Details destination (Git lab PRD): the same form as the sidebar with room to write,
 * reading the same session draft. The tab carries the unsaved dot while a draft is written; closing the tab keeps
 * the draft; "Move back to the sidebar" returns the form to the Git pane.
 */
export function SessionScmPullRequestDetailsView(props: Readonly<{
    sessionId: string;
    serverId?: string;
    /** Closes this Details tab. */
    onCloseTab: () => void;
}>) {
    const snapshot = useSessionProjectScmSnapshot(props.sessionId, props.serverId);
    const snapshotError = useSessionProjectScmSnapshotError(props.sessionId, props.serverId);
    const sessionAddress = useSessionAddressForSessionId(props.sessionId, props.serverId);
    const { machineReachable } = useSessionMachineReachability(props.sessionId, props.serverId);
    const scmDraft = useSessionScmDraft({ sessionId: props.sessionId, serverId: props.serverId, snapshot });
    const chrome = useDetailsTabChrome();
    const form = useGitPullRequestFormState(props.sessionId, props.serverId);
    const pullRequestDraft = scmDraft.draft.pullRequest;
    const unsaved = Boolean(pullRequestDraft && (pullRequestDraft.title.trim() || pullRequestDraft.body.trim()));
    React.useEffect(() => {
        chrome.setUnsaved(unsaved);
    }, [chrome, unsaved]);
    React.useEffect(() => () => chrome.setUnsaved(false), [chrome]);

    // This destination is where the form lives while it is open (a deep link or reload included); leaving it
    // closes the form but keeps the draft.
    React.useEffect(() => {
        moveGitPullRequestForm(props.sessionId, props.serverId, 'details');
        return () => {
            if (readGitPullRequestFormState(props.sessionId, props.serverId).placement === 'details') {
                closeGitPullRequestForm(props.sessionId, props.serverId);
            }
        };
    }, [props.serverId, props.sessionId]);

    const [createdHint, setCreated] = React.useState<GitPullRequestCreated | null>(null);
    const created = createdHint?.headBranch === (snapshot?.pullRequestStatus?.headBranch ?? snapshot?.branch.head) ? createdHint : null;
    const onCreated = React.useCallback((next: GitPullRequestCreated) => {
        setCreated(next);
        closeGitPullRequestForm(props.sessionId, props.serverId);
    }, [props.serverId, props.sessionId]);
    const onMoveBack = React.useCallback(() => {
        moveGitPullRequestForm(props.sessionId, props.serverId, 'sidebar');
        props.onCloseTab();
    }, [props]);
    const onClose = React.useCallback(() => {
        closeGitPullRequestForm(props.sessionId, props.serverId);
        props.onCloseTab();
    }, [props]);

    if (!snapshot && snapshotError) {
        return (
            <SourceControlUnavailableState
                testID="git-pull-request-details-unavailable"
                details={snapshotError.message}
                failure={snapshotError.failure}
                errorCode={snapshotError.errorCode}
                onRetry={() => scmStatusSync.invalidateFromUser(props.sessionId, props.serverId)}
            />
        );
    }
    if (!snapshot) {
        return <SurfaceStateCard testID="git-pull-request-details-loading" kind="loading" title={t('common.loading')} />;
    }
    const card = resolveGitPullRequestCardModel(snapshot);
    const fallback = card ? <GitPullRequestCard model={card} sessionId={props.sessionId} serverId={props.serverId} /> : null;
    return (
        <ScrollView testID="git-pull-request-details" keyboardShouldPersistTaps="handled">
            {form.open && form.placement === 'details' ? (
                <GitPullRequestForm
                    sessionId={props.sessionId}
                    serverId={props.serverId}
                    snapshot={snapshot}
                    machineReachable={machineReachable}
                    placement="details"
                    onMoveBack={onMoveBack}
                    onClose={onClose}
                    onCreated={onCreated}
                />
            ) : sessionAddress ? (
                <SessionScmPullRequestSurface session={sessionAddress}
                    pullRequest={created ?? snapshot.pullRequestStatus?.openPullRequest ?? undefined}
                    origin={created ? 'createdHere' : undefined} fallback={fallback} />
            ) : fallback}
        </ScrollView>
    );
}
