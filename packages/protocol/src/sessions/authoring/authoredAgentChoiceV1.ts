import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionPresetStartsAsV1Schema, SessionSetupBodyV1Schema } from '../creation/sessionSetupBodyV1.js';

/** A single agent chosen by Session, Workflow, Review or Discussion authoring. */
export const AuthoredAgentChoiceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('custom'), setup: SessionSetupBodyV1Schema }),
  z.strictObject({ kind: z.literal('preset'), presetId: z.string().check(z.trim(), z.minLength(1)), presetName: z.string() }),
  SessionPresetStartsAsV1Schema,
]));
export type AuthoredAgentChoiceV1 = z.infer<typeof AuthoredAgentChoiceV1Schema>;
