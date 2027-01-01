import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';

import { decodeBase64, encodeBase64 } from '../../crypto/base64.js';
import {
  ModelOverrideV1Schema,
  type ModelOverrideV1,
} from '../../sessions/metadata/metadataOverridesV1.js';
import { ProviderAgentTargetKeySchema, ProviderConnectionIdSchema, ProviderModelIdSchema } from '../ids.js';
import { NonBlankOpaqueIdentifierSchema, readNonBlankOpaqueIdentifier } from '../../strings/opaqueIdentifier.js';
import { buildBackendTargetKeyV2, readBackendTargetKeyV2, resolveBackendTargetKeyV2, type BackendTargetRefV2Input } from '../../backends/targets/backendTargetRefV2.js';
import { ProviderBoundModelRefSchema, SessionModelSelectionV1Schema, SessionModelSelectionSchema, type ProviderBoundModelRef, type SessionModelSelectionV1, type SessionModelSelection } from './schemas.js';

export { ProviderBoundModelRefSchema, SessionModelSelectionV1Schema, type ProviderBoundModelRef, type SessionModelSelectionV1 } from './schemas.js';

/** Intent is a preference, not proof that its connection is currently reachable. */
export const ProviderDefaultModelSelectionsByAgentTargetKeyV1Schema = lazyZodSchema(() => z.record(
  ProviderAgentTargetKeySchema, SessionModelSelectionV1Schema,
).check(z.superRefine((defaults, context) => {
  for (const [key, selection] of Object.entries(defaults)) {
    if (selection.ref.agentTargetKey !== key) context.addIssue({ code: 'custom', path: [key], message: 'Default selection Agent target must match its key' });
  }
})));
export type ProviderDefaultModelSelectionsByAgentTargetKeyV1 = z.infer<typeof ProviderDefaultModelSelectionsByAgentTargetKeyV1Schema>;
export const ProviderDefaultModelSelectionsByAgentTargetKeyV1StoredSchema = createStoredReadSchema(ProviderDefaultModelSelectionsByAgentTargetKeyV1Schema);

/**
 * The Account's default model for one Agent target ("default model per agent"
 * in Settings). Null leaves the Agent's own default in charge. Every place that
 * starts an Agent without an explicit model reads it here.
 */
export function readAgentDefaultModelSelectionV1(storedDefaults: unknown, backendTarget: BackendTargetRefV2Input): SessionModelSelectionV1 | null {
  const defaults = ProviderDefaultModelSelectionsByAgentTargetKeyV1StoredSchema.parse(storedDefaults ?? {});
  return defaults[resolveBackendTargetKeyV2(backendTarget)] ?? null;
}

export const ProviderDefaultModelSelectionMutationV1Schema = lazyZodSchema(() => z.strictObject({
  agentTargetKey: ProviderAgentTargetKeySchema,
  selection: z.nullable(SessionModelSelectionV1Schema),
}).check(z.superRefine((input, context) => {
  if (input.selection && input.selection.ref.agentTargetKey !== input.agentTargetKey) {
    context.addIssue({ code: 'custom', path: ['selection', 'ref', 'agentTargetKey'], message: 'Default selection Agent target must match its key' });
  }
})));
export type ProviderDefaultModelSelectionMutationV1 = z.output<typeof ProviderDefaultModelSelectionMutationV1Schema>;

/** Changes intent only; reachability and grants are not preference-write preconditions. */
export function applyProviderDefaultModelSelectionV1(
  raw: Readonly<Record<string, unknown>>, input: ProviderDefaultModelSelectionMutationV1,
): Record<string, unknown> {
  const { agentTargetKey, selection } = ProviderDefaultModelSelectionMutationV1Schema.parse(input);
  const key = 'providerDefaultModelSelectionsByAgentTargetKeyV1';
  const defaults = ProviderDefaultModelSelectionsByAgentTargetKeyV1StoredSchema.parse(raw[key] === undefined ? {} : raw[key]);
  const next = { ...defaults };
  if (selection === null) delete next[agentTargetKey];
  else next[agentTargetKey] = selection;
  return { ...raw, [key]: ProviderDefaultModelSelectionsByAgentTargetKeyV1Schema.parse(next) };
}

