import { buildBackendTargetKeyV2 } from '../../backends/targets/backendTargetRefV2.js';
import type { PersistedBackendTargetRefV2 } from '../../backends/targets/backendTargetRefV2.js';
import type { SessionModelSelection } from '../../providers/selection/v2.js';
import type { TeamCredentialProviderModelSelectionV1 } from './providerModelSelectionV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { QualifiedConnectedAccountPurposeV1Schema } from '../../connect/connectedAccountPurposeIdentity.js';
import { TeamCredentialRouteV1Schema, SessionTeamCredentialNativeDeliveryV1Schema } from './deliveryV1.js';
export { SessionTeamCredentialNativeDeliveryV1Schema, type SessionTeamCredentialNativeDeliveryV1 } from './deliveryV1.js';
import { ProviderWireProtocolSchema } from '../../providers/capabilities/v1.js';
import { ProviderAgentTargetKeySchema, ProviderModelIdSchema, ProviderMachineIdSchema } from '../../providers/ids.js';
import { TeamCredentialProviderApplicationV1Schema } from './providerModelCatalogV1.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { AgentModelOptionValueIdSchema, AgentModelOptionSchema, ProviderModelDescriptorV1Schema, type ProviderModelDescriptorV1 } from '../../models/descriptor.js';
import { isProviderThinkingSwitchValue, readProviderReasoningEffortOption } from '../../providers/catalog/reasoningEffort.js';

export const SessionTeamCredentialNativeSourceV1Schema = lazyZodSchema(() => z.strictObject({
  sourceRevision: z.string().check(z.minLength(1), z.maxLength(512)),
  providerTicket: SessionTeamCredentialNativeDeliveryV1Schema.shape.providerTicket,
}));

const TeamDirectModelReasoningV1Schema = lazyZodSchema(() => z.strictObject({
  thinkingControl: z.nonoptional(ProviderModelDescriptorV1Schema.shape.thinkingControl),
  option: z.omit(AgentModelOptionSchema, { overridesWhenOn: true }),
}).check(z.refine(({ option }) =>
  readProviderReasoningEffortOption({ capabilities: { reasoningControls: 'supported' }, modelOptions: [option] }) !== null
    && option.options?.every(choice => isProviderThinkingSwitchValue(choice.value)) === true,
'Expected a binary reasoning option')));

export type TeamDirectModelReasoningV1 = z.infer<typeof TeamDirectModelReasoningV1Schema>;

/** Only the binary control for this exact catalog model travels with a Direct pick. */
export function readTeamDirectModelReasoningV1(descriptor: ProviderModelDescriptorV1): TeamDirectModelReasoningV1 | undefined {
  if (!descriptor.thinkingControl) return undefined;
  const parsed = TeamDirectModelReasoningV1Schema.safeParse({
    thinkingControl: descriptor.thinkingControl, option: readProviderReasoningEffortOption(descriptor),
  });
  return parsed.success ? parsed.data : undefined;
}

export const SessionTeamCredentialProviderModelSelectionV1Schema = lazyZodSchema(() => z.strictObject({
  agentTargetKey: ProviderAgentTargetKeySchema,
  modelId: ProviderModelIdSchema,
  application: z.optional(TeamCredentialProviderApplicationV1Schema),
  executionMachineId: z.optional(ProviderMachineIdSchema),
  nativeSource: z.optional(SessionTeamCredentialNativeSourceV1Schema),
  reasoning: z.optional(z.nullable(TeamDirectModelReasoningV1Schema)),
  requestedReasoningEffort: z.optional(AgentModelOptionValueIdSchema),
  /** Home's policy decision for this binding. An authored intent cannot grant itself admission. */
  directAdmission: z.optional(z.strictObject({
    allowedProtocols: z.optional(z.array(ProviderWireProtocolSchema).check(z.minLength(1))),
    reasoningEffort: z.optional(z.strictObject({
      allowedValues: z.array(AgentModelOptionValueIdSchema).check(z.minLength(1)),
      value: AgentModelOptionValueIdSchema,
    }).check(z.refine(({ allowedValues, value }) => allowedValues.includes(value), 'Expected an admitted reasoning effort'))),
  })),
}).check(z.superRefine((selection, context) => {
  if (selection.application && selection.application.agentTargetKey !== selection.agentTargetKey) {
    context.addIssue({ code: 'custom', path: ['application'], message: 'Application must match the selected Agent target' });
  }
  if ((selection.application === undefined) !== (selection.executionMachineId === undefined)) {
    context.addIssue({ code: 'custom', message: 'Application and execution Machine must be accepted together' });
  }
})));
export type SessionTeamCredentialProviderModelSelectionV1 = z.infer<typeof SessionTeamCredentialProviderModelSelectionV1Schema>;

