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

export type TeamCredentialOfferAttempt = {
    readonly resourceId: string;
    preparedName?: Readonly<{ binding: string; label: TeamCredentialResourceCreateInputV1['displayName'] }>;
};

export type TeamCredentialOfferInput = Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress | null;
    /** The caller's retry identity: a repeated offer with identical content returns the same resource. */
    attempt: TeamCredentialOfferAttempt;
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
    const { attempt } = input;
    const { resourceId } = attempt;
    const owner = input.address ? { kind: 'team' as const, teamId: input.address.teamId } : {
        kind: 'account_audience' as const, resourceId,
        accountIds: (input.accountGrants ?? []).map(({ accountId }) => accountId).sort(),
    };
    const name = input.name.trim();
    const binding = JSON.stringify([input.scope.serverId, input.scope.accountId, owner, name]);
    let prepared = attempt.preparedName;
    if (prepared?.binding !== binding) {
        const label = await createPrivateLabelClient(input.scope).sealWithRefusal({
            owner,
            binding: teamCredentialDisplayNameBinding(resourceId),
            value: name,
        });
        if (label === null) return { kind: 'name_unsealed' };
        if ('error' in label) {
            return { kind: 'failed', failure: { kind: 'conflict', code: label.error, retryable: false } };
        }
        // The Home compares the sealed name as part of the existing attempt's input.
        prepared = { binding, label };
        attempt.preparedName = prepared;
    }
    const outcome = await createTeamCredentialResource({
        ...(input.confirmedByPresentUser ? { confirmedByPresentUser: true } : {}),
        scope: input.scope,
        address: input.address,
        resourceId,
        displayName: prepared.label,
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
    // Once the Home has answered definitively, a new submission can seal to the current audience.
    if (outcome.kind === 'succeeded' || (outcome.failure.kind !== 'outcome_unknown' && !outcome.failure.retryable)) {
        delete attempt.preparedName;
    }
    return outcome;
}
