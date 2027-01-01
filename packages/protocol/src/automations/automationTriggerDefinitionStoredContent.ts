import type { RecoverySelectedResealHistory } from '../auth/recoveryHistoryV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { projectAutomationSubjectStructuralV1 } from './automationSubjectV1.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import type { JsonValue } from '../json/strictJsonValue.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { buildSep3415EventSourceInstanceIdV1, readSep3415ManagedWebhookSourceV1 } from '../mcp/protocol2026V1.js';

import {
  isAccountScopedBlobCiphertextForKind,
  openAccountScopedBlobCiphertext,
  sealAccountScopedBlobCiphertext,
  type AccountScopedContentCryptoMaterial,
  type AdmittedAccountWritePolicy,
} from '../crypto/accountScopedCipher.js';
import {
  PluginJsonValueV2Schema,
  type PluginJsonValueV2,
} from '../plugins/contributions/publicTypes.js';
import {
  AutomationQualifiedPluginContributionRefV1Schema,
  AutomationSourceSelectorIdV1Schema,
  type AutomationSourceSelectorIdV1,
  type AutomationQualifiedPluginContributionRefV1,
} from './automationEventDeclarationV1.js';
import {
  AutomationStoredContentEnvelopeV1Schema,
  type AutomationStoredContentEnvelopeV1,
  type AutomationEventTriggerDefinitionStoredPayloadV1,
} from './automationEventV1.js';
import type {
  AutomationPluginEventDefinitionTrigger,
  AutomationPluginEventEncryptedDefinitionTrigger,
  AutomationEncryptedTriggerDefinitionEnvelopeV1,
} from './automationTriggerDefinition.js';
import {
  AutomationTriggerIdSchema,
  AutomationTriggerRevisionSchema,
} from './automationTriggerIdentity.js';
export const AUTOMATION_TRIGGER_DEFINITION_ACCOUNT_SCOPED_BLOB_KIND_V1 =
  'automation_trigger_definition' as const;

/** The private-content owner excludes reference-only consent and Home check routing. */
export function automationTriggerHasPrivateDefinitionV1(trigger: Readonly<{ kind: string; consentFor?: unknown; homeViewCheck?: unknown }>): boolean {
  return trigger.kind === 'sessionLifecycle' || trigger.kind === 'prComment' || trigger.kind === 'ciFailed'
    || trigger.kind === 'pluginEvent' && trigger.homeViewCheck === undefined
    || trigger.kind === 'action' && trigger.consentFor === undefined;
}

/**
 * Durable private definition binding. Event routing identity remains public on its
 * AutomationTrigger row; PR selectors need only the common identity tuple. This
 * prevents private content replay onto another trigger kind, definition or revision.
 */
const AutomationTriggerDefinitionBindingBaseV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  automationId: z.string().check(z.minLength(1), z.maxLength(256)),
  triggerId: AutomationTriggerIdSchema,
  triggerRevision: AutomationTriggerRevisionSchema,
}));
export const AutomationTriggerDefinitionBindingV1Schema = lazyZodSchema(() => z.discriminatedUnion('triggerKind', [
  z.strictObject({ ...AutomationTriggerDefinitionBindingBaseV1Schema.shape, triggerKind: z.literal('action') }),
  z.strictObject({ ...AutomationTriggerDefinitionBindingBaseV1Schema.shape, triggerKind: z.literal('sessionLifecycle') }),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationTriggerDefinitionBindingBaseV1Schema, {
    triggerKind: z.literal('pluginEvent'),
    eventRef: asProtocolZod(AutomationQualifiedPluginContributionRefV1Schema),
    sourceSelectorId: AutomationSourceSelectorIdV1Schema,
  })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationTriggerDefinitionBindingBaseV1Schema, { triggerKind: z.literal('prComment') })),
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(AutomationTriggerDefinitionBindingBaseV1Schema, { triggerKind: z.literal('ciFailed') })),
]));
export type AutomationTriggerDefinitionBindingV1 = z.infer<
  typeof AutomationTriggerDefinitionBindingV1Schema
>;