/** The executing computer resolves these three for itself; a person's request usually leaves them out. */
const RESOLVED_BY_EXECUTING_MACHINE = ['application', 'executionMachineId', 'nativeSource'] as const;

/** Does the resolved selection keep everything the person's request names? The caller still proves
 * that what the computer added belongs to this computer and this start. */
export function isRequestedTeamCredentialProviderModelSelectionV1(
  requested: SessionTeamCredentialProviderModelSelectionV1 | undefined,
  resolved: SessionTeamCredentialProviderModelSelectionV1 | undefined,
): boolean {
  if (!requested || !resolved) return false;
  const compared = { ...resolved };
  for (const field of RESOLVED_BY_EXECUTING_MACHINE) if (requested[field] === undefined) delete compared[field];
  return sameStrictJsonValue(requested, compared);
}

export const SessionTeamCredentialProviderModelSlotV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('provider_model'),
}));

export const SessionTeamCredentialConnectedServicePurposeSlotV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('connected_service_purpose'),
  purpose: QualifiedConnectedAccountPurposeV1Schema,
}));

export const SessionTeamCredentialSlotV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  SessionTeamCredentialProviderModelSlotV1Schema,
  SessionTeamCredentialConnectedServicePurposeSlotV1Schema,
]));

export type SessionTeamCredentialSlotV1 = z.infer<typeof SessionTeamCredentialSlotV1Schema>;

/**
 * Browser-safe fresh-Session credential selection. The existing-Session
 * mutation contract lives in `sessionBindingV1.ts` because it additionally
 * carries the owner-metadata patch and its runtime crypto implementation.
 */
export const SessionTeamCredentialBindingIntentV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({
    v: z.literal(1), slot: SessionTeamCredentialSlotV1Schema,
    resourceId: z.string().check(z.minLength(1)), expectedResourceRevision: z.number().check(z.int(), z.nonnegative()),
    deliveryMode: TeamCredentialRouteV1Schema,
    /** Exact Team route for Provider-model bindings; retained inputs may omit it. */
    teamId: z.optional(z.nullable(z.string().check(z.minLength(1)))),
    providerModelSelection: z.optional(SessionTeamCredentialProviderModelSelectionV1Schema),
    nativeDelivery: z.optional(SessionTeamCredentialNativeDeliveryV1Schema),
  }).check(z.superRefine((intent, context) => {
    if (intent.providerModelSelection && intent.slot.kind !== 'provider_model') {
      context.addIssue({ code: 'custom', path: ['providerModelSelection'], message: 'Provider selection requires the Provider-model slot' });
    }
    if (intent.providerModelSelection?.reasoning !== undefined && intent.deliveryMode !== 'direct') {
      context.addIssue({ code: 'custom', path: ['providerModelSelection', 'reasoning'], message: 'Reasoning observation requires Direct delivery' });
    }
    const application = intent.providerModelSelection?.application;
    if (application && 'kind' in application && intent.deliveryMode !== 'direct') {
      context.addIssue({ code: 'custom', path: ['providerModelSelection', 'application'], message: 'Custom applications require Direct delivery' });
    }
    if (intent.nativeDelivery && (intent.slot.kind !== 'provider_model' || intent.deliveryMode !== 'vendor-native')) {
      context.addIssue({ code: 'custom', path: ['nativeDelivery'], message: 'Native references require native Provider delivery' });
    }
  })),
  z.strictObject({ v: z.literal(1), slot: SessionTeamCredentialSlotV1Schema, resourceId: z.null() }),
]));
export type SessionTeamCredentialBindingIntentV1 = z.infer<typeof SessionTeamCredentialBindingIntentV1Schema>;

type TeamProviderBinding = Pick<TeamCredentialProviderModelSelectionV1,
  'resourceId' | 'teamId' | 'deliveryMode' | 'expectedResourceRevision' | 'nativeDelivery'>;

