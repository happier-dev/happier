import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import {
    TeamMemberRemoveResultV1Schema,
    TeamGroupsPageV1Schema,
    TeamMemberMutationResultV1Schema,
    TeamMembershipV1Schema,
    type SessionHistoryAccessV1,
    type TeamAdmissibleRoleV1,
    type TeamMemberRemoveResultV1,
    type TeamActionIdV1,
    type TeamGroupsPageV1,
    type TeamMemberManagementTargetV1,
    type TeamMemberMutationResultV1,
    type TeamMembershipV1,
    type TeamRoleV1,
} from '@happier-dev/protocol/teams';

import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { invalidateTeam, refreshTeamsDirectory } from '@/sync/engine/teams/teamsDirectoryEngine';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { runTeamAction, type HomeDomainFailure } from './teamActionClient';

export { listTeamMembers } from './teamMemberReadOperations';

/**
 * Team membership reads and mutations, addressed to one explicit Home.
 *
 * Each wrapper names its Action and its strict input; the row declares the path
 * and codecs and the shared front door owns admission, settings and
 * dangerous-action approval, so no path or method appears here. They add exactly
 * two things a surface should not repeat: the Team refresh after a change the
 * Home actually accepted, because a role or removal can move the viewer's own
 * Team capabilities, and a result union that keeps an idempotent `unchanged`
 * removal distinguishable from a real one.
 *
 * They deliberately do not interpret authority. The Home's transaction decides,
 * and its typed code is carried through untouched.
 */

export type TeamMemberOutcome<TValue> =
    | Readonly<{ kind: 'succeeded'; value: TValue }>
    | Readonly<{ kind: 'failed'; failure: HomeDomainFailure }>;

/**
 * A change that needs a paid seat on a hosted Team is held as a seat request
 * until an owner approves it, so nothing about the membership moved yet.
 * `requestId` names that queued request on the Seats page.
 */
export type TeamMemberMutationOutcome =
    | TeamMemberOutcome<TeamMembershipV1>
    | Readonly<{ kind: 'seatPending'; requestId: string }>;

function seatPending(requestId: string): TeamMemberMutationOutcome {
    return Object.freeze({ kind: 'seatPending' as const, requestId });
}

function isSeatPending(
    value: TeamMemberMutationResultV1,
): value is Extract<TeamMemberMutationResultV1, { outcome: 'seat_pending' }> {
    return 'outcome' in value;
}

function succeeded<TValue>(value: TValue): TeamMemberOutcome<TValue> {
    return Object.freeze({ kind: 'succeeded' as const, value });
}

function failed<TValue>(failure: HomeDomainFailure): TeamMemberOutcome<TValue> {
    return Object.freeze({ kind: 'failed' as const, failure });
}

export async function getTeamMember(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    membershipId: string;
    signal?: AbortSignal;
}>): Promise<TeamMemberOutcome<TeamMembershipV1>> {
    const outcome = await runTeamAction({
        scope: params.scope,
        actionId: 'teams.members.get',
        signal: params.signal,
        input: { v: 1, teamId: params.address.teamId, membershipId: params.membershipId },
        parse: (value) => TeamMembershipV1Schema.parse(value),
    });
    return outcome.kind === 'succeeded' ? succeeded(outcome.value) : failed(outcome.failure);
}

/**
 * The Groups this membership lifetime is effectively in.
 *
 * It reads the same Group rows the Group list projects, so a Group opened from
 * member detail is the same destination carrying the same capabilities — member
 * detail never grows a second, thinner idea of what a Group is.
 */
export async function listTeamMemberGroups(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    membershipId: string;
    cursor?: string | null;
    limit?: number;
    signal?: AbortSignal;
}>): Promise<TeamMemberOutcome<TeamGroupsPageV1>> {
    const outcome = await runTeamAction({
        scope: params.scope,
        actionId: 'teams.members.groups.list',
        signal: params.signal,
        input: {
            v: 1,
            teamId: params.address.teamId,
            membershipId: params.membershipId,
            ...(params.cursor ? { cursor: params.cursor } : {}),
            ...(params.limit ? { limit: params.limit } : {}),
        },
        outputSchema: TeamGroupsPageV1Schema,
    });
    return outcome.kind === 'succeeded' ? succeeded(outcome.value) : failed(outcome.failure);
}

/**
 * Adds an existing Home Account to the Team.
 *
 * `historyAccess` is the admission decision the screen made, not a default this
 * layer invents: the Team's own `defaultSessionHistoryAccess` preselects it and
 * the membership owner mints the actual cutoff.
 */