export const SessionActiveModelSelectionV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  selection: ProviderBoundModelRefSchema,
  source: z.enum(['runtime_readback', 'runtime_apply']),
  runner: z.strictObject({
    pid: z.number().check(z.int(), z.positive()),
    processStartTimeMs: z.number().check(z.int(), z.nonnegative()),
  }),
}));
export type SessionActiveModelSelectionV1 = z.infer<
  typeof SessionActiveModelSelectionV1Schema
>;

export const SESSION_APPLIED_MODEL_V1_METADATA_KEY = 'sessionAppliedModelV1';

/**
 * Retained applied-model history from predecessor Session metadata.
 *
 * Current runtimes publish observed models through sessionModelsV1 and its exact
 * active-selection fact. Readers retain this carrier for older Session data;
 * prompt acceptance does not establish model-application proof.
 * `provider` + `modelId` are the predecessor projection. The optional structured
 * selection preserves provider-connection identity when it is present.
 */
export const SessionAppliedModelV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  provider: z.string().check(z.minLength(1), z.maxLength(256)),
  updatedAt: z.number().check(z.nonnegative()),
  modelId: NonBlankOpaqueIdentifierSchema,
  selection: z.optional(ProviderBoundModelRefSchema),
}).check(z.superRefine((value, ctx) => {
  if (value.selection && value.selection.modelId !== value.modelId) {
    ctx.addIssue({
      code: 'custom',
      path: ['selection', 'modelId'],
      message: 'Structured applied-model selection must match modelId',
    });
  }
})));
export type SessionAppliedModelV1 = z.infer<typeof SessionAppliedModelV1Schema>;

export const SESSION_MESSAGE_MODEL_SELECTION_V1_META_KEY = 'modelSelectionV1';

function readNativeSessionMessageModelId(selection: SessionModelSelection): string | undefined {
  const ref = selection.ref;
  return ('source' in ref ? ref.source === 'native' : ref.providerConnectionId === null) ? ref.modelId : undefined;
}

export const SessionMessageModelSelectionV1Schema = lazyZodSchema(() => SessionModelSelectionSchema.check(z.superRefine((selection, ctx) => {
    if (selection.v === 1 && readNativeSessionMessageModelId(selection) === 'default') {
      ctx.addIssue({
        code: 'custom',
        path: ['ref', 'modelId'],
        message: 'Native per-message model selection cannot use the legacy default reset token',
      });
    }
  })));

export type SessionMessageModelSelectionV1ReadResult =
  | Readonly<{ status: 'absent' }>
  | Readonly<{ status: 'invalid' }>
  | Readonly<{ status: 'valid'; selection: SessionModelSelection }>;

/**
 * Reads the additive, structured per-message selection seam. The discriminated
 * result lets current readers fail closed when the key is present but malformed,
 * rather than falling back to an ambiguous legacy `model` value.
 */
export function readSessionMessageModelSelectionV1(
  meta: unknown,
): SessionMessageModelSelectionV1ReadResult {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return { status: 'absent' };
  const record = meta as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(record, SESSION_MESSAGE_MODEL_SELECTION_V1_META_KEY)) {
    return { status: 'absent' };
  }
  const parsed = SessionMessageModelSelectionV1Schema.safeParse(
    record[SESSION_MESSAGE_MODEL_SELECTION_V1_META_KEY],
  );
  return parsed.success
    ? { status: 'valid', selection: parsed.data }
    : { status: 'invalid' };
}

/** Selection precedence for a person's own queued input. The host resolves the current model on resend. */
export function resolveOwnerMessageModelPrecedence(
  requested: SessionModelSelection | null,
  sessionIntent: SessionModelSelection | null | undefined,
  sentAgainAfterRefusal: boolean,
): 'message' | 'sessionIntent' | 'currentSession' {
  if (requested && sessionIntent?.ref.agentTargetKey === requested.ref.agentTargetKey
    && sessionIntent.updatedAt > 0 && requested.updatedAt > 0 && sessionIntent.updatedAt !== requested.updatedAt) {
    return sessionIntent.updatedAt > requested.updatedAt ? 'sessionIntent' : 'message';
  }
  return sentAgainAfterRefusal ? 'currentSession' : 'message';
}