/** Continuity of an already accepted Session binding. Home admission still requires the current revision. */
export function resolveRetainedTeamProviderBindingRevisionV1(
  retained: TeamProviderBinding,
  accepted: (Omit<TeamProviderBinding, 'teamId'> & { teamId?: string | null }) | null | undefined,
  options?: Readonly<{ requireExactRevision?: boolean }>,
): number | null {
  if (!accepted || accepted.resourceId !== retained.resourceId || accepted.teamId !== retained.teamId
    || accepted.deliveryMode !== retained.deliveryMode) return null;
  if (accepted.expectedResourceRevision < retained.expectedResourceRevision
    || ((options?.requireExactRevision || retained.deliveryMode === 'vendor-native')
      && accepted.expectedResourceRevision !== retained.expectedResourceRevision)) return null;
  const retainedNative = retained.nativeDelivery ?? null;
  const acceptedNative = accepted.nativeDelivery ?? null;
  if (retainedNative !== acceptedNative
    && createCanonicalJsonSigningInput(retainedNative) !== createCanonicalJsonSigningInput(acceptedNative)) return null;
  return accepted.expectedResourceRevision;
}

function parsedSlotKey(slot: SessionTeamCredentialSlotV1): string {
  return slot.kind === 'provider_model'
    ? JSON.stringify(['provider_model'])
    : JSON.stringify(['connected_service_purpose', slot.purpose.consumer.pluginId, slot.purpose.consumer.localId, slot.purpose.purpose]);
}

export function sessionTeamCredentialSlotKeyV1(slot: SessionTeamCredentialSlotV1): string {
  return parsedSlotKey(SessionTeamCredentialSlotV1Schema.parse(slot));
}

export const SessionTeamCredentialBindingIntentsV1Schema = lazyZodSchema(() => z.array(SessionTeamCredentialBindingIntentV1Schema).check(z.superRefine((intents, context) => {
    const seen = new Set<string>();
    for (const [index, intent] of intents.entries()) {
      const key = parsedSlotKey(intent.slot);
      if (seen.has(key)) context.addIssue({ code: 'custom', path: [index, 'slot'], message: 'Duplicate Session credential slot.' });
      seen.add(key);
    }
  })));

export type SessionTeamCredentialBindingIntentListV1 = z.infer<typeof SessionTeamCredentialBindingIntentsV1Schema>;

/**
 * A Session's creation-time Team slot bindings: an explicit binding the
 * caller chose for a slot wins; admitted durable defaults fill the others.
 */
export function mergeSessionTeamCredentialBindingIntents(params: Readonly<{
  explicit: SessionTeamCredentialBindingIntentListV1 | undefined;
  admitted: SessionTeamCredentialBindingIntentListV1 | null | undefined;
}>): SessionTeamCredentialBindingIntentListV1 | undefined {
  if (!params.admitted || params.admitted.length === 0) return params.explicit;
  const explicit = (params.explicit ?? []).map(intent => ({ intent, key: sessionTeamCredentialSlotKeyV1(intent.slot) }));
  const admitted = params.admitted.map(intent => ({ intent, key: sessionTeamCredentialSlotKeyV1(intent.slot) }));
  const explicitSlotKeys = new Set(explicit.map(({ key }) => key));
  return SessionTeamCredentialBindingIntentsV1Schema.parse([
    ...explicit.map(({ intent, key }) => {
      if (intent.resourceId === null) return intent;
      const selection = intent.providerModelSelection;
      const isDirectModel = intent.slot.kind === 'provider_model' && intent.deliveryMode === 'direct' && selection;
      if (intent.teamId !== undefined && !isDirectModel) return intent;
      const matching = admitted.find(({ intent: candidate, key: admittedKey }) => admittedKey === key
        && candidate.resourceId === intent.resourceId && candidate.deliveryMode === intent.deliveryMode)?.intent;
      const merged = intent.teamId === undefined && matching?.resourceId && matching.teamId !== undefined
        ? { ...intent, teamId: matching.teamId } : intent;
      const observed = isDirectModel ? readExactTeamDirectModelSelection(merged, matching) : undefined;
      if (!selection || !observed) return merged;
      const { application, executionMachineId, reasoning, requestedReasoningEffort } = observed;
      return { ...merged, providerModelSelection: {
        ...(application && executionMachineId ? { application, executionMachineId } : {}),
        ...(reasoning !== undefined ? { reasoning } : {}),
        ...(requestedReasoningEffort !== undefined ? { requestedReasoningEffort } : {}),
        ...selection,
      } };
    }),
    ...admitted.filter(({ key }) => !explicitSlotKeys.has(key)).map(({ intent }) => intent),
  ]);
}

