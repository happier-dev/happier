import {
  AutomationSessionSubjectV1Schema,
  AutomationProjectSubjectV1Schema,
  AutomationMachineSubjectV1Schema,
  AutomationSubjectStructuralV1Schema,
  checkAutomationSubjectStructuralV1,
  projectAutomationSubjectStructuralV1,
} from './automationSubjectV1.js';


import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { zodSchemaToJsonSchemaObject } from '../actions/actionInputJsonSchema.js';
import { normalizePluginJsonSchema } from '../plugins/actions/protocolComposableSchema.js';
import type { PluginJsonSchemaV2 } from '../plugins/contributions/jsonSchema.js';

import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { SessionIdSchema, TurnIdSchema } from '../sessions/idsV1.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { AutomationEventFilterV1Schema, type AutomationEventFilterV1 } from './automationEventFilterV1.js';
import { evaluateAutomationEventFilterV1, validateAutomationEventFilterAgainstPayloadSchemaV1 } from './automationEventV1.js';
import {
  SessionUserActionRequiredRequestKindV1Schema,
  type SessionUserActionRequiredRequestKindV1,
} from '../sessions/userActionRequiredOccurrenceV1.js';
import { FollowNeedsYouTypeV1Schema } from '../sessions/follow/sessionFollowPolicyV1.js';

export const AutomationSessionLifecycleEventSchema = lazyZodSchema(() => z.enum([
  'parentTurnStarted',
  'parentTurnCompleted',
  'parentTurnFailed',
  'parentTurnCancelled',
  'userActionRequired',
  'sessionStarted',
  'sessionArchived',
  'contextNearLimit',
  'usageLimitOrAuthFailed',
  'sessionIdle',
  'costThresholdReached',
  'sessionPrUpdated',
  'turnCommitted',
  'turnTestsFailed',
  'planProposed',
]));
export type AutomationSessionLifecycleEvent = z.infer<
  typeof AutomationSessionLifecycleEventSchema
>;

/** Content-free session lifecycle signal events added in U2 (no new event bus or polling). */
export const AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1 = [
  'contextNearLimit',
  'usageLimitOrAuthFailed',
  'sessionIdle',
  'costThresholdReached',
  'sessionPrUpdated',
  'turnCommitted',
  'turnTestsFailed',
  'planProposed',
] as const satisfies readonly AutomationSessionLifecycleEvent[];
export type AutomationSessionLifecycleSignalEvent =
  (typeof AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1)[number];

/** Authoring groups project the exact lifecycle event schema, never a matcher. */
export const AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1 = {
  turnStarts: ['parentTurnStarted'],
  turnEnds: ['parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled'],
  needsYou: ['userActionRequired'],
  sessionArchived: ['sessionArchived'],
  sessionStarts: ['sessionStarted'],
  contextNearLimit: ['contextNearLimit'],
  usageLimitOrAuthFailed: ['usageLimitOrAuthFailed'],
  sessionIdle: ['sessionIdle'],
  costThresholdReached: ['costThresholdReached'],
  sessionPrUpdated: ['sessionPrUpdated'],
  turnCommitted: ['turnCommitted'],
  turnTestsFailed: ['turnTestsFailed'],
  planProposed: ['planProposed'],
} as const satisfies Readonly<Record<string, readonly AutomationSessionLifecycleEvent[]>>;

/** Whether an editor can keep a trigger bound to a turn that is already in progress. */
export function canRetainCurrentTurnForSessionLifecycleGroupV1(
  group: keyof typeof AUTOMATION_SESSION_LIFECYCLE_EVENT_GROUPS_V1,
): boolean {
  // A turn's start has already occurred. Session starts and archives belong to the Session itself.
  return group !== 'turnStarts' && group !== 'sessionStarts' && group !== 'sessionArchived';
}

export const AutomationSessionLifecycleRequestKindSchema =
  lazyZodSchema(() => SessionUserActionRequiredRequestKindV1Schema);
export type AutomationSessionLifecycleRequestKind =
  SessionUserActionRequiredRequestKindV1;

export const AutomationSessionLifecycleAttentionKindSchema =
  lazyZodSchema(() => FollowNeedsYouTypeV1Schema);
export type AutomationSessionLifecycleAttentionKind = z.infer<
  typeof AutomationSessionLifecycleAttentionKindSchema
>;
export const AUTOMATION_SESSION_LIFECYCLE_ATTENTION_KINDS_V1 = lazyDefinition(() =>
  Object.freeze([...FollowNeedsYouTypeV1Schema.options] as readonly AutomationSessionLifecycleAttentionKind[]));

