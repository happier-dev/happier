import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { evaluateServerFeatureDecisions } from '@happier-dev/protocol/features/featureDecisionEngine';
import { TEAM_CREDENTIAL_USAGE_QUERY_ACTION_ID_V1, TEAM_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import {
    TeamCredentialResourceActivityPageV1Schema,
    TeamCredentialResourceEntitledPageV1Schema,
    TeamCredentialResourceDiscoveryPageV1Schema,
    type TeamCredentialResourceDiscoveryPageV1,
    type TeamCredentialResourceCatalogEntryV1,
    TeamsPageV1Schema,
    type TeamsPageV1,
    TeamCredentialResourceMutationResultV1Schema,
    TeamCredentialResourcePageV1Schema,
    TeamCredentialResourceSummaryV1Schema,
    type TeamCredentialRouteV1,
    type TeamCredentialBrokerPlacementV1,
    type TeamCredentialDeliveryPolicyV1,
    type TeamCredentialResourceActivityPageV1,
    type TeamCredentialResourceEntitledPageV1,
    type TeamCredentialResourceAudienceGrantV1,
    type TeamCredentialResourceAccountGrantV1,
    type TeamCredentialResourceMemberGrantV1,
    type TeamCredentialResourceMutationResultV1,
    type TeamCredentialResourcePageV1,
    type TeamCredentialResourceSummaryV1,
    type TeamCredentialSessionUsePolicyV1,
    type TeamCredentialRequestPolicyV1,
    type TeamCredentialResourceCreateInputV1,
    type TeamCredentialResourceUpdateInputV1,
    TeamCredentialSourceResourceListOutputV1Schema,
    type TeamCredentialSourceLocatorV1,
    type TeamCredentialSourceResourceListOutputV1,
    TeamCredentialUsageLimitListOutputV1Schema,
    TeamCredentialUsageLimitUpsertOutputV1Schema,
    TeamCredentialUsageQueryResultV1Schema,
    type TeamCredentialUsageLimitListOutputV1,
    type TeamCredentialUsageLimitUpsertInputV1,
    type TeamCredentialUsageLimitUpsertOutputV1,
    type TeamCredentialUsageQueryInputV1,
    type TeamCredentialUsageQueryResultV1,
    TeamCredentialExternalApiKeyCreateOutputV1Schema,
    TeamCredentialExternalApiKeyAuthorizeOutputV1Schema,
    TeamCredentialExternalApiKeyListOutputV1Schema,
    TeamCredentialExternalApiKeyRevokeOutputV1Schema,
    TeamCredentialExternalApiKeyRevokeAllOutputV1Schema,
    type TeamCredentialExternalApiKeyCreateOutputV1,
    type TeamCredentialExternalApiKeyAuthorizeOutputV1,
    type TeamCredentialExternalApiKeyListOutputV1,
    type TeamCredentialExternalApiKeyRevokeOutputV1,
    type TeamCredentialExternalApiKeyRevokeAllOutputV1,
    TeamCredentialSourceCandidateListOutputV1Schema,
    type TeamCredentialSourceCandidateListOutputV1,
    TeamCredentialPreparationOutputV1Schema,
    type TeamCredentialPreparationOutputV1,
    TeamCredentialTestActionOutputV1Schema,
    type TeamCredentialTestActionOutputV1,
    type TeamCredentialAutomationScopeV1,
    TeamCredentialRequestPolicySupportOutputV1Schema,
    type TeamCredentialRequestPolicySupportInputV1,
    type TeamCredentialRequestPolicySupportOutputV1,
} from '@happier-dev/protocol/teams';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { TeamCredentialCreateActionOutputV1Schema } from '@happier-dev/protocol/teams/credentials/actionsV1';
import type { PlannedSessionTeamCredentialContextV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { TeamCredentialProviderApplicationQueryV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import type { PrivateLabelStoredV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import type { TeamCredentialCatalogAddress } from '@/sync/domains/teams/teamCredentialCatalogAddress';
import type { TeamCredentialReshareInput, TeamCredentialShareInput } from '@/sync/domains/teams/teamCredentialShareContract';
import { invalidateTeamCredentialResources } from '@/sync/store/teams/teamsSnapshots';
import { homeDomainActionFailureFromDomainFailure } from '@/sync/api/home/homeDomainActions';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

import { runTeamAction, type HomeDomainFailure } from './teamActionClient';
import type { QualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { renewTeamCredentialPoolSharesForAccountV1 } from '@happier-dev/protocol/actions/executor/teamCredentialShare';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { openTeamCredentialShareRecord } from './teamCredentialShareRecord';

/**
 * Team shared-credential reads and mutations, addressed to one explicit Home.
 *
 * Mutating intents go through the same Team Action front door as membership and
 * Group work, so approval, per-surface enablement and provenance are enforced
 * identically. User-facing preparation reads use that same front door; the
 * daemon retains ownership of the recipient census and material preparation.
 *
 * `expectedRevision` travels on every mutation the contract fences. A refusal
 * carrying `conflict` means the resource moved under the editor; the caller
 * re-reads rather than resubmitting, because a blind retry would overwrite
 * whoever moved it.
 */

export type TeamCredentialOutcome<TValue> =
    | Readonly<{ kind: 'succeeded'; value: TValue }>
    | Readonly<{ kind: 'failed'; failure: HomeDomainFailure }>;

/**
 * What a screen wants to happen when its mutation was deferred for approval.
 *
 * A deferred mutation is not a lost one: the Home performs it when the approval
 * is granted, and the screen that asked still owns what the answer means —
 * which resource to open, which row to leave, which draft to release. Without
 * these the surface can only refresh, which loses creation navigation and the
 * one-time secrets a create answer carries.
 */
export type TeamCredentialApprovalHandlers<TValue> = Readonly<{
    onApprovalSucceeded?: (value: TValue) => void | Promise<void>;
    onApprovalFailed?: (code: string) => void;
}>;

function approvalOptions<TValue>(params: Readonly<{
    scope: ServerAccountScope;
    /** Present for mutations whose commit invalidates the Team's resource list. */
    address?: TeamAddress;
    resourceId?: string;
    handlers?: TeamCredentialApprovalHandlers<TValue>;
}>): Readonly<{
    onApprovalSucceeded?: (value: TValue) => void | Promise<void>;
    onApprovalFailed?: (code: string) => void;
}> {
    const handlers = params.handlers;
    if (!handlers?.onApprovalSucceeded && !handlers?.onApprovalFailed) return {};
    const address = params.address;
    return Object.freeze({
        ...(handlers.onApprovalSucceeded ? {
            onApprovalSucceeded: async (value: TValue) => {
                // The Home committed this write when the approval executed, so
                // the projection is stale before the screen reads it back.
                if (address) invalidateTeamCredentialResources(params.scope, address, params.resourceId);
                await handlers.onApprovalSucceeded?.(value);
            },
        } : {}),
        ...(handlers.onApprovalFailed ? { onApprovalFailed: handlers.onApprovalFailed } : {}),
    });
}

function succeeded<TValue>(value: TValue): TeamCredentialOutcome<TValue> {
    return Object.freeze({ kind: 'succeeded' as const, value });
}

function failed<TValue>(failure: HomeDomainFailure): TeamCredentialOutcome<TValue> {
    return Object.freeze({ kind: 'failed' as const, failure });
}

function mutationMayHaveCommitted<TValue>(outcome: TeamCredentialOutcome<TValue>): boolean {
    return outcome.kind === 'succeeded' || outcome.failure.kind === 'outcome_unknown'
        // The Home holds the share; only the sharer's own agreement is still missing.
        || String(outcome.failure.code) === 'share_again_required';
}

export function listTeamCredentialResources(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    cursor?: string | null;
    limit?: number;
    filter?: 'all' | 'needs_attention' | 'brokered' | 'direct' | 'external_api';
    signal?: AbortSignal;
}>): Promise<TeamCredentialOutcome<TeamCredentialResourcePageV1>> {
    return runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.list',
        input: {
            teamId: params.address.teamId,
            ...(params.cursor ? { cursor: params.cursor } : {}),
            ...(params.limit === undefined ? {} : { limit: params.limit }),
            ...(params.filter === undefined ? {} : { filter: params.filter }),
        },
        parse: (value) => TeamCredentialResourcePageV1Schema.parse(value),
        ...(params.signal ? { signal: params.signal } : {}),
    });
}

/** Reads the canonical administration projection for one exact resource. */
export function getTeamCredentialResource(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    includeAutomationScopes?: true;
    signal?: AbortSignal;
}>): Promise<TeamCredentialOutcome<TeamCredentialResourceSummaryV1>> {
    return runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.get',
        input: { resourceId: params.resourceId, ...(params.includeAutomationScopes ? { includeAutomationScopes: true } : {}) },
        parse: (value) => TeamCredentialResourceSummaryV1Schema.parse(value),
        ...(params.signal ? { signal: params.signal } : {}),
    });
}

