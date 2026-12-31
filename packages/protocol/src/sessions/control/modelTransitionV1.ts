import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { ProviderBoundModelRefSchema, type ProviderBoundModelRef } from '../../providers/selection/v1.js';
import { PersonalSessionModelRefSchema, SessionModelRefSchema, SessionModelSelectionV2Schema, readSessionModelRefProviderConnectionId, type SessionModelRef } from '../../providers/selection/v2.js';
import { QualifiedConnectedAccountPurposeBindingV1Schema, qualifiedPurposeKey } from '../../connect/connectedAccountPurposeBindings.js';
import { SessionRequesterInstallationSealedBootstrapV1Schema } from '../creation/sessionRequesterBootstrapSchemasV1.js';
import { SessionRuntimeFailureCauseV1Schema } from './runtimeIssueV1.js';

const intentOrder = lazyZodSchema(() => z.number().check(z.nonnegative()));
export const SessionModelMutationScopeV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: z.string().check(z.minLength(1)), accountId: z.string().check(z.minLength(1)), sessionId: z.string().check(z.minLength(1)),
}));
export type SessionModelMutationScopeV1 = z.infer<typeof SessionModelMutationScopeV1Schema>;
/** Conditions name the existing runtime/intent authority, never a client version. */
export const SessionModelMutationExpectedV1Schema = lazyZodSchema(() => z.discriminatedUnion('owner', [
  z.strictObject({ owner: z.literal('active'), scope: SessionModelMutationScopeV1Schema, runId: z.string().check(z.minLength(1)), selection: ProviderBoundModelRefSchema, updatedAt: intentOrder }),
  z.strictObject({ owner: z.literal('inactive'), scope: SessionModelMutationScopeV1Schema, selection: ProviderBoundModelRefSchema, updatedAt: intentOrder }),
]));
export type SessionModelMutationExpectedV1 = z.infer<typeof SessionModelMutationExpectedV1Schema>;
export const SessionModelMutationReversalV1Schema = lazyZodSchema(() => z.discriminatedUnion('owner', [
  z.strictObject({ owner: z.literal('active'), scope: SessionModelMutationScopeV1Schema, runId: z.string().check(z.minLength(1)), before: ProviderBoundModelRefSchema,
    applied: ProviderBoundModelRefSchema, updatedAt: intentOrder }),
  z.strictObject({ owner: z.literal('inactive'), scope: SessionModelMutationScopeV1Schema, before: ProviderBoundModelRefSchema,
    applied: ProviderBoundModelRefSchema, updatedAt: intentOrder }),
]));
export type SessionModelMutationReversalV1 = z.infer<typeof SessionModelMutationReversalV1Schema>;

export const SessionModelTransitionRequestV1Schema = lazyZodSchema(() => z.union([z.strictObject({
  v: z.literal(1),
  selection: PersonalSessionModelRefSchema,
  connectedAccountBinding: z.optional(QualifiedConnectedAccountPurposeBindingV1Schema),
  requesterProviderConnection: z.optional(SessionRequesterInstallationSealedBootstrapV1Schema),
  applyTiming: z.optional(z.enum(['immediate', 'next_prompt'])),
  captureBefore: z.optional(z.boolean()),
  expected: z.optional(SessionModelMutationExpectedV1Schema),
}).check(z.refine(request => !('source' in request.selection) || (!request.captureBefore && !request.expected)),
  z.refine(request => !request.connectedAccountBinding || ('source' in request.selection
    && qualifiedPurposeKey(request.connectedAccountBinding.purpose) === qualifiedPurposeKey(request.selection.purpose))),
  z.refine(request => !request.requesterProviderConnection || (!('source' in request.selection)
    && request.selection.providerConnectionId !== null))),
z.strictObject({ v: z.literal(1), unarm: z.literal(true) })]));
export type SessionModelTransitionRequestV1 = z.infer<
  typeof SessionModelTransitionRequestV1Schema
>;

/** The V1 transition result reports the model tuple. Admission uses the authored ref. */
export function projectSessionModelTransitionRequestedSelectionV1(ref: SessionModelRef): ProviderBoundModelRef {
  return { agentTargetKey: ref.agentTargetKey, modelId: ref.modelId,
    providerConnectionId: readSessionModelRefProviderConnectionId(ref) };
}

const SessionModelTransitionSuccessV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  status: z.enum(['applied', 'already_active']),
  activeSelection: ProviderBoundModelRefSchema,
  reversal: z.optional(SessionModelMutationReversalV1Schema),
}));
const SessionModelTransitionArmedV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true), status: z.literal('armed'), activeSelection: ProviderBoundModelRefSchema,
  requestedSelection: ProviderBoundModelRefSchema,
}));

/**
 * The Session follows this choice, but nobody on its computer can write its owner's record.
 * The person's own device saves the choice there, with this time, before it reports success.
 */
const unsavedIntent = z.optional(z.strictObject({ ref: SessionModelRefSchema, updatedAt: intentOrder }));

const SESSION_MODEL_TRANSITION_KNOWN_ACTIVE_FAILURE_STATUSES = [
  'restart_required',
  'unsupported',
  'superseded',
  'apply_failed',
  // Refused like `apply_failed`, and the Team account that was running can only open a new Session.
  'team_account_not_restored',
  'publication_failed_rolled_back',
] as const;

