import { DeploymentPreviewTemplateRefV1Schema } from '../deployments/deploymentEnvironmentRefV1.js';
import * as zMini from '../zodRuntimePolicy.js';
import { AutomationEventAdmitDefinitionSelectorV1Schema } from './automationEventAdmissionSelectorV1.js';
export { AutomationEventAdmitDefinitionSelectorV1Schema, type AutomationEventAdmitDefinitionSelectorV1 } from './automationEventAdmissionSelectorV1.js';
import { AutomationSubjectV1Schema, AutomationSubjectContextV1Schema } from './automationSubjectV1.js';
import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { AutomationObservationOnlyIntentV1Schema } from './automationEventSetupResultV1.js';
import { AutomationOverlapPolicyV1Schema } from './automationTriggerDefinition.js';
import { asProtocolZod } from "../plugins/actions/internalProtocolZodAdapter.js";

import { ACTION_ID_FAMILIES_V1 } from '../actions/actionIds.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { PluginMachineMaterializationRefV1Schema } from '../plugins/availability/materializationRefV1.js';
import { PluginWebhookEndpointIdV1Schema } from '../plugins/webhooks/endpointV1.js';

import {
  AutomationHostIdentifierV1Schema as HostIdentifierV1Schema,
  AutomationIdV1Schema,
} from './automationIdV1.js';
import {
  AutomationEventAdmitUnresolvedStatusV1Schema,
  AutomationEventBlockedStatusV1Schema,
  AutomationEventRefreshDefinitionStatusV1Schema,
  type AutomationEventAdmitUnresolvedStatusV1,
} from './automationEventAdmitStatusV1.js';
import { AutomationAccountCurrentnessWitnessV1Schema } from './automationAccountCurrentnessV1.js';
import {
  AutomationQualifiedPluginContributionRefV1Schema,
  AutomationSourceSelectorIdV1Schema,
} from './automationEventDeclarationV1.js';
import {
  AutomationEventPositiveSafeIntegerV1Schema as POSITIVE_SAFE_INTEGER_SCHEMA,
} from './automationColumnBoundsV1.js';
import {
  AutomationEventPayloadV1Schema,
  AutomationEventSourceConfigV1Schema,
  AutomationEventSourceInstanceIdV1Schema,
  AutomationEventSourceOrOccurrenceIdV1Schema,
} from './automationEventJsonBoundsV1.js';
import { AutomationOccurredAtV1Schema } from './automationOccurredAtV1.js';
import {
  AutomationTriggerIdSchema,
  AutomationTriggerRevisionSchema,
} from './automationTriggerIdentity.js';
import {
  AutomationConversationAdmitInputV1Schema,
  AutomationConversationAdmitResultV1Schema,
  AutomationConversationScopedTriggerRefV1Schema,
  AutomationNonnegativeSafeIntegerV1Schema as NONNEGATIVE_SAFE_INTEGER_SCHEMA,
} from './automationResultDeliveryV1.js';

/** One page of Event-source definitions cannot exceed this bounded Action contract. */
export const MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE = 500;
export { MAX_AUTOMATION_EVENT_FILTER_CLAUSES, MAX_AUTOMATION_EVENT_FILTER_IN_VALUES, MAX_AUTOMATION_EVENT_FILTER_VALUE_CODE_POINTS } from './automationEventFilterV1.js';

