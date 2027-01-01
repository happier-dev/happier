import * as React from 'react';

import { presentLockedArtifact } from '@/components/artifacts/presentLockedArtifact';
import { TeamSignInRequiredCard } from '@/components/teams/entry/TeamSignInRequiredCard';
import { readSignInTeamId } from '@/components/teams/entry/teamAuthenticationFailure';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import { t } from '@/text';

/** The Detail and embedded summary retain their useful content beside the same typed read failure. */
export function ReviewReadFailure(props: Readonly<{
    failure: HomeActionFailure;
    onRetry: () => void | Promise<void>;
    /** The Home that answered; a Team it names is signed in to there. */
    serverId?: string | null;
    /** The Review's Artifact when it is known; a locked one says what the person is waiting for. */
    artifact?: DecryptedArtifact | null;
    testID?: string;
    size?: React.ComponentProps<typeof SurfaceStateCard>['size'];
    replacesContent?: boolean;
    /** The read that failed: the Review's own (default) or the Reviews list. */
    actionId?: 'review.get' | 'review.list';
    /** A reassurance under the actions (what the failure did not stop). */
    note?: string;
}>) {
    const signInTeamId = props.size === 'line' ? null : readSignInTeamId(props.failure.details);
    if (signInTeamId) return <TeamSignInRequiredCard testID={props.testID ?? 'review-read-failure'} teamId={signInTeamId} serverId={props.serverId ?? null} />;
    if (props.artifact?.isDecrypted === false) {
        const locked = presentLockedArtifact(props.artifact);
        return <SurfaceStateCard testID={props.testID} kind="warning" size={props.size} title={locked.title} reason={locked.body} />;
    }
    const failure = homeDomainActionFailureFromDomainFailure(props.actionId ?? 'review.get', props.failure);
    const presentation = presentActionExecutionFailure(failure, '', { safeToRetry: props.failure.retryable });
    return <SurfaceStateCard testID={props.testID} kind="error" size={props.size} replacesContent={props.replacesContent} note={props.note}
        title={t('pluginSurfaces.state.namedFailed', { name: t(props.actionId === 'review.list' ? 'homeSettings.groups.reviews' : 'detailsSurface.review.title') })}
        reason={presentation.reason || undefined} diagnosticCode={failure.errorCode}
        diagnosticDetail={presentation.technicalDetails.filter(detail => detail.key !== 'code')
            .map(detail => `${detail.label}: ${detail.value}`).join('\n') || undefined}
        accessibilitySemantics="alert"
        action={props.failure.retryable ? { label: t('common.retry'), onPress: props.onRetry } : undefined} />;
}