/** Finite recipient probes retain their exact scope and page. */
export function listEntitledTeamCredentialResources(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamCredentialCatalogAddress;
    resourceId?: string;
    application?: TeamCredentialProviderApplicationQueryV1;
    executionMachineId?: string;
    signal?: AbortSignal;
    cursor?: string | null;
}>): Promise<TeamCredentialOutcome<TeamCredentialResourceEntitledPageV1>> {
    return runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.entitled.list',
        input: { teamId: params.address.teamId, ...(params.resourceId ? { resourceId: params.resourceId } : {}),
            ...(params.application ? { application: params.application } : {}),
            ...(params.executionMachineId ? { executionMachineId: params.executionMachineId } : {}),
            ...(params.cursor ? { cursor: params.cursor } : {}) },
        parse: value => TeamCredentialResourceEntitledPageV1Schema.parse(value),
        ...(params.signal ? { signal: params.signal } : {}),
    });
}

type CredentialDiscoveryOutcome =
    | Extract<TeamCredentialOutcome<TeamCredentialResourceDiscoveryPageV1>, { kind: 'failed' }>
    | Readonly<{ kind: 'succeeded'; value: TeamCredentialResourceDiscoveryPageV1; includeAccountShares?: true; includeOwnBrokeredTeamShares?: true }>;