export function withSessionMessageModelSelectionV1(
  meta: Readonly<Record<string, unknown>> | null | undefined,
  selection: SessionModelSelection,
): Record<string, unknown> & { modelSelectionV1: SessionModelSelection } {
  const parsed = SessionMessageModelSelectionV1Schema.parse(selection);
  const next: Record<string, unknown> & { modelSelectionV1: SessionModelSelection } = {
    ...(meta ?? {}),
    [SESSION_MESSAGE_MODEL_SELECTION_V1_META_KEY]: parsed,
  };
  const legacyModel = projectSessionMessageModelSelectionToLegacyModelV1(parsed);
  if (legacyModel === undefined) {
    delete next.model;
  } else {
    next.model = legacyModel;
  }
  return next;
}

/**
 * Projects a structured per-message selection onto the released providerless
 * message seam. Old readers receive native models only; Provider and Team choices
 * and the legacy `default` reset token are omitted so they degrade closed.
 */
export function projectSessionMessageModelSelectionToLegacyModelV1(
  value: SessionModelSelection,
): string | undefined {
  const modelId = readNativeSessionMessageModelId(SessionModelSelectionSchema.parse(value));
  return modelId === 'default' ? undefined : modelId;
}

export const SessionModelSelectionIntentV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  updatedAt: z.number().check(z.nonnegative()),
  selection: z.nullable(ProviderBoundModelRefSchema),
}));
export type SessionModelSelectionIntentV1 = z.infer<typeof SessionModelSelectionIntentV1Schema>;

export type LegacyModelOverrideProjectionV1 = Readonly<{
  v: 1;
  updatedAt: number;
  modelId: string;
}>;

/**
 * Projects canonical model intent onto the released providerless metadata seam.
 * Native selections and clears remain representable; provider-bound selections
 * are omitted because old readers cannot preserve their connection identity.
 *
 * Remove only after every supported CLI/web reader consumes the canonical
 * intent and the mixed-version rollback window for `modelOverrideV1` is closed.
 */
export function projectSessionModelSelectionIntentToLegacyModelOverrideV1(
  value: SessionModelSelectionIntentV1,
): LegacyModelOverrideProjectionV1 | undefined {
  const intent = SessionModelSelectionIntentV1Schema.parse(value);
  if (intent.selection && intent.selection.providerConnectionId !== null) return undefined;
  const modelId = intent.selection?.modelId ?? 'default';
  return { v: 1, updatedAt: intent.updatedAt, modelId };
}

/**
 * The single decision for "this flat selection means the Agent's own automatic
 * model". `default` is the legacy native reset sentinel; a Provider connection
 * is allowed to expose a literal model named `default`, so the sentinel applies
 * only when no connection is bound. Every flat boundary — CLI argv, in-session
 * transition projection, label projection — must consume this rather than
 * re-deciding, because two implementations assign different meaning to one
 * user choice.
 */
export function isNativeAutomaticModelSelectionInputV1(input: Readonly<{
  providerConnectionId?: string | null;
  modelId?: string | null;
}>): boolean {
  if (input.providerConnectionId != null) return false;
  const modelId = readNonBlankOpaqueIdentifier(input.modelId);
  return modelId === null || modelId === 'default';
}

/**
 * Converts a flat model-selection boundary into the canonical structured ref.
 * The legacy `default` reset sentinel is meaningful only for a native
 * selection; a provider is allowed to expose a literal model named `default`.
 */
export function resolveSessionModelSelectionInputRefV1(input: Readonly<{
  agentTargetKey: string;
  providerConnectionId?: string | null;
  modelId: string;
}>): ProviderBoundModelRef | null {
  const agentTargetKey = ProviderAgentTargetKeySchema.parse(input.agentTargetKey);
  const providerConnectionId = input.providerConnectionId == null
    ? null
    : ProviderConnectionIdSchema.parse(input.providerConnectionId);
  if (isNativeAutomaticModelSelectionInputV1(input)) return null;
  return ProviderBoundModelRefSchema.parse({ agentTargetKey, providerConnectionId, modelId: input.modelId });
}