export async function addTeamMember(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    accountId: string;
    role: TeamAdmissibleRoleV1;
    historyAccess: SessionHistoryAccessV1;
    /** Only where the seat's price was shown to the billing owner beside the press. */
    approveSeat?: boolean;
    renewalShown?: boolean;
    purchaseShown?: string;
    /**
     * Receives the created membership once a deferred approval executes. The
     * membership id exists only in this answer and is what the `all_existing`
     * history journey continues at, so an approved add that dropped its result
     * would abandon the admission decision the manager actually made.
     */
    onApprovalSucceeded?: (membership: TeamMembershipV1) => void | Promise<void>;
    /** Receives the queued seat request when the approved admission needs a paid seat. */
    onApprovalSeatPending?: (requestId: string) => void;
    /** Carries the deferred refusal from the approval or Home. */
    onApprovalFailed?: (code: string, refusal?: ActionExecuteFailure) => void;
}>): Promise<TeamMemberMutationOutcome> {
    // One settlement for the immediate answer and the approved one: an
    // admission moves the roster and the viewer's own Team capabilities either
    // way. Withdraw its capabilities now, then revalidate without holding the
    // membership acknowledgement behind a separate read.
    const publish = (membership: TeamMembershipV1): TeamMembershipV1 => {
        fireAndForget(invalidateTeam(params.scope, params.address), { tag: 'teamMemberOperations.revalidate' });
        return membership;
    };
    const { onApprovalSucceeded, onApprovalSeatPending } = params;
    const outcome = await runTeamAction({
        scope: params.scope,
        actionId: 'teams.members.add',
        input: {
            v: 1,
            teamId: params.address.teamId,
            accountId: params.accountId,
            role: params.role,
            historyAccess: params.historyAccess,
            ...(params.approveSeat ? { approveSeat: true as const, renewalShown: params.renewalShown, purchaseShown: params.purchaseShown } : {}),
        },
        parse: answerReader(TeamMemberMutationResultV1Schema).parse,
        ...(onApprovalSucceeded || onApprovalSeatPending
            ? {
                onApprovalSucceeded: async (result: TeamMemberMutationResultV1) => {
                    if (isSeatPending(result)) onApprovalSeatPending?.(result.requestId);
                    else await onApprovalSucceeded?.(publish(result));
                },
            }
            : {}),
        ...(params.onApprovalFailed ? { onApprovalFailed: params.onApprovalFailed } : {}),
    });
    if (outcome.kind === 'failed') return failed(outcome.failure);
    if (isSeatPending(outcome.value)) return seatPending(outcome.value.requestId);
    return succeeded(publish(outcome.value));
}

export type TeamMemberChangeContinuation = Readonly<{
    onApprovalSucceeded?: () => void;
    onApprovalFailed?: (code: string, refusal?: ActionExecuteFailure) => void;
}>;

type MembershipChange = Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    actionId: TeamActionIdV1;
    input: unknown;
}> & TeamMemberChangeContinuation;

async function runMembershipChange<TValue>(
    params: MembershipChange,
    parse: (value: unknown) => TValue,
): Promise<TeamMemberOutcome<TValue>> {
    // A role, status or queued seat changes what the Team can do or what it counts.
    const revalidate = () => fireAndForget(invalidateTeam(params.scope, params.address), { tag: 'teamMemberOperations.revalidate' });
    const outcome = await runTeamAction({
        scope: params.scope,
        actionId: params.actionId,
        input: params.input,
        parse,
        ...(params.onApprovalSucceeded ? { onApprovalSucceeded: () => {
            revalidate();
            params.onApprovalSucceeded?.();
        } } : {}),
        ...(params.onApprovalFailed ? { onApprovalFailed: params.onApprovalFailed } : {}),
    });
    if (outcome.kind === 'failed') return failed(outcome.failure);
    revalidate();
    return succeeded(outcome.value);
}

function membershipTransition(params: MembershipChange): Promise<TeamMemberOutcome<TeamMembershipV1>> {
    return runMembershipChange(params, (value) => TeamMembershipV1Schema.parse(value));
}

/** A role or status change that can need a paid seat, which the Home may queue for approval. */
async function seatableMembershipTransition(params: MembershipChange): Promise<TeamMemberMutationOutcome> {
    const outcome = await runMembershipChange(params, (value) => TeamMemberMutationResultV1Schema.parse(value));
    if (outcome.kind === 'failed') return outcome;
    return isSeatPending(outcome.value) ? seatPending(outcome.value.requestId) : succeeded(outcome.value);
}

export function setTeamMemberRole(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    membershipId: string;
    role: TeamRoleV1;
    approveSeat?: boolean;
    renewalShown?: boolean;
    purchaseShown?: string;
}> & TeamMemberChangeContinuation): Promise<TeamMemberMutationOutcome> {
    return seatableMembershipTransition({
        scope: params.scope,
        address: params.address,
        ...(params.onApprovalFailed ? { onApprovalFailed: params.onApprovalFailed } : {}),
        onApprovalSucceeded: params.onApprovalSucceeded,
        actionId: 'teams.members.role.set',
        input: {
            v: 1,
            teamId: params.address.teamId,
            membershipId: params.membershipId,
            role: params.role,
            ...(params.approveSeat ? { approveSeat: true, renewalShown: params.renewalShown, purchaseShown: params.purchaseShown } : {}),
        },
    });
}