/** The private payload compared before sealing and persisted by the Event writer. */
export function createAutomationPluginEventTriggerDefinitionV1(
  definition: AutomationPluginEventDefinitionTrigger,
  deploymentPreview?: AutomationEventTriggerDefinitionStoredPayloadV1['deploymentPreview'],
): AutomationEventTriggerDefinitionStoredPayloadV1 {
  return {
    v: 1,
    ...(definition.automationDisplay === undefined ? {} : { automationDisplay: definition.automationDisplay }),
    ...(definition.subject === undefined ? {} : { subject: definition.subject }),
    sourceInstanceId: definition.sourceInstanceId,
    ...(definition.observationTransport.kind === 'durablePush' ? {
      webhookRoutingSourceInstanceId: definition.observationTransport.webhookRoutingSourceInstanceId,
    } : {}),
    sourceConfig: definition.sourceConfig,
    displayLabel: definition.displayLabel,
    filter: definition.filter,
    ...(definition.overlapPolicy === undefined ? {} : { overlapPolicy: definition.overlapPolicy }),
    maximumObservationAgeMs: definition.maximumObservationAgeMs,
    ...(definition.defaultApprovalProfileId === undefined ? {} : { defaultApprovalProfileId: definition.defaultApprovalProfileId }),
    ...(definition.strangersCanWrite === false ? { strangersCanWrite: definition.strangersCanWrite } : {}),
    ...(deploymentPreview === undefined ? {} : { deploymentPreview }),
  };
}

/** Canonical mapping from caller-owned Event facts to a revision-bound private definition. */
export function sealAutomationPluginEventTriggerInputV1(params: Readonly<{
  binding: Extract<AutomationTriggerDefinitionBindingV1, { triggerKind: 'pluginEvent' }>;
  trigger: AutomationPluginEventDefinitionTrigger & Readonly<{ enabled: boolean }>;
  deploymentPreview?: AutomationEventTriggerDefinitionStoredPayloadV1['deploymentPreview'];
  enrollPrivateVerifier?: boolean;
  seal: (params: Readonly<{
    binding: Extract<AutomationTriggerDefinitionBindingV1, { triggerKind: 'pluginEvent' }>;
    definition: AutomationEventTriggerDefinitionStoredPayloadV1;
  }>) => AutomationEncryptedTriggerDefinitionEnvelopeV1;
}>): AutomationPluginEventEncryptedDefinitionTrigger & Readonly<{ enabled: boolean }> {
  const definition = params.trigger;
  const storedDefinition = createAutomationPluginEventTriggerDefinitionV1(definition, params.deploymentPreview);
  const managedSource = definition.observationTransport.kind === 'durablePush'
    ? null : readSep3415ManagedWebhookSourceV1(definition.eventRef, definition.sourceConfig);
  return {
    kind: 'pluginEvent',
    enabled: definition.enabled,
    ...projectAutomationSubjectStructuralV1(definition.subject),
    eventRef: definition.eventRef,
    sourceSelectorId: params.binding.sourceSelectorId,
    sourceContractVersion: definition.sourceContractVersion,
    observationTransport: definition.observationTransport,
    ...(managedSource ? { managedSep3415Webhook: {
      sourceInstanceId: buildSep3415EventSourceInstanceIdV1(managedSource),
      ...(params.enrollPrivateVerifier ? { enrollPrivateVerifier: true as const } : {}),
    } } : {}),
    triggerDefinitionEnvelope: params.seal({ binding: params.binding, definition: storedDefinition }),
  };
}

/**
 * The outer stored-content envelope stays canonical. Its plain or encrypted
 * payload is this strict binding wrapper, never a second envelope format.
 */
export const AutomationTriggerDefinitionStoredPayloadV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  binding: AutomationTriggerDefinitionBindingV1Schema,
  definition: PluginJsonValueV2Schema,
}));
export type AutomationTriggerDefinitionStoredPayloadV1 = z.infer<
  typeof AutomationTriggerDefinitionStoredPayloadV1Schema
>;

export type AutomationTriggerDefinitionStoredContentOpenFailureV1 =
  | Readonly<{ kind: 'materialUnavailable' }>
  | Readonly<{ kind: 'contentInvalid' }>
  | Readonly<{ kind: 'modeMismatch' }>
  | Readonly<{ kind: 'bindingMismatch' }>;

export type AutomationTriggerDefinitionStoredContentOpenResultV1 =
  | Readonly<{ kind: 'available'; definition: PluginJsonValueV2; requiresSep3415WebhookSigner?: true }>
  | AutomationTriggerDefinitionStoredContentOpenFailureV1;

export type AutomationTriggerDefinitionStoredContentOuterValidationV1 =
  | Readonly<{
      kind: 'available';
      envelope: AutomationStoredContentEnvelopeV1;
    }>
  | Exclude<AutomationTriggerDefinitionStoredContentOpenFailureV1,
    Readonly<{ kind: 'materialUnavailable' }>>;

