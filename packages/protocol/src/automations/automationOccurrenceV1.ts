import {
  HOME_VIEW_CHECK_REACHED_EVENT_REF_V1, HomeViewCheckReachedEvidenceV1Schema,
  isHomeViewCheckReachedEventV1, isPublicHomeViewCheckReachedEvidenceV1, type HomeViewCheckLocatorV1,
} from '../dataViews/homeViewCheckV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { hmac } from '@noble/hashes/hmac.js';
import { asProtocolZod } from "../plugins/actions/internalProtocolZodAdapter.js";
import { sha256 } from '@noble/hashes/sha2.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { AutomationOccurrenceKeyV1Schema, AutomationOccurrenceEvidenceEqualityTagV1Schema,
  type AutomationOccurrenceKeyV1, type AutomationOccurrenceEvidenceEqualityTagV1 } from './automationOccurrenceKeyV1.js';
export { AutomationOccurrenceKeyV1Schema, AutomationOccurrenceEvidenceEqualityTagV1Schema } from './automationOccurrenceKeyV1.js';
export type { AutomationOccurrenceKeyV1, AutomationOccurrenceEvidenceEqualityTagV1 } from './automationOccurrenceKeyV1.js';

import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import {
  computeCanonicalDomainSeparatedDigest,
  encodeCanonicalLengthDelimited,
} from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { McpUntrustedExternalEventEnvelopeV1Schema, SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '../mcp/protocol2026V1.js';
import {
  PluginContributionIdentityV1Schema,
  PluginContributionLocalIdSchema,
} from '../plugins/contributionIdentity.js';
import {
  PluginJsonValueV2Schema,
} from '../plugins/contributions/publicTypes.js';
import { PluginMachineMaterializationMachineIdV1Schema } from '../plugins/availability/materializationRefV1.js';
import { PluginIdSchema } from '../plugins/pluginId.js';
import {
  AutomationHostIdentifierV1Schema,
  AutomationIdV1Schema,
} from './automationIdV1.js';
import {
  AutomationEventPayloadV1Schema,
  AutomationEventSourceOrOccurrenceIdV1Schema,
} from './automationEventJsonBoundsV1.js';
import {
  AutomationOccurredAtV1Schema,
} from './automationOccurredAtV1.js';
// Type-only: the reply-context identity commits to the admitted delivery arm
// without this occurrence owner depending on the delivery module at runtime.
import { AutomationConversationScopedTriggerEvidenceV1Schema,
  type AutomationConversationScopedTriggerEvidenceV1,
  type AutomationConversationResultDeliveryV1 } from './automationResultDeliveryV1.js';
import {
  AutomationSourceSelectorIdV1JsonSchema,
  AutomationSourceSelectorIdV1Schema,
  type AutomationSourceSelectorIdV1,
} from './automationEventDeclarationV1.js';
import {
  AutomationTriggerIdSchema,
  type AutomationTriggerId,
} from './automationTriggerIdentity.js';
import {
  AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1,
  AutomationSessionLifecycleRequestKindSchema,
  AutomationSessionLifecycleFactsSchema,
} from './automationSessionLifecycle.js';
import { AutomationRunLifecycleOccurrenceEvidenceV1Schema } from './automationRunLifecycle.js';
import { AutomationActionOccurrenceEvidenceV1Schema } from './automationActionOccurrenceV1.js';
import { WorkflowRunIdV1Schema } from '../workflows/workflowIdsV1.js';
import type { JsonValue } from '../json/strictJsonValue.js';

export {
  AutomationSourceSelectorIdV1JsonSchema,
  AutomationSourceSelectorIdV1Schema,
  type AutomationSourceSelectorIdV1,
} from './automationEventDeclarationV1.js';
export {
  AutomationOccurredAtV1Schema,
  MAX_AUTOMATION_OCCURRED_AT_MS,
} from './automationOccurredAtV1.js';
export type { AutomationOccurredAtV1 } from './automationOccurredAtV1.js';

export const AUTOMATION_OCCURRENCE_KEY_DOMAIN_V1 =
  'happier.automation-occurrence.v1' as const;
export const AUTOMATION_OCCURRENCE_EQUALITY_DOMAIN_V1 =
  'happier.automation-occurrence-equality.v1' as const;
export const AUTOMATION_MANUAL_OCCURRENCE_KEY_DOMAIN_V1 =
  'happier.automation-manual-occurrence.v1' as const;

const UTF8_ENCODER = new TextEncoder();
function boundedNfcString(maxUtf8Bytes: number, label: string) {
  return z.string().check(z.trim(), z.minLength(1), z.superRefine((value, context) => {
    if (value !== value.normalize('NFC')) {
      context.addIssue({
        code: "custom",
        message: `${label} must be NFC-normalized`,
      });
    }
    if (UTF8_ENCODER.encode(value).byteLength > maxUtf8Bytes) {
      context.addIssue({
        code: "custom",
        message: `${label} exceeds its UTF-8 byte limit`,
      });
    }
  }));
}

const OCCURRENCE_ID_SCHEMA = lazyZodSchema(() => AutomationEventSourceOrOccurrenceIdV1Schema);
export const AutomationConversationBindingIdV1Schema = boundedNfcString(
  256,
  'Conversation binding identifiers',
);
/**
 * Immutable logical caller identity retained with a Conversation occurrence.
 * Materialization and generation are intentionally excluded: they are
 * currentness facts at admission, not rejoin identity across a rollover.
 */
export const AutomationConversationAdmissionCallerIdentityV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  contributionLocalId: asProtocolZod(PluginContributionLocalIdSchema),
  machineId: PluginMachineMaterializationMachineIdV1Schema,
}));
export type AutomationConversationAdmissionCallerIdentityV1 = z.infer<
  typeof AutomationConversationAdmissionCallerIdentityV1Schema