/** Carry an observation only with the same Direct model at the same share revision. */
function readExactTeamDirectModelSelection(
  target: SessionTeamCredentialBindingIntentV1,
  source: SessionTeamCredentialBindingIntentV1 | null | undefined,
): SessionTeamCredentialProviderModelSelectionV1 | undefined {
  if (target.resourceId === null || target.slot.kind !== 'provider_model' || target.deliveryMode !== 'direct'
    || target.teamId === undefined || source?.resourceId !== target.resourceId || source.slot.kind !== 'provider_model'
    || source.deliveryMode !== 'direct' || source.teamId !== target.teamId
    || source.expectedResourceRevision !== target.expectedResourceRevision) return undefined;
  const selection = target.providerModelSelection;
  const observed = source.providerModelSelection;
  return selection && observed?.agentTargetKey === selection.agentTargetKey && observed.modelId === selection.modelId
    ? observed : undefined;
}

export function encodeSessionTeamCredentialSlotKeyV1(slot: SessionTeamCredentialSlotV1): Uint8Array {
  return new TextEncoder().encode(sessionTeamCredentialSlotKeyV1(slot));
}

type AuthoredModel = Readonly<{
  modelSelection?: SessionModelSelection | null;
  teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
}>;

export type AssignedProviderModelCredentialBinding = Extract<
  SessionTeamCredentialBindingIntentV1,
  Readonly<{ resourceId: string }>
> & Readonly<{ slot: Readonly<{ kind: 'provider_model' }> }>;

/** Read the assigned Provider-model intent without reinterpreting a clear. */
export function findAssignedProviderModelCredentialBinding(
  bindings: SessionTeamCredentialBindingIntentListV1 | null | undefined,
): AssignedProviderModelCredentialBinding | null {
  return bindings?.find((binding): binding is AssignedProviderModelCredentialBinding =>
    binding.slot.kind === 'provider_model' && binding.resourceId !== null) ?? null;
}

/** Restore the authored source; the catalog separately owns whether it can execute. */
export function readTeamCredentialProviderModelSelection(
  input: AuthoredModel | null | undefined,
): TeamCredentialProviderModelSelectionV1 | null {
  if (input?.modelSelection?.v === 2) {
    if (input.modelSelection.ref.source !== 'team_resource') return null;
    const { source: _source, ...ref } = input.modelSelection.ref;
    return { kind: 'team_credential_provider_model', ...ref };
  }
  const binding = findAssignedProviderModelCredentialBinding(input?.teamCredentialBindings);
  const legacyRef = input?.modelSelection?.ref;
  const ref = legacyRef ?? binding?.providerModelSelection;
  if (binding?.teamId === undefined || !ref || (legacyRef && legacyRef.providerConnectionId !== null)) return null;
  return {
    kind: 'team_credential_provider_model', teamId: binding.teamId, resourceId: binding.resourceId,
    expectedResourceRevision: binding.expectedResourceRevision, deliveryMode: binding.deliveryMode,
    agentTargetKey: ref.agentTargetKey, modelId: ref.modelId,
    ...(binding.nativeDelivery ? { nativeDelivery: binding.nativeDelivery } : {}),
  };
}

/** Authored model intent in either its source-qualified or split representation. */
export function readAuthoredSessionModelSelection(
  input: AuthoredModel & Readonly<{ agentTarget?: PersistedBackendTargetRefV2 | null }>,
): SessionModelSelection | null | undefined {
  const selection = input.modelSelection;
  if (selection?.v === 2 || !input.agentTarget) return selection;
  const teamModel = readTeamCredentialProviderModelSelection(input);
  if (!teamModel || teamModel.agentTargetKey !== buildBackendTargetKeyV2(input.agentTarget)) return selection;
  const { kind: _kind, ...teamRef } = teamModel;
  return { v: 2, updatedAt: selection?.updatedAt ?? 0, ref: { source: 'team_resource', ...teamRef } };
}

/**
 * Whether a model needs a Team key that the cloud provider sets in anew. Only a person's own `session.spawn_new` may
 * ask for that (`readSessionSpawnNativeCredentialChildV1`), so no Workflow can start with such a choice. One that
 * already names its Session's own key (`nativeDelivery`) asks for nothing new.
 */
export function needsOwnStartTeamKeyV1(model: Readonly<{ deliveryMode: string; nativeDelivery?: unknown }>): boolean {
  return model.deliveryMode === 'vendor-native' && model.nativeDelivery === undefined;
}

/** Replace this slot without dropping Connected Service credential intents. */
export function replaceProviderModelCredentialBinding(
  bindings: SessionTeamCredentialBindingIntentListV1 | undefined,
  binding: (SessionTeamCredentialBindingIntentV1 & Readonly<{ slot: Readonly<{ kind: 'provider_model' }> }>) | null,
): SessionTeamCredentialBindingIntentListV1 {
  const retained = (bindings ?? []).filter(candidate => candidate.slot.kind !== 'provider_model');
  return binding ? [...retained, binding] : retained;
}
