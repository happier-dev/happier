import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { AccountDisplayProfileV1Schema } from '../account/accountDisplayProfileV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { BillingCheckoutIdV1Schema } from '../plans/accountPlanV1.js';
import { z } from '../zodRuntimePolicy.js';

export const TEAM_BILLING_CHECKOUT_PATH = '/v1/teams/:teamId/billing/checkout';
export const TEAM_BILLING_PORTAL_PATH = '/v1/teams/:teamId/billing/portal';

/** Owns the Team's customer at Polar: gets receipts and billing links. Asked before the first payment unless the owner's Account has exactly one verified e-mail. Never stored here. */
export const TeamBillingCheckoutRequestV1Schema = lazyZodSchema(() => z.strictObject({
  receiptEmail: z.optional(z.string().check(z.trim(), z.minLength(1), z.maxLength(320))),
}));
export const TeamBillingCheckoutOpenInputV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  teamId: z.string().check(z.minLength(1)),
  receiptEmail: TeamBillingCheckoutRequestV1Schema.shape.receiptEmail,
}));
/** The Team has not paid yet: the owner is asked for an e-mail, or Polar did not take the one given. */
export const TeamBillingReceiptEmailErrorV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.enum(['receipt_email_required', 'receipt_email_refused']),
}));

export const TeamBillingCheckoutV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  url: z.url().check(z.startsWith('https://')),
  checkoutId: z.optional(BillingCheckoutIdV1Schema),
})));
export const TeamBillingCheckoutOpenedV1Schema = lazyZodSchema(() => z.strictObject({
  opened: z.literal(true),
  checkoutId: TeamBillingCheckoutV1Schema.shape.checkoutId,
}));

export const TeamBillingCancellationV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.enum(['cancelled', 'scheduled', 'pending']),
}));

/** Carries the terms shown for a seat purchase. */
export const TeamSeatPurchaseReferenceV1Schema = lazyZodSchema(() => z.string().check(z.minLength(1)));

const TeamSeatPurchaseTermsV1Schema = lazyZodSchema(() => z.strictObject({
  subscriptionId: z.string().check(z.minLength(1)),
  currency: z.string().check(z.minLength(1)),
  monthlyMinor: z.int().check(z.minimum(0)),
  dueNowMinor: z.int().check(z.minimum(0)),
}));
type TeamSeatPurchaseTermsV1 = z.infer<typeof TeamSeatPurchaseTermsV1Schema>;

export function writeTeamSeatPurchaseTermsV1(terms: TeamSeatPurchaseTermsV1): string {
  return JSON.stringify(terms);
}

export function readTeamSeatPurchaseTermsV1(reference?: string | null): TeamSeatPurchaseTermsV1 | undefined {
  if (!reference?.startsWith('{')) return undefined;
  try {
    return TeamSeatPurchaseTermsV1Schema.safeParse(JSON.parse(reference)).data;
  } catch {
    return undefined;
  }
}

/** An invitation shows the monthly seat price. Proration is calculated when the person joins. */
export function readTeamInvitationSeatPurchaseV1(seats: TeamSeatsV1): string | undefined {
  const terms = readTeamSeatPurchaseTermsV1(seats.nextSeatPurchase);
  if (!terms || seats.billingActions?.cancellationScheduled) return undefined;
  return writeTeamSeatPurchaseTermsV1({ ...terms, dueNowMinor: terms.monthlyMinor });
}

export const TeamSeatRequestDecisionInputV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  teamId: z.string().check(z.minLength(1)),
  requestId: z.string().check(z.minLength(1)),
  decision: z.enum(['approve', 'reject']),
  /** Whether the price shown said the seat renews an ending plan. Without it the plan keeps ending and nobody is charged. */
  renewalShown: z.optional(z.boolean()),
  /** The terms shown for this purchase. Omit for an already-paid seat. */
  purchaseShown: z.optional(TeamSeatPurchaseReferenceV1Schema),
}));