>;
export const AutomationManualIdempotencyKeyV1Schema = boundedNfcString(
  191,
  'Manual idempotency keys',
);
export type AutomationManualIdempotencyKeyV1 = z.infer<
  typeof AutomationManualIdempotencyKeyV1Schema
>;

/** Maps a caller occurrence identity into the existing durable Run occurrence key. */
export function deriveAutomationManualOccurrenceKeyV1(params: Readonly<{
  automationId: z.input<typeof AutomationIdV1Schema>;
  idempotencyKey: z.input<typeof AutomationManualIdempotencyKeyV1Schema>;
}>): AutomationOccurrenceKeyV1 {
  return AutomationOccurrenceKeyV1Schema.parse(
    computeCanonicalDomainSeparatedDigest(
      AUTOMATION_MANUAL_OCCURRENCE_KEY_DOMAIN_V1,
      [
        '1',
        AutomationIdV1Schema.parse(params.automationId),
        AutomationManualIdempotencyKeyV1Schema.parse(params.idempotencyKey),
      ],
    ),
  );
}

export const AutomationPluginEventOccurrenceEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  kind: z.literal('pluginEvent'),
  eventRef: asProtocolZod(PluginContributionIdentityV1Schema),
  sourceSelectorId: AutomationSourceSelectorIdV1Schema,
  occurrenceId: OCCURRENCE_ID_SCHEMA,
  occurredAt: AutomationOccurredAtV1Schema,
  payload: asProtocolZod(AutomationEventPayloadV1Schema),
}).check(z.refine((evidence) => !isHomeViewCheckReachedEventV1(evidence.eventRef)
  || isPublicHomeViewCheckReachedEvidenceV1(evidence))));
export type AutomationPluginEventOccurrenceEvidenceV1 = z.infer<
  typeof AutomationPluginEventOccurrenceEvidenceV1Schema
>;