export const AUTOMATION_SESSION_LIFECYCLE_MAX_MATCH_COUNT = 2_147_483_647;

const AutomationSessionLifecycleNextMatchesPolicySchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('nextMatches'),
  count: z.number().check(z.int(), z.positive(), z.maximum(AUTOMATION_SESSION_LIFECYCLE_MAX_MATCH_COUNT)),
}));

export const AutomationSessionLifecyclePolicySnapshotSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('currentTurn') }),
  z.strictObject({ kind: z.literal('firstMatch') }),
  AutomationSessionLifecycleNextMatchesPolicySchema,
  z.strictObject({ kind: z.literal('everyMatch') }),
]));
export type AutomationSessionLifecyclePolicySnapshot = z.infer<
  typeof AutomationSessionLifecyclePolicySnapshotSchema
>;

export const AutomationSessionLifecyclePolicySchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('currentTurn'),
    sourceTurnId: TurnIdSchema,
  }),
  z.strictObject({ kind: z.literal('firstMatch') }),
  AutomationSessionLifecycleNextMatchesPolicySchema,
  z.strictObject({ kind: z.literal('everyMatch') }),
]));
export type AutomationSessionLifecyclePolicy = z.infer<
  typeof AutomationSessionLifecyclePolicySchema
>;

export const AutomationSessionLifecycleEventsSchema = lazyZodSchema(() => z.array(
  AutomationSessionLifecycleEventSchema,
).check(z.minLength(1), z.superRefine((events, context) => {
  if (new Set(events).size !== events.length) {
    context.addIssue({
      code: 'custom',
      message: 'Session lifecycle Events must be unique',
    });
  }
})));

/**
 * A selected Event set is a set: only its membership decides admission. Authors
 * and clients may submit any order, so the canonical order below is the one
 * comparable projection persistence and equality use. It is applied by the
 * persistence owner rather than by the request schema, which must stay
 * JSON-Schema representable for the public API boundary.
 */
export function canonicalizeAutomationSessionLifecycleEvents(
  events: readonly AutomationSessionLifecycleEvent[],
): AutomationSessionLifecycleEvent[] {
  return AutomationSessionLifecycleEventSchema.options.filter(
    (candidate) => events.includes(candidate),
  );
}

export const AutomationSessionLifecycleSubjectV1Schema = lazyZodSchema(() => z.union([
  AutomationSessionSubjectV1Schema,
  AutomationProjectSubjectV1Schema,
  AutomationMachineSubjectV1Schema,
]));
export type AutomationSessionLifecycleSubjectV1 = z.infer<typeof AutomationSessionLifecycleSubjectV1Schema>;

/** The authoring choices are a projection of the same union arms accepted on Save. */
export const AUTOMATION_SESSION_LIFECYCLE_SUBJECT_KINDS_V1 = lazyDefinition(() =>
  Object.freeze(AutomationSessionLifecycleSubjectV1Schema._zod.def.options.map(arm => arm.shape.kind._zod.def.values[0]!)));
export const AUTOMATION_SESSION_LIFECYCLE_POLICY_KINDS_V1 = lazyDefinition(() =>
  Object.freeze(AutomationSessionLifecyclePolicySchema._zod.def.options.map(arm => arm.shape.kind._zod.def.values[0]!)));

export const AutomationSessionLifecyclePrActionSchema = lazyZodSchema(() => z.enum([
  'opened',
  'merged',
  'updated',
]));
export type AutomationSessionLifecyclePrAction = z.infer<
  typeof AutomationSessionLifecyclePrActionSchema
>;

/** Matching facts are published by the lifecycle producer, never recomputed per habit. */
export const AutomationSessionLifecycleFactsSchema = lazyZodSchema(() => z.strictObject({
  /** Domain-separated profile digest; raw launch-profile ids stay in the private definition. */
  launchProfileId: z.optional(z.nullable(z.string().check(z.minLength(1)))),
  /** Null or omission means unavailable evidence, rather than a clean worktree. */
  changedFiles: z.optional(z.nullable(z.boolean())),
  /** Content-free attention kind projected from the request owner for userActionRequired filtering. */
  attentionKind: z.optional(AutomationSessionLifecycleAttentionKindSchema),
  /** Content-free context window usage percentage (0..100) for contextNearLimit threshold filtering. */
  contextUsagePercent: z.optional(z.nullable(z.number().check(z.minimum(0), z.maximum(100)))),
  /** Content-free cumulative session cost in USD (>= 0) for costThresholdReached threshold filtering. */
  costUsd: z.optional(z.nullable(z.number().check(z.minimum(0)))),
  /** Content-free idle duration in minutes (>= 0) for sessionIdle filtering. */
  idleMinutes: z.optional(z.nullable(z.number().check(z.minimum(0)))),
  /** Content-free PR lifecycle transition for sessionPrUpdated filtering. */
  prAction: z.optional(z.nullable(AutomationSessionLifecyclePrActionSchema)),
  /** The specific transitions when the Agent both opened and merged in one turn. */
  prActions: z.optional(z.array(AutomationSessionLifecyclePrActionSchema)),
  /** Content-free: the Agent made at least one commit in this turn. */
  committed: z.optional(z.literal(true)),
  /** Content-free: the last test run of the turn reported failed tests. */
  testsFailed: z.optional(z.literal(true)),
}));
export type AutomationSessionLifecycleFacts = z.infer<typeof AutomationSessionLifecycleFactsSchema>;