export const OPAQUE_CURSOR_SCHEMA = z.string().check(z.minLength(1), z.maxLength(1024), z.regex(/^[A-Za-z0-9_-]+$/u));
import { AutomationEventFilterV1Schema } from './automationEventFilterV1.js';
export { AutomationEventFilterV1Schema, AutomationJsonPointerV1Schema } from './automationEventFilterV1.js';
export type { AutomationEventFilterV1, AutomationEventFilterClauseV1, AutomationJsonScalarV1, AutomationJsonPointerV1 } from './automationEventFilterV1.js';
import { UNSIGNED_DECIMAL_BIGINT_SCHEMA, AutomationEventSourceStatusStateV1Schema, AutomationEventSourceStatusCodeV1Schema, AutomationEventSourceCatalogStatusStateV1Schema } from './automationEventSourceStatusV1.js';
export { UNSIGNED_DECIMAL_BIGINT_SCHEMA, AutomationEventSourceStatusStateV1Schema, AutomationEventSourceStatusCodeV1Schema, AutomationEventSourceCatalogStatusStateV1Schema } from './automationEventSourceStatusV1.js';
export type { AutomationEventSourceStatusStateV1, AutomationEventSourceStatusCodeV1, AutomationEventSourceCatalogStatusStateV1 } from './automationEventSourceStatusV1.js';

export const AutomationEventSourceObservationTransportV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('checkpointedPull'),
    watcherMaterializationRef: PluginMachineMaterializationRefV1Schema,
  }),
  z.strictObject({
    kind: z.literal('socket'),
    watcherMaterializationRef: PluginMachineMaterializationRefV1Schema,
  }),
  z.strictObject({
    kind: z.literal('durablePush'),
    webhookEndpointId: PluginWebhookEndpointIdV1Schema,
    endpointMaterializationRef: PluginMachineMaterializationRefV1Schema,
    observationStartsAt: NONNEGATIVE_SAFE_INTEGER_SCHEMA,
  }),
]));
export type AutomationEventSourceObservationTransportV1 = z.infer<
  typeof AutomationEventSourceObservationTransportV1Schema
>;

export const AutomationEventSourceDefinitionV1Schema = lazyZodSchema(() => z.strictObject({
  deploymentPreview: z.optional(DeploymentPreviewTemplateRefV1Schema),
  subject: z.optional(AutomationSubjectV1Schema),
  observationOnly: z.optional(AutomationObservationOnlyIntentV1Schema),
  automationId: asProtocolZod(AutomationIdV1Schema),
  triggerId: AutomationTriggerIdSchema,
  triggerRevision: AutomationTriggerRevisionSchema,
  eventRef: asProtocolZod(AutomationQualifiedPluginContributionRefV1Schema),
  sourceInstanceId: AutomationEventSourceInstanceIdV1Schema,
  sourceSelectorId: AutomationSourceSelectorIdV1Schema,
  sourceContractVersion: POSITIVE_SAFE_INTEGER_SCHEMA,
  sourceConfig: asProtocolZod(AutomationEventSourceConfigV1Schema),
  observationTransport: AutomationEventSourceObservationTransportV1Schema,
  filter: zMini.nullable(AutomationEventFilterV1Schema),
  overlapPolicy: zMini.optional(AutomationOverlapPolicyV1Schema),
  maximumObservationAgeMs: zMini.nullable(NONNEGATIVE_SAFE_INTEGER_SCHEMA),
}));
export type AutomationEventSourceDefinitionV1 = z.infer<typeof AutomationEventSourceDefinitionV1Schema>;

export const AutomationEventSourcesListTransportV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('checkpointedPull') }),
  z.strictObject({ kind: z.literal('socket') }),
  z.strictObject({ kind: z.literal('durablePush') }),
]));
export type AutomationEventSourcesListTransportV1 = z.infer<
  typeof AutomationEventSourcesListTransportV1Schema
>;

export const AutomationEventSourceCatalogScopeV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('checkpointedPull') }),
  z.strictObject({ kind: z.literal('socket') }),
  z.strictObject({ kind: z.literal('durablePush'), webhookEndpointId: PluginWebhookEndpointIdV1Schema }),
]));
export type AutomationEventSourceCatalogScopeV1 = z.infer<
  typeof AutomationEventSourceCatalogScopeV1Schema
>;

const AUTOMATION_EVENT_DURABLE_PUSH_CATALOG_SCOPE_KEY_PREFIX = 'durablePush:';

/**
 * Canonical durable key for one catalog reconciliation scope. The scope union
 * above is the only place a scope kind is introduced, so every catalog-status
 * reporter keys its row through this projection instead of restating the
 * transport vocabulary.
 */
