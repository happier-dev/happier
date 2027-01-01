import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { LaunchProfileArtifactReferenceV1Schema } from '@happier-dev/protocol/launchProfiles/launchProfileArtifactV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

let executeAction: ReturnType<typeof createFrontDoorActionExecute> | null = null;

export type LaunchProfileSharePublication =
    | Readonly<{ kind: 'published'; artifactId: string }>
    /** An Action setting asks for approval first: the profile is published once it is approved. */
    | Readonly<{ kind: 'awaitingApproval'; approvalArtifactId: string }>
    | Readonly<{ kind: 'secretValues' }>
    | Readonly<{ kind: 'failed'; failure?: ActionExecuteFailure }>;

/**
 * A saved inline profile becomes shareable by moving it, value-free, into its own Artifact
 * (`launch_profiles.publish`, a person's Action on this exact Home). The caller words the outcome.
 */
export async function publishLaunchProfileForShare(
    profileId: string, scope: ServerAccountScope | null,
): Promise<LaunchProfileSharePublication> {
    executeAction ??= createFrontDoorActionExecute();
    const result = await executeAction('launch_profiles.publish', { profileId }, {
        surface: 'ui',
        authority: 'present_user',
        ...(scope ? { serverId: scope.serverId, expectedAccountId: scope.accountId } : {}),
    });
    if (!result.ok) {
        const secretValues = result.errorCode === 'profile_contains_secret_values' || result.error === 'profile_contains_secret_values';
        return secretValues ? { kind: 'secretValues' } : { kind: 'failed', failure: result };
    }
    const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
    if (approval.success) return { kind: 'awaitingApproval', approvalArtifactId: approval.data.artifactId };
    const published = LaunchProfileArtifactReferenceV1Schema.safeParse(result.result);
    return published.success ? { kind: 'published', artifactId: published.data.artifactId } : { kind: 'failed' };
}
