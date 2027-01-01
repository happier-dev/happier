import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { lazyDefinition } from '../../lazyZodSchema.js';
import * as z from '../../zodRuntimePolicy.js';
import { BrokerPersonPermissionEnrollmentV1Schema } from '../../broker/brokerPermissionV1.js';
import { BrokerPermissionPublicKeyV1Schema, BrokerPermissionRefV1Schema } from '../../broker/brokerPermissionReferenceV1.js';
import { TeamIdSchema } from '../../teams/membership.js';
import { HOSTED_COMPUTE_SIZES } from '../../plans/hostedComputeSizes.js';
import { SignedBrokerEntryV1Schema, BrokerEntrySuccessV1Schema, BrokerSealedSecretV1Schema } from '../../broker/brokerJobV1.js';

export type HomeComputeSizeV1 = keyof typeof HOSTED_COMPUTE_SIZES;
export const HomeComputeSizeV1Schema = z.enum(Object.keys(HOSTED_COMPUTE_SIZES) as [HomeComputeSizeV1, ...HomeComputeSizeV1[]]);

/** The clear funding choice for a computer supplied by the Home. */
export const HomeComputerFundingV1Schema = lazyDefinition(() => z.strictObject({
  kind: z.literal('home'),
  size: HomeComputeSizeV1Schema,
  teamId: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));

const count = () => z.int().check(z.positive());
const amount = () => z.number().check(z.nonnegative());

/**
 * `draining` makes no new computers; the ones it has keep working and start again.
 * `paused` also starts none of its stopped computers. Running ones finish in both.
 */
export const HomeComputeProviderStateV1Schema = z.enum(['active', 'draining', 'paused']);

const providerId = () => z.string().check(z.regex(/^[a-z0-9][a-z0-9-]{0,63}$/));
const providerEntry = () => z.strictObject({
  id: providerId(),
  provider: z.strictObject({ pluginId: z.string().check(z.minLength(1)), localId: z.string().check(z.minLength(1)) }),
  state: HomeComputeProviderStateV1Schema,
  /** Most computers that are on at the same time. */
  machinesAtOnce: z.optional(count()),
  /** Most this Home spends here in one UTC month. Needs a rate. */
  monthlySpendUsd: z.optional(amount()),
  /** What one standard hour (4 vCPU, 8 GiB) costs this Home. Without it the cost is not tracked. */
  standardHourUsd: z.optional(amount()),
});
const spendNeedsRate = () => z.refine<{ monthlySpendUsd?: number; standardHourUsd?: number }>(entry =>
  entry.monthlySpendUsd === undefined || entry.standardHourUsd !== undefined,
  { message: 'A spending limit requires the rate of a standard hour.' });

const providerPolicy = () => z.extend(providerEntry(), {
  allowedSizes: z.optional(z.array(HomeComputeSizeV1Schema)),
});

export const BrokerHomeComputeCredentialV1Schema = lazyDefinition(() => z.strictObject({
  signedEntry: SignedBrokerEntryV1Schema,
  entryDigest: BrokerEntrySuccessV1Schema.shape.entryDigest,
  withdrawn: z.optional(z.literal(true)),
}));

export const BrokerHomeComputeTermsV1Schema = lazyDefinition(() => z.strictObject({
  authority: z.enum(['operator', 'team']),
  provider: providerPolicy().check(spendNeedsRate()),
  presetLaunches: z.optional(z.array(z.strictObject({
    size: HomeComputeSizeV1Schema,
    digest: BrokerEntrySuccessV1Schema.shape.entryDigest,
  }))),
  allowedRegions: z.optional(z.array(z.string().check(z.minLength(1)))),
  maxRunMs: z.optional(count()),
  maxStorageMs: z.optional(count()),
}));

/** An owner can price exact preset choices without a bundled provider size mapping. */
export function allowsBrokerRentalPresetLaunchV1(
  terms: z.output<typeof BrokerHomeComputeTermsV1Schema>,
  size: HomeComputeSizeV1,
  input: Readonly<{ ownsEntry: boolean; digest?: string }>,
): boolean {
  return (!terms.provider.allowedSizes?.length || terms.provider.allowedSizes.includes(size))
    && ((input.ownsEntry && terms.authority !== 'team')
      || terms.presetLaunches?.some(launch => launch.size === size
        && (input.digest === undefined || launch.digest === input.digest)) === true);
}

const teamStartPermissions = () => z.array(BrokerPersonPermissionEnrollmentV1Schema).check(z.refine(
  permissions => permissions.every(({ permission }) => permission.computerStart === true)));

export const TEAM_COMPUTE_START_PERMISSIONS_PATH_V1 = '/v1/teams/compute/providers/start-permissions';
export const TEAM_COMPUTE_START_PERMISSIONS_PREPARE_PATH_V1 = `${TEAM_COMPUTE_START_PERMISSIONS_PATH_V1}/prepare`;
const teamComputeStartPermissionsTarget = () => z.strictObject({
  teamId: TeamIdSchema,
  providerId: providerId(),
});
export const TeamComputeStartPermissionPrepareInputV1Schema = lazyDefinition(() => z.extend(teamComputeStartPermissionsTarget(), {
  ownerSigningPublicKey: z.optional(BrokerPermissionPublicKeyV1Schema),
}));
export const TeamComputeStartPermissionPreparationV1Schema = lazyDefinition(() => z.strictObject({
  recipients: z.array(z.strictObject({
    accountId: z.string().check(z.minLength(1)),
    signingPublicKey: BrokerPermissionPublicKeyV1Schema,
    previousPermission: z.optional(BrokerPermissionRefV1Schema),
    previousSigningPublicKey: z.optional(BrokerPermissionPublicKeyV1Schema),
    current: z.optional(BrokerPermissionRefV1Schema),
  })),
}));
export const TeamComputeStartPermissionsInputV1Schema = lazyDefinition(() => z.extend(teamComputeStartPermissionsTarget(), {
  entryDigest: BrokerEntrySuccessV1Schema.shape.entryDigest,
  permissions: teamStartPermissions(),
}));
export const TeamComputeStartPermissionsResultV1Schema = lazyDefinition(() => z.strictObject({ ok: z.literal(true) }));

export const BrokerHomeComputeSaveV1Schema = lazyDefinition(() => z.strictObject({
  kind: z.literal('rental-entry-save'),
  enrollment: z.extend(SignedBrokerEntryV1Schema, { sealedSecret: BrokerSealedSecretV1Schema }),
  previousEntryDigest: z.optional(BrokerEntrySuccessV1Schema.shape.entryDigest),
  teamStartPermissions: z.optional(teamStartPermissions()),
}));

/** One provider account this Home makes computers with. Its key is never part of it. */
export const HomeComputeProviderV1Schema = lazyDefinition(() => z.extend(providerPolicy(), {
  broker: z.optional(BrokerHomeComputeCredentialV1Schema),
}).check(spendNeedsRate()));

export const TeamComputePermissionSourceV1Schema = lazyDefinition(() => z.strictObject({
  teamId: TeamIdSchema,
  entry: HomeComputeProviderV1Schema,
}));

/** Admin writes validate size IDs against the connected provider and return a typed refusal. */
export const HomeComputeProviderUpdateV1Schema = lazyDefinition(() => z.extend(providerEntry(), {
  allowedSizes: z.optional(z.array(z.string().check(z.minLength(1)))),
}).check(spendNeedsRate()));

export type HomeComputeProviderV1 = Readonly<z.infer<typeof HomeComputeProviderV1Schema>>;

export function isComputeProviderPaused(entry: Pick<HomeComputeProviderV1, 'state'> | null | undefined): boolean {
  return entry?.state === 'paused';
}

/** In start order. */
export const HomeComputeProvidersV1Schema = lazyDefinition(() => z.array(HomeComputeProviderV1Schema).check(
  z.refine(entries => new Set(entries.map(entry => entry.id)).size === entries.length, { message: 'Compute provider ids must be unique.' })));

/** Entry id to its key: a token, or the provider's JSON credential. */
export const HomeComputeProviderKeysV1Schema = lazyDefinition(() => z.record(z.string(), z.string().check(z.minLength(1))));

/** For a Home without plans. With plans, the plan and its hours decide. */
export const HomeComputeAccessV1Schema = lazyDefinition(() => z.strictObject({
  who: z.enum(['everyone', 'nobody', 'selected']),
  /** In selected mode, missing lists are empty. A named Account or a seated member of a named Team can start. */
  accountIds: z.optional(z.array(z.string().check(z.minLength(1)))),
  teamIds: z.optional(z.array(z.string().check(z.minLength(1)))),
  machinesAtOncePerPerson: z.optional(count()),
  standardHoursPerPersonPerMonth: z.optional(count()),
}));
export type HomeComputeAccessV1 = Readonly<z.infer<typeof HomeComputeAccessV1Schema>>;

export const CLOUD_COMPUTER_OFFER_PATH_V1 = '/v1/machines/managed/cloud-computers';
/** Request only for a direct start. Broker consumers use the Home-provider offer. */
export const DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1 = `${CLOUD_COMPUTER_OFFER_PATH_V1}?funding=direct`;
// Old clients parse a strict offer. Only a client that asks receives the readiness field.
export const DIRECT_CLOUD_COMPUTER_START_OFFER_PATH_V1 = `${DIRECT_CLOUD_COMPUTER_OFFER_PATH_V1}&encryptedStartReadiness=1`;
export const BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1 = `${DIRECT_CLOUD_COMPUTER_START_OFFER_PATH_V1}&brokerRentalOffer=1`;
const millicredits = () => z.nullable(z.int().check(z.nonnegative()));
/** The cloud computers this Home provides, and what a person has to pay for one; no sources when there are none. The start decides, also whether their Account can have one. */
export const CloudComputerOfferV1Schema = createAnswerReadSchema(lazyDefinition(() => z.strictObject({
  sizes: z.array(HomeComputeSizeV1Schema),
  /** Size policy refusals for this Account's funding choices. Only sent when requested. */
  sizePolicyRefusals: z.optional(z.array(z.strictObject({
    size: HomeComputeSizeV1Schema,
    teamId: z.optional(z.string()),
    code: z.enum(['home_compute_policy_excluded', 'team_compute_policy_excluded']),
  }))),
  /** Paid Teams the requester is a guest of. Only sent when requested. */
  teamFundingRefusals: z.optional(z.array(z.strictObject({
    team: z.strictObject({ id: z.string(), name: z.string() }),
    code: z.enum(['team_seat_required', 'concurrent_computer_limit_reached', 'spend_limit_reached']),
  }))),
  /** Funding for the requester's selected existing computer, when it has a Team payer. */
  existingTeamFunding: z.optional(z.enum(['provider', 'usedUp', 'gone'])),
  /** A paused Home provider blocks this computer's Start. Only sent when requested. */
  existingStartRefusal: z.optional(z.literal('acquisition_disabled')),
  /** Missing on older Homes. Only an explicit true allows an encrypted start. */
  encryptedStartReady: z.optional(z.boolean()),
  /** Presented Home-provider order. Older clients opt out of this projection. */
  providers: z.optional(z.array(z.strictObject({
    providerId: providerEntry().shape.id,
    /** Sizes this entry can start, when projected by the Home. */
    sizes: z.optional(z.array(HomeComputeSizeV1Schema)),
    /** Sizes that use an explicit preset instead of a bundled launch mapping. */
    presetSizes: z.optional(z.array(HomeComputeSizeV1Schema)),
    entryDigest: z.optional(BrokerEntrySuccessV1Schema.shape.entryDigest),
    signedTerms: z.optional(SignedBrokerEntryV1Schema),
  }))),
  /** What can pay for one. Each has its own hours; those of one never stand in for another's. */
  sources: z.array(z.strictObject({
    /** Without a Team, the person's own hours. */
    team: z.optional(z.strictObject({ id: z.string(), name: z.string() })),
    /** Sizes the Team's own providers can start directly. Empty when only the member's hours prevent a Team-provider start. */
    directTeamProviderSizes: z.optional(z.array(HomeComputeSizeV1Schema)),
    /** This month's standard hours in thousandths; null where they are not counted. */
    includedMillicredits: millicredits(),
    availableMillicredits: millicredits(),
    /** Of the available ones, those added on top of the month's; left out where there are none. */
    purchasedMillicredits: z.optional(z.int().check(z.nonnegative())),
  })),
})));
export type CloudComputerOfferV1 = Readonly<z.infer<typeof CloudComputerOfferV1Schema>>;