type LifecycleFactPointer = `/${keyof AutomationSessionLifecycleFacts}`;
const terminalFactFields = ['/changedFiles', '/contextUsagePercent', '/prAction', '/testsFailed'] as const;
export const AUTOMATION_SESSION_LIFECYCLE_COST_FIELD_V1 = '/costUsd';

export const AUTOMATION_SESSION_LIFECYCLE_EVENT_FACT_FIELDS_V1: Readonly<
  Record<AutomationSessionLifecycleEvent, readonly LifecycleFactPointer[]>
> = {
  parentTurnStarted: [],
  parentTurnCompleted: terminalFactFields,
  parentTurnFailed: terminalFactFields,
  parentTurnCancelled: terminalFactFields,
  userActionRequired: ['/attentionKind'],
  sessionStarted: [],
  sessionArchived: [],
  contextNearLimit: terminalFactFields,
  usageLimitOrAuthFailed: terminalFactFields,
  sessionIdle: ['/idleMinutes'],
  costThresholdReached: [AUTOMATION_SESSION_LIFECYCLE_COST_FIELD_V1],
  sessionPrUpdated: terminalFactFields,
  turnCommitted: terminalFactFields,
  turnTestsFailed: terminalFactFields,
  planProposed: ['/attentionKind'],
};

/** An enabled trigger needs a filter that one of its events can match, and a level event its level. */
export function isAutomationSessionLifecycleFilterComplete(
  events: readonly AutomationSessionLifecycleEvent[],
  filter: AutomationEventFilterV1 | undefined,
): boolean {
  const clauses = filter?.all ?? [];
  const hasLevel = (field: LifecycleFactPointer, highest = Infinity) => clauses.some(clause => {
    if (clause.field !== field || (clause.op !== 'gt' && clause.op !== 'gte')) return false;
    const amount = Number(clause.value);
    return Number.isFinite(amount) && amount > 0 && (clause.op === 'gt' ? amount < highest : amount <= highest);
  });
  return events.some(event => clauses.every(({ field }) => field === '/launchProfileId'
      || AUTOMATION_SESSION_LIFECYCLE_EVENT_FACT_FIELDS_V1[event].some(pointer => pointer === field)))
    && (!events.includes('costThresholdReached') || hasLevel(AUTOMATION_SESSION_LIFECYCLE_COST_FIELD_V1))
    && (!events.includes('contextNearLimit') || hasLevel('/contextUsagePercent', 100));
}

export const AUTOMATION_SESSION_LIFECYCLE_FILTER_PAYLOAD_SCHEMA_V1: PluginJsonSchemaV2 = lazyDefinition(() =>
  normalizePluginJsonSchema(zodSchemaToJsonSchemaObject(z.omit(AutomationSessionLifecycleFactsSchema, { prActions: true }), { target: 'draft-7' })));

const AutomationSessionLifecycleFilterSchema = lazyZodSchema(() => AutomationEventFilterV1Schema.check(z.superRefine((filter, context) => {
  const result = validateAutomationEventFilterAgainstPayloadSchemaV1({
    filter, payloadSchema: AUTOMATION_SESSION_LIFECYCLE_FILTER_PAYLOAD_SCHEMA_V1,
  });
  if (result.kind === 'invalid') {
    context.addIssue({ code: 'custom', message: 'Invalid Session lifecycle filter', params: result.issue });
  }
})));

export function projectAutomationSessionLifecycleLaunchProfileId(launchProfileId: string): string {
  return computeCanonicalDomainSeparatedDigest('happier.automation-session-launch-profile.v1', [launchProfileId]);
}

function projectLifecycleFilter(filter: AutomationEventFilterV1): AutomationEventFilterV1 {
  return {
    ...filter,
    all: filter.all.map(clause => {
      if (clause.field !== '/launchProfileId') return clause;
      if (clause.op === 'in') {
        return { ...clause, values: clause.values.map(value => typeof value === 'string'
          ? projectAutomationSessionLifecycleLaunchProfileId(value) : value) };
      }
      return clause.op === 'eq' && typeof clause.value === 'string'
        ? { ...clause, value: projectAutomationSessionLifecycleLaunchProfileId(clause.value) } : clause;
    }),
  };
}