export function automationEventSourceCatalogScopeKeyV1(
  scope: AutomationEventSourceCatalogScopeV1,
): string {
  return scope.kind === 'durablePush'
    ? `${AUTOMATION_EVENT_DURABLE_PUSH_CATALOG_SCOPE_KEY_PREFIX}${scope.webhookEndpointId}`
    : scope.kind;
}

/**
 * A stored scope key is valid exactly when it names one canonical scope, so
 * the key grammar is read back through the same union rather than restated.
 */
export const AutomationEventSourceCatalogScopeKeyV1Schema = lazyZodSchema(() => z.string().check(z.superRefine((value, context) => {
  const durablePushEndpointId = value.startsWith(AUTOMATION_EVENT_DURABLE_PUSH_CATALOG_SCOPE_KEY_PREFIX)
    ? value.slice(AUTOMATION_EVENT_DURABLE_PUSH_CATALOG_SCOPE_KEY_PREFIX.length)
    : null;
  const scope = AutomationEventSourceCatalogScopeV1Schema.safeParse(
    durablePushEndpointId === null
      ? { kind: value }
      : { kind: 'durablePush', webhookEndpointId: durablePushEndpointId },
  );
  if (!scope.success) {
    context.addIssue({ code: "custom", message: 'Unknown Automation source catalog scope' });
  }
})));
export type AutomationEventSourceCatalogScopeKeyV1 = z.infer<
  typeof AutomationEventSourceCatalogScopeKeyV1Schema
>;

/**
 * A checkpoint owner presents this durable identity to the catalog owner after
 * it has completed a source scan. The catalog owner alone decides whether the
 * checkpoint is now retired; the provider keeps its incumbent row-level CAS.
 */
export const AutomationEventCheckpointRetirementCandidateV1Schema = lazyZodSchema(() => z.strictObject({
  automationId: asProtocolZod(AutomationIdV1Schema),
  triggerId: AutomationTriggerIdSchema,
  triggerRevision: AutomationTriggerRevisionSchema,
  eventRef: asProtocolZod(AutomationQualifiedPluginContributionRefV1Schema),
  sourceSelectorId: AutomationSourceSelectorIdV1Schema,
  sourceContractVersion: POSITIVE_SAFE_INTEGER_SCHEMA,
}));
export type AutomationEventCheckpointRetirementCandidateV1 = z.infer<
  typeof AutomationEventCheckpointRetirementCandidateV1Schema
>;

function checkpointRetirementCandidateKey(value: AutomationEventCheckpointRetirementCandidateV1): string {
  return createCanonicalJsonSigningInput(value);
}

function addDuplicateCheckpointRetirementCandidateIssues(
  values: readonly AutomationEventCheckpointRetirementCandidateV1[],
  context: z.core.$RefinementCtx,
): void {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    const key = checkpointRetirementCandidateKey(value);
    if (seen.has(key)) {
      context.addIssue({
        code: "custom",
        path: [index],
        message: 'Checkpoint retirement candidates must be unique',
      });
      return;
    }
    seen.add(key);
  });
}

export const AutomationEventCheckpointRetirementsV1Schema = lazyZodSchema(() => z.array(
  AutomationEventCheckpointRetirementCandidateV1Schema,
).check(z.maxLength(MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE), z.superRefine(addDuplicateCheckpointRetirementCandidateIssues)));
export type AutomationEventCheckpointRetirementsV1 = z.infer<
  typeof AutomationEventCheckpointRetirementsV1Schema
>;

