import { z } from '../zodRuntimePolicy.js';

import { lazyZodSchema } from '../lazyZodSchema.js';

/**
 * A supporter code: 128 random bits as 32 lowercase hex characters.
 *
 * It is the bearer that carries a purchase made from a server Happier Cloud cannot see
 * (Polar `reference_id`, RevenueCat `appUserID`). It never appears in a URL or in
 * `account.plan.get`; requests carry it in the body only.
 */
export const SupporterCodeV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^[0-9a-f]{32}$/)));

/**
 * How the supporter record was earned. `plan` = a paid plan, which includes the Supporter pack.
 */
export const SupporterKindV1Schema = lazyZodSchema(() => z.enum([
  'supporter_once',
  'supporter_monthly',
  'plan',
  'github_sponsor',
]));
export type SupporterKindV1 = z.infer<typeof SupporterKindV1Schema>;

export function isSupporterPurchaseKind(kind: SupporterKindV1 | null): boolean {
  return kind === 'supporter_once' || kind === 'supporter_monthly';
}

export const SUPPORTER_ASKS_PATH_V1 = '/v1/account/asks';
export const SUPPORTER_ASK_CLOSE_PATH_V1 = `${SUPPORTER_ASKS_PATH_V1}/close`;
export const SupporterAskKindV1Schema = lazyZodSchema(() => z.enum(['star', 'supporter_prompt']));
export const SupporterAskDueV1Schema = lazyZodSchema(() => z.object({
    due: z.nullable(SupporterAskKindV1Schema),
    starClosed: z.optional(z.boolean()),
}));
export const SupporterAskCloseInputV1Schema = lazyZodSchema(() => z.strictObject({ ask: SupporterAskKindV1Schema }));
export const SupporterAskCloseResultV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true) }));

export const SUPPORTERS_WALL_URL = 'https://stats.happier.dev/supporters.json';
export const SUPPORTER_CREDITS_PATH_V1 = '/v1/account/supporter/credits';
export const SUPPORTER_PROFILE_PATH_V1 = '/v1/account/supporter/profile';

export const SupporterProfileActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  publicName: z.optional(z.nullable(z.string().check(z.trim(), z.minLength(1)))),
  publicLink: z.optional(z.nullable(z.url().check(z.startsWith('https://')))),
  label: z.optional(z.boolean()),
}));
export const SupporterProfileUpdateResultV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true) }));
export const SupporterProfileActionRefusalV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.enum(['not_a_supporter', 'github_link_required', 'supporter_profile_unavailable', 'outcome_unknown']),
}));
export const SupporterCreditsUnavailableV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.literal('supporter_credits_unavailable'),
}));

/** The anonymous supporters.json wall. Only numbers, opted-in names and tenure are public. */
export const SupportersWallV1Schema = lazyZodSchema(() => z.object({
  schemaVersion: z.int(),
  generatedAt: z.union([z.string(), z.number()]),
  total: z.int().check(z.nonnegative()),
  entries: z.array(z.object({
    number: z.int(),
    name: z.optional(z.nullable(z.string())),
    since: z.optional(z.union([z.string(), z.number()])),
  })),
}));
export type SupportersWallV1 = z.infer<typeof SupportersWallV1Schema>;

export function projectSupporterCreditsResult(wall: SupportersWallV1) {
  return {
    ...wall,
    supporters: wall.entries.flatMap(({ number, name }) => (name ? [{ name, number }] : [])),
  };
}

export const SupporterCreditsResultV1Schema = lazyZodSchema(() => z.pipe(
  z.transform((value: unknown) => {
    // Released 0.2 App peers returned the wall directly. Earlier 0.3 peers only returned supporters.
    if (typeof value !== 'object' || value === null || 'supporters' in value) return value;
    const wall = SupportersWallV1Schema.safeParse(value);
    return wall.success ? projectSupporterCreditsResult(wall.data) : value;
  }),
  z.extend(z.partial(SupportersWallV1Schema), {
    supporters: z.array(z.object({
      name: z.string().check(z.minLength(1)),
      link: z.optional(z.url()),
      number: z.optional(z.int()),
    })),
  }),
));

