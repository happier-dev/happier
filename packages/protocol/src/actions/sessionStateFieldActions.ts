import { z } from '../zodRuntimePolicy.js';
import type { SessionBotV1, SessionBotFaceV1, SessionBotSettingsWriteV1 } from '../sessions/identity/sessionBotV1.js';
import type { ActionExecutorContext } from './executor/types.js';
import type { AdmittedActionInputById } from './actionSpecs.js';
import { SESSION_STATUS_CLEAR_ACTION_ID_V1, SESSION_STATUS_SET_PROGRESS_ACTION_ID_V1, SESSION_WORK_CAPACITY_SET_ACTION_ID_V1 } from './actionIds.js';
import { SessionIdSchema } from '../sessions/idsV1.js';
import { SessionStatusProgressV1Schema, type SessionStatusProgressV1 } from '../sessions/work/state/sessionWorkStatePrimary.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { SessionContextIntentV1Schema, type SessionContextIntentV1 } from '../sessions/context/sessionContextV1.js';
import { PromptDocArtifactRefV1Schema, type PromptDocArtifactRefV1 } from '../prompts/library/promptArtifactRefsV1.js';
import { SessionVoicePreferenceV1Schema, type SessionVoicePreferenceV1 } from '../sessions/instructions/sessionVoicePreferenceV1Schema.js';
import { ApprovalProfileIdV1Schema, ApprovalInvolvementV1Schema, withApprovalInvolvementV1, type ApprovalInvolvementV1 } from './approvalProfileIdV1.js';
import { readRecord } from '../inputs/inputRecords.js';
import { TranscriptToolCallsSchema, type TranscriptToolCalls } from '../sessions/metadata/transcriptToolCalls.js';
import { SessionWorkCapacityLimitV1Schema } from '../sessions/work/workCapacityV1.js';

export const SessionWorkCapacitySetInputV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: asProtocolZod(SessionIdSchema),
  limit: z.nullable(SessionWorkCapacityLimitV1Schema),
}));

export const SessionWorkCapacitySetResultV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  sessionId: asProtocolZod(SessionIdSchema),
  limit: z.nullable(SessionWorkCapacityLimitV1Schema),
  version: z.number().check(z.int(), z.nonnegative()),
}));

export const SessionTitleSetInputSchema = lazyZodSchema(() => z.looseObject({
  sessionId: z.optional(z.string().check(z.minLength(1))),
  title: z.string().check(z.trim(), z.minLength(1)),
}));

/** Demoting a Bot clears its pause, so it changes the intake state even without a timestamp. */
export function writesSessionBotPauseV1(input: unknown): boolean {
  const { bot, pausedAt } = readRecord(input);
  return bot === null || pausedAt !== undefined;
}

/** Source identity is host context, never a caller-selected publication target. */
export const SessionStatusReasonSetInputSchema = lazyZodSchema(() => z.strictObject({
  reason: z.nullable(z.string()),
}));

export const SessionStatusReasonSetResultSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true), sessionId: z.string().check(z.minLength(1)), reason: z.nullable(z.string()),
  version: z.number().check(z.int(), z.nonnegative()),
}));

export const SessionStatusProgressSetInputSchema = lazyZodSchema(() => z.strictObject({
  sessionId: z.optional(asProtocolZod(SessionIdSchema)),
  progress: z.nullable(SessionStatusProgressV1Schema),
}));
export const SessionStatusClearInputSchema = lazyZodSchema(() => z.strictObject({
  sessionId: z.optional(asProtocolZod(SessionIdSchema)),
}));
export const SessionStatusProgressSetResultSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  sessionId: asProtocolZod(SessionIdSchema),
  progress: z.nullable(SessionStatusProgressV1Schema),
  version: z.number().check(z.int(), z.nonnegative()),
}));

export const SessionToolCallsSetInputSchema = lazyZodSchema(() => z.strictObject({
  sessionId: asProtocolZod(SessionIdSchema),
  toolCalls: z.nullable(TranscriptToolCallsSchema),
}));