/** Exact due instant for one independently scheduled trigger occurrence. */
export const AutomationScheduleOccurrenceEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  kind: z.literal('schedule'),
  scheduledFor: AutomationOccurredAtV1Schema,
}));
export type AutomationScheduleOccurrenceEvidenceV1 = z.infer<
  typeof AutomationScheduleOccurrenceEvidenceV1Schema
>;

/** Minimal immutable identity for one canonical Session lifecycle occurrence. */
const SESSION_LIFECYCLE_OCCURRENCE_SHAPE = {
  v: z.literal(1),
  kind: z.literal('sessionLifecycle'),
  sourceSessionId: boundedNfcString(256, 'Source Session identifiers'),
  occurredAt: AutomationOccurredAtV1Schema,
  facts: z.optional(lazyZodSchema(() => AutomationSessionLifecycleFactsSchema)),
} as const;
export const AutomationSessionLifecycleOccurrenceEvidenceV1Schema = lazyZodSchema(() => z.discriminatedUnion('event', [
  z.strictObject({
    ...SESSION_LIFECYCLE_OCCURRENCE_SHAPE,
    event: z.enum(['parentTurnStarted', 'parentTurnCompleted', 'parentTurnFailed', 'parentTurnCancelled']),
    sourceTurnId: boundedNfcString(256, 'Source turn identifiers'),
  }),
  z.strictObject({
    ...SESSION_LIFECYCLE_OCCURRENCE_SHAPE,
    event: z.literal('userActionRequired'),
    sourceTurnId: boundedNfcString(256, 'Source turn identifiers'),
    requestId: boundedNfcString(256, 'User-action request identifiers'),
    requestKind: AutomationSessionLifecycleRequestKindSchema,
  }),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.strictObject({
    ...SESSION_LIFECYCLE_OCCURRENCE_SHAPE,
    event: z.literal('sessionStarted'),
  })),
  z.strictObject({
    ...SESSION_LIFECYCLE_OCCURRENCE_SHAPE,
    event: z.literal('sessionArchived'),
    /** Supplied only after the archive owner authenticates the Run publisher. */
    originRunId: z.optional(WorkflowRunIdV1Schema),
  }),
  z.strictObject({
    ...SESSION_LIFECYCLE_OCCURRENCE_SHAPE,
    event: z.enum(AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1),
    sourceTurnId: z.optional(boundedNfcString(256, 'Source turn identifiers')),
    /** Optional content-free deduplication key (e.g. threshold crossing id or PR event id). */
    signalId: z.optional(boundedNfcString(256, 'Signal identifiers')),
  }).check(z.refine(value => value.event !== 'turnCommitted' || value.sourceTurnId !== undefined,
    { path: ['sourceTurnId'], message: 'A commit occurrence requires a source turn' })),
]));
export type AutomationSessionLifecycleOccurrenceEvidenceV1 = z.infer<
  typeof AutomationSessionLifecycleOccurrenceEvidenceV1Schema
>;

export const AutomationTriggerOccurrenceEvidenceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  AutomationActionOccurrenceEvidenceV1Schema,
  AutomationScheduleOccurrenceEvidenceV1Schema,
  AutomationPluginEventOccurrenceEvidenceV1Schema,
  AutomationSessionLifecycleOccurrenceEvidenceV1Schema,
  AutomationRunLifecycleOccurrenceEvidenceV1Schema,
]));
export type AutomationTriggerOccurrenceEvidenceV1 = z.infer<
  typeof AutomationTriggerOccurrenceEvidenceV1Schema
>;

/**
 * Creates the sole canonical evidence projection for one Plugin Event
 * occurrence. Hosts use this before either persisting plaintext evidence or
 * sealing E2EE trigger evidence; plugins never supply the envelope shape.
 */
