import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { CheckpointFailedScopeV1Schema, CheckpointScopesSchema } from './control/checkpoints/v1.js';

export const SessionRollbackTargetSchema = lazyZodSchema(() => z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('latest_turn') }),
  z.strictObject({
      type: z.literal('before_user_message'),
      userMessageSeq: z.number().check(z.int(), z.nonnegative()),
    }),
]));
export type SessionRollbackTarget = z.infer<typeof SessionRollbackTargetSchema>;

export const SessionRollbackModeSchema = lazyZodSchema(() => z.enum([
  'conversation_only',
  'conversation_and_workspace',
  'workspace_only',
]));
export type SessionRollbackMode = z.infer<typeof SessionRollbackModeSchema>;
export const SessionRollbackModesSchema = lazyZodSchema(() => z.readonly(z.array(SessionRollbackModeSchema)));

/** Why an Agent that offers these modes refuses the asked one; null when it takes it. */
export function readSessionRollbackModeRefusal(
  offered: readonly SessionRollbackMode[], requested: SessionRollbackMode | undefined,
): Readonly<{ code: 'native_conversation_rollback_mode_unsupported'; message: string }> | null {
  const mode = requested ?? 'conversation_only';
  if (offered.includes(mode)) return null;
  return { code: 'native_conversation_rollback_mode_unsupported', message: offered.length === 0
    ? 'This Agent cannot rewind this conversation.'
    : `This Agent cannot rewind with mode ${mode}. It offers: ${offered.join(', ')}.` };
}

export const SessionRollbackEffectsSchema = lazyZodSchema(() => z.strictObject({
  restoredScopes: CheckpointScopesSchema,
  failedScopes: z.optional(z.array(CheckpointFailedScopeV1Schema)),
}));
export type SessionRollbackEffects = z.infer<typeof SessionRollbackEffectsSchema>;

export const SessionRollbackRpcParamsSchema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    target: z._default(SessionRollbackTargetSchema, { type: 'latest_turn' }),
    mode: z.optional(SessionRollbackModeSchema),
  }));
export type SessionRollbackRpcParams = z.infer<typeof SessionRollbackRpcParamsSchema>;

export const SessionRollbackRangePublicationFailureSchema = lazyZodSchema(() => z.looseObject({
  code: z.literal('session_rollback_range_not_recorded'),
  message: z.optional(z.string().check(z.minLength(1))),
}));
export type SessionRollbackRangePublicationFailure = z.infer<typeof SessionRollbackRangePublicationFailureSchema>;

export const SessionRollbackRpcResultSchema = lazyZodSchema(() => z.union([
  z.looseObject({
      ok: z.literal(true),
      target: SessionRollbackTargetSchema,
      threadId: z.optional(z.string().check(z.minLength(1))),
      effects: z.optional(SessionRollbackEffectsSchema),
      rangePublicationFailure: z.optional(SessionRollbackRangePublicationFailureSchema),
    }),
  z.looseObject({
      ok: z.literal(false),
      errorCode: z.string().check(z.minLength(1)),
      errorMessage: z.string().check(z.minLength(1)),
    }),
]));
export type SessionRollbackRpcResult = z.infer<typeof SessionRollbackRpcResultSchema>;