type AutomationTriggerDefinitionStoredEnvelopeSealModeV1 =
  | Readonly<{ mode: 'plain' }>
  | Readonly<{
      mode: 'e2ee';
      material: AccountScopedContentCryptoMaterial;
      writePolicy: AdmittedAccountWritePolicy;
      randomBytes: (length: number) => Uint8Array;
    }>;

function sameBinding(
  left: AutomationTriggerDefinitionBindingV1,
  right: AutomationTriggerDefinitionBindingV1,
): boolean {
  return left.v === right.v
    && left.automationId === right.automationId
    && left.triggerId === right.triggerId
    && left.triggerRevision === right.triggerRevision
    && left.triggerKind === right.triggerKind
    && (left.triggerKind !== 'pluginEvent' || (right.triggerKind === 'pluginEvent'
      && left.eventRef.pluginId === right.eventRef.pluginId
      && left.eventRef.localId === right.eventRef.localId
      && left.sourceSelectorId === right.sourceSelectorId));
}

function projectReadableDefinition(
  binding: AutomationTriggerDefinitionBindingV1,
  definition: PluginJsonValueV2,
): PluginJsonValueV2 {
  if (binding.triggerKind !== 'pluginEvent' || definition === null || typeof definition !== 'object'
    || Array.isArray(definition) || !('sep3415WebhookSigningSecret' in definition)) return definition;
  const { sep3415WebhookSigningSecret: _secret, ...readable } = definition;
  return readable;
}

/** Applies the definition reader's projection after an Account history opener has opened its wrapper. */
export function projectAutomationTriggerDefinitionStoredPayloadForReadV1(payload: unknown): unknown {
  const parsed = createStoredReadSchema(AutomationTriggerDefinitionStoredPayloadV1Schema).safeParse(payload);
  if (!parsed.success) return null;
  const definition = projectReadableDefinition(parsed.data.binding, parsed.data.definition);
  return definition === parsed.data.definition ? payload : { ...parsed.data, definition };
}

/** Projects the private definition from a payload already opened by an Account content reader. */
export function readAutomationTriggerDefinitionStoredPayloadV1(params: Readonly<{
  binding: AutomationTriggerDefinitionBindingV1;
  payload: unknown;
}>): Exclude<AutomationTriggerDefinitionStoredContentOpenResultV1, Readonly<{ kind: 'materialUnavailable' | 'modeMismatch' }>> {
  return readBoundPayload(params.binding, params.payload);
}

type Sep3415WebhookSigningSecretAccess = 'appSaveAndEnrollment' | 'machineSubscribe' | 'saveWithoutSigner' | 'disableAndReseal';

function readBoundPayload(
  binding: AutomationTriggerDefinitionBindingV1,
  raw: unknown,
  signingSecretFor?: Sep3415WebhookSigningSecretAccess,
): ReturnType<typeof readAutomationTriggerDefinitionStoredPayloadV1> {
  const payload = createStoredReadSchema(AutomationTriggerDefinitionStoredPayloadV1Schema).safeParse(raw);
  if (!payload.success) return { kind: 'contentInvalid' };
  if (!sameBinding(payload.data.binding, binding)) return { kind: 'bindingMismatch' };
  const stored = payload.data.definition;
  if (signingSecretFor === 'appSaveAndEnrollment' || signingSecretFor === 'machineSubscribe'
    || signingSecretFor === 'disableAndReseal') {
    return { kind: 'available', definition: stored };
  }
  const definition = projectReadableDefinition(binding, stored);
  return { kind: 'available', definition,
    ...(signingSecretFor === 'saveWithoutSigner' && definition !== stored ? { requiresSep3415WebhookSigner: true } : {}),
  };
}

/**
 * Lets ciphertext-blind server readers reject cross-purpose Account blobs
 * before returning any opaque definition to a host.
 */
export function isAutomationTriggerDefinitionCiphertextV1(
  ciphertext: string,
): boolean {
  return isAccountScopedBlobCiphertextForKind({
    kind: AUTOMATION_TRIGGER_DEFINITION_ACCOUNT_SCOPED_BLOB_KIND_V1,
    ciphertext,
  });
}

/**
 * Validates the canonical outer envelope at a ciphertext-blind boundary. A
 * plaintext payload is fully bound here; encrypted binding is checked only by
 * the Account-material holder in the matching open helper.
 */