const GEMINI_BACKEND_TARGET_KEY = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'gemini' });

/** The released flat native Gemini choice delegated model selection to Gemini. */
export function isReleasedGeminiAutomaticModelId(
  modelId: string | null | undefined,
  agentTarget: BackendTargetRefV2Input | null | undefined,
): boolean {
  if (modelId?.trim().toLowerCase() !== 'auto' || agentTarget == null) return false;
  return agentTarget === GEMINI_BACKEND_TARGET_KEY || readBackendTargetKeyV2(agentTarget) === GEMINI_BACKEND_TARGET_KEY;
}

type NormalizedLegacyModelSelectionIntentV1 = Readonly<{
  updatedAt: number;
  modelId: string | null;
}>;

/**
 * A deployed `modelOverrideV1` record is usable only when it names a clear or a
 * syntactically valid model id. An unreadable one is skipped rather than
 * competing for precedence, exactly as an absent carrier would be.
 */
function readUsableLegacyModelOverrideV1(value: unknown): ModelOverrideV1 | null {
  const legacy = ModelOverrideV1Schema.safeParse(value);
  if (!legacy.success || legacy.data.updatedAt < 0) return null;
  const modelId = legacy.data.modelId ?? null;
  if (modelId === null || modelId === 'default') return legacy.data;
  if (!modelId) return null;
  return NonBlankOpaqueIdentifierSchema.safeParse(modelId).success ? legacy.data : null;
}

function normalizeUsableLegacyModelOverrideV1(
  legacy: ModelOverrideV1,
  agentTargetKey?: string,
): NormalizedLegacyModelSelectionIntentV1 {
  const modelId = legacy.modelId ?? null;
  return {
    updatedAt: legacy.updatedAt,
    modelId: isNativeAutomaticModelSelectionInputV1({ modelId }) || isReleasedGeminiAutomaticModelId(modelId, agentTargetKey)
      ? null
      : modelId,
  };
}

/**
 * The single canonical-vs-legacy precedence decision for persisted model intent.
 *
 * Every reader — Protocol, Agent session state, and the hosts above them — must
 * consume this owner rather than re-deciding, because two implementations can
 * assign different meaning to one stored payload.
 *
 * - `absent`: neither carrier holds a usable intent. Only `undefined` is
 *   absent; the key's writers clear intent by deleting the key.
 * - `invalid`: the canonical carrier is PRESENT but does not parse — including
 *   a root `null`, which strict envelopes and pre-strict flat records can
 *   carry. That is corrupted state; it is never reinterpreted as the legacy
 *   override, because doing so hides the corruption and silently applies a
 *   different model.
 * - `canonical`: a Provider-bound canonical selection always wins (the legacy
 *   carrier cannot express a connection at all, so a newer one would silently
 *   re-point the Session at a different model authority); otherwise the newer
 *   carrier wins, with ties going to canonical.
 * - `legacy`: the deployed providerless override is the newest usable intent.
 */
export type SessionModelSelectionIntentSourceV1 =
  | Readonly<{ status: 'absent' }>
  | Readonly<{ status: 'invalid' }>
  | Readonly<{ status: 'canonical'; intent: SessionModelSelectionIntentV1 }>
  | Readonly<{ status: 'legacy'; intent: ModelOverrideV1 }>;

