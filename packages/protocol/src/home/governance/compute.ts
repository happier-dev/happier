import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { TeamRefInputV1Schema } from '../../teams/team.js';
import { TeamErrorV1Schema } from '../../teams/errors.js';
import { HomeGovernanceErrorV1Schema } from './errors.js';
import { BrokerJobV1Schema, SignedBrokerWithdrawalV1Schema } from '../../broker/brokerJobV1.js';
import { AccountDisplayProfileV1Schema } from '../../account/accountDisplayProfileV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { BillingCapabilitiesV1Schema, ManagedRecoveryHintV1Schema } from '../../machines/managed/managedResourceDependencyV1.js';
import { HomeComputeAccessV1Schema, HomeComputeProviderV1Schema, HomeComputeProviderUpdateV1Schema, HomeComputeSizeV1Schema } from '../../machines/managed/homeComputeV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { HOME_ACCOUNT_PAGE_CURSOR_MAX_LENGTH_V1, HOME_ACCOUNT_PAGE_LIMIT_MAX_V1 } from './accounts.js';

const revision = () => z.int().check(z.minimum(0));
const contributionRef = () => HomeComputeProviderV1Schema.shape.provider;
const text = () => z.string().check(z.minLength(1));
const count = () => z.int().check(z.minimum(0));
const cursor = () => z.string().check(z.minLength(1), z.maxLength(HOME_ACCOUNT_PAGE_CURSOR_MAX_LENGTH_V1));
/** The provider's key as its sign-in form asks for it: the secret, and what else the form needs (a team, a project). */
const credentialShape = () => ({ key: text(), configuration: z.optional(z.record(z.string(), z.string())) });

/** Older Apps decode admin responses with strict schemas. Emit policy fields only on an explicit opt-in. */
const providerPolicyRead = () => ({
  includeProviderPolicy: z.optional(z.literal(true)),
  includeOperatorDetails: z.optional(z.literal(true)),
  includePayerSpendLimits: z.optional(z.literal(true)),
});

const ComputeProviderChoiceV1Schema = lazyZodSchema(() => z.strictObject({
  provider: contributionRef(),
  name: text(),
  /** The sign-in whose form and brand the App shows for this provider's key. */
  service: contributionRef(),
  sizes: z.optional(z.array(HomeComputeSizeV1Schema)),
}));

const amount = () => z.number().check(z.minimum(0));
export const ComputePayerSpendLimitsV1Schema = lazyZodSchema(() => z.strictObject({
  dailySpendUsd: z.optional(amount()),
  monthlySpendUsd: z.optional(amount()),
}));
export type ComputePayerSpendLimitsV1 = z.infer<typeof ComputePayerSpendLimitsV1Schema>;

const payerSpendChanges = () => ({
  dailySpendUsd: z.optional(z.nullable(amount())),
  monthlySpendUsd: z.optional(z.nullable(amount())),
});

const hasPayerSpendChange = (input: { dailySpendUsd?: number | null; monthlySpendUsd?: number | null }) =>
  input.dailySpendUsd !== undefined || input.monthlySpendUsd !== undefined;

/** What the operator of a Home sees of its compute providers. A key never leaves the server; `hasKey` says that one is there. */
export const HomeComputeReadV1Schema = lazyZodSchema(() => z.strictObject({
  revision: revision(),
  /** The deployment sets a compute setting, so nothing here can be changed. */
  isDeploymentLocked: z.boolean(),
  brokerRequired: z.optional(z.literal(true)),
  dailySpendUsd: z.optional(amount()),
  payerSpendLimits: z.optional(ComputePayerSpendLimitsV1Schema),
  /** In start order. */
  providers: z.array(z.strictObject({
    entry: HomeComputeProviderV1Schema,
    /** Absent when this Home no longer ships the provider. */
    name: z.optional(text()),
    service: z.optional(contributionRef()),
    hasKey: z.boolean(),
    running: count(),
    stopped: count(),
    /** Hours computers were on this UTC month, counted as the standard size. Its cost is this times the entry's rate. */
    standardHoursThisMonth: z.number().check(z.minimum(0)),
    /** `code` is the provider's own reason for the refusal. The person who asked only learns that no provider could start it. */
    lastStart: z.optional(z.strictObject({ result: z.enum(['started', 'failed']), at: count(), code: z.optional(text()) })),
  })),
  /** Indexed by installation id. Present on requested reads and mutation responses, including an empty installation list. */
  operatorDetails: z.optional(z.record(text(), z.strictObject({
    /** Estimates from the configured standard-hour rate and the hosted size multipliers. */
    sizeRates: z.array(z.strictObject({ size: HomeComputeSizeV1Schema, estimatedHourUsd: z.number().check(z.minimum(0)) })),
    /** Provider terms for parked compute and any declared storage charges. */
    billing: z.optional(BillingCapabilitiesV1Schema),
    /** Retained terminal leases for this installation. Earlier fallback attempts may have moved to another provider. */
    failedLeaseCount: count(),
  }))),
  /** Providers this Home can be connected to. */
  choices: z.array(ComputeProviderChoiceV1Schema),
  access: HomeComputeAccessV1Schema,
  /** On a Home with plans, plans and their hours decide who can start a computer. */
  plansDecide: z.boolean(),
}));
export type HomeComputeReadV1 = z.infer<typeof HomeComputeReadV1Schema>;