export const AutomationEventSourcesListInputV1Schema = lazyZodSchema(() => z.strictObject({
  transport: AutomationEventSourcesListTransportV1Schema,
  // Host-local exact definition identity, including the caller's trigger revision.
  definition: z.optional(AutomationEventAdmitDefinitionSelectorV1Schema),
  // Occurrence admission selects at the adopted query owner; omission lists the catalog.
  source: z.optional(z.strictObject({
    eventRef: asProtocolZod(AutomationQualifiedPluginContributionRefV1Schema),
    sourceInstanceId: z.optional(AutomationEventSourceInstanceIdV1Schema),
    sourceInstanceIds: z.optional(
      z.array(AutomationEventSourceInstanceIdV1Schema).check(
        z.minLength(1),
        z.maxLength(MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE),
      ),
    ),
    sourceContractVersion: POSITIVE_SAFE_INTEGER_SCHEMA,
  }).check(z.superRefine((source, context) => {
    const normalized = normalizeAutomationEventSourcesListSourceInstanceIdsV1(source);
    if (normalized.length === 0) {
      context.addIssue({
        code: "custom",
        path: ['sourceInstanceIds'],
        message: 'Exact source selection requires sourceInstanceId or sourceInstanceIds',
      });
      return;
    }
    if (normalized.length > MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE) {
      context.addIssue({
        code: "custom",
        path: ['sourceInstanceIds'],
        message: `Exact source selection cannot exceed ${MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE} distinct sourceInstanceIds`,
      });
    }
  }))),
  pageSize: z._default(z.number().check(z.int(), z.minimum(1), z.maximum(MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE)), MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE),
  cursor: z.optional(OPAQUE_CURSOR_SCHEMA),
  knownRevision: zMini.optional(UNSIGNED_DECIMAL_BIGINT_SCHEMA),
  // Host-local observer scheduling; the adopted owner never forwards this to
  // the stored-definition HTTP reader.
  catalogRefresh: z.optional(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('refresh') }),
    z.strictObject({ kind: z.literal('retry'), retryAt: z.number().check(z.int(), z.minimum(0), z.maximum(Number.MAX_SAFE_INTEGER)) }),
  ])),
  checkpointRetirementCandidates: z.optional(z.array(AutomationEventCheckpointRetirementCandidateV1Schema).check(z.minLength(1), z.maxLength(MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE), z.superRefine(addDuplicateCheckpointRetirementCandidateIssues))),
}).check(z.superRefine((value, context) => {
  if (value.definition !== undefined && (
    value.transport.kind !== 'checkpointedPull'
    || value.source !== undefined
    || value.cursor !== undefined
    || value.catalogRefresh !== undefined
    || value.checkpointRetirementCandidates !== undefined
  )) {
    context.addIssue({
      code: 'custom',
      path: ['definition'],
      message: 'Exact definitions require a checkpointed pull without catalog paging or reconciliation options',
    });
  }
  if (value.cursor !== undefined && value.knownRevision !== undefined) {
    context.addIssue({
      code: "custom",
      path: ['knownRevision'],
      message: 'knownRevision is valid only on the first source-list page',
    });
  }
  if (value.checkpointRetirementCandidates === undefined) return;
  if (value.transport.kind !== 'checkpointedPull') {
    context.addIssue({
      code: "custom",
      path: ['checkpointRetirementCandidates'],
      message: 'Checkpoint retirement classification is valid only for checkpointed pulls',
    });
  }
  if (value.knownRevision === undefined) {
    context.addIssue({
      code: "custom",
      path: ['knownRevision'],
      message: 'Checkpoint retirement classification requires a known catalog revision',
    });
  }
  if (value.cursor !== undefined) {
    context.addIssue({
      code: "custom",
      path: ['cursor'],
      message: 'Checkpoint retirement classification requires a complete no-cursor catalog read',
    });
  }
})));
export type AutomationEventSourcesListInputV1 = z.infer<typeof AutomationEventSourcesListInputV1Schema>;

/**
 * Normalizes and deduplicates the exact source-instance filter in deterministic
 * first-seen order so single-source and multi-source callers share one owner.
 */
