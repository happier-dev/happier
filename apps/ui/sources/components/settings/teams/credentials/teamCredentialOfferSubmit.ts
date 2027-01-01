import { readHomeDomainActionErrorV1 } from '@happier-dev/protocol/actions';
import { BROKER_PERMISSION_UNCONFIRMED_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import type { TeamCredentialSourceBindingV1 } from '@happier-dev/protocol/teams/credentials/sourceBindingV1';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { TeamCredentialResourceCreateInputV1, TeamCredentialResourceSummaryV1 } from '@happier-dev/protocol/teams';

import type { HomeDomainErrorCode, HomeDomainFailure } from '@/sync/api/home/homeServerActionTransport';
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
    secretLocation?: 'broker';
    selectedBrokerAccountIds?: readonly string[];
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
    | Readonly<{ kind: 'failed'; failure: HomeDomainFailure<HomeDomainErrorCode | 'encryption_unavailable' | 'outcome_unknown' | 'recipient_binding_changed'> }>
    | Readonly<{ kind: 'name_unsealed' }>;

export async function submitTeamCredentialBrokerShare(input: Readonly<{
    scope: ServerAccountScope;
    source: Extract<TeamCredentialSourceBindingV1, { kind: 'connected_account' | 'saved_secret' }>;
    selectedAccountIds?: readonly string[];
    teamId: string;
    resourceId: string;
    shareAgainForAccountId?: string;
    giveValue?: Readonly<{ resourceRevision: number }>;
    /** An existing offer does not project the custodian’s secret location. */
    existingOffer?: true;
}>): Promise<HomeDomainFailure<HomeDomainErrorCode | 'outcome_unknown' | 'recipient_binding_changed'> | null> {
    const { scope, existingOffer, ...share } = input;
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | undefined;
    try {
        account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
        const { bindUiBrokerAccount, createBoundUiConnectedAccountBroker } = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
        const binding = bindUiBrokerAccount(account);
        if (binding.kind !== 'bound') {
            if (existingOffer && share.source.kind === 'connected_account') {
                if (binding.kind === 'none') return null;
                const { createUiConnectedAccountCredentialPersistence } = await import('@/sync/ops/connectedAccounts/connectedAccountCredentialPersistence');
                const row = await createUiConnectedAccountCredentialPersistence(account).readCredential(share.source.target.account);
                if (row?.metadata.secretLocation !== 'broker') return null;
            }
            return { kind: 'conflict', code: 'broker_unavailable', retryable: true };
        }
        await createBoundUiConnectedAccountBroker(binding.broker).share(share, existingOffer);
        return null;
    } catch (error) {
        const refusal = parseActionExecuteFailure(error);
        if (!refusal) return { kind: 'unreachable', code: null, retryable: true };
        const { errorCode } = refusal;
        const code = errorCode === 'outcome_unknown' || errorCode === 'recipient_binding_changed'
            || errorCode === 'broker_credential_withdrawn' || errorCode === BROKER_PERMISSION_UNCONFIRMED_V1
            ? errorCode : readHomeDomainActionErrorV1({ error: errorCode })?.code ?? null;
        return { kind: code === 'outcome_unknown' ? 'outcome_unknown' : 'conflict',
            code, retryable: code === 'broker_unavailable', details: refusal,
            requestId: refusal.requestId, effectAttempted: refusal.effectAttempted, failureCause: refusal.failureCause };
    } finally { account?.dispose(); }
}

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
    const { source, address, scope, handlers } = input;
    const prepareBrokerPermission = input.secretLocation === 'broker' && address && (source.kind === 'connected_account' || source.kind === 'saved_secret')
        ? (resourceRevision: number) => submitTeamCredentialBrokerShare({ scope, source, teamId: address.teamId, resourceId,
            selectedAccountIds: input.selectedBrokerAccountIds,
            ...(source.kind === 'connected_account' && input.deliveryPolicy.preferredAllowedModes.includes('direct') ? { giveValue: { resourceRevision } } : {}) })
        : null;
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
        ...(prepareBrokerPermission ? { handlers: {
            ...handlers,
            async onApprovalSucceeded(value) {
                const failure = await prepareBrokerPermission(value.revision);
                if (failure) handlers?.onApprovalFailed?.(failure.code ?? 'broker_unavailable');
                else {
                    delete attempt.preparedName;
                    await handlers?.onApprovalSucceeded?.(value);
                }
            },
        } } : handlers ? { handlers } : {}),
    });
    if (outcome.kind === 'succeeded') {
        const failure = await prepareBrokerPermission?.(outcome.value.revision);
        if (failure) return { kind: 'failed', failure };
        delete attempt.preparedName;
    } else if (outcome.failure.kind !== 'outcome_unknown' && !outcome.failure.retryable) {
        delete attempt.preparedName;
    }
    return outcome;
}
