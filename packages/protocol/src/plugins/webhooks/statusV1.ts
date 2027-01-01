import { createAnswerReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { AutomationEventAdmitUnresolvedStatusV1Schema } from '../../automations/automationEventAdmitStatusV1.js';
import { AutomationRunResultStoredV1Schema } from '../../automations/automationEventV1.js';
import { AutomationStoredContentEnvelopeV1Schema } from '../../automations/automationStoredContentEnvelopeV1.js';
import { AutomationIdV1Schema } from '../../automations/automationIdV1.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { ProviderObservedPowerV1Schema } from '../../machines/managed/providerFactsV1.js';
import { PluginMachineMaterializationRefV1Schema } from '../availability/materializationRefV1.js';
import { PluginContributionIdentityV1Schema } from '../contributionIdentity.js';
import { PluginWebhookDiagnosticCodeV1Schema, StoredPluginWebhookDeliveryContentV1Schema } from './deliveryV1.js';
import {
  PluginWebhookEndpointIdV1Schema,
  PluginWebhookSourceInstanceIdV1Schema,
  PluginWebhookEndpointReadinessV1Schema,
  PluginWebhookPublicUrlV1Schema,
  PluginWebhookDeliveryIdV1Schema,
  PluginWebhookDeliveryDiscardInputV1Schema,
  PluginWebhookDeliveryDiscardResultV1Schema,
  PluginWebhookDeliveryReplayInputV1Schema,
  PluginWebhookDeliveryReplayResultV1Schema,
} from './endpointV1.js';
export {
  PLUGIN_WEBHOOK_DELIVERY_DISCARD_HTTP_PATH_V1,
  PLUGIN_WEBHOOK_DELIVERY_REPLAY_HTTP_PATH_V1,
  PluginWebhookDeliveryDiscardInputV1Schema,
  PluginWebhookDeliveryDiscardResultV1Schema,
  PluginWebhookDeliveryReplayInputV1Schema,
  PluginWebhookDeliveryReplayResultV1Schema,
} from './endpointV1.js';
import { asProtocolZod } from "../actions/internalProtocolZodAdapter.js";

const TimestampSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.int()));
const RevisionSchema = lazyZodSchema(() => z.number().check(z.int(), z.positive(), z.int()));
const CountSchema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative()));

export const PLUGIN_WEBHOOK_AUTOMATION_ADMISSION_UNRESOLVED_MAX_TOTAL_COUNT_V1 = 10_000;
export const PLUGIN_WEBHOOK_AUTOMATION_ADMISSION_UNRESOLVED_MAX_ENTRIES_V1 = 100;
export const PLUGIN_WEBHOOK_AUTOMATION_ADMISSION_UNRESOLVED_MAX_CANONICAL_JSON_BYTES_V1 = 16 * 1024;
export const PLUGIN_WEBHOOK_ACCOUNT_STATUS_MAX_CANONICAL_JSON_BYTES_V1 = 4 * 1024 * 1024;

function canonicalJsonByteLength(value: unknown): number {
  return new TextEncoder().encode(createCanonicalJsonSigningInput(value)).byteLength;
}

export const PLUGIN_WEBHOOK_ACCOUNT_STATUS_HTTP_PATH_V1 = '/v1/plugins/webhooks/status/read';
export const PLUGIN_WEBHOOK_ACCOUNT_SAFE_STATUS_HTTP_PATH_V1 = '/v1/plugins/webhooks/status';
export const PLUGIN_WEBHOOK_DELIVERY_WAKE_READ_HTTP_PATH_V1 = '/v1/plugins/webhooks/delivery/wake/read';

export const PluginWebhookAccountWakeStatusQueryV1Schema = lazyZodSchema(() => z.object({
  wakeSourceInstanceId: z.optional(PluginWebhookSourceInstanceIdV1Schema),
}));

export const PluginWebhookDeliveryWakeQueryV1Schema = lazyZodSchema(() => z.object({
  connectionWake: z.optional(z.literal('1')),
  rentalWakeHold: z.optional(z.literal('1')),
}));

export const PluginWebhookDeliveryWakeReadInputV1Schema = lazyZodSchema(() => z.strictObject({
  deliveryId: PluginWebhookDeliveryIdV1Schema,
}));

export const PluginWebhookHostedStatusNoticeOutcomeV1Schema = lazyZodSchema(() => z.enum([
  'delivered', 'outcomeUnknown', 'notDelivered', 'refused',
]));

export const PluginWebhookDeliveryWakeReadResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  deliveryId: PluginWebhookDeliveryIdV1Schema,
  stages: z.array(z.enum(['received', 'statusNoteSent', 'wakingMachine', 'agentWorking', 'replied'])),
  machine: z.strictObject({
    machineId: z.nullable(z.string()),
    managedId: z.nullable(z.string()),
    power: z.nullable(ProviderObservedPowerV1Schema),
    rentalWakeOwnerAccountId: z.optional(z.string()),
  }),
  incoming: z.nullable(StoredPluginWebhookDeliveryContentV1Schema),
  incomingConversation: z.nullable(AutomationStoredContentEnvelopeV1Schema),
  statusNotice: z.nullable(z.strictObject({
    outcome: PluginWebhookHostedStatusNoticeOutcomeV1Schema,
    sentAt: z.nullable(TimestampSchema),
    text: z.string(),
  })),
  automationRunId: z.nullable(z.string()),
  repliedAt: z.nullable(TimestampSchema),
  reply: z.nullable(AutomationRunResultStoredV1Schema),
  connectionWake: z.optional(z.strictObject({
    receivedAt: TimestampSchema,
    agentStartedAt: z.nullable(TimestampSchema),
    wakeFailed: z.boolean(),
    endToEndEncrypted: z.boolean(),
  })),
})));

export type PluginWebhookDeliveryWakeReadResultV1 = z.infer<typeof PluginWebhookDeliveryWakeReadResultV1Schema>;

export const PluginWebhookAccountStatusRequestV1Schema = lazyZodSchema(() => z.strictObject({
  includeBrokerVerifier: z.optional(z.literal(true)),
  endpointCursor: z.optional(PluginWebhookEndpointIdV1Schema),
  pageSize: z._default(z.number().check(z.int(), z.minimum(1), z.maximum(100)), 50),
  deadLetterPageSize: z._default(z.number().check(z.int(), z.minimum(0), z.maximum(100)), 50),
}));

const PluginWebhookEndpointSafeStatusV1Schema = lazyZodSchema(() => z.strictObject({
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  revision: RevisionSchema,
  contribution: asProtocolZod(PluginContributionIdentityV1Schema),
  targetMaterialization: PluginMachineMaterializationRefV1Schema,
  sourceInstanceId: PluginWebhookSourceInstanceIdV1Schema,
  routing: z.enum(['accountEndpoint', 'providerInstallation']),
  providerSigningSecretRequired: z.optional(z.literal(true)),
  readiness: PluginWebhookEndpointReadinessV1Schema,
  targetStatus: z.enum(['current', 'unavailable']),
  createdAt: TimestampSchema,
  revokedAt: z.optional(TimestampSchema),
  queue: z.strictObject({
    queued: CountSchema,
    retrying: CountSchema,
    /** A recorded cause from one delivery currently queued for retry on this endpoint. */
    retryErrorCode: z.optional(PluginWebhookDiagnosticCodeV1Schema),
    claimed: CountSchema,
    deadLetter: CountSchema,
    oldestPendingAtMs: z.nullable(TimestampSchema),
  }),
  /**
   * Movable rows frozen away from `targetMaterialization`, aggregated across
   * however many times this endpoint moved. There is no single predecessor to
   * name once the target has moved more than once, and `movePending` needs
   * none: it selects by difference from the current target.
   */
  pendingTargetTransfer: z.optional(z.strictObject({
    eligibleDeliveryCount: CountSchema,
  })),
  brokerVerifier: z.optional(z.enum(['available', 'enrolled'])),
  privateCredential: z.optional(z.discriminatedUnion('status', [
    z.strictObject({ status: z.literal('available'), reEnrollment: z.optional(z.literal(true)) }),
    z.strictObject({ status: z.literal('enrolled'), resourceRevision: RevisionSchema }),
    z.strictObject({ status: z.literal('withdrawn') }),
  ])),
  credentialRotation: z.optional(z.strictObject({
    previousCredentialVersionId: z.string().check(z.trim(), z.minLength(1), z.maxLength(128)),
    previousAcceptUntilMs: TimestampSchema,
  })),
}));

export const PluginWebhookEndpointStatusV1Schema = lazyZodSchema(() => z.extend(
  PluginWebhookEndpointSafeStatusV1Schema, {
    publicUrl: PluginWebhookPublicUrlV1Schema,
    latestDeliveryId: z.optional(PluginWebhookDeliveryIdV1Schema),
  },
));

const PluginWebhookAutomationAdmissionUnresolvedEntryV1Schema = lazyZodSchema(() => z.strictObject({
  automationId: asProtocolZod(AutomationIdV1Schema),
  status: AutomationEventAdmitUnresolvedStatusV1Schema,
}));

/**
 * Host-derived diagnostic retained only with an exhausted Webhook delivery.
 * It is deliberately not part of the plugin-authored Action result contract.
 */