export function normalizeAutomationEventSourcesListSourceInstanceIdsV1(
  source: Readonly<{
    sourceInstanceId?: string | undefined;
    sourceInstanceIds?: readonly string[] | undefined;
  }>,
): readonly string[] {
  const unique: string[] = [];
  const seen = new Set<string>();
  const add = (id: string | undefined) => {
    if (id === undefined || seen.has(id)) return;
    seen.add(id);
    unique.push(id);
  };
  add(source.sourceInstanceId);
  if (source.sourceInstanceIds !== undefined) {
    for (const id of source.sourceInstanceIds) add(id);
  }
  return unique;
}

export const AutomationEventSourcesListResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('page'),
    revision: UNSIGNED_DECIMAL_BIGINT_SCHEMA,
    definitions: z.array(AutomationEventSourceDefinitionV1Schema).check(z.maxLength(MAX_AUTOMATION_EVENT_SOURCE_DEFINITIONS_PER_PAGE)),
    nextCursor: z.nullable(OPAQUE_CURSOR_SCHEMA),
  }),
  z.strictObject({
    kind: z.literal('unchanged'),
    revision: UNSIGNED_DECIMAL_BIGINT_SCHEMA,
    checkpointRetirements: z.optional(AutomationEventCheckpointRetirementsV1Schema),
  }),
  z.strictObject({ kind: z.literal('cursorStale'), currentRevision: UNSIGNED_DECIMAL_BIGINT_SCHEMA }),
]));
export type AutomationEventSourcesListResultV1 = z.infer<typeof AutomationEventSourcesListResultV1Schema>;

/**
 * One source-list page makes traversal progress when it either terminates the
 * scan or carries at least one definition before its continuation cursor.
 * Keeping this semantic check beside the canonical result contract prevents
 * host and SDK readers from accepting different malformed pagination shapes.
 */
export function isAutomationEventSourcesListPageProgressingV1(
  result: Readonly<
    | {
        kind: 'page';
        definitions: readonly unknown[];
        nextCursor: string | null;
      }
    | { kind: 'unchanged' | 'cursorStale' }
  >,
): boolean {
  return result.kind !== 'page'
    || result.nextCursor === null
    || result.definitions.length > 0;
}

// Built inside the lazy schema factories: the event declaration schemas sit
// behind an import cycle and are not initialized when this module loads.
const automationEventAdmitInputFieldsV1 = () => ({
  subjectContexts: z.optional(z.array(AutomationSubjectContextV1Schema)),
  /** Native completion delivery needs no independently saved Event source. */
  sourceInstanceId: z.optional(AutomationEventSourceInstanceIdV1Schema),
  originRunId: z.optional(asProtocolZod(HostIdentifierV1Schema)),
  eventRef: asProtocolZod(AutomationQualifiedPluginContributionRefV1Schema),
  occurrenceId: AutomationEventSourceOrOccurrenceIdV1Schema,
  occurredAt: AutomationOccurredAtV1Schema,
  observationReceivedAt: NONNEGATIVE_SAFE_INTEGER_SCHEMA,
  payload: asProtocolZod(AutomationEventPayloadV1Schema),
});

export const AutomationEventAdmitInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...automationEventAdmitInputFieldsV1(),
  definitions: z.array(AutomationEventAdmitDefinitionSelectorV1Schema),
}).check(z.superRefine((input, context) => {
  if (input.definitions.length === 0 && input.sourceInstanceId === undefined) {
    context.addIssue({ code: 'custom', path: ['definitions'], message: 'A native completion supplies its source identity' });
  }
})));
export type AutomationEventAdmitInputV1 = z.infer<typeof AutomationEventAdmitInputV1Schema>;

/**
 * Private E2-to-server sibling of the public Action input. One HTTP request
 * contains a complete contiguous subset, never a cursor or partial body.
 * Every definition stays individually bounded; the request body itself is
 * bounded by the owning server transport limit, not by a Protocol count.
 */
export const AutomationEventAdmitHttpInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...automationEventAdmitInputFieldsV1(),
  definitions: z.array(AutomationEventAdmitDefinitionSelectorV1Schema).check(z.minLength(1)),
}));
export type AutomationEventAdmitHttpInputV1 = z.infer<typeof AutomationEventAdmitHttpInputV1Schema>;