export function buildAutomationPluginEventOccurrenceEvidenceV1(params: Readonly<{
  eventRef: z.input<typeof PluginContributionIdentityV1Schema>;
  sourceSelectorId: z.input<typeof AutomationSourceSelectorIdV1Schema>;
  occurrenceId: z.input<typeof OCCURRENCE_ID_SCHEMA>;
  occurredAt: z.input<typeof AutomationOccurredAtV1Schema>;
  payload: z.input<typeof AutomationEventPayloadV1Schema>;
}>): AutomationPluginEventOccurrenceEvidenceV1 {
  return AutomationPluginEventOccurrenceEvidenceV1Schema.parse({
    v: 1,
    kind: 'pluginEvent',
    ...params,
  });
}

export const AutomationConversationOccurrenceEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  kind: z.literal('conversation'),
  bindingId: AutomationConversationBindingIdV1Schema,
  occurrenceId: OCCURRENCE_ID_SCHEMA,
  occurredAt: AutomationOccurredAtV1Schema,
  caller: AutomationConversationAdmissionCallerIdentityV1Schema,
  input: PluginJsonValueV2Schema,
  replyContextIdentity: boundedNfcString(512, 'Reply-context identities'),
  hostEvidence: z.optional(AutomationConversationScopedTriggerEvidenceV1Schema),
}));
export type AutomationConversationOccurrenceEvidenceV1 = z.infer<
  typeof AutomationConversationOccurrenceEvidenceV1Schema
>;

export const AUTOMATION_CONVERSATION_REPLY_CONTEXT_IDENTITY_DOMAIN_V1 =
  'happier.automation-conversation-reply-context.v1' as const;

/**
 * The opaque reply-context identity retained inside Conversation occurrence
 * evidence. It commits the immutable occurrence to the exact Account mode and
 * delivery arm that was admitted, so occurrence equality still covers the
 * reply handoff for an Account whose evidence the server cannot read.
 */
export function deriveAutomationConversationReplyContextIdentityV1(params: Readonly<{
  accountMode: 'plain' | 'e2ee';
  resultDelivery: AutomationConversationResultDeliveryV1;
}>): string {
  return computeCanonicalDomainSeparatedDigest(
    AUTOMATION_CONVERSATION_REPLY_CONTEXT_IDENTITY_DOMAIN_V1,
    [
      '1',
      params.accountMode,
      createCanonicalJsonSigningInput(params.resultDelivery),
    ],
  );
}

/**
 * Creates the sole canonical evidence projection for one Conversation
 * occurrence. The plain server writer and the E2EE admission host both build
 * it here, so a sealed occurrence and a plaintext one describe the same
 * immutable facts and derive the same occurrence key.
 */
export function buildAutomationConversationOccurrenceEvidenceV1(params: Readonly<{
  accountMode: 'plain' | 'e2ee';
  bindingId: z.input<typeof AutomationConversationBindingIdV1Schema>;
  occurrenceId: z.input<typeof OCCURRENCE_ID_SCHEMA>;
  occurredAt: z.input<typeof AutomationOccurredAtV1Schema>;
  caller: AutomationConversationAdmissionCallerIdentityV1;
  sender: unknown;
  text: string;
  prUpdate?: JsonValue;
  resultDelivery: AutomationConversationResultDeliveryV1;
  hostEvidence?: AutomationConversationScopedTriggerEvidenceV1;
}>): AutomationConversationOccurrenceEvidenceV1 {
  return AutomationConversationOccurrenceEvidenceV1Schema.parse({
    v: 1,
    kind: 'conversation',
    bindingId: params.bindingId,
    occurrenceId: params.occurrenceId,
    occurredAt: params.occurredAt,
    caller: params.caller,
    ...(params.hostEvidence ? { hostEvidence: params.hostEvidence } : {}),
    input: {
      sender: params.sender,
      text: params.text,
      ...(params.prUpdate === undefined ? {} : { prUpdate: params.prUpdate }),
    },
    replyContextIdentity: deriveAutomationConversationReplyContextIdentityV1({
      accountMode: params.accountMode,
      resultDelivery: params.resultDelivery,
    }),
  });
}

export const AutomationOccurrenceEvidenceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  AutomationActionOccurrenceEvidenceV1Schema,
  AutomationScheduleOccurrenceEvidenceV1Schema,
  AutomationPluginEventOccurrenceEvidenceV1Schema,
  AutomationSessionLifecycleOccurrenceEvidenceV1Schema,
  AutomationRunLifecycleOccurrenceEvidenceV1Schema,
  AutomationConversationOccurrenceEvidenceV1Schema,
]));
export type AutomationOccurrenceEvidenceV1 = z.infer<
  typeof AutomationOccurrenceEvidenceV1Schema
>;
export const AutomationOccurrenceEvidenceV1ReadSchema = createStoredReadSchema(AutomationOccurrenceEvidenceV1Schema);

const AutomationOccurrenceEvidenceEqualityInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    accountId: asProtocolZod(AutomationHostIdentifierV1Schema),
    automationId: asProtocolZod(AutomationIdV1Schema),
    triggerId: AutomationTriggerIdSchema,
    occurrenceKey: AutomationOccurrenceKeyV1Schema,
    evidence: AutomationTriggerOccurrenceEvidenceV1Schema,
  }),
  z.strictObject({
    accountId: asProtocolZod(AutomationHostIdentifierV1Schema),
    automationId: asProtocolZod(AutomationIdV1Schema),
    occurrenceKey: AutomationOccurrenceKeyV1Schema,
    evidence: AutomationConversationOccurrenceEvidenceV1Schema,
  }),
]));

function isSessionLifecycleSignalOccurrenceEvidence(
  evidence: AutomationSessionLifecycleOccurrenceEvidenceV1,
): evidence is Extract<
  AutomationSessionLifecycleOccurrenceEvidenceV1,
  { event: (typeof AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1)[number] }
> {
  // Lifecycle-first imports reach this module before the event list initializes.
  return (AUTOMATION_SESSION_LIFECYCLE_SIGNAL_EVENTS_V1 as readonly string[]).includes(evidence.event);
}

function occurrenceKeyParts(input:
  | Readonly<{ triggerId: AutomationTriggerId; evidence: AutomationTriggerOccurrenceEvidenceV1 }>
  | AutomationConversationOccurrenceEvidenceV1,
): readonly string[] {
  if ('triggerId' in input) {
    if (input.evidence.kind === 'action') {
      return ['1', input.evidence.kind, input.triggerId, input.evidence.actionId,
        input.evidence.requestId, input.evidence.phase];
    }
    if (input.evidence.kind === 'schedule') {
      return [
        '1',
        input.evidence.kind,
        input.triggerId,
        String(input.evidence.scheduledFor),
      ];
    }
    if (input.evidence.kind === 'sessionLifecycle') {
      if (isSessionLifecycleSignalOccurrenceEvidence(input.evidence)) {
        return [
          '1',
          input.evidence.kind,
          input.triggerId,
          input.evidence.event,
          input.evidence.sourceSessionId,
          // Cost keeps the existing once-per-Session identity even when its cause can name a turn.
          input.evidence.event === 'costThresholdReached' ? '' : input.evidence.sourceTurnId ?? '',
          input.evidence.event === 'turnCommitted' ? '' : input.evidence.signalId ?? String(input.evidence.occurredAt),
          // One tool call can offer a replacement plan. Retries keep the original offer time.
          ...(input.evidence.event === 'planProposed' ? [String(input.evidence.occurredAt)] : []),
        ];
      }
      if (!('sourceTurnId' in input.evidence)) {
        return ['1', input.evidence.kind, input.triggerId, input.evidence.event,
          input.evidence.sourceSessionId,
          input.evidence.event === 'sessionStarted' ? '' : String(input.evidence.occurredAt)];
      }
      return [
        '1',
        input.evidence.kind,
        input.triggerId,
        input.evidence.event,
        input.evidence.sourceSessionId,
        input.evidence.sourceTurnId,
        input.evidence.event === 'userActionRequired' ? input.evidence.requestId ?? '' : '',
        // One tool call can ask again after an answer. A request shown again keeps its first time.
        ...(input.evidence.event === 'userActionRequired' ? [String(input.evidence.occurredAt)] : []),
      ];
    }
    if (input.evidence.kind === 'runLifecycle') {
      return ['1', input.evidence.kind, input.triggerId, createCanonicalJsonSigningInput(input.evidence.source),
        input.evidence.condition, String(input.evidence.sourceRevision)];
    }
    return [
      '1',
      input.evidence.kind,
      input.triggerId,
      input.evidence.eventRef.pluginId,
      input.evidence.eventRef.localId,
      input.evidence.sourceSelectorId,
      input.evidence.occurrenceId,
    ];
  }
  // Mirrors the Plugin Event branch: an occurrence identity is namespaced by
  // the plugin that owns the trigger, so two plugins observing the same
  // conversation binding and occurrence id never collide on one Run.
  return [
    '1',
    input.kind,
    input.caller.pluginId,
    input.bindingId,
    input.occurrenceId,
  ];
}

