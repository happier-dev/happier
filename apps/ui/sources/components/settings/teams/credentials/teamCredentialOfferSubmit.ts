import type { TeamCredentialResourceCreateInputV1, TeamCredentialResourceSummaryV1 } from '@happier-dev/protocol/teams';

import type { HomeDomainFailure } from '@/sync/api/home/homeServerActionTransport';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import type { TeamCredentialShareInput } from '@/sync/domains/teams/teamCredentialShareContract';
import { createPrivateLabelClient } from '@/sync/ops/privateLabels/privateLabelClient';
import {
    createTeamCredentialResource,
    type TeamCredentialApprovalHandlers,
    type TeamCredentialOutcome,
} from '@/sync/ops/teams/teamCredentialOperations';
import { teamCredentialDisplayNameBinding } from '@/sync/ops/teams/teamCredentialLabels';

export type TeamCredentialOfferInput = Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress | null;
    /** The caller's retry identity: a repeated offer with identical content returns the same resource. */
    resourceId: string;
    /** The name is sealed to the selected audience before it leaves this device. */
    name: string;
    confirmedByPresentUser?: true;
    /** The Pool's accounts as the person saw them, and whether people without encryption get a readable copy. */
    share?: TeamCredentialShareInput;
    handlers?: TeamCredentialApprovalHandlers<TeamCredentialResourceSummaryV1>;
}> & Omit<TeamCredentialResourceCreateInputV1, 'teamId' | 'resourceId' | 'displayName' | 'quotaVisible'>;

export type TeamCredentialOfferOutcome =
    | TeamCredentialOutcome<TeamCredentialResourceSummaryV1>
    | Readonly<{ kind: 'failed'; failure: HomeDomainFailure<'encryption_unavailable'> }>
    | Readonly<{ kind: 'name_unsealed' }>;

/**
 * Seals the credential name to its audience, then submits the existing create Action.
 * The caller owns where any pending approval is shown.
 */
export async function submitTeamCredentialOffer(input: TeamCredentialOfferInput): Promise<TeamCredentialOfferOutcome> {
    const displayName = await createPrivateLabelClient(input.scope).sealWithRefusal({
        owner: input.address ? { kind: 'team', teamId: input.address.teamId } : {
            kind: 'account_audience', resourceId: input.resourceId,
            accountIds: (input.accountGrants ?? []).map(({ accountId }) => accountId),
        },
        binding: teamCredentialDisplayNameBinding(input.resourceId),
        value: input.name.trim(),
    });
    if (displayName === null) return { kind: 'name_unsealed' };
    if ('error' in displayName) {
        return { kind: 'failed', failure: { kind: 'conflict', code: displayName.error, retryable: false } };
    }
    return await createTeamCredentialResource({
        ...(input.confirmedByPresentUser ? { confirmedByPresentUser: true } : {}),
        scope: input.scope,
        address: input.address,
        resourceId: input.resourceId,
        displayName,
        source: input.source,
        deliveryPolicy: input.deliveryPolicy,
        sessionUsePolicy: input.sessionUsePolicy,
        brokerPlacement: input.brokerPlacement,
        requestPolicy: input.requestPolicy,
        allMembersAllowedRoutes: input.allMembersAllowedRoutes,
        groupGrants: input.groupGrants,
        memberGrants: input.memberGrants,
        ...(input.accountGrants ? { accountGrants: input.accountGrants } : {}),
        usageLimits: input.usageLimits,
        ...(input.share ? { share: input.share } : {}),
        ...(input.handlers ? { handlers: input.handlers } : {}),
    });
}