export function readSessionModelSelectionIntentSourceV1(input: Readonly<{
  canonical: unknown;
  legacy: unknown;
}>): SessionModelSelectionIntentSourceV1 {
  // Presence is key presence, not value truthiness: `undefined` is an absent
  // carrier, and every other value — including `null` — is a present carrier
  // whose validity the schema decides.
  const canonicalPresent = input.canonical !== undefined;
  const canonicalParse = canonicalPresent
    ? createStoredReadSchema(SessionModelSelectionIntentV1Schema).safeParse(input.canonical)
    : null;
  if (canonicalParse && !canonicalParse.success) return { status: 'invalid' };
  const canonical = canonicalParse?.success ? canonicalParse.data : null;
  const legacy = readUsableLegacyModelOverrideV1(input.legacy);

  if (canonical?.selection && canonical.selection.providerConnectionId !== null) {
    return { status: 'canonical', intent: canonical };
  }
  if (canonical && (!legacy || canonical.updatedAt >= legacy.updatedAt)) {
    return { status: 'canonical', intent: canonical };
  }
  return legacy ? { status: 'legacy', intent: legacy } : { status: 'absent' };
}

type EffectiveModelSelectionIntentSourceV1 =
  | Readonly<{ kind: 'canonical'; intent: SessionModelSelectionIntentV1 }>
  | Readonly<{ kind: 'legacy'; intent: NormalizedLegacyModelSelectionIntentV1 }>;

function selectEffectiveModelSelectionIntentSourceV1(input: Readonly<{
  canonical: unknown;
  legacy: unknown;
  agentTargetKey?: string;
}>): EffectiveModelSelectionIntentSourceV1 | null {
  const source = readSessionModelSelectionIntentSourceV1(input);
  if (source.status === 'canonical') return { kind: 'canonical', intent: source.intent };
  if (source.status === 'legacy') {
    return { kind: 'legacy', intent: normalizeUsableLegacyModelOverrideV1(source.intent, input.agentTargetKey) };
  }
  return null;
}

export function sessionModelSelectionIntentRequiresAgentTargetV1(input: Readonly<{
  canonical: unknown;
  legacy: unknown;
}>): boolean {
  const source = selectEffectiveModelSelectionIntentSourceV1(input);
  if (!source) return false;
  return source.kind === 'canonical'
    ? source.intent.selection !== null
    : source.intent.modelId !== null;
}

export type SessionModelSelectionResolutionErrorCode =
  | 'model_selection_agent_target_unknown'
  | 'model_selection_agent_target_mismatch'
  /**
   * The Session's own Provider state — the applied runner binding for an active
   * Session, the persisted canonical intent for an inactive one — is present but
   * unreadable, so the Session cannot say which Provider connection an omitted
   * connection means. Absent state means native; corrupted state means unknown,
   * and the two must never collapse into the same answer.
   */
  | 'model_selection_session_provider_state_unreadable';

const SESSION_MODEL_SELECTION_RESOLUTION_MESSAGES: Readonly<
  Record<SessionModelSelectionResolutionErrorCode, string>
> = {
  model_selection_agent_target_unknown: 'Model selection agent target is unavailable',
  model_selection_agent_target_mismatch: 'Model selection agent target mismatch',
  model_selection_session_provider_state_unreadable:
    'Session Provider state is unreadable',
};

export class SessionModelSelectionResolutionError extends Error {
  readonly code: SessionModelSelectionResolutionErrorCode;

  constructor(code: SessionModelSelectionResolutionErrorCode) {
    super(SESSION_MODEL_SELECTION_RESOLUTION_MESSAGES[code]);
    this.name = 'SessionModelSelectionResolutionError';
    this.code = code;
  }
}

export function resolveSessionModelSelectionIntentV1(input: Readonly<{
  canonical: unknown;
  legacy: unknown;
  agentTargetKey: string;
}>): SessionModelSelectionIntentV1 | null {
  const source = selectEffectiveModelSelectionIntentSourceV1(input);
  if (!source) return null;
  if (source.kind === 'canonical' && source.intent.selection === null) return source.intent;
  if (source.kind === 'legacy' && source.intent.modelId === null) {
    return { v: 1, updatedAt: source.intent.updatedAt, selection: null };
  }

  const parsedAgentTargetKey = ProviderAgentTargetKeySchema.safeParse(input.agentTargetKey);
  if (!parsedAgentTargetKey.success) {
    throw new SessionModelSelectionResolutionError('model_selection_agent_target_unknown');
  }
  const agentTargetKey = parsedAgentTargetKey.data;
  if (source.kind === 'canonical') {
    if (source.intent.selection !== null
      && source.intent.selection.agentTargetKey !== agentTargetKey) {
      throw new SessionModelSelectionResolutionError('model_selection_agent_target_mismatch');
    }
    return source.intent;
  }
  return {
    v: 1,
    updatedAt: source.intent.updatedAt,
    selection: ProviderBoundModelRefSchema.parse({
      agentTargetKey,
      providerConnectionId: null,
      modelId: source.intent.modelId,
    }),
  };
}