/** Team and Account shares use the same recipient discovery Action. */
export async function discoverEntitledTeamCredentialResources(params: Readonly<{
    scope: ServerAccountScope;
    teamIds: readonly string[];
    includeAccountShares?: true;
    includeOwnBrokeredTeamShares?: true;
    resourceIds?: readonly string[];
    application?: TeamCredentialProviderApplicationQueryV1;
    applications?: readonly TeamCredentialProviderApplicationQueryV1[];
    executionMachineId?: string;
    plannedSession?: PlannedSessionTeamCredentialContextV1;
    cursor?: string;
    shouldContinue: () => boolean;
    actionContext?: Pick<ActionExecutorContext, 'surface' | 'authority' | 'actionCaller'>;
    signal?: AbortSignal;
}>): Promise<CredentialDiscoveryOutcome> {
    const read = (includeAccountShares?: true, includeOwnBrokeredTeamShares?: true) => runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.entitled.list',
        input: { teamIds: params.teamIds, ...(includeAccountShares ? { includeAccountShares } : {}),
            ...(includeOwnBrokeredTeamShares ? { includeOwnBrokeredTeamShares } : {}),
            ...(params.resourceIds ? { resourceIds: params.resourceIds } : {}),
            ...(params.application ? { application: params.application } : {}),
            ...(params.applications ? { applications: params.applications } : {}),
            ...(params.executionMachineId ? { executionMachineId: params.executionMachineId } : {}),
            ...(params.plannedSession ? { plannedSession: params.plannedSession } : {}),
            ...(params.cursor ? { cursor: params.cursor } : {}) },
        parse: value => TeamCredentialResourceDiscoveryPageV1Schema.parse(value),
        executorOptions: { homeDomainReadCurrentness: params.shouldContinue },
        actionContext: params.actionContext,
        signal: params.signal,
    });
    let includeAccountShares = params.includeAccountShares;
    let includeOwnBrokeredTeamShares = params.includeOwnBrokeredTeamShares;
    let outcome = await read(includeAccountShares, includeOwnBrokeredTeamShares);
    if (includeOwnBrokeredTeamShares && !params.cursor && outcome.kind === 'failed' && outcome.failure.code === 'invalid_resource_input') {
        includeOwnBrokeredTeamShares = undefined;
        outcome = await read(includeAccountShares);
    }
    // Older Homes reject the opt-in. Settle Account discovery empty and
    // preserve any Team demand before receiving a cursor for either query.
    if (includeAccountShares && !params.cursor && outcome.kind === 'failed' && outcome.failure.code === 'invalid_resource_input') {
        includeAccountShares = undefined;
        outcome = params.teamIds.length > 0 || params.resourceIds?.length
            ? await read()
            : succeeded({
                resources: [], failures: [], nextCursor: null,
                ...(params.applications ? { applicationPages: params.applications.map(() => ({ resources: [], nextCursor: null })) } : {}),
            });
    }
    return outcome.kind === 'succeeded' && (includeAccountShares || includeOwnBrokeredTeamShares)
        ? { ...outcome, ...(includeAccountShares ? { includeAccountShares } : {}),
            ...(includeOwnBrokeredTeamShares ? { includeOwnBrokeredTeamShares } : {}) } : outcome;
}

function readOptionalCredentialCatalogPage<T>(actionId: string, outcome: TeamCredentialOutcome<T>): T | null {
    if (outcome.kind === 'succeeded') return outcome.value;
    const failure = homeDomainActionFailureFromDomainFailure(actionId, outcome.failure);
    if (failure.errorCode === 'teams_unavailable' || failure.errorCode === 'feature_disabled'
        || failure.errorCode === 'unsupported_action') return null;
    throw createActionExecuteFailureError(failure);
}