/**
 * The one persisted external-occurrence identity. It deliberately excludes
 * template version, observed time, filters, and payload so a replay of the
 * same provider occurrence rejoins after a definition refresh.
 */
export function deriveAutomationOccurrenceKeyV1(
  input:
    | Readonly<{
      triggerId: z.input<typeof AutomationTriggerIdSchema>;
      evidence: z.input<typeof AutomationTriggerOccurrenceEvidenceV1Schema>;
    }>
    | z.input<typeof AutomationConversationOccurrenceEvidenceV1Schema>,
): AutomationOccurrenceKeyV1 {
  const parsed = 'triggerId' in input
    ? {
      triggerId: AutomationTriggerIdSchema.parse(input.triggerId),
      evidence: AutomationTriggerOccurrenceEvidenceV1Schema.parse(input.evidence),
    }
    : AutomationConversationOccurrenceEvidenceV1Schema.parse(input);
  return AutomationOccurrenceKeyV1Schema.parse(
    computeCanonicalDomainSeparatedDigest(
      AUTOMATION_OCCURRENCE_KEY_DOMAIN_V1,
      occurrenceKeyParts(parsed),
    ),
  );
}

/** The same public occurrence selects the Run at admission and when opening a check notice. */
export function buildHomeViewCheckReachedOccurrenceV1(input: Readonly<{
  source: HomeViewCheckLocatorV1;
  at: number;
  triggerId: string;
  sourceSelectorId: string;
}>) {
  const { source, at, triggerId, sourceSelectorId } = input;
  const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({
    eventRef: HOME_VIEW_CHECK_REACHED_EVENT_REF_V1, sourceSelectorId, occurredAt: at,
    occurrenceId: JSON.stringify([source.automationId, source.triggerId, at]),
    payload: HomeViewCheckReachedEvidenceV1Schema.parse({ ...source, at, reached: true }),
  });
  return { evidence, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence }) };
}

/** SEP-3415 keeps the original provider timestamp in the Event payload. */
export function isAutomationEventOccurredAtEvidenceV1(eventRef: Readonly<{ pluginId: string }>): boolean {
  return eventRef.pluginId !== SEP3415_MCP_EVENTS_PLUGIN_ID_V1;
}

export function projectImmutableAutomationOccurrenceEvidenceV1(
  evidence: AutomationOccurrenceEvidenceV1,
): unknown {
  if (evidence.kind !== 'pluginEvent' || isAutomationEventOccurredAtEvidenceV1(evidence.eventRef)) {
    return evidence;
  }
  const parsed = McpUntrustedExternalEventEnvelopeV1Schema.safeParse(evidence.payload);
  if (!parsed.success) return evidence;

  // The provider timestamp stays in the payload even when the delivery supplies occurredAt.
  const { cursor, receivedAtMs, ...event } = parsed.data;
  const { occurredAt, ...providerEvidence } = evidence;
  return { ...providerEvidence, payload: event };
}

