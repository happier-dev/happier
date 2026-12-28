import { resolveAccountDisplayLabelV1 } from '../../account/accountDisplayProfileV1.js';
import { HomeAccountSearchResultV1Schema } from '../../home/governance/accounts.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { TeamInvitationCreateInputV1Schema } from '../../teams/invitation.js';
import { TeamMemberAddInputV1Schema, TeamMemberReactivateInputV1Schema, TeamMemberRoleSetInputV1Schema } from '../../teams/membership.js';
import { TEAM_SEATS_GET_ACTION_ID_V1 } from '../../teams/actionIdsV1.js';
import { TeamSummaryV1Schema } from '../../teams/projections.js';
import type { TeamRefInputV1 } from '../../teams/team.js';
import { readNextTeamSeatChargeV1, readTeamInvitationSeatPurchaseV1, TeamSeatRequestDecisionInputV1Schema, TeamSeatsV1Schema } from '../../teams/teamSeatsV1.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../executor/types.js';

/** Recipient-safe names captured by the exact Home's authorized Team/picker readers. */
export type TeamMemberApprovalPresentation = Readonly<{
  teamId: string; accountId: string; teamName: string; accountName: string;
}>;

/** What the seat costs the Team, read when the question was asked. */
export type TeamMemberSeatApproval = Readonly<{ teamId: string; priceUnknown: true }>
  | Readonly<{ teamId: string; priceUnknown?: undefined; monthlyMinor: number; currency: string; dueNowMinor?: number; renewsPlan: boolean; purchaseShown?: string;
    /** An invited person's seat: charged when they join if no paid seat is free, or asked about again then because the plan is set to end. */
    onJoin?: 'charged' | 'asked' }>;

/** The person may not decide seats, or the Home sells none: approving here buys nothing. */
const NO_SEAT_CHARGE: ReadonlySet<unknown> = new Set(['team_forbidden', 'team_not_found', 'teams_unavailable']);

function approvesSeat(input: unknown): boolean {
  const operands = readRecord(input);
  return (operands.approveSeat === true && operands.role !== 'guest')
    || TeamSeatRequestDecisionInputV1Schema.safeParse(input).data?.decision === 'approve';
}

/** A price belongs only to a question that approves a seat of the Team it was read from. */
export function readTeamMemberSeatApproval(preview: unknown, input: unknown): TeamMemberSeatApproval | null {
  const { teamId, priceUnknown, monthlyMinor, currency, dueNowMinor, renewsPlan, purchaseShown, onJoin } = readRecord(readRecord(preview).teamMemberSeat);
  if (!approvesSeat(input) || typeof teamId !== 'string' || teamId !== readRecord(input).teamId) return null;
  if (priceUnknown === true) return { teamId, priceUnknown };
  if (typeof monthlyMinor !== 'number' || typeof currency !== 'string') return null;
  return { teamId, monthlyMinor, currency, ...(typeof dueNowMinor === 'number' ? { dueNowMinor } : {}), renewsPlan: renewsPlan === true,
    ...(typeof purchaseShown === 'string' && purchaseShown ? { purchaseShown } : {}),
    ...(onJoin === 'charged' || onJoin === 'asked' ? { onJoin } : {}) };
}

export async function prepareTeamMemberSeatApproval(params: Readonly<{
  deps: Pick<ActionExecutorDeps, 'homeDomainAction'>; input: unknown; context: ActionExecutorContext;
}>): Promise<TeamMemberSeatApproval | null> {
  if (!approvesSeat(params.input) || !params.deps.homeDomainAction) return null;
  const invitation = TeamInvitationCreateInputV1Schema.safeParse(params.input).data;
  const decision = TeamSeatRequestDecisionInputV1Schema.safeParse(params.input).data;
  const input = invitation ?? decision ?? TeamMemberAddInputV1Schema.safeParse(params.input).data
    ?? TeamMemberRoleSetInputV1Schema.safeParse(params.input).data
    ?? TeamMemberReactivateInputV1Schema.safeParse(params.input).data;
  if (!input) return null;
  const { teamId } = input;
  try {
    const value = await params.deps.homeDomainAction({ actionId: TEAM_SEATS_GET_ACTION_ID_V1,
      input: { v: 1, teamId }, context: params.context, signal: params.context.signal });
    if (NO_SEAT_CHARGE.has(readRecord(value).errorCode)) return null;
    const seats = TeamSeatsV1Schema.safeParse(value);
    if (seats.success && (seats.data.paidSeats === 0
      || (decision && !seats.data.pendingRequests.some(request => request.id === decision.requestId)))) return null;
    if (!seats.success || !seats.data.monthlyPrice) return { teamId, priceUnknown: true };
    const { nextSeatDueNowMinor, monthlyPrice } = seats.data;
    const price = { teamId, monthlyMinor: monthlyPrice.amountMinor, currency: monthlyPrice.currency };
    // An invited person is charged for when they join, and joining never renews an ending plan.
    if (invitation) {
      if (seats.data.billingActions?.cancellationScheduled) return { ...price, renewsPlan: false, onJoin: 'asked' };
      const purchaseShown = readTeamInvitationSeatPurchaseV1(seats.data);
      return purchaseShown ? { ...price, renewsPlan: false, onJoin: 'charged', purchaseShown }
        : { teamId, priceUnknown: true };
    }
    const { buysSeat, renewsPlan, purchaseShown } = readNextTeamSeatChargeV1(seats.data);
    // The approval's "nothing today" is for a seat already paid for.
    const dueNowMinor = buysSeat && nextSeatDueNowMinor === 0 ? undefined : nextSeatDueNowMinor;
    return { ...price, dueNowMinor, renewsPlan, ...(purchaseShown ? { purchaseShown } : {}) };
  } catch {
    params.context.signal?.throwIfAborted();
    return { teamId, priceUnknown: true };
  }
}