/** Finite, Account-scoped credential discovery uses the same recipient catalog as other Team reads. */
export async function readEntitledTeamCredentialCatalog(params: Readonly<{
    scope: ServerAccountScope;
    includeOwnBrokeredTeamShares?: true;
    actionContext?: Pick<ActionExecutorContext, 'surface' | 'authority' | 'actionCaller'>;
    signal: AbortSignal;
    shouldContinue: () => boolean;
    assertCurrent: () => void;
}>): Promise<readonly TeamCredentialResourceCatalogEntryV1[]> {
    const { scope, actionContext, signal, assertCurrent } = params;
    signal.throwIfAborted();
    assertCurrent();
    const snapshot = await getServerFeaturesSnapshot({ serverId: scope.serverId, signal });
    signal.throwIfAborted();
    assertCurrent();
    const featureId = 'teams.credentialResources';
    if (snapshot.status !== 'ready' || evaluateServerFeatureDecisions({
        serverPayload: snapshot.features,
        featureIds: [featureId],
    }).get(featureId)?.state !== 'enabled') return [];
    const teamIds: string[] = [];
    let cursor: string | null = null;
    do {
        const outcome: TeamCredentialOutcome<TeamsPageV1> = await runTeamAction({
            scope, actionContext, signal, actionId: TEAM_LIST_ACTION_ID_V1,
            input: { v: 1, scope: 'member', archived: 'active', cursor },
            outputSchema: TeamsPageV1Schema,
            executorOptions: { homeDomainReadCurrentness: params.shouldContinue },
        });
        signal.throwIfAborted();
        assertCurrent();
        const page: TeamsPageV1 | null = readOptionalCredentialCatalogPage(TEAM_LIST_ACTION_ID_V1, outcome);
        if (!page) { cursor = null; break; }
        for (const team of page.items) teamIds.push(team.id);
        cursor = page.nextCursor;
    } while (cursor);
    const resources: TeamCredentialResourceCatalogEntryV1[] = [];
    let includeAccountShares: true | undefined = true;
    let includeOwnBrokeredTeamShares = params.includeOwnBrokeredTeamShares;
    do {
        const outcome = await discoverEntitledTeamCredentialResources({ ...params, teamIds, includeAccountShares,
            includeOwnBrokeredTeamShares, cursor: cursor ?? undefined });
        signal.throwIfAborted();
        assertCurrent();
        const page = readOptionalCredentialCatalogPage('teams.credentials.entitled.list', outcome);
        if (!page) return [];
        for (const resource of page.resources) resources.push(resource);
        includeAccountShares = outcome.kind === 'succeeded' ? outcome.includeAccountShares : undefined;
        includeOwnBrokeredTeamShares = outcome.kind === 'succeeded' ? outcome.includeOwnBrokeredTeamShares : undefined;
        cursor = page.nextCursor;
    } while (cursor);
    return resources;
}

export async function listTeamCredentialActivity(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    cursor?: string | null;
    limit?: number;
    signal?: AbortSignal;
}>): Promise<TeamCredentialOutcome<TeamCredentialResourceActivityPageV1>> {
    const outcome = await runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.activity.list',
        signal: params.signal,
        input: {
            resourceId: params.resourceId,
            ...(params.cursor ? { cursor: params.cursor } : {}),
            ...(params.limit === undefined ? {} : { limit: params.limit }),
        },
        parse: (value) => TeamCredentialResourceActivityPageV1Schema.parse(value),
    });
    return outcome.kind === 'succeeded' ? succeeded(outcome.value) : failed(outcome.failure);
}

/**
 * The sources this viewer may offer to this Team, each already carrying the
 * exact lifetime a resource would pin to it.
 *
 * The pin is the Home's own fact and is deliberately absent from the Connected
 * Account projections this client holds, so the chooser asks for candidates
 * instead of assembling bindings. It is read when the create surface opens
 * rather than kept in the Team snapshot: a source list is only ever needed by
 * the one screen that offers a source, and retaining it would age against a
 * Pool the owner changed elsewhere.
 */
export async function listTeamCredentialSourceCandidates(params: Readonly<{
    scope: ServerAccountScope;
    address: Readonly<{ serverId: string; teamId: string | null }>;
    signal?: AbortSignal;
}>): Promise<TeamCredentialOutcome<TeamCredentialSourceCandidateListOutputV1>> {
    const list = (brokerSources?: 'v1') => runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.sources.list',
        input: { teamId: params.address.teamId, ...(brokerSources ? { brokerSources } : {}) },
        parse: (value) => TeamCredentialSourceCandidateListOutputV1Schema.parse(value),
        ...(params.signal ? { signal: params.signal } : {}),
    });
    const result = await list('v1');
    return result.kind === 'failed' && result.failure.code === 'invalid_resource_input' ? await list() : result;
}

/** Exact source policy support, discovered by the Home through the broker owner. */
export function getTeamCredentialRequestPolicySupport(params: Readonly<{
    scope: ServerAccountScope;
    input: TeamCredentialRequestPolicySupportInputV1;
    signal?: AbortSignal;
}>): Promise<TeamCredentialOutcome<TeamCredentialRequestPolicySupportOutputV1>> {
    return runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.requestPolicySupport.get',
        input: params.input,
        parse: (value) => TeamCredentialRequestPolicySupportOutputV1Schema.parse(value),
        ...(params.signal ? { signal: params.signal } : {}),
    });
}

/** Source-scoped administration remains reachable after Team membership ends. */
type CredentialSourceResourceListOutcome =
    | Extract<TeamCredentialOutcome<TeamCredentialSourceResourceListOutputV1>, { kind: 'failed' }>
    | Readonly<{ kind: 'succeeded'; value: TeamCredentialSourceResourceListOutputV1; includeAccountShares?: true }>;