export {
  AutomationEventAdmitUnresolvedStatusV1Schema,
  type AutomationEventAdmitUnresolvedStatusV1,
};

export const AutomationEventAdmitItemResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('admitted'), runId: asProtocolZod(HostIdentifierV1Schema), checkpointSafe: z.literal(true) }),
  z.strictObject({ kind: z.literal('rejoined'), runId: asProtocolZod(HostIdentifierV1Schema), checkpointSafe: z.literal(true) }),
  z.strictObject({ kind: z.literal('observed'), checkpointSafe: z.literal(true) }),
  z.strictObject({
    kind: z.literal('skipped'),
    reason: z.enum(['filtered', 'beforeObservationStart', 'outsideFreshness', 'definitionRetired', 'occurrenceRejected', 'bot_paused', 'overlap_coalesced']),
    checkpointSafe: z.literal(true),
  }),
  zMini.extend(AutomationEventRefreshDefinitionStatusV1Schema, {
    checkpointSafe: z.literal(false),
  }),
  zMini.extend(AutomationEventBlockedStatusV1Schema, {
    checkpointSafe: z.literal(false),
  }),
]));
export type AutomationEventAdmitItemResultV1 = z.infer<typeof AutomationEventAdmitItemResultV1Schema>;

export const AutomationEventAdmitResultV1Schema = lazyZodSchema(() => z.strictObject({
  results: z.array(AutomationEventAdmitItemResultV1Schema),
}));
export type AutomationEventAdmitResultV1 = z.infer<typeof AutomationEventAdmitResultV1Schema>;

/** The server-owned continuation of one bounded private admission request. */
export const AutomationEventAdmitContinuationV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('ready'),
    accountCurrentness: AutomationAccountCurrentnessWitnessV1Schema,
  }),
  z.strictObject({
    kind: z.literal('stopped'),
    reason: z.enum(['accountCurrentnessMoved', 'accountUnavailable']),
  }),
]));
export type AutomationEventAdmitContinuationV1 = z.infer<
  typeof AutomationEventAdmitContinuationV1Schema
>;

/** Private response sibling for exactly one complete HTTP admission request. */
export const AutomationEventAdmitHttpResultV1Schema = lazyZodSchema(() => z.strictObject({
  results: z.array(AutomationEventAdmitItemResultV1Schema),
  continuation: AutomationEventAdmitContinuationV1Schema,
}));
export type AutomationEventAdmitHttpResultV1 = z.infer<typeof AutomationEventAdmitHttpResultV1Schema>;

/**
 * A conversation binding is an additional invocation source for an Automation
 * the Account already owns, never a replacement for its automatic trigger set
 * or Run Now operation. Verification therefore asks only whether the caller is
 * naming a current target, and several bindings may name the same one.
 */
export const AutomationConversationTargetVerifyInputV1Schema = lazyZodSchema(() => z.strictObject({
  automationId: asProtocolZod(AutomationIdV1Schema),
  scopedTrigger: zMini.optional(AutomationConversationScopedTriggerRefV1Schema),
  /**
   * A final-result author asks the Automation owner to validate that
   * capability against the current target; ordinary delivery omits it.
   */
  resultDelivery: z.optional(z.literal('finalResult')),
}));
export type AutomationConversationTargetVerifyInputV1 = z.infer<
  typeof AutomationConversationTargetVerifyInputV1Schema
>;

export const AutomationConversationTargetVerifyResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('verified') }),
  z.strictObject({
    kind: z.literal('notVerified'),
    reason: z.enum([
      'notFound',
      'resultDeliveryUnsupported',
      'scopedTriggerIdentityMismatch',
    ]),
  }),
]));
export type AutomationConversationTargetVerifyResultV1 = z.infer<
  typeof AutomationConversationTargetVerifyResultV1Schema
>;