const SessionReviewedContextTargetV1Schema = lazyZodSchema(() => z.strictObject({
  sessionId: asProtocolZod(SessionIdSchema),
  serverId: z.string().check(z.minLength(1)),
  expectedMetadataRevision: z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)),
}));
export const SessionMemorySetInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SessionReviewedContextTargetV1Schema, { enabled: z.boolean() })));
export const SessionApprovalProfileSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...SessionReviewedContextTargetV1Schema.shape,
  approvalProfileId: z.optional(z.nullable(ApprovalProfileIdV1Schema)),
  approvalInvolvement: z.optional(ApprovalInvolvementV1Schema),
}).check(z.refine(input => input.approvalProfileId !== undefined || input.approvalInvolvement !== undefined)));
export const SessionVoicePreferenceSetInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SessionReviewedContextTargetV1Schema, { preference: z.nullable(SessionVoicePreferenceV1Schema) })));
export const SessionContextUpdateInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SessionReviewedContextTargetV1Schema, { intent: SessionContextIntentV1Schema })));
export const SessionInstructionsSetInputV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(SessionReviewedContextTargetV1Schema, { ref: z.nullable(PromptDocArtifactRefV1Schema) })));

/** Each Action selects one registered field; the host metadata engine owns its application. */
export const SESSION_STATE_FIELD_ACTIONS = {
  'session.title.set': { fieldId: 'display.title', inputKey: 'title' },
  'session.status.set_reason': { fieldId: 'display.statusReason', inputKey: 'reason' },
  [SESSION_STATUS_SET_PROGRESS_ACTION_ID_V1]: { fieldId: 'display.statusProgress', inputKey: 'progress' },
  [SESSION_STATUS_CLEAR_ACTION_ID_V1]: { fieldId: 'display.statusProgress' },
  'session.bot.set': { fieldId: 'display.bot', inputKey: 'bot' },
  'session.bot.face.set': { fieldId: 'display.botFace', inputKey: 'face' },
  'session.view.toolCalls.set': { fieldId: 'view.transcriptToolCalls', inputKey: 'toolCalls' },
  'session.memory.set': { fieldId: 'intent.memoryEnabled', inputKey: 'enabled' },
  [SESSION_WORK_CAPACITY_SET_ACTION_ID_V1]: { fieldId: 'intent.workCapacityLimit', inputKey: 'limit' },
  'session.approval_profile.set': { fieldId: 'intent.approvalProfileId', inputKey: 'approvalProfileId' },
  'session.voice.preference.set': { fieldId: 'intent.voicePreference', inputKey: 'preference' },
  'session.context.update': { fieldId: 'intent.context', inputKey: 'intent' },
  'session.instructions.set': { fieldId: 'intent.context', inputKey: 'ref' },
} as const;

export type SessionStateFieldActionId = keyof typeof SESSION_STATE_FIELD_ACTIONS;

const SESSION_FIELD_SAVED_BY_OWN_PROCESS_V1 = 'session_field_saved_by_own_process';
/** Nobody on this computer can write the person's private part of the Session's record. */
export const SESSION_FIELD_NOT_SAVED_V1 = { ok: false as const, errorCode: 'session_field_not_saved', effectAttempted: false as const,
  error: "This wasn't saved: this computer can't write that part of the Session. The Session's owner can change it in their App." };
/** The daemon admitted the Action but has no key to the Session. The Session's own process has it and saves the field. */
export const SESSION_FIELD_LEFT_TO_OWN_PROCESS_V1 = { ...SESSION_FIELD_NOT_SAVED_V1, errorCode: SESSION_FIELD_SAVED_BY_OWN_PROCESS_V1 };

export function isSessionFieldLeftToOwnProcessV1(result: Readonly<{ ok: boolean; errorCode?: string }>): boolean {
  return !result.ok && result.errorCode === SESSION_FIELD_SAVED_BY_OWN_PROCESS_V1;
}

