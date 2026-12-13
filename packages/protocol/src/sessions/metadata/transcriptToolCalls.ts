import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { defineStoredReadProjection } from '../../json/storedReadSchema.js';

export const TRANSCRIPT_TOOL_CALLS = ['shown', 'grouped', 'hidden'] as const;
export const TranscriptToolCallsSchema = lazyZodSchema(() => z.enum(TRANSCRIPT_TOOL_CALLS));
export type TranscriptToolCalls = z.infer<typeof TranscriptToolCallsSchema>;

/** Retained development preferences predate Hidden and expressed only Shown or Grouped. */
export function migrateLegacyTranscriptToolCalls(value: unknown): TranscriptToolCalls | undefined {
  if (value === true) return 'shown';
  if (value === false) return 'grouped';
  return undefined;
}

export const TranscriptViewPreferencesSchema = lazyZodSchema(() => z.strictObject({
  toolCalls: z.optional(TranscriptToolCallsSchema),
}));

defineStoredReadProjection(TranscriptViewPreferencesSchema, () => z.pipe(z.object({
  ...TranscriptViewPreferencesSchema.shape,
  showToolCalls: z.optional(z.boolean()),
}), z.transform(({ toolCalls, showToolCalls }) => {
  const choice = toolCalls ?? migrateLegacyTranscriptToolCalls(showToolCalls);
  return choice === undefined ? {} : { toolCalls: choice };
})));