const SessionModelTransitionKnownActiveFailureV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false),
  status: z.enum(SESSION_MODEL_TRANSITION_KNOWN_ACTIVE_FAILURE_STATUSES),
  activeSelection: ProviderBoundModelRefSchema,
  requestedSelection: ProviderBoundModelRefSchema,
  reason: z.optional(z.string().check(z.trim(), z.minLength(1))),
  failureCause: z.optional(SessionRuntimeFailureCauseV1Schema),
  unsavedIntent,
}));

const SessionModelTransitionReconciliationRequiredV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false),
  status: z.literal('reconciliation_required'),
  activeSelection: z.nullable(ProviderBoundModelRefSchema),
  requestedSelection: ProviderBoundModelRefSchema,
  reason: z.optional(z.string().check(z.trim(), z.minLength(1))),
  failureCause: z.optional(SessionRuntimeFailureCauseV1Schema),
  unsavedIntent,
}));

const SessionModelTransitionOwnerUnavailableV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false),
  status: z.literal('owner_unavailable'),
  activeSelection: z.nullable(ProviderBoundModelRefSchema),
  requestedSelection: z.nullable(ProviderBoundModelRefSchema),
  reason: z.optional(z.string().check(z.trim(), z.minLength(1))),
  failureCause: z.optional(SessionRuntimeFailureCauseV1Schema),
  unsavedIntent,
}));

export const SessionModelTransitionResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...SessionModelTransitionSuccessV1Schema.shape, unsavedIntent }),
  z.strictObject({ ...SessionModelTransitionArmedV1Schema.shape, unsavedIntent }),
  SessionModelTransitionKnownActiveFailureV1Schema,
  SessionModelTransitionReconciliationRequiredV1Schema,
  SessionModelTransitionOwnerUnavailableV1Schema,
]));
export type SessionModelTransitionResultV1 = z.infer<
  typeof SessionModelTransitionResultV1Schema
>;

/** The Session follows the model until it ends, and the person who chose it can't save it: only the Session's owner can. */
export const SESSION_MODEL_NOT_SAVED_V1 = 'session_model_not_saved';
export const SESSION_MODEL_CHOICE_BY_OWNER_V1 = 'session_model_choice_by_owner';
export const SESSION_MODEL_CHOICE_BY_OWNER_MESSAGE_V1 = "The Session's owner chooses the model here.";

/** Every way a structured model transition can refuse, in one closed list. */
export const SESSION_MODEL_TRANSITION_FAILURE_STATUSES = [
  ...SESSION_MODEL_TRANSITION_KNOWN_ACTIVE_FAILURE_STATUSES,
  'reconciliation_required',
  'owner_unavailable',
] as const satisfies readonly Extract<SessionModelTransitionResultV1, { ok: false }>['status'][];
export type SessionModelTransitionFailureStatusV1 = (typeof SESSION_MODEL_TRANSITION_FAILURE_STATUSES)[number];

const SESSION_MODEL_TRANSITION_FAILURE_CODE_PREFIX = 'session_model_transition_';

/** The runtime-issue code a refused transition carries when no closed Provider code names it. */
export function formatSessionModelTransitionFailureCode(status: SessionModelTransitionFailureStatusV1): string {
  return `${SESSION_MODEL_TRANSITION_FAILURE_CODE_PREFIX}${status}`;
}

/** The refused transition's status named by a runtime-issue code, or null for any other code. */
export function readSessionModelTransitionFailureStatus(code: unknown): SessionModelTransitionFailureStatusV1 | null {
  if (typeof code !== 'string' || !code.startsWith(SESSION_MODEL_TRANSITION_FAILURE_CODE_PREFIX)) return null;
  const status = code.slice(SESSION_MODEL_TRANSITION_FAILURE_CODE_PREFIX.length);
  return SESSION_MODEL_TRANSITION_FAILURE_STATUSES.find((candidate) => candidate === status) ?? null;
}

/** Public Action successes include the addressed Session and inactive intent writes.
 * Failures use the canonical Action failure envelope rather than this result payload.
 */
export const SessionModelSetResultV1Schema = lazyZodSchema(() => {
  const addressedModel = {
    sessionId: z.string().check(z.minLength(1)),
    modelId: z.string().check(z.minLength(1)),
  };
  const intent = {
    ok: z.literal(true), status: z.literal('intent_updated'),
    sessionId: addressedModel.sessionId, updatedAt: intentOrder,
  };
  return z.union([
    z.strictObject({ ...SessionModelTransitionSuccessV1Schema.shape, ...addressedModel }),
    z.strictObject({ ...SessionModelTransitionArmedV1Schema.shape, ...addressedModel }),
    z.strictObject({ ...intent, modelId: addressedModel.modelId, selection: ProviderBoundModelRefSchema,
      reversal: z.optional(SessionModelMutationReversalV1Schema) }),
    z.strictObject({ ...intent, modelId: z.optional(addressedModel.modelId), selection: SessionModelSelectionV2Schema }),
  ]);
});
export type SessionModelSetResultV1 = z.infer<typeof SessionModelSetResultV1Schema>;