export function validateAutomationTriggerDefinitionStoredEnvelopeOuterForModeV1(
  params: Readonly<{
    mode: 'plain' | 'e2ee';
    binding: AutomationTriggerDefinitionBindingV1;
    envelope: unknown;
  }>,
): AutomationTriggerDefinitionStoredContentOuterValidationV1 {
  const binding = AutomationTriggerDefinitionBindingV1Schema.safeParse(params.binding);
  const envelope = createStoredReadSchema(AutomationStoredContentEnvelopeV1Schema).safeParse(params.envelope);
  if (!binding.success || !envelope.success) return { kind: 'contentInvalid' };
  if (
    (params.mode === 'plain' && envelope.data.t !== 'plain')
    || (params.mode === 'e2ee' && envelope.data.t !== 'encrypted')
  ) {
    return { kind: 'modeMismatch' };
  }
  if (envelope.data.t === 'encrypted') {
    return isAutomationTriggerDefinitionCiphertextV1(envelope.data.c)
      ? { kind: 'available', envelope: envelope.data }
      : { kind: 'contentInvalid' };
  }
  const payload = readAutomationTriggerDefinitionStoredPayloadV1({ binding: binding.data, payload: envelope.data.v });
  if (payload.kind !== 'available') return payload;
  if (projectAutomationTriggerDefinitionStoredPayloadForReadV1(envelope.data.v) !== envelope.data.v) return { kind: 'contentInvalid' };
  return { kind: 'available', envelope: envelope.data };
}

export function sealAutomationTriggerDefinitionStoredEnvelopeV1(params: Readonly<{
  binding: AutomationTriggerDefinitionBindingV1;
  definition: JsonValue;
}> & AutomationTriggerDefinitionStoredEnvelopeSealModeV1): AutomationStoredContentEnvelopeV1 {
  const payload = AutomationTriggerDefinitionStoredPayloadV1Schema.parse({
    v: 1,
    binding: params.binding,
    definition: params.definition,
  });
  if (params.mode === 'plain') {
    return AutomationStoredContentEnvelopeV1Schema.parse({ t: 'plain', v: {
      ...payload, definition: projectReadableDefinition(payload.binding, payload.definition),
    } });
  }
  return AutomationStoredContentEnvelopeV1Schema.parse({
    t: 'encrypted',
    c: sealAccountScopedBlobCiphertext({
      writePolicy: params.writePolicy,
      kind: AUTOMATION_TRIGGER_DEFINITION_ACCOUNT_SCOPED_BLOB_KIND_V1,
      material: params.material,
      payload,
      randomBytes: params.randomBytes,
    }),
  });
}

/**
 * The only Automation definition decrypting reader. It checks the purpose
 * byte, required wrapper fields, and exact row binding before revealing inner facts.
 */
export function openAutomationTriggerDefinitionStoredEnvelopeV1(params: Readonly<{
  mode: 'plain' | 'e2ee';
  binding: AutomationTriggerDefinitionBindingV1;
  envelope: unknown;
  material?: AccountScopedContentCryptoMaterial;
  predecessorHistory?: RecoverySelectedResealHistory;
  sep3415WebhookSigningSecretFor?: Sep3415WebhookSigningSecretAccess;
}>): AutomationTriggerDefinitionStoredContentOpenResultV1 {
  const binding = AutomationTriggerDefinitionBindingV1Schema.safeParse(params.binding);
  if (!binding.success) return { kind: 'contentInvalid' };
  const outer = validateAutomationTriggerDefinitionStoredEnvelopeOuterForModeV1({
    mode: params.mode,
    binding: binding.data,
    envelope: params.envelope,
  });
  if (outer.kind !== 'available') return outer;

  let rawPayload: unknown;
  if (outer.envelope.t === 'plain') {
    rawPayload = outer.envelope.v;
  } else {
    if (!params.material) return { kind: 'materialUnavailable' };
    const opened = openAccountScopedBlobCiphertext({
      kind: AUTOMATION_TRIGGER_DEFINITION_ACCOUNT_SCOPED_BLOB_KIND_V1,
      material: params.material,
      ciphertext: outer.envelope.c,
      predecessorHistory: params.predecessorHistory,
    });
    if (!opened) return { kind: 'contentInvalid' };
    rawPayload = opened.value;
  }
  return readBoundPayload(binding.data, rawPayload, params.mode === 'e2ee' ? params.sep3415WebhookSigningSecretFor : undefined);
}