export async function listTeamCredentialSourceResources(params: Readonly<{
    scope: ServerAccountScope;
    source: TeamCredentialSourceLocatorV1;
    includeAccountShares?: true;
    signal?: AbortSignal;
    cursor?: string | null;
}>): Promise<CredentialSourceResourceListOutcome> {
    const read = (includeAccountShares?: true) => runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.sourceResources.list',
        input: { source: params.source, ...(includeAccountShares ? { includeAccountShares } : {}),
            ...(params.cursor ? { cursor: params.cursor } : {}) },
        parse: (value) => TeamCredentialSourceResourceListOutputV1Schema.parse(value),
        ...(params.signal ? { signal: params.signal } : {}),
    });
    const outcome = await read(params.includeAccountShares);
    if (outcome.kind === 'failed') {
        // Older Homes reject the opt-in. Choose the legacy query before either query returns a cursor.
        if (params.includeAccountShares && !params.cursor && outcome.failure.code === 'invalid_resource_input') return read();
        return outcome;
    }
    return params.includeAccountShares ? { ...outcome, includeAccountShares: params.includeAccountShares } : outcome;
}

export function poolTeamCredentialSource(pool: QualifiedConnectedAccountGroupRef): TeamCredentialSourceLocatorV1 {
    return { v: 1, kind: 'connected_pool', target: { kind: 'group', ...pool } };
}

/** Renews only existing agreements. Home rows identify the live shares and supply no terms. */
export async function renewPoolSharesForOwnedAccount(
    account: LazyActionAccountContext,
    pool: QualifiedConnectedAccountGroupRef,
    accountId: string,
    homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']>,
    context: ActionExecutorContext,
    signal?: AbortSignal,
) {
    const scope = account.accountLifetime.scope;
    const featureId = 'teams.credentialResources';
    const snapshot = await getServerFeaturesSnapshot({ serverId: scope.serverId, signal });
    account.assertCurrent();
    if (snapshot.status !== 'ready' || evaluateServerFeatureDecisions({
        serverPayload: snapshot.features,
        featureIds: [featureId],
    }).get(featureId)?.state !== 'enabled') return null;

    return await renewTeamCredentialPoolSharesForAccountV1({
        openRecord: () => openTeamCredentialShareRecord(account, signal),
        pool,
        accountId,
        readSharePage: input => homeDomainAction({
            actionId: 'teams.credentials.sourceResources.list',
            input,
            context,
            signal,
        }),
    });
}

/** Source-owner, material-safe preparation status. Crypto remains daemon-owned. */
export function getTeamCredentialPreparation(params: Readonly<{
    scope: ServerAccountScope;
    teamId: string;
    resourceId: string;
    signal?: AbortSignal;
}>): Promise<TeamCredentialOutcome<TeamCredentialPreparationOutputV1>> {
    return runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.preparation.get',
        signal: params.signal,
        input: { teamId: params.teamId, resourceId: params.resourceId },
        parse: (value) => TeamCredentialPreparationOutputV1Schema.parse(value),
    });
}

export function testTeamCredentialResource(params: Readonly<{
    scope: ServerAccountScope;
    teamId: string;
    resourceId: string;
    handlers?: TeamCredentialApprovalHandlers<TeamCredentialTestActionOutputV1>;
}>): Promise<TeamCredentialOutcome<TeamCredentialTestActionOutputV1>> {
    return runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.test',
        input: { teamId: params.teamId, resourceId: params.resourceId },
        parse: (value) => TeamCredentialTestActionOutputV1Schema.parse(value),
        // Test is a real external effect on the production path, so its answer
        // is the readiness the person asked for, not a reason to refresh.
        ...approvalOptions({
            scope: params.scope,
            ...(params.handlers ? { handlers: params.handlers } : {}),
        }),
    });
}

/**
 * Resource writes all share the canonical Action/approval/reconciliation path.
 * Create returns the new administration row; later writes intentionally return
 * only identity and revision so a departed source custodian cannot receive
 * Team administration data through a mutation response.
 */