export const AutomationConversationTargetsListInputV1Schema = lazyZodSchema(() => z.strictObject({
  limit: z.optional(z.number().check(z.int(), z.minimum(1), z.maximum(100))),
  cursor: zMini.optional(zMini.nullable(asProtocolZod(AutomationIdV1Schema))),
}));
export type AutomationConversationTargetsListInputV1 = z.infer<typeof AutomationConversationTargetsListInputV1Schema>;

/**
 * Binding an Automation to a conversation delegates unattended execution to an
 * external sender, so selection and the final binding confirmation need the
 * Automation's nonsecret execution consequences, not only its name. These are
 * Account-owned columns; no prompt, recipe, secret, or template content is
 * projected, and nothing here is readable only in plain mode.
 */
export const AutomationConversationTargetExecutionV1Schema = lazyZodSchema(() => z.strictObject({
  targetType: z.nullable(z.enum(['new_session', 'existing_session', 'execution_run'])),
  enabled: z.boolean(),
}));
export type AutomationConversationTargetExecutionV1 = z.infer<
  typeof AutomationConversationTargetExecutionV1Schema
>;

export const AutomationConversationTargetsListItemV1Schema = lazyZodSchema(() => z.strictObject({
  automationId: asProtocolZod(AutomationIdV1Schema),
  label: z.string().check(z.minLength(1), z.maxLength(256)),
  execution: AutomationConversationTargetExecutionV1Schema,
}));
export type AutomationConversationTargetsListItemV1 = z.infer<typeof AutomationConversationTargetsListItemV1Schema>;

export const AutomationConversationTargetsListResultV1Schema = lazyZodSchema(() => z.strictObject({
  items: z.array(AutomationConversationTargetsListItemV1Schema).check(z.maxLength(100)),
  nextCursor: zMini.nullable(asProtocolZod(AutomationIdV1Schema)),
}));
export type AutomationConversationTargetsListResultV1 = z.infer<typeof AutomationConversationTargetsListResultV1Schema>;



function compareUnsignedDecimalStrings(left: string, right: string): number {
  if (left.length !== right.length) return left.length - right.length;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export const AutomationEventSourceStatusReportV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('source'),
    automationId: asProtocolZod(AutomationIdV1Schema),
    triggerId: AutomationTriggerIdSchema,
    triggerRevision: AutomationTriggerRevisionSchema,
    eventRef: asProtocolZod(AutomationQualifiedPluginContributionRefV1Schema),
    sourceSelectorId: AutomationSourceSelectorIdV1Schema,
    state: AutomationEventSourceStatusStateV1Schema,
    code: AutomationEventSourceStatusCodeV1Schema,
    // Connection-health projections do not own occurrence history. Omitting
    // these fields preserves the current-revision timestamps, while an
    // occurrence report still supplies the exact nullable values it owns.
    lastObservedAt: zMini.optional(zMini.nullable(NONNEGATIVE_SAFE_INTEGER_SCHEMA)),
    lastDispositionAt: zMini.optional(zMini.nullable(NONNEGATIVE_SAFE_INTEGER_SCHEMA)),
    nextRetryAt: zMini.nullable(NONNEGATIVE_SAFE_INTEGER_SCHEMA),
    observedDelta: NONNEGATIVE_SAFE_INTEGER_SCHEMA.check(zMini.maximum(100)),
    admittedDelta: NONNEGATIVE_SAFE_INTEGER_SCHEMA.check(zMini.maximum(100)),
    skippedDelta: NONNEGATIVE_SAFE_INTEGER_SCHEMA.check(zMini.maximum(100)),
  }).check(z.superRefine((value, context) => {
    if (value.state === 'attention' && value.code === 'none') {
      context.addIssue({
        code: "custom",
        path: ['code'],
        message: 'Attention source status requires a non-none code',
      });
    }
  })),
  z.strictObject({
    kind: z.literal('catalogReconciliation'),
    scope: AutomationEventSourceCatalogScopeV1Schema,
    observedRevision: UNSIGNED_DECIMAL_BIGINT_SCHEMA,
    adoptedRevision: zMini.nullable(UNSIGNED_DECIMAL_BIGINT_SCHEMA),
    state: AutomationEventSourceCatalogStatusStateV1Schema,
    scanStartedAt: zMini.nullable(NONNEGATIVE_SAFE_INTEGER_SCHEMA),
    nextRetryAt: zMini.nullable(NONNEGATIVE_SAFE_INTEGER_SCHEMA),
  }).check(z.superRefine((value, context) => {
    if (value.state === 'current') {
      if (value.adoptedRevision !== value.observedRevision) {
        context.addIssue({
          code: "custom",
          path: ['adoptedRevision'],
          message: 'Current catalog status requires the observed revision to be adopted',
        });
      }
      return;
    }
    if (value.adoptedRevision !== null
      && compareUnsignedDecimalStrings(value.adoptedRevision, value.observedRevision) >= 0) {
      context.addIssue({
        code: "custom",
        path: ['adoptedRevision'],
        message: 'Reconciling catalog status requires an older adopted revision',
      });
    }
  })),
]));
export type AutomationEventSourceStatusReportV1 = z.infer<
  typeof AutomationEventSourceStatusReportV1Schema