export const SUPPORTER_RING_PATH_V1 = '/v1/account/supporter/ring';
export const SupporterRingSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  visible: z.boolean(),
  includePublicProfile: z.optional(z.boolean()),
}));
export const SupporterRingSetResultV1Schema = lazyZodSchema(() => z.strictObject({
  visible: z.boolean(),
  hasPublishedPublicProfile: z.optional(z.boolean()),
}));
export const SupporterRingSetRefusalV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.literal('not_a_supporter'),
}));

/** A merged-pull-request grant with its own permanent number and ISO 8601 grant date. */
export const ContributorPassV1Schema = lazyZodSchema(() => z.object({
  number: z.int().check(z.positive()),
  since: z.iso.datetime(),
}));
export type ContributorPassV1 = z.infer<typeof ContributorPassV1Schema>;

/** Public facts about a supporter record. `number` null = pending (code minted, nothing paid yet). */
export const SupporterRecordFactsV1Schema = lazyZodSchema(() => z.object({
  number: z.nullable(z.int().check(z.minimum(1))),
  kind: z.nullable(SupporterKindV1Schema),
  grantedAt: z.nullable(z.int()),
  recurringActive: z.boolean(),
  recurringSince: z.optional(z.nullable(z.int())),
  revokedAt: z.nullable(z.int()),
  /** The Contributor pass claimed with this code. A 0.2 Cloud sends `true` for an old grant without its own number: nothing to import. */
  contributor: z.optional(z.pipe(
    z.transform((value: unknown) => value === true ? undefined : value),
    z.optional(z.nullable(ContributorPassV1Schema)),
  )),
}));
export type SupporterRecordFactsV1 = z.infer<typeof SupporterRecordFactsV1Schema>;

/** Result of reading the stored code and applying its purchase facts to this Account. */
export const SupporterCodeStatusV1Schema = lazyZodSchema(() => z.enum(['pending', 'applied', 'revoked']));
export type SupporterCodeStatusV1 = z.infer<typeof SupporterCodeStatusV1Schema>;

/** Completed UTC calendar months, with the anniversary clamped in shorter months. */
export function countSupporterMonths(recurringSinceMs: number, nowMs: number): number {
  if (nowMs <= recurringSinceMs) return 0;
  const start = new Date(recurringSinceMs);
  const now = new Date(nowMs);
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const months = (year - start.getUTCFullYear()) * 12 + month - start.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(start.getUTCDate(), lastDay);
  const anniversary = Date.UTC(year, month, day, start.getUTCHours(), start.getUTCMinutes(),
    start.getUTCSeconds(), start.getUTCMilliseconds());
  return Math.max(0, months - Number(nowMs < anniversary));
}

// Absent on servers that predate the Cloud supporter profile or do not own it.
const supporterProfileReadShape = () => ({
  publicName: z.optional(z.nullable(z.string())),
  publicLink: z.optional(z.nullable(z.string())),
  githubLogin: z.optional(z.nullable(z.string())),
});

/** `POST /v1/supporter/lookup` (Happier Cloud, public, code in the body). */
export const SupporterLookupRequestV1Schema = lazyZodSchema(() => z.strictObject({ code: SupporterCodeV1Schema }));
export const SupporterLookupResponseV1Schema = lazyZodSchema(() => z.extend(SupporterRecordFactsV1Schema, supporterProfileReadShape()));

/** `GET /v1/account/supporter`: the session's own record, including its code. Not an Action. */
export const AccountSupporterResponseV1Schema = lazyZodSchema(() => z.object({
  record: z.nullable(z.extend(SupporterRecordFactsV1Schema, { code: SupporterCodeV1Schema, ...supporterProfileReadShape() })),
}));
export type AccountSupporterResponseV1 = z.infer<typeof AccountSupporterResponseV1Schema>;

/**
 * `PUT /v1/account/supporter` (self-hosted only; refused where billing is configured).
 *
 * The app writes a freshly minted code (facts omitted = pending), then the facts it read from
 * Happier Cloud's lookup for that code.
 */
export const AccountSupporterPutRequestV1Schema = lazyZodSchema(() => z.strictObject({
  code: SupporterCodeV1Schema,
  facts: z.optional(SupporterRecordFactsV1Schema),
}));
export type AccountSupporterPutRequestV1 = z.infer<typeof AccountSupporterPutRequestV1Schema>;