/** Private approval preview fact at the same scope as the registered metadata write. */
export const SessionStateFieldApprovalBasisV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  digest: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/)),
}));
export type SessionStateFieldApprovalBasisV1 = z.infer<typeof SessionStateFieldApprovalBasisV1Schema>;

/** A level alone keeps the running Session's profile; the field's owner puts Ask me on top of it or takes it off. */
export type SessionApprovalInvolvementWrite = Readonly<{ level: ApprovalInvolvementV1 }>;
export type SessionStateFieldActionValue =
  | Readonly<{ fieldId: 'display.title'; value: string }>
  | Readonly<{ fieldId: 'display.statusReason'; value: string | null }>
  | Readonly<{ fieldId: 'display.statusProgress'; value: SessionStatusProgressV1 | null | 'clear' }>
  | Readonly<{ fieldId: 'display.bot'; value: SessionBotV1 | SessionBotSettingsWriteV1 | null; expectedValue?: SessionBotV1 | null; botPausedAt?: number | null; expectedMetadataRevision?: number }>
  | Readonly<{ fieldId: 'display.botFace'; value: SessionBotFaceV1 | null }>
  | Readonly<{ fieldId: 'view.transcriptToolCalls'; value: TranscriptToolCalls | null }>
  | Readonly<{ fieldId: 'intent.memoryEnabled'; value: boolean; expectedMetadataRevision: number }>
  | Readonly<{ fieldId: 'intent.workCapacityLimit'; value: number | null }>
  | Readonly<{ fieldId: 'intent.approvalProfileId'; value: string | null | SessionApprovalInvolvementWrite; expectedMetadataRevision: number }>
  | Readonly<{ fieldId: 'intent.voicePreference'; value: SessionVoicePreferenceV1 | null; expectedMetadataRevision: number }>
  | Readonly<{ fieldId: 'intent.context'; value: SessionContextIntentV1; expectedMetadataRevision?: number }>;
export type SessionStateFieldActionWrite = Readonly<{
  context: ActionExecutorContext;
  actionId: SessionStateFieldActionId;
  sessionId: string;
  serverId?: string | null;
  expectedFieldBasis?: SessionStateFieldApprovalBasisV1;
  offerWorkflowWorkCapacity?: (requested: Readonly<Record<string, number | null>>) =>
    Promise<void>;
}> & SessionStateFieldActionValue;

export function isSessionStateFieldActionId(value: string): value is SessionStateFieldActionId {
  return Object.prototype.hasOwnProperty.call(SESSION_STATE_FIELD_ACTIONS, value);
}

export function readSessionStateFieldApprovalBasis(actionId: string | null, preview: unknown): unknown {
  return actionId !== null && isSessionStateFieldActionId(actionId)
    ? readRecord(preview).sessionStateFieldBasis
    : undefined;
}

/** A present basis extends the installed signature. A predecessor keeps its original signing input. */
export function bindSessionStateFieldBasisToApprovalInputV1(actionId: string, input: unknown, preview: unknown): unknown {
  const basis = readSessionStateFieldApprovalBasis(actionId, preview);
  return basis === undefined ? input : ['session-state-field-basis-v1', input, basis];
}

export const SESSION_INSTRUCTIONS_CONTEXT_ENTRY_ID_V1 = 'session.instructions';

/** Existing Instructions Actions and fresh authoring use the same reserved Session entry. */
export function buildSessionInstructionsContextIntentV1(
  ref: PromptDocArtifactRefV1 | null,
  kind: 'set' | 'attach' = 'set',
): SessionContextIntentV1 {
  return ref === null
    ? { kind: 'detach', entryId: SESSION_INSTRUCTIONS_CONTEXT_ENTRY_ID_V1 }
    : SessionContextIntentV1Schema.parse({ kind, entry: { id: SESSION_INSTRUCTIONS_CONTEXT_ENTRY_ID_V1,
      ref: PromptDocArtifactRefV1Schema.parse(ref), enabled: true, required: true, placement: 'system_append' } });
}