function encodeAutomationOccurrenceEvidenceEqualityInputV1(
  input: z.input<typeof AutomationOccurrenceEvidenceEqualityInputV1Schema>,
): Uint8Array {
  const parsed = AutomationOccurrenceEvidenceEqualityInputV1Schema.parse(input);
  const derivedOccurrenceKey = 'triggerId' in parsed
    ? deriveAutomationOccurrenceKeyV1({ triggerId: parsed.triggerId, evidence: parsed.evidence })
    : deriveAutomationOccurrenceKeyV1(parsed.evidence);
  if (parsed.occurrenceKey !== derivedOccurrenceKey) {
    throw new TypeError('Automation occurrence equality input must use the occurrence key derived from its evidence');
  }
  return encodeCanonicalLengthDelimited([
    AUTOMATION_OCCURRENCE_EQUALITY_DOMAIN_V1,
    '1',
    parsed.accountId,
    parsed.automationId,
    'triggerId' in parsed ? parsed.triggerId : '',
    parsed.occurrenceKey,
    createCanonicalJsonSigningInput(projectImmutableAutomationOccurrenceEvidenceV1(parsed.evidence)),
  ]);
}

/**
 * Canonical, length-delimited equality input. This is host-only input to the
 * E2EE tag calculation; plugins never provide an equality digest or tag.
 */
export function serializeAutomationOccurrenceEvidenceEqualityV1(
  input: z.input<typeof AutomationOccurrenceEvidenceEqualityInputV1Schema>,
): string {
  return encodeBase64(
    encodeAutomationOccurrenceEvidenceEqualityInputV1(input),
    'base64url',
  );
}

/**
 * Creates the opaque E2EE rejoin tag from a key already purpose-separated by
 * the Account-content owner. The server stores and compares this tag but does
 * not derive it from plugin input or decrypt it as an occurrence identity.
 */
export function deriveAutomationOccurrenceEvidenceEqualityTagV1(
  params:
    | Readonly<{
      purposeSeparatedAccountKey: Uint8Array;
      accountId: string;
      automationId: string;
      triggerId: z.input<typeof AutomationTriggerIdSchema>;
      occurrenceKey: AutomationOccurrenceKeyV1;
      evidence: AutomationTriggerOccurrenceEvidenceV1;
    }>
    | Readonly<{
      purposeSeparatedAccountKey: Uint8Array;
      accountId: string;
      automationId: string;
      occurrenceKey: AutomationOccurrenceKeyV1;
      evidence: AutomationConversationOccurrenceEvidenceV1;
    }>,
): AutomationOccurrenceEvidenceEqualityTagV1 {
  if (!(params.purposeSeparatedAccountKey instanceof Uint8Array)
    || params.purposeSeparatedAccountKey.byteLength !== 32) {
    throw new TypeError('Automation occurrence equality requires one 32-byte purpose-separated Account key');
  }
  const equalityInput = 'triggerId' in params
    ? {
      accountId: params.accountId,
      automationId: params.automationId,
      triggerId: params.triggerId,
      occurrenceKey: params.occurrenceKey,
      evidence: params.evidence,
    }
    : {
      accountId: params.accountId,
      automationId: params.automationId,
      occurrenceKey: params.occurrenceKey,
      evidence: params.evidence,
    };
  return AutomationOccurrenceEvidenceEqualityTagV1Schema.parse(
    encodeBase64(
      hmac(
        sha256,
        params.purposeSeparatedAccountKey,
        encodeAutomationOccurrenceEvidenceEqualityInputV1(equalityInput),
      ),
      'base64url',
    ),
  );
}