const computeProviders = () => z.array(HomeComputeProviderUpdateV1Schema);

export const HomeComputeGetInputV1Schema = lazyZodSchema(() => z.strictObject(providerPolicyRead()));

/** Update the Home’s payer spending limits or the whole provider list in its new order. */
export const HomeComputeProvidersSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...providerPolicyRead(),
  expectedRevision: revision(),
  providers: z.optional(computeProviders()),
  ...payerSpendChanges(),
}).check(z.refine(input => input.providers !== undefined || hasPayerSpendChange(input))));
export type HomeComputeProvidersSetInputV1 = z.infer<typeof HomeComputeProvidersSetInputV1Schema>;

const connectFields = () => ({
  ...providerPolicyRead(),
  expectedRevision: revision(),
  provider: contributionRef(),
});
export const HomeComputeProviderConnectInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...connectFields(), ...credentialShape() }),
  z.strictObject({ ...connectFields(), brokerJob: BrokerJobV1Schema }),
]));
export type HomeComputeProviderConnectInputV1 = z.infer<typeof HomeComputeProviderConnectInputV1Schema>;

const replaceKeyFields = () => ({
  ...providerPolicyRead(),
  expectedRevision: revision(),
  providerId: text(),
});
export const HomeComputeProviderKeyReplaceInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...replaceKeyFields(), ...credentialShape() }),
  z.strictObject({ ...replaceKeyFields(), brokerJob: BrokerJobV1Schema }),
]));
export type HomeComputeProviderKeyReplaceInputV1 = z.infer<typeof HomeComputeProviderKeyReplaceInputV1Schema>;

export const HomeComputeProviderRemoveInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...providerPolicyRead(),
  expectedRevision: revision(),
  providerId: text(),
  withdrawal: z.optional(SignedBrokerWithdrawalV1Schema),
  abandonment: z.optional(BrokerJobV1Schema),
  removeWithoutBrokerWithdrawal: z.optional(z.literal(true)),
}));
export type HomeComputeProviderRemoveInputV1 = z.infer<typeof HomeComputeProviderRemoveInputV1Schema>;

const teamScope = () => ({ teamId: TeamRefInputV1Schema.shape.teamId });
export const TeamComputeErrorV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.union([TeamErrorV1Schema, HomeGovernanceErrorV1Schema])));
const teamProviderPolicyRead = () => ({ ...providerPolicyRead(), includeMemberOverrides: z.optional(z.literal(true)) });
export const TeamComputeGetInputV1Schema = lazyZodSchema(() => z.strictObject({ ...teamScope(), ...teamProviderPolicyRead() }));
const standardHoursPerMemberPerMonth = () => z.nullable(z.number().check(z.minimum(0)));
export const TeamComputeMemberOverridesV1Schema = lazyZodSchema(() => z.record(text(), standardHoursPerMemberPerMonth()));
export const TeamComputeMemberLimitV1Schema = lazyZodSchema(() => z.strictObject({
  revision: revision(),
  standardHoursPerMemberPerMonth: standardHoursPerMemberPerMonth(),
}));
export type TeamComputeMemberLimitV1 = z.infer<typeof TeamComputeMemberLimitV1Schema>;

export const TeamComputeProvidersSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...teamProviderPolicyRead(),
  ...teamScope(),
  expectedRevision: revision(),
  providers: z.optional(computeProviders()),
  memberLimit: z.optional(z.union([
    z.strictObject({ expectedRevision: revision(), standardHoursPerMemberPerMonth: standardHoursPerMemberPerMonth() }),
    z.strictObject({
      expectedRevision: revision(),
      payerSpendLimits: z.strictObject(payerSpendChanges()).check(z.refine(hasPayerSpendChange)),
    }),
    z.strictObject({
      expectedRevision: revision(),
      memberOverride: z.strictObject({
        accountId: text(),
        standardHoursPerMonth: z.optional(standardHoursPerMemberPerMonth()),
      }),
    }),
  ])),
}).check(z.refine(input => input.providers !== undefined || input.memberLimit !== undefined)));
export type TeamComputeProvidersSetInputV1 = z.infer<typeof TeamComputeProvidersSetInputV1Schema>;
export const TeamComputeProviderConnectInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...connectFields(), ...teamProviderPolicyRead(), ...credentialShape(), ...teamScope() }),
  z.strictObject({ ...connectFields(), ...teamProviderPolicyRead(), brokerJob: BrokerJobV1Schema, ...teamScope() }),
]));
export const TeamComputeProviderKeyReplaceInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...replaceKeyFields(), ...teamProviderPolicyRead(), ...credentialShape(), ...teamScope() }),
  z.strictObject({ ...replaceKeyFields(), ...teamProviderPolicyRead(), brokerJob: BrokerJobV1Schema, ...teamScope() }),
]));
export const TeamComputeProviderRemoveInputV1Schema = lazyZodSchema(() => z.extend(z.omit(HomeComputeProviderRemoveInputV1Schema, {
  abandonment: true,
}), { ...teamScope(), ...teamProviderPolicyRead() }));
export type TeamComputeProviderRemoveInputV1 = z.infer<typeof TeamComputeProviderRemoveInputV1Schema>;
export const INVALID_COMPUTE_PROVIDER_ENTRY = 'invalid_compute_provider_entry';
export const TeamComputeReadV1Schema = lazyZodSchema(() => z.extend(z.omit(HomeComputeReadV1Schema, { access: true, plansDecide: true }), {
  memberLimit: TeamComputeMemberLimitV1Schema,
  memberOverrides: z.optional(TeamComputeMemberOverridesV1Schema),
  invalidProviders: z.optional(z.array(z.strictObject({ id: text(), code: z.literal(INVALID_COMPUTE_PROVIDER_ENTRY) }))),
}));
export type TeamComputeReadV1 = z.infer<typeof TeamComputeReadV1Schema>;