async function resourceMutation<TValue>(params: Readonly<{
    scope: ServerAccountScope;
    address?: TeamAddress;
    resourceId: string;
    actionId: 'teams.credentials.create' | 'teams.credentials.update' | 'teams.credentials.audience.set';
    input: unknown;
    parse: (value: unknown) => TValue;
    approval?: 'surface_confirmed';
    signal?: AbortSignal;
    handlers?: TeamCredentialApprovalHandlers<TValue>;
}>): Promise<TeamCredentialOutcome<TValue>> {
    const outcome = await runTeamAction({
        scope: params.scope,
        actionId: params.actionId,
        input: params.input,
        parse: params.parse,
        ...(params.approval ? { approval: params.approval } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
        ...approvalOptions({
            scope: params.scope,
            ...(params.address ? { address: params.address } : {}),
            resourceId: params.resourceId,
            ...(params.handlers ? { handlers: params.handlers } : {}),
        }),
    });
    // A settled refusal changed nothing on the Home. Outcome-unknown is
    // different: the write may have committed, so every consumer must reconcile
    // through the one canonical projection before another attempt.
    if (mutationMayHaveCommitted(outcome)) {
        if (params.address) invalidateTeamCredentialResources(params.scope, params.address, params.resourceId);
    }
    return outcome.kind === 'succeeded' ? succeeded(outcome.value) : failed(outcome.failure);
}

/**
 * `resourceId` is the caller's retry identity: the Home returns the same
 * resource for a repeated request with identical content instead of offering
 * one source to a Team twice.
 */
export function createTeamCredentialResource(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress | null;
    confirmedByPresentUser?: true;
    share?: TeamCredentialShareInput;
    handlers?: TeamCredentialApprovalHandlers<TeamCredentialResourceSummaryV1>;
}> & Omit<TeamCredentialResourceCreateInputV1, 'teamId'>): Promise<TeamCredentialOutcome<TeamCredentialResourceSummaryV1>> {
    return resourceMutation({
        scope: params.scope,
        ...(params.address ? { address: params.address } : {}),
        actionId: 'teams.credentials.create',
        ...(params.confirmedByPresentUser ? { approval: 'surface_confirmed' } : {}),
        resourceId: params.resourceId,
        parse: (value) => TeamCredentialCreateActionOutputV1Schema.parse(value),
        ...(params.handlers ? { handlers: params.handlers } : {}),
        input: { teamId: params.address?.teamId ?? null, resourceId: params.resourceId, displayName: params.displayName,
            source: params.source, deliveryPolicy: params.deliveryPolicy, sessionUsePolicy: params.sessionUsePolicy,
            brokerPlacement: params.brokerPlacement, requestPolicy: params.requestPolicy,
            allMembersAllowedRoutes: params.allMembersAllowedRoutes, groupGrants: params.groupGrants,
            memberGrants: params.memberGrants, usageLimits: params.usageLimits,
            ...(params.accountGrants ? { accountGrants: params.accountGrants } : {}),
            ...(params.share ? { share: params.share } : {}) },
    });
}

/**
 * Sends either a legacy bounded patch or the route-owned editor's one complete
 * replacement with omitted fields retained by the Home. The Home rejects mixing both shapes and fences either form on
 * the exact revision supplied by the caller.
 */
export function updateTeamCredentialResource(params: Readonly<{
    scope: ServerAccountScope;
    address?: TeamAddress;
    resourceId: string;
    expectedRevision: number;
    enabled?: boolean;
    quotaVisible?: boolean;
    displayName?: string;
    deliveryPolicy?: TeamCredentialDeliveryPolicyV1;
    sessionUsePolicy?: TeamCredentialSessionUsePolicyV1;
    brokerPlacement?: TeamCredentialBrokerPlacementV1 | null;
    requestPolicy?: TeamCredentialRequestPolicyV1 | null;
    replacement?: TeamCredentialResourceUpdateInputV1['replacement'];
    /** What the sharer agrees to share: needed when the source or its routes change, and to share again. */
    share?: TeamCredentialReshareInput;
    confirmedByPresentUser?: true;
    signal?: AbortSignal;
    handlers?: TeamCredentialApprovalHandlers<TeamCredentialResourceMutationResultV1>;
}>): Promise<TeamCredentialOutcome<TeamCredentialResourceMutationResultV1>> {
    return resourceMutation({
        scope: params.scope,
        ...(params.address ? { address: params.address } : {}),
        actionId: 'teams.credentials.update',
        resourceId: params.resourceId,
        parse: (value) => TeamCredentialResourceMutationResultV1Schema.parse(value),
        ...(params.handlers ? { handlers: params.handlers } : {}),
        input: {
            resourceId: params.resourceId,
            expectedRevision: params.expectedRevision,
            ...(params.enabled === undefined ? {} : { enabled: params.enabled }),
            ...(params.quotaVisible === undefined ? {} : { quotaVisible: params.quotaVisible }),
            ...(params.displayName === undefined ? {} : { displayName: params.displayName }),
            ...(params.deliveryPolicy === undefined ? {} : { deliveryPolicy: params.deliveryPolicy }),
            ...(params.sessionUsePolicy === undefined ? {} : { sessionUsePolicy: params.sessionUsePolicy }),
            ...(params.brokerPlacement === undefined ? {} : { brokerPlacement: params.brokerPlacement }),
            ...(params.requestPolicy === undefined ? {} : { requestPolicy: params.requestPolicy }),
            ...(params.replacement === undefined ? {} : { replacement: params.replacement }),
            ...(params.share === undefined ? {} : { share: params.share }),
        },
        ...(params.confirmedByPresentUser ? { approval: 'surface_confirmed' } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
    });
}

/**
 * The audience is replaced whole, which is what makes removal expressible: a
 * per-grant patch could never say "this Group no longer has access". The
 * Team-wide grant is `null` when nobody holds access by default; it is
 * deliberately not conflated with an empty grant list.
 */
export function setTeamCredentialAudience(params: Readonly<{
    scope: ServerAccountScope;
    address?: TeamAddress;
    accountGrants?: readonly TeamCredentialResourceAccountGrantV1[];
    confirmedByPresentUser?: true;
    resourceId: string;
    expectedRevision: number;
    allMembersAllowedRoutes: readonly TeamCredentialRouteV1[] | null;
    groupGrants: readonly TeamCredentialResourceAudienceGrantV1[];
    memberGrants: readonly TeamCredentialResourceMemberGrantV1[];
    automationScope?: TeamCredentialAutomationScopeV1;
    handlers?: TeamCredentialApprovalHandlers<TeamCredentialResourceMutationResultV1>;
}>): Promise<TeamCredentialOutcome<TeamCredentialResourceMutationResultV1>> {
    return resourceMutation({
        scope: params.scope,
        ...(params.address ? { address: params.address } : {}),
        ...(params.confirmedByPresentUser ? { approval: 'surface_confirmed' } : {}),
        actionId: 'teams.credentials.audience.set',
        resourceId: params.resourceId,
        parse: (value) => TeamCredentialResourceMutationResultV1Schema.parse(value),
        ...(params.handlers ? { handlers: params.handlers } : {}),
        input: {
            resourceId: params.resourceId,
            expectedRevision: params.expectedRevision,
            allMembersAllowedRoutes: params.allMembersAllowedRoutes,
            groupGrants: [...params.groupGrants],
            memberGrants: [...params.memberGrants],
            ...(params.accountGrants ? { accountGrants: [...params.accountGrants] } : {}),
            ...(params.automationScope ? { automationScope: params.automationScope } : {}),
        },
    });
}

export async function deleteTeamCredentialResource(params: Readonly<{
    scope: ServerAccountScope;
    address?: TeamAddress;
    resourceId: string;
    expectedRevision: number;
    confirmedByPresentUser?: true;
    signal?: AbortSignal;
    handlers?: TeamCredentialApprovalHandlers<TeamCredentialResourceMutationResultV1>;
}>): Promise<TeamCredentialOutcome<TeamCredentialResourceMutationResultV1>> {
    const outcome = await runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.delete',
        input: { resourceId: params.resourceId, expectedRevision: params.expectedRevision },
        parse: (value) => TeamCredentialResourceMutationResultV1Schema.parse(value),
        ...(params.confirmedByPresentUser ? { approval: 'surface_confirmed' } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
        ...approvalOptions({
            scope: params.scope,
            ...(params.address ? { address: params.address } : {}),
            resourceId: params.resourceId,
            ...(params.handlers ? { handlers: params.handlers } : {}),
        }),
    });
    if (mutationMayHaveCommitted(outcome)) {
        if (params.address) invalidateTeamCredentialResources(params.scope, params.address, params.resourceId);
    }
    return outcome.kind === 'succeeded' ? succeeded(outcome.value) : failed(outcome.failure);
}

