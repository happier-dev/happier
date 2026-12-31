import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { PluginContributionReferenceV2Schema } from '../../plugins/contributions/publicTypes.js';
import { ConversationTurnOriginV1Schema } from './conversationTurnOriginV1.js';
import { asProtocolZod } from "../../plugins/actions/internalProtocolZodAdapter.js";

export const QUESTION_CORRECTION_LOCAL_ID_PREFIX_V1 = 'question-correction-';
export const QUESTION_CORRECTION_META_KIND_V1 = 'question_correction.v1';
/** A worker's update on the input that brings it back; its text is the Agent's own reading of the same facts. */
export const WORKER_UPDATE_META_KIND_V1 = 'worker_update.v1';

/**
 * Message-level structured meta payload envelope stored under `message.meta.happier`.
 *
 * UI renderers must Zod-parse `payload` by kind and never deep-merge untrusted objects.
 */
export const HappierMetaEnvelopeSchema = lazyZodSchema(() => z.object({
  kind: z.string().check(z.minLength(1)),
  payload: z.optional(z.unknown()),
  resources: z.optional(z.array(asProtocolZod(PluginContributionReferenceV2Schema))),
  conversationTurnOriginV1: z.optional(ConversationTurnOriginV1Schema),
}));

export type HappierMetaEnvelope = z.infer<typeof HappierMetaEnvelopeSchema>;

export function readStoredHappierMetaEnvelope(value: unknown): HappierMetaEnvelope | null {
  const parsed = createStoredReadSchema(HappierMetaEnvelopeSchema).safeParse(value);
  return parsed.success ? parsed.data : null;
}