/** Bind the purchase and renewal to the price the person saw. */
export function bindTeamSeatPriceShown(actionArgs: unknown, seat: TeamMemberSeatApproval | null): unknown {
  if (!approvesSeat(actionArgs)) return actionArgs;
  const { renewalShown: _claimedRenewal, purchaseShown: _claimedPurchase, ...asked } = readRecord(actionArgs);
  const invitation = TeamInvitationCreateInputV1Schema.safeParse(asked).success;
  if (invitation && (!seat || seat.priceUnknown || !seat.purchaseShown)) {
    const { approveSeat: _unpricedApproval, ...unpriced } = asked;
    return unpriced;
  }
  if (!seat || seat.priceUnknown) return asked;
  return { ...asked, ...(seat.renewsPlan ? { renewalShown: true } : {}),
    ...(seat.purchaseShown ? { purchaseShown: seat.purchaseShown } : {}) };
}

export function describeTeamMemberSeatApproval(seat: TeamMemberSeatApproval): string {
  if (seat.priceUnknown) return "Adding this person can buy a paid seat. The price couldn't be read just now.";
  const amount = (minor: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: seat.currency.toUpperCase(),
    minimumFractionDigits: minor % 100 === 0 ? 0 : 2 }).format(minor / 100);
  const today = seat.dueNowMinor === undefined ? '' : seat.dueNowMinor === 0 ? ', nothing today' : `, about ${amount(seat.dueNowMinor)} today before tax`;
  if (seat.onJoin) return `The seat costs the Team ${amount(seat.monthlyMinor)} a month${seat.onJoin === 'charged'
    ? ', charged when they join unless a paid seat is free.' : '. The plan is set to end, so an owner is asked again when they join.'}`;
  return `The seat costs the Team ${amount(seat.monthlyMinor)} a month${today}.${seat.renewsPlan ? ' The plan is set to end and renews again.' : ''}`;
}

/** Retained previews may supply labels only for the operands this request actually carries. */
export function readTeamMemberApprovalPresentation(preview: unknown, input: unknown): TeamMemberApprovalPresentation | null {
  const facts = readRecord(readRecord(preview).teamMemberPresentation);
  const operands = readRecord(input);
  return facts.teamId === operands.teamId && facts.accountId === operands.accountId
    && typeof facts.teamId === 'string' && typeof facts.accountId === 'string'
    && typeof facts.teamName === 'string' && Boolean(facts.teamName.trim())
    && typeof facts.accountName === 'string' && Boolean(facts.accountName.trim())
    ? { teamId: facts.teamId, accountId: facts.accountId, teamName: facts.teamName, accountName: facts.accountName }
    : null;
}

export async function prepareTeamMemberApprovalPresentation(params: Readonly<{
  deps: Pick<ActionExecutorDeps, 'homeDomainAction'>; input: unknown; context: ActionExecutorContext;
}>): Promise<TeamMemberApprovalPresentation | null> {
  const input = TeamMemberAddInputV1Schema.safeParse(params.input);
  const read = params.deps.homeDomainAction;
  if (!input.success || !read) return null;
  try {
    const [teamValue, accountsValue] = await Promise.all([
      read({ actionId: 'teams.get', input: { v: 1, teamId: input.data.teamId } satisfies TeamRefInputV1, context: params.context, signal: params.context.signal }),
      read({ actionId: 'home.accounts.search', input: { query: input.data.accountId,
        scope: { kind: 'team', teamId: input.data.teamId } }, context: params.context, signal: params.context.signal }),
    ]);
    const team = TeamSummaryV1Schema.safeParse(teamValue);
    const accounts = HomeAccountSearchResultV1Schema.safeParse(accountsValue);
    const account = accounts.success ? accounts.data.accounts.find(account => account.accountId === input.data.accountId) : null;
    const accountName = account ? resolveAccountDisplayLabelV1(account.profile) : null;
    return team.success && team.data.id === input.data.teamId && accountName
      ? { teamId: input.data.teamId, accountId: input.data.accountId, teamName: team.data.name, accountName }
      : null;
  } catch {
    // Display data does not add an effect-admission requirement; the Home still owns the mutation.
    params.context.signal?.throwIfAborted();
    return null;
  }
}
