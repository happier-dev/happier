import * as React from 'react';

import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';

import { TeamSignInRequiredCard } from '@/components/teams/entry/TeamSignInRequiredCard';
import { readSignInTeamId } from '@/components/teams/entry/teamAuthenticationFailure';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { formatActionFailureDetails } from '@/utils/errors/alertActionFailure';

import { presentArtifactActionFailure } from './artifactActionFailure';
import { readArtifactActionFailure } from './artifactActionsClient';
import type { ArtifactViewKind } from './artifactBrowserModel';
import { artifactOpenFailedTitle } from './artifactKindPresentation';

/** The Team that owns the Artifact only accepts another sign-in from this person. */
export function readArtifactSignInTeamId(failure: unknown): string | null {
    return typeof failure === 'object' && failure !== null
        && 'code' in failure && failure.code === 'team_authentication_required' && 'details' in failure
        ? readSignInTeamId(failure.details) : null;
}

/** The opened Artifact read keeps its typed cause through every kind's failure page. */
export function ArtifactBodyReadFailure(props: Readonly<{
    failure: unknown;
    onRetry: () => void;
    testID?: string;
    title?: string;
    /** What the person pressed, where the app already knows it. */
    kind?: ArtifactViewKind | null;
    replacesContent?: boolean;
    teamSignIn?: Readonly<{ serverId: string | null; returnTo: string }>;
    /** Present while this App has to be linked again. */
    onRelink?: () => void;
}>): React.ReactElement {
    const failure = readArtifactActionFailure(props.failure);
    const teamId = readArtifactSignInTeamId(failure);
    if (teamId && props.teamSignIn) {
        return <TeamSignInRequiredCard testID={props.testID ?? 'artifact:teamSignInRequired'} teamId={teamId}
            serverId={props.teamSignIn.serverId} returnTo={props.teamSignIn.returnTo} />;
    }
    if (props.onRelink && failure.code === PAIRING_CONTENT_RELINK_REQUIRED) {
        return <SurfaceStateCard testID={props.testID ?? 'artifact:bodyFailed'} kind="warning" title={t('status.encryptedRepairNeeded')}
            action={{ label: t('connect.signInShowQr'), onPress: props.onRelink }} accessibilitySemantics="alert"
            replacesContent={props.replacesContent} />;
    }
    const canRetry = failure.code !== 'artifact_content_unavailable' || failure.failureCause?.httpStatus === 503;
    const refusal = presentArtifactActionFailure(failure,
        t('artifacts.browser.loadFailedBody'), { safeToRetry: canRetry });
    return <SurfaceStateCard
        testID={props.testID ?? 'artifact:bodyFailed'}
        kind="error"
        title={props.title ?? artifactOpenFailedTitle(props.kind ?? null)}
        reason={refusal.reason}
        diagnosticCode={refusal.code}
        diagnosticDetail={formatActionFailureDetails({ code: refusal.code, context: refusal.context })}
        action={canRetry ? { label: t('common.retry'), onPress: props.onRetry } : undefined}
        accessibilitySemantics="alert"
        replacesContent={props.replacesContent}
    />;
}