export function resolveSessionStateFieldActionWrite(
  actionId: SessionStateFieldActionId,
  input: AdmittedActionInputById[SessionStateFieldActionId],
  initializeInstructions = false,
): SessionStateFieldActionValue {
  if (actionId === 'session.approval_profile.set') {
    const request = input as AdmittedActionInputById['session.approval_profile.set'];
    return { fieldId: 'intent.approvalProfileId', expectedMetadataRevision: request.expectedMetadataRevision,
      value: request.approvalProfileId === undefined && request.approvalInvolvement ? { level: request.approvalInvolvement }
        : withApprovalInvolvementV1(request.approvalProfileId, request.approvalInvolvement) };
  }
  if (actionId === 'session.status.set_reason') {
    return { fieldId: 'display.statusReason', value: (input as AdmittedActionInputById['session.status.set_reason']).reason };
  }
  if (actionId === SESSION_STATUS_SET_PROGRESS_ACTION_ID_V1) {
    return { fieldId: 'display.statusProgress', value: (input as AdmittedActionInputById[typeof SESSION_STATUS_SET_PROGRESS_ACTION_ID_V1]).progress };
  }
  if (actionId === SESSION_STATUS_CLEAR_ACTION_ID_V1) {
    return { fieldId: 'display.statusProgress', value: 'clear' };
  }
  if (actionId === 'session.voice.preference.set') {
    const request = input as AdmittedActionInputById['session.voice.preference.set'];
    return { fieldId: 'intent.voicePreference', value: request.preference, expectedMetadataRevision: request.expectedMetadataRevision };
  }
  if (actionId === SESSION_WORK_CAPACITY_SET_ACTION_ID_V1) {
    const request = input as AdmittedActionInputById[typeof SESSION_WORK_CAPACITY_SET_ACTION_ID_V1];
    return { fieldId: SESSION_STATE_FIELD_ACTIONS[actionId].fieldId, value: request.limit };
  }
  if (actionId === 'session.memory.set') {
    const request = input as AdmittedActionInputById['session.memory.set'];
    return { fieldId: 'intent.memoryEnabled', value: request.enabled, expectedMetadataRevision: request.expectedMetadataRevision };
  }
  if (actionId === 'session.context.update') {
    const request = input as AdmittedActionInputById['session.context.update'];
    return { fieldId: 'intent.context', value: request.intent, expectedMetadataRevision: request.expectedMetadataRevision };
  }
  if (actionId === 'session.instructions.set') {
    const request = input as AdmittedActionInputById['session.instructions.set'];
    if (initializeInstructions && request.ref !== null) {
      return { fieldId: 'intent.context', value: buildSessionInstructionsContextIntentV1(request.ref, 'attach') };
    }
    return { fieldId: 'intent.context', expectedMetadataRevision: request.expectedMetadataRevision,
      value: buildSessionInstructionsContextIntentV1(request.ref) };
  }
  if (actionId === 'session.bot.set') {
    const request = input as AdmittedActionInputById['session.bot.set'];
    return { fieldId: SESSION_STATE_FIELD_ACTIONS[actionId].fieldId,
      value: request.settings ? { settings: request.settings } : request.bot,
      ...(request.expectedBot !== undefined ? { expectedValue: request.expectedBot } : {}),
      ...(request.expectedMetadataRevision !== undefined ? { expectedMetadataRevision: request.expectedMetadataRevision } : {}),
      ...(writesSessionBotPauseV1(request) ? { botPausedAt: request.pausedAt ?? null } : {}) };
  }
  if (actionId === 'session.bot.face.set') {
    return { fieldId: 'display.botFace', value: (input as AdmittedActionInputById['session.bot.face.set']).face };
  }
  if (actionId === 'session.view.toolCalls.set') {
    return { fieldId: SESSION_STATE_FIELD_ACTIONS[actionId].fieldId, value: (input as AdmittedActionInputById['session.view.toolCalls.set']).toolCalls };
  }
  const title = (input as AdmittedActionInputById['session.title.set']).title;
  return { fieldId: SESSION_STATE_FIELD_ACTIONS[actionId].fieldId, value: title };
}