export const PluginWebhookAutomationAdmissionUnresolvedV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  kind: z.literal('automationAdmissionUnresolved'),
  totalCount: z.number().check(z.int(), z.minimum(1), z.maximum(PLUGIN_WEBHOOK_AUTOMATION_ADMISSION_UNRESOLVED_MAX_TOTAL_COUNT_V1)),
  entries: z.array(PluginWebhookAutomationAdmissionUnresolvedEntryV1Schema).check(z.minLength(1), z.maxLength(PLUGIN_WEBHOOK_AUTOMATION_ADMISSION_UNRESOLVED_MAX_ENTRIES_V1)),
  omittedCount: z.number().check(z.int(), z.nonnegative(), z.maximum(PLUGIN_WEBHOOK_AUTOMATION_ADMISSION_UNRESOLVED_MAX_TOTAL_COUNT_V1)),
}).check(z.superRefine((value, context) => {
  const expectedOmittedCount = value.totalCount - value.entries.length;
  if (expectedOmittedCount < 0) {
    context.addIssue({
      code: "custom",
      path: ['totalCount'],
      message: 'Unresolved Automation totalCount must include every retained entry',
    });
  }
  if (value.omittedCount !== expectedOmittedCount) {
    context.addIssue({
      code: "custom",
      path: ['omittedCount'],
      message: 'Unresolved Automation omittedCount must equal totalCount minus retained entries',
    });
  }
  for (let index = 1; index < value.entries.length; index += 1) {
    const previous = value.entries[index - 1]!.automationId;
    const current = value.entries[index]!.automationId;
    if (previous >= current) {
      context.addIssue({
        code: "custom",
        path: ['entries', index, 'automationId'],
        message: 'Unresolved Automation entries must be unique and sorted by exact Automation ID',
      });
    }
  }
  if (canonicalJsonByteLength(value) > PLUGIN_WEBHOOK_AUTOMATION_ADMISSION_UNRESOLVED_MAX_CANONICAL_JSON_BYTES_V1) {
    context.addIssue({
      code: "custom",
      message: 'Unresolved Automation summary exceeds the V1 canonical JSON byte limit',
    });
  }
})));

export const PluginWebhookDeadLetterStatusV1Schema = lazyZodSchema(() => z.strictObject({
  deliveryId: PluginWebhookDeliveryIdV1Schema,
  webhookEndpointId: PluginWebhookEndpointIdV1Schema,
  revision: z.number().check(z.int(), z.nonnegative(), z.int()),
  deliveryIdentityDigestPrefix: z.string().check(z.regex(/^[a-f0-9]{12}$/u)),
  errorCode: z.nullable(PluginWebhookDiagnosticCodeV1Schema),
  attemptCount: z.number().check(z.int(), z.nonnegative(), z.maximum(12)),
  replayCount: z.number().check(z.int(), z.nonnegative(), z.maximum(10)),
  receivedAtMs: TimestampSchema,
  deadLetteredAtMs: TimestampSchema,
  targetMaterialization: PluginMachineMaterializationRefV1Schema,
  automationAdmissionUnresolved: z.nullable(PluginWebhookAutomationAdmissionUnresolvedV1Schema),
}));

function accountStatusResultSchema<TEndpoint extends z.ZodMiniType>(endpoint: TEndpoint) {
  return z.strictObject({
    endpoints: z.array(endpoint).check(z.maxLength(100)),
    nextEndpointCursor: z.nullable(PluginWebhookEndpointIdV1Schema),
    deadLetters: z.array(PluginWebhookDeadLetterStatusV1Schema).check(z.maxLength(100)),
  }).check(z.superRefine((value, context) => {
    if (canonicalJsonByteLength(value) > PLUGIN_WEBHOOK_ACCOUNT_STATUS_MAX_CANONICAL_JSON_BYTES_V1) {
      context.addIssue({
        code: "custom",
        message: 'Plugin webhook Account status exceeds the V1 canonical JSON byte limit',
      });
    }
  }));
}

export const PluginWebhookAccountStatusResultV1Schema = createAnswerReadSchema(lazyZodSchema(() =>
  accountStatusResultSchema(PluginWebhookEndpointStatusV1Schema)));
export const PluginWebhookAccountSafeStatusResultV1Schema = lazyZodSchema(() =>
  accountStatusResultSchema(PluginWebhookEndpointSafeStatusV1Schema));

export type PluginWebhookAccountSafeStatusResultV1 = z.infer<typeof PluginWebhookAccountSafeStatusResultV1Schema>;
export type PluginWebhookAccountStatusRequestV1 = z.infer<typeof PluginWebhookAccountStatusRequestV1Schema>;
export type PluginWebhookAccountStatusResultV1 = z.infer<typeof PluginWebhookAccountStatusResultV1Schema>;
export type PluginWebhookAutomationAdmissionUnresolvedV1 = z.infer<
  typeof PluginWebhookAutomationAdmissionUnresolvedV1Schema
>;
export type PluginWebhookDeliveryReplayInputV1 = z.infer<typeof PluginWebhookDeliveryReplayInputV1Schema>;
export type PluginWebhookDeliveryReplayResultV1 = z.infer<typeof PluginWebhookDeliveryReplayResultV1Schema>;
export type PluginWebhookDeliveryDiscardInputV1 = z.infer<typeof PluginWebhookDeliveryDiscardInputV1Schema>;
export type PluginWebhookDeliveryDiscardResultV1 = z.infer<typeof PluginWebhookDeliveryDiscardResultV1Schema>;
