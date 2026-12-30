import type { HomeGovernanceActionIdV1 } from '@happier-dev/protocol/home/governance';
import type { CommunityIndexOperatorActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import type { MANAGED_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { classifyHomeActionOutcome, type HomeActionFailure, type HomeActionOutcome } from './homeActionOutcome';

/**
 * The Community Index operator Actions are Home governance too: the Home authorizes and audits them. So is deleting a
 * computer that only the owner's compute provider still knows.
 */
export type HomeOperatorActionId = HomeGovernanceActionIdV1 | CommunityIndexOperatorActionIdV1 | typeof MANAGED_DELETE_ACTION_ID_V1;

export type HomeGovernanceQueryOutcome<TValue> =
    | Readonly<{ kind: 'succeeded'; value: TValue }>
    | Readonly<{ kind: 'failed'; failure: HomeActionFailure }>;

/** Captures the exact Home before shared Action admission and approval can suspend. */
export async function executeHomeGovernanceAction(params: Readonly<{
    scope: ServerAccountScope;
    actionId: HomeOperatorActionId;
    input: unknown;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
    /** The surface that asked already is the present person's confirmation (a flow sheet's primary). */
    approval?: 'surface_confirmed';
}>): Promise<HomeActionOutcome> {
    const execute = scopedHomeActionExecutor(params.scope, params.isCurrent
        ? { homeDomainReadCurrentness: params.isCurrent } : undefined);
    const result = await (params.approval === 'surface_confirmed' ? execute.confirmed : execute)(params.actionId, params.input, {
        surface: 'ui',
        authority: 'present_user',
        serverId: params.scope.serverId,
        expectedAccountId: params.scope.accountId,
        ...(params.signal ? { signal: params.signal } : {}),
    });
    return classifyHomeActionOutcome(result, params.actionId);
}

/** Reads, including result-required Ask, use the same admitted Action as mutations. */
export async function queryHomeGovernanceAction<TValue>(params: Readonly<{
    scope: ServerAccountScope;
    actionId: HomeOperatorActionId;
    input: unknown;
    parse: (value: unknown) => { success: true; data: TValue } | { success: false };
    signal?: AbortSignal;
    isCurrent?: () => boolean;
}>): Promise<HomeGovernanceQueryOutcome<TValue>> {
    const outcome = await executeHomeGovernanceAction(params);
    if (outcome.kind === 'failed') {
        return Object.freeze({ kind: 'failed' as const, failure: outcome.failure });
    }
    if (outcome.kind === 'approval_pending') {
        return Object.freeze({
            kind: 'failed' as const,
            failure: Object.freeze({ kind: 'conflict' as const, retryable: false, code: null }),
        });
    }
    const parsed = params.parse(outcome.result);
    if (!parsed.success) {
        return Object.freeze({
            kind: 'failed' as const,
            failure: Object.freeze({ kind: 'invalid' as const, retryable: false, code: null }),
        });
    }
    return Object.freeze({ kind: 'succeeded' as const, value: parsed.data });
}