export const HomeComputeAccessSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...providerPolicyRead(),
  expectedRevision: revision(),
  access: HomeComputeAccessV1Schema,
}));
export type HomeComputeAccessSetInputV1 = z.infer<typeof HomeComputeAccessSetInputV1Schema>;

/** The computers that are on, one page at a time. */
export const HomeComputeMachinesListInputV1Schema = lazyZodSchema(() => z.strictObject({
  includeRecovery: z.optional(z.literal(true)),
  includeInventory: z.optional(z.literal(true)),
  includeInventoryDeleteStatus: z.optional(z.literal(true)),
  cursor: z.optional(z.nullable(cursor())),
  limit: z.optional(z.int().check(z.minimum(1), z.maximum(HOME_ACCOUNT_PAGE_LIMIT_MAX_V1))),
}));
export type HomeComputeMachinesListInputV1 = z.infer<typeof HomeComputeMachinesListInputV1Schema>;
const HomeComputeMachineV1Schema = lazyZodSchema(() => z.strictObject({
  managedId: text(),
  accountId: text(),
  profile: AccountDisplayProfileV1Schema,
  teamName: z.optional(text()),
  providerId: text(),
  size: HomeComputeSizeV1Schema,
  status: z.enum(['starting', 'running', 'stopping', 'deleting']),
  canStop: z.boolean(),
  recovery: z.optional(ManagedRecoveryHintV1Schema),
  since: count(),
}));
export const HomeComputeInventoryItemV1Schema = lazyZodSchema(() => z.strictObject({
  nativeId: text(), managedId: text(),
  deletion: z.optional(z.enum(['pending', 'native_delete_blocked'])),
}));
export const HomeComputeConnectionInventoryV1Schema = lazyZodSchema(() => z.strictObject({
  providerId: text(),
  status: z.enum(['pending', 'checked', 'unavailable']),
  lastCheckedAt: z.nullable(count()),
  items: z.array(HomeComputeInventoryItemV1Schema),
}));
export type HomeComputeConnectionInventoryV1 = z.infer<typeof HomeComputeConnectionInventoryV1Schema>;

export const HomeComputeMachinesListResultV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(HomeComputeMachineV1Schema),
  inventory: z.optional(z.array(HomeComputeConnectionInventoryV1Schema)),
  nextCursor: z.nullable(cursor()),
}));
export type HomeComputeMachinesListResultV1 = z.infer<typeof HomeComputeMachinesListResultV1Schema>;
export type HomeComputeMachineV1 = HomeComputeMachinesListResultV1['items'][number];

export const HomeComputeMachineStopInputV1Schema = lazyZodSchema(() => z.strictObject({ managedId: text() }));
export const HomeComputeMachineStopResultV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true) }));

export const TeamComputeMachinesListInputV1Schema = lazyZodSchema(() => z.extend(HomeComputeMachinesListInputV1Schema, teamScope()));
export const TeamComputeMachinesListResultV1Schema = lazyZodSchema(() => z.extend(HomeComputeMachinesListResultV1Schema, {
  items: z.array(z.extend(z.omit(HomeComputeMachineV1Schema, { teamName: true }), {
    status: z.enum([...HomeComputeMachineV1Schema.shape.status.options, 'stopped']),
    standardHoursThisMonth: z.number().check(z.minimum(0)),
    estimatedCostUsd: z.optional(z.number().check(z.minimum(0))),
  })),
}));
export type TeamComputeMachinesListResultV1 = z.infer<typeof TeamComputeMachinesListResultV1Schema>;
export const TeamComputeMachineStopInputV1Schema = lazyZodSchema(() => z.extend(HomeComputeMachineStopInputV1Schema, teamScope()));
export const TeamComputeMachineDeleteInputV1Schema = lazyZodSchema(() => z.extend(TeamComputeMachineStopInputV1Schema, {
  reviewedDependencies: z.literal(true),
}));
