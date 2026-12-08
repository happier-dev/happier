import { lazyZodSchema } from '../lazyZodSchema.js';
import type { AgentSessionStartupInstructionsMarkerV1 } from '../runtime/agentSessionStartupInstructionsV1.js';
import { buildSystemSessionMetadataV1 } from '../sessions/metadata/systemSessionV1.js';
import { z } from '../zodRuntimePolicy.js';
import { VOICE_CONVERSATION_SYSTEM_SESSION_KEY } from './sessionBinding.js';

const VoiceIdentifierSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1), z.maxLength(256)));
const VoiceTargetIdentifierSchema = lazyZodSchema(() => z.nullable(z.string().check(z.trim(), z.minLength(1), z.maxLength(2_000))));

export const VoiceConversationScopeV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ v: z.literal(1), kind: z.literal('voice_home') }),
  z.strictObject({ v: z.literal(1), kind: z.literal('session_root'), sessionRootId: VoiceIdentifierSchema }),
]));

const VoiceConversationBindingIdentityV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  adapterId: VoiceIdentifierSchema,
  controlSessionId: VoiceIdentifierSchema,
  transcriptMode: z.enum(['native_session', 'synthetic']),
  targetSessionId: VoiceTargetIdentifierSchema,
  targetServerId: z.optional(VoiceTargetIdentifierSchema),
}));

export const VoiceConversationBindingV1Schema = lazyZodSchema(() => z.extend(VoiceConversationBindingIdentityV1Schema, {
  updatedAt: z.number(),
}));
export type VoiceConversationBindingIdentityV1 = z.infer<typeof VoiceConversationBindingIdentityV1Schema>;

export const VoiceConversationBirthV1Schema = lazyZodSchema(() => z.strictObject({
  scope: VoiceConversationScopeV1Schema,
  binding: z.optional(VoiceConversationBindingIdentityV1Schema),
}));

export function buildVoiceConversationBirthMetadataV1(recipe: Readonly<{
  initialVoiceConversation?: z.infer<typeof VoiceConversationBirthV1Schema>;
  agentSessionStartupInstructionsMarkerV1?: AgentSessionStartupInstructionsMarkerV1 | null;
}> | undefined, now: () => number = Date.now) {
  const birth = recipe?.initialVoiceConversation;
  if (!birth) return {};
  return {
    ...buildSystemSessionMetadataV1({ key: VOICE_CONVERSATION_SYSTEM_SESSION_KEY, hidden: true }),
    voiceConversationScopeV1: birth.scope,
    ...(birth.binding ? { voiceConversationBindingV1: { ...birth.binding, updatedAt: now() } } : {}),
    ...(recipe?.agentSessionStartupInstructionsMarkerV1
      ? { voiceAgentStartupInstructionsV1: recipe.agentSessionStartupInstructionsMarkerV1 } : {}),
  };
}