export const ModelVisibilityRefV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ scope: z.literal('agent'), agentTargetKey: ProviderAgentTargetKeySchema, providerConnectionId: z.null(), modelId: NonBlankOpaqueIdentifierSchema }),
  z.strictObject({ scope: z.literal('agent'), agentTargetKey: ProviderAgentTargetKeySchema, providerConnectionId: ProviderConnectionIdSchema, modelId: ProviderModelIdSchema }),
  z.strictObject({ scope: z.literal('allAgents'), providerConnectionId: ProviderConnectionIdSchema, modelId: ProviderModelIdSchema }),
]));
export type ModelVisibilityRefV1 = z.infer<typeof ModelVisibilityRefV1Schema>;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const SESSION_MODEL_SELECTION_V1_TRANSPORT_PREFIX = 'sms1:';

/**
 * Canonical non-secret transport for carrying a complete model selection through
 * child-process argv without delimiter ambiguity or provider-connection loss.
 */
export function serializeSessionModelSelectionV1(selection: SessionModelSelectionV1): string {
  const parsed = SessionModelSelectionV1Schema.parse(selection);
  return `${SESSION_MODEL_SELECTION_V1_TRANSPORT_PREFIX}${encodeBase64(
    encoder.encode(JSON.stringify(parsed)),
    'base64url',
  ).replace(/=+$/u, '')}`;
}

export function deserializeSessionModelSelectionV1(value: string): SessionModelSelectionV1 {
  if (
    !value.startsWith(SESSION_MODEL_SELECTION_V1_TRANSPORT_PREFIX)
  ) {
    throw new Error('Invalid session model selection transport');
  }
  try {
    const parsed = SessionModelSelectionV1Schema.parse(JSON.parse(decoder.decode(decodeBase64(
      value.slice(SESSION_MODEL_SELECTION_V1_TRANSPORT_PREFIX.length),
      'base64url',
    ))) as unknown);
    if (serializeSessionModelSelectionV1(parsed) !== value) {
      throw new Error('Invalid session model selection transport');
    }
    return parsed;
  } catch {
    throw new Error('Invalid session model selection transport');
  }
}

export function serializeModelVisibilityRefV1(ref: ModelVisibilityRefV1): string {
  const parsed = ModelVisibilityRefV1Schema.parse(ref);
  const tuple = parsed.scope === 'allAgents'
    ? [parsed.scope, null, parsed.providerConnectionId, parsed.modelId]
    : [parsed.scope, parsed.agentTargetKey, parsed.providerConnectionId, parsed.modelId];
  return `mvr1:${encodeBase64(encoder.encode(JSON.stringify(tuple)), 'base64url').replace(/=+$/u, '')}`;
}

export function deserializeModelVisibilityRefV1(key: string): ModelVisibilityRefV1 {
  if (!key.startsWith('mvr1:')) throw new Error('Invalid model visibility key');
  const tuple = JSON.parse(decoder.decode(decodeBase64(key.slice(5), 'base64url'))) as unknown;
  if (!Array.isArray(tuple) || tuple.length !== 4) throw new Error('Invalid model visibility tuple');
  const [scope, agentTargetKey, providerConnectionId, modelId] = tuple;
  const parsed = ModelVisibilityRefV1Schema.parse(scope === 'allAgents'
    ? { scope, providerConnectionId, modelId }
    : { scope, agentTargetKey, providerConnectionId, modelId });
  if (serializeModelVisibilityRefV1(parsed) !== key) throw new Error('Invalid model visibility key');
  return parsed;
}