/** The existing composable Event evaluator owns matching for lifecycle facts too. */
export function matchesAutomationSessionLifecycleFilter(
  filter: AutomationEventFilterV1 | undefined,
  facts: AutomationSessionLifecycleFacts | undefined,
): boolean {
  if (facts?.prActions && filter?.all.some(clause => clause.field === '/prAction')) {
    return facts.prActions.some(prAction => evaluateAutomationEventFilterV1(filter, { ...facts, prAction }));
  }
  return evaluateAutomationEventFilterV1(filter ?? null, facts ?? {});
}

export const AutomationSessionLifecycleConfigurationSchema = lazyZodSchema(() => z.strictObject({
  subject: z.optional(AutomationSessionLifecycleSubjectV1Schema),
  events: AutomationSessionLifecycleEventsSchema,
  policy: AutomationSessionLifecyclePolicySchema,
  filter: z.optional(AutomationSessionLifecycleFilterSchema),
}));
export type AutomationSessionLifecycleConfiguration = z.infer<typeof AutomationSessionLifecycleConfigurationSchema>;

/** Matching headers reveal only the C1 digest; a source id is a registration witness. */
export const AutomationSessionLifecycleStructuralConfigurationSchema = lazyZodSchema(() => z.strictObject({
  ...AutomationSubjectStructuralV1Schema.shape,
  subjectKind: z.optional(z.union([
    AutomationSessionSubjectV1Schema.shape.kind,
    AutomationProjectSubjectV1Schema.shape.kind,
    AutomationMachineSubjectV1Schema.shape.kind,
  ])),
  sourceSessionId: z.optional(asProtocolZod(SessionIdSchema)),
  events: AutomationSessionLifecycleEventsSchema,
  policy: AutomationSessionLifecyclePolicySchema,
  filter: z.optional(AutomationSessionLifecycleFilterSchema),
}).check(z.superRefine(checkAutomationSubjectStructuralV1)));
export type AutomationSessionLifecycleStructuralConfiguration = z.infer<
  typeof AutomationSessionLifecycleStructuralConfigurationSchema
>;

/** The only authored Session selection to indexed matching-header projection. */
export function projectAutomationSessionLifecycleStructuralConfiguration(
  definition: AutomationSessionLifecycleConfiguration,
): AutomationSessionLifecycleStructuralConfiguration {
  return canonicalizeAutomationSessionLifecycleStructuralConfiguration({
    ...(definition.subject ? {
      ...projectAutomationSubjectStructuralV1(definition.subject), subjectKind: definition.subject.kind,
    } : {}),
    ...(definition.policy.kind === 'currentTurn' && definition.subject?.kind === 'session'
      ? { sourceSessionId: definition.subject.sessionId } : {}),
    events: canonicalizeAutomationSessionLifecycleEvents(definition.events),
    policy: definition.policy,
    ...(definition.filter === undefined ? {} : { filter: projectLifecycleFilter(definition.filter) }),
  });
}

/** Consumers compare only this owner's matching fields, excluding row status. */
export function canonicalizeAutomationSessionLifecycleStructuralConfiguration(
  configuration: AutomationSessionLifecycleStructuralConfiguration,
): AutomationSessionLifecycleStructuralConfiguration {
  return {
    ...(configuration.subjectKind === undefined ? {} : { subjectKind: configuration.subjectKind }),
    ...(configuration.subjectKey === undefined ? {} : { subjectKey: configuration.subjectKey }),
    ...(configuration.sourceSessionId === undefined ? {} : { sourceSessionId: configuration.sourceSessionId }),
    events: canonicalizeAutomationSessionLifecycleEvents(configuration.events),
    policy: configuration.policy,
    ...(configuration.filter === undefined ? {} : { filter: configuration.filter }),
  };
}

export function initialAutomationSessionLifecycleRemainingOccurrences(
  policy: AutomationSessionLifecyclePolicy,
): number | null {
  switch (policy.kind) {
    case 'currentTurn':
    case 'firstMatch':
      return 1;
    case 'nextMatches':
      return policy.count;
    case 'everyMatch':
      return null;
  }
}

export function snapshotAutomationSessionLifecyclePolicy(
  policy: AutomationSessionLifecyclePolicy,
): AutomationSessionLifecyclePolicySnapshot {
  return policy.kind === 'currentTurn' ? { kind: 'currentTurn' } : policy;
}