export const TeamSeatRequestDecisionResultV1Schema = lazyZodSchema(() => z.strictObject({
  requestId: z.string().check(z.minLength(1)),
  status: z.enum(['pending_confirmation', 'confirmed', 'cancelled']),
}));

/** The card was refused for the new seat: nothing was charged and the request waits for the owner again. */
export const TeamSeatPaymentFailedV1Schema = lazyZodSchema(() => z.strictObject({ error: z.literal('payment_failed') }));

export type TeamSeatRequestDecisionInputV1 = z.infer<typeof TeamSeatRequestDecisionInputV1Schema>;
export type TeamSeatRequestDecisionResultV1 = z.infer<typeof TeamSeatRequestDecisionResultV1Schema>;

export const TeamSeatsV1Schema = lazyZodSchema(() => z.strictObject({
  freeSeats: z.int().check(z.minimum(0)),
  paidSeats: z.int().check(z.minimum(0)),
  activeMemberCount: z.int().check(z.minimum(0)),
  activeGuestCount: z.int().check(z.minimum(0)),
  monthlyPrice: z.nullable(z.strictObject({
    amountMinor: z.int().check(z.minimum(0)),
    currency: z.string().check(z.minLength(1)),
  })),
  /** The provider’s quantity for the next renewal. Absent when unknown. */
  nextBillSeatCount: z.optional(z.int().check(z.minimum(1))),
  /** Whether one more person needs a new seat, even when the prorated charge rounds to zero. */
  nextSeatBuysSeat: z.optional(z.boolean()),
  /** The verified terms for adding a seat, also used to price invitations. */
  nextSeatPurchase: z.optional(TeamSeatPurchaseReferenceV1Schema),
  /** What adding one more seat charges today, before tax. Absent when unknown. */
  nextSeatDueNowMinor: z.optional(z.int().check(z.minimum(0))),
  checkoutAvailable: z.boolean(),
  full: z.optional(z.literal(true)),
  billingActions: z.optional(z.strictObject({
    portalAvailable: z.boolean(),
    cancellationAvailable: z.boolean(),
    cancellationPending: z.boolean(),
    cancellationScheduled: z.boolean(),
    /**
     * When the period already paid for ends; a cancelled plan stays on until then. In the past once
     * the plan has ended. Absent when unknown. */
    periodEndsAt: z.optional(z.string().check(z.iso.datetime({ offset: true }))),
    /** The last bill was not paid; the plan ends unless the card is fixed. */
    paymentOverdue: z.optional(z.literal(true)),
  })),
  autoApproveSeats: z.boolean(),
  pendingRequests: z.array(z.strictObject({
    id: z.string().check(z.minLength(1)),
    accountId: z.string().check(z.minLength(1)),
    profile: AccountDisplayProfileV1Schema,
    requestedRole: z.enum(['owner', 'admin', 'member']),
    status: z.enum(['pending_approval', 'pending_confirmation']),
    createdAt: z.string().check(z.iso.datetime({ offset: true })),
  })),
}));
export type TeamSeatsV1 = z.infer<typeof TeamSeatsV1Schema>;

/** What one more seated person does to the bill. Someone new takes a seat the Team already pays for before another is bought. */
export function readNextTeamSeatChargeV1(seats: TeamSeatsV1): Readonly<{ seatedAfter: number; buysSeat: boolean; renewsPlan: boolean; purchaseShown?: string }> {
  const seatedAfter = seats.activeMemberCount - seats.activeGuestCount + 1;
  // Earlier Homes reported only the estimate, which also accounts for seats Polar has not yet projected locally.
  const buysSeat = seats.nextSeatBuysSeat
    ?? (seats.nextSeatDueNowMinor === undefined ? seatedAfter > seats.paidSeats : seats.nextSeatDueNowMinor > 0);
  // Buying a seat for a plan set to end turns its renewal on again; filling a paid one lets it end.
  return {
    seatedAfter, buysSeat, renewsPlan: buysSeat && seats.billingActions?.cancellationScheduled === true,
    ...(buysSeat && seats.nextSeatPurchase ? { purchaseShown: seats.nextSeatPurchase } : {}),
  };
}