/**
 * Usage and limits are resource-scoped Actions, not a second Team analytics
 * transport. These wrappers deliberately stay beside the resource mutations so
 * every credential surface keeps the same exact-Home Action front door.
 */
export function listTeamCredentialUsageLimits(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    cursor: string | null;
    signal?: AbortSignal;
}>): Promise<TeamCredentialOutcome<TeamCredentialUsageLimitListOutputV1>> {
    return runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.limits.list',
        signal: params.signal,
        input: { resourceId: params.resourceId, ...(params.cursor === null ? {} : { cursor: params.cursor }) },
        parse: (value) => TeamCredentialUsageLimitListOutputV1Schema.parse(value),
    });
}

export async function upsertTeamCredentialUsageLimit(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    input: TeamCredentialUsageLimitUpsertInputV1;
    handlers?: TeamCredentialApprovalHandlers<TeamCredentialUsageLimitUpsertOutputV1>;
}>): Promise<TeamCredentialOutcome<TeamCredentialUsageLimitUpsertOutputV1>> {
    const outcome = await runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.limits.upsert',
        input: params.input,
        parse: (value) => TeamCredentialUsageLimitUpsertOutputV1Schema.parse(value),
        ...approvalOptions({
            scope: params.scope,
            address: params.address,
            resourceId: params.input.resourceId,
            ...(params.handlers ? { handlers: params.handlers } : {}),
        }),
    });
    if (mutationMayHaveCommitted(outcome)) invalidateTeamCredentialResources(params.scope, params.address, params.input.resourceId);
    return outcome.kind === 'succeeded' ? succeeded(outcome.value) : failed(outcome.failure);
}

export async function deleteTeamCredentialUsageLimit(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    resourceId: string;
    expectedRevision: number;
    limitId: string;
    confirmedByPresentUser?: true;
    handlers?: TeamCredentialApprovalHandlers<TeamCredentialResourceMutationResultV1>;
}>): Promise<TeamCredentialOutcome<TeamCredentialResourceMutationResultV1>> {
    const outcome = await runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.limits.delete',
        input: {
            resourceId: params.resourceId,
            expectedRevision: params.expectedRevision,
            limitId: params.limitId,
        },
        parse: (value) => TeamCredentialResourceMutationResultV1Schema.parse(value),
        ...(params.confirmedByPresentUser ? { approval: 'surface_confirmed' } : {}),
        ...approvalOptions({
            scope: params.scope,
            address: params.address,
            resourceId: params.resourceId,
            ...(params.handlers ? { handlers: params.handlers } : {}),
        }),
    });
    if (mutationMayHaveCommitted(outcome)) invalidateTeamCredentialResources(params.scope, params.address, params.resourceId);
    return outcome.kind === 'succeeded' ? succeeded(outcome.value) : failed(outcome.failure);
}

