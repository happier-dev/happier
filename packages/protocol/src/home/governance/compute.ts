import { AccountDisplayProfileV1Schema } from '../../account/accountDisplayProfileV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { HomeComputeAccessV1Schema, HomeComputeProviderV1Schema, HomeComputeSizeV1Schema } from '../../machines/managed/homeComputeV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { HOME_ACCOUNT_PAGE_CURSOR_MAX_LENGTH_V1, HOME_ACCOUNT_PAGE_LIMIT_MAX_V1 } from './accounts.js';

const revision = () => z.int().check(z.minimum(0));
const contributionRef = () => HomeComputeProviderV1Schema.shape.provider;
const text = () => z.string().check(z.minLength(1));
const count = () => z.int().check(z.minimum(0));
const cursor = () => z.string().check(z.minLength(1), z.maxLength(HOME_ACCOUNT_PAGE_CURSOR_MAX_LENGTH_V1));
/** The provider's key as its sign-in form asks for it: the secret, and what else the form needs (a team, a project). */
const credentialShape = () => ({ key: text(), configuration: z.optional(z.record(z.string(), z.string())) });

const ComputeProviderChoiceV1Schema = lazyZodSchema(() => z.strictObject({
  provider: contributionRef(),
  name: text(),
  /** The sign-in whose form and brand the App shows for this provider's key. */
  service: contributionRef(),
}));

/** What the operator of a Home sees of its compute providers. A key never leaves the server; `hasKey` says that one is there. */
export const HomeComputeReadV1Schema = lazyZodSchema(() => z.strictObject({
  revision: revision(),
  /** The deployment sets a compute setting, so nothing here can be changed. */
  isDeploymentLocked: z.boolean(),
  dailySpendUsd: z.optional(z.number().check(z.minimum(0))),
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
  /** Providers this Home can be connected to. */
  choices: z.array(ComputeProviderChoiceV1Schema),
  access: HomeComputeAccessV1Schema,
  /** On a Home with plans, plans and their hours decide who can start a computer. */
  plansDecide: z.boolean(),
}));
export type HomeComputeReadV1 = z.infer<typeof HomeComputeReadV1Schema>;

export const HomeComputeGetInputV1Schema = lazyZodSchema(() => z.strictObject({}));

/** Update the Home's daily spending limit or the whole provider list in its new order. */
export const HomeComputeProvidersSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  expectedRevision: revision(),
  providers: z.optional(z.array(HomeComputeProviderV1Schema)),
  dailySpendUsd: z.optional(z.nullable(z.number().check(z.minimum(0)))),
}).check(z.refine(input => input.providers !== undefined || input.dailySpendUsd !== undefined)));
export type HomeComputeProvidersSetInputV1 = z.infer<typeof HomeComputeProvidersSetInputV1Schema>;

export const HomeComputeProviderConnectInputV1Schema = lazyZodSchema(() => z.strictObject({
  expectedRevision: revision(),
  provider: contributionRef(),
  ...credentialShape(),
}));
export type HomeComputeProviderConnectInputV1 = z.infer<typeof HomeComputeProviderConnectInputV1Schema>;

export const HomeComputeProviderKeyReplaceInputV1Schema = lazyZodSchema(() => z.strictObject({
  expectedRevision: revision(),
  providerId: text(),
  ...credentialShape(),
}));
export type HomeComputeProviderKeyReplaceInputV1 = z.infer<typeof HomeComputeProviderKeyReplaceInputV1Schema>;

export const HomeComputeProviderRemoveInputV1Schema = lazyZodSchema(() => z.strictObject({
  expectedRevision: revision(),
  providerId: text(),
}));
export type HomeComputeProviderRemoveInputV1 = z.infer<typeof HomeComputeProviderRemoveInputV1Schema>;

export const HomeComputeAccessSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  expectedRevision: revision(),
  access: HomeComputeAccessV1Schema,
}));
export type HomeComputeAccessSetInputV1 = z.infer<typeof HomeComputeAccessSetInputV1Schema>;

/** The computers that are on, one page at a time. */
export const HomeComputeMachinesListInputV1Schema = lazyZodSchema(() => z.strictObject({
  cursor: z.optional(z.nullable(cursor())),
  limit: z.optional(z.int().check(z.minimum(1), z.maximum(HOME_ACCOUNT_PAGE_LIMIT_MAX_V1))),
}));
export type HomeComputeMachinesListInputV1 = z.infer<typeof HomeComputeMachinesListInputV1Schema>;
export const HomeComputeMachinesListResultV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(z.strictObject({
    managedId: text(),
    accountId: text(),
    profile: AccountDisplayProfileV1Schema,
    teamName: z.optional(text()),
    providerId: text(),
    size: HomeComputeSizeV1Schema,
    status: z.enum(['starting', 'running', 'stopping', 'deleting']),
    canStop: z.boolean(),
    since: count(),
  })),
  nextCursor: z.nullable(cursor()),
}));
export type HomeComputeMachinesListResultV1 = z.infer<typeof HomeComputeMachinesListResultV1Schema>;
export type HomeComputeMachineV1 = HomeComputeMachinesListResultV1['items'][number];

export const HomeComputeMachineStopInputV1Schema = lazyZodSchema(() => z.strictObject({ managedId: text() }));
export const HomeComputeMachineStopResultV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true) }));