/**
 * Moves who owns this membership's lifecycle, preserving the lifetime, role,
 * status and history horizon.
 *
 * The target names the exact source, so a conversion can never be a vague
 * "manage externally" that silently picks one. Returning to native management
 * names no source at all.
 */
export function setTeamMemberManagement(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    membershipId: string;
    management: TeamMemberManagementTargetV1;
}>): Promise<TeamMemberOutcome<TeamMembershipV1>> {
    return membershipTransition({
        scope: params.scope,
        address: params.address,
        actionId: 'teams.members.management.set',
        input: {
            v: 1,
            teamId: params.address.teamId,
            membershipId: params.membershipId,
            management: params.management,
        },
    });
}

export function suspendTeamMember(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    membershipId: string;
}> & TeamMemberChangeContinuation): Promise<TeamMemberOutcome<TeamMembershipV1>> {
    return membershipTransition({
        scope: params.scope,
        address: params.address,
        ...(params.onApprovalFailed ? { onApprovalFailed: params.onApprovalFailed } : {}),
        actionId: 'teams.members.suspend',
        input: { v: 1, teamId: params.address.teamId, membershipId: params.membershipId },
    });
}

export function reactivateTeamMember(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    membershipId: string;
    approveSeat?: boolean;
    renewalShown?: boolean;
    purchaseShown?: string;
}> & TeamMemberChangeContinuation): Promise<TeamMemberMutationOutcome> {
    return seatableMembershipTransition({
        scope: params.scope,
        address: params.address,
        ...(params.onApprovalFailed ? { onApprovalFailed: params.onApprovalFailed } : {}),
        onApprovalSucceeded: params.onApprovalSucceeded,
        actionId: 'teams.members.reactivate',
        input: {
            v: 1,
            teamId: params.address.teamId,
            membershipId: params.membershipId,
            ...(params.approveSeat ? { approveSeat: true, renewalShown: params.renewalShown, purchaseShown: params.purchaseShown } : {}),
        },
    });
}

/**
 * Ends a membership lifetime. `unchanged` is the idempotent answer for a
 * lifetime that is already gone, so a retried confirmation does not read as a
 * failure; it is not reported as a fresh removal either.
 */
export async function removeTeamMember(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    membershipId: string;
    approval?: 'surface_confirmed';
}> & TeamMemberChangeContinuation): Promise<TeamMemberOutcome<TeamMemberRemoveResultV1>> {
    const outcome = await runTeamAction({
        scope: params.scope,
        actionId: 'teams.members.remove',
        approval: params.approval,
        input: { v: 1, teamId: params.address.teamId, membershipId: params.membershipId },
        parse: (value) => TeamMemberRemoveResultV1Schema.parse(value),
        ...(params.onApprovalFailed ? { onApprovalFailed: params.onApprovalFailed } : {}),
    });
    if (outcome.kind === 'failed') return failed(outcome.failure);
    fireAndForget(invalidateTeam(params.scope, params.address), { tag: 'teamMemberOperations.revalidate' });
    return succeeded(outcome.value);
}

/** Self-removal settles the same way for immediate and deferred approved execution. */
export async function leaveTeam(params: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    onSucceeded?: () => void | Promise<void>;
    onApprovalFailed?: (code: string, refusal?: ActionExecuteFailure) => void;
}>): Promise<TeamMemberOutcome<TeamMemberRemoveResultV1>> {
    const publish = async () => {
        fireAndForget(Promise.all([
            refreshTeamsDirectory(params.scope, { v: 1, scope: 'member', archived: 'active' }),
            refreshTeamsDirectory(params.scope, { v: 1, scope: 'member', archived: 'archived' }),
        ]), { tag: 'teamMemberOperations.revalidateDirectories' });
        // Leaving withdraws the detail's read access. Continue to the directory
        // before that re-read can unmount the originating confirmation surface.
        await params.onSucceeded?.();
        fireAndForget(invalidateTeam(params.scope, params.address), { tag: 'teamMemberOperations.revalidate' });
    };
    const outcome = await runTeamAction({
        scope: params.scope,
        actionId: 'teams.members.leave',
        input: { v: 1, teamId: params.address.teamId },
        parse: (value) => TeamMemberRemoveResultV1Schema.parse(value),
        onApprovalSucceeded: publish,
        ...(params.onApprovalFailed ? { onApprovalFailed: params.onApprovalFailed } : {}),
    });
    if (outcome.kind === 'failed') return failed(outcome.failure);
    await publish();
    return succeeded(outcome.value);
}