export function queryTeamCredentialUsage(params: Readonly<{
    scope: ServerAccountScope;
    input: TeamCredentialUsageQueryInputV1;
    signal?: AbortSignal;
    executeRead?: Parameters<typeof runTeamAction>[0]['executeRead'];
}>): Promise<TeamCredentialOutcome<TeamCredentialUsageQueryResultV1>> {
    return runTeamAction({
        scope: params.scope,
        actionId: TEAM_CREDENTIAL_USAGE_QUERY_ACTION_ID_V1,
        signal: params.signal,
        input: params.input,
        executeRead: params.executeRead,
        outputSchema: TeamCredentialUsageQueryResultV1Schema,
    });
}

export function listTeamCredentialExternalApiKeys(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    signal?: AbortSignal;
}>): Promise<TeamCredentialOutcome<TeamCredentialExternalApiKeyListOutputV1>> {
    return runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.externalKeys.list',
        signal: params.signal,
        input: { resourceId: params.resourceId },
        parse: (value) => TeamCredentialExternalApiKeyListOutputV1Schema.parse(value),
    });
}

export function authorizeTeamCredentialExternalApiKey(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    keyId: string;
    handlers?: TeamCredentialApprovalHandlers<TeamCredentialExternalApiKeyAuthorizeOutputV1>;
}>): Promise<TeamCredentialOutcome<TeamCredentialExternalApiKeyAuthorizeOutputV1>> {
    return runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.externalKeys.authorize',
        input: { resourceId: params.resourceId, keyId: params.keyId },
        parse: (value) => TeamCredentialExternalApiKeyAuthorizeOutputV1Schema.parse(value),
        ...approvalOptions({
            scope: params.scope,
            ...(params.handlers ? { handlers: params.handlers } : {}),
        }),
    });
}

export function createTeamCredentialExternalApiKey(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    teamMembershipId: string;
    keyId: string;
    label: PrivateLabelStoredV1;
    expiresAt?: string | null;
    handlers?: TeamCredentialApprovalHandlers<TeamCredentialExternalApiKeyCreateOutputV1>;
}>): Promise<TeamCredentialOutcome<TeamCredentialExternalApiKeyCreateOutputV1>> {
    return runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.externalKeys.create',
        input: {
            resourceId: params.resourceId,
            teamMembershipId: params.teamMembershipId,
            keyId: params.keyId,
            label: params.label,
            expiresAt: params.expiresAt ?? null,
        },
        parse: (value) => TeamCredentialExternalApiKeyCreateOutputV1Schema.parse(value),
        // A create answer carries the one-time clear token. Losing it to a
        // deferred approval would leave a live key nobody can ever use.
        ...approvalOptions({
            scope: params.scope,
            ...(params.handlers ? { handlers: params.handlers } : {}),
        }),
    });
}

export function revokeTeamCredentialExternalApiKey(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    keyId: string;
    confirmedByPresentUser?: true;
    signal?: AbortSignal;
    handlers?: TeamCredentialApprovalHandlers<TeamCredentialExternalApiKeyRevokeOutputV1>;
}>): Promise<TeamCredentialOutcome<TeamCredentialExternalApiKeyRevokeOutputV1>> {
    return runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.externalKeys.revoke',
        input: { resourceId: params.resourceId, keyId: params.keyId },
        parse: (value) => TeamCredentialExternalApiKeyRevokeOutputV1Schema.parse(value),
        ...(params.confirmedByPresentUser ? { approval: 'surface_confirmed' } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
        ...approvalOptions({
            scope: params.scope,
            ...(params.handlers ? { handlers: params.handlers } : {}),
        }),
    });
}

export function revokeAllTeamCredentialExternalApiKeys(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    confirmedByPresentUser?: true;
    signal?: AbortSignal;
    handlers?: TeamCredentialApprovalHandlers<TeamCredentialExternalApiKeyRevokeAllOutputV1>;
}>): Promise<TeamCredentialOutcome<TeamCredentialExternalApiKeyRevokeAllOutputV1>> {
    return runTeamAction({
        scope: params.scope,
        actionId: 'teams.credentials.externalKeys.revokeAll',
        input: { resourceId: params.resourceId },
        parse: (value) => TeamCredentialExternalApiKeyRevokeAllOutputV1Schema.parse(value),
        ...(params.confirmedByPresentUser ? { approval: 'surface_confirmed' } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
        ...approvalOptions({
            scope: params.scope,
            ...(params.handlers ? { handlers: params.handlers } : {}),
        }),
    });
}