>;

export const AutomationEventSourceStatusReportResultV1Schema = lazyZodSchema(() => z.strictObject({}));
export type AutomationEventSourceStatusReportResultV1 = z.infer<
  typeof AutomationEventSourceStatusReportResultV1Schema
>;

export const AUTOMATION_EVENT_ACTION_IDS_V1 = ACTION_ID_FAMILIES_V1.automation_events;
export const AutomationEventActionIdV1Schema = lazyZodSchema(() => z.enum(AUTOMATION_EVENT_ACTION_IDS_V1));
export type AutomationEventActionIdV1 = z.infer<typeof AutomationEventActionIdV1Schema>;

export const AutomationEventActionInputSchemasV1 = Object.freeze({
  'automation.event.sources.list': AutomationEventSourcesListInputV1Schema,
  'automation.event.admit': AutomationEventAdmitInputV1Schema,
  'automation.event.source.status.report': AutomationEventSourceStatusReportV1Schema,
} as const satisfies Readonly<Record<AutomationEventActionIdV1, z.ZodMiniType>>);

export const AutomationEventActionOutputSchemasV1 = Object.freeze({
  'automation.event.sources.list': AutomationEventSourcesListResultV1Schema,
  'automation.event.admit': AutomationEventAdmitResultV1Schema,
  'automation.event.source.status.report': AutomationEventSourceStatusReportResultV1Schema,
} as const satisfies Readonly<Record<AutomationEventActionIdV1, z.ZodMiniType>>);

export const AUTOMATION_CONVERSATION_ACTION_IDS_V1 = ACTION_ID_FAMILIES_V1.automation_conversation;
export const AutomationConversationActionIdV1Schema = lazyZodSchema(() => z.enum(AUTOMATION_CONVERSATION_ACTION_IDS_V1));
export type AutomationConversationActionIdV1 = z.infer<typeof AutomationConversationActionIdV1Schema>;

export const AutomationConversationActionInputSchemasV1 = lazyDefinition(() => Object.freeze({
  'automation.conversation.targets.list': AutomationConversationTargetsListInputV1Schema,
  'automation.conversation.target.verify': AutomationConversationTargetVerifyInputV1Schema,
  'automation.conversation.admit': AutomationConversationAdmitInputV1Schema,
} as const satisfies Readonly<Record<AutomationConversationActionIdV1, z.ZodMiniType>>));

export const AutomationConversationActionOutputSchemasV1 = lazyDefinition(() => Object.freeze({
  'automation.conversation.targets.list': AutomationConversationTargetsListResultV1Schema,
  'automation.conversation.target.verify': AutomationConversationTargetVerifyResultV1Schema,
  'automation.conversation.admit': AutomationConversationAdmitResultV1Schema,
} as const satisfies Readonly<Record<AutomationConversationActionIdV1, z.ZodMiniType>>));
