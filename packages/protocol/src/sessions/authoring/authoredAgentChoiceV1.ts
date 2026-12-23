import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionStartsAsCrewV1Schema, SessionStartsAsRoleV1Schema, SessionSetupBodyV1Schema } from '../creation/sessionSetupBodyV1.js';

/** Who a Session, Workflow, Review or Discussion starts as. */
export const AuthoredAgentChoiceV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('custom'), setup: SessionSetupBodyV1Schema }),
  z.strictObject({ kind: z.literal('preset'), presetId: z.string().check(z.trim(), z.minLength(1)), presetName: z.string() }),
  SessionStartsAsRoleV1Schema,
  SessionStartsAsCrewV1Schema,
]));
export type AuthoredAgentChoiceV1 = z.infer<typeof AuthoredAgentChoiceV1Schema>;

type AuthoredAgentArmV1 = (typeof AuthoredAgentChoiceV1Schema._zod.def.options)[number];
type SingleAgentArmV1 = Extract<AuthoredAgentArmV1, { shape: { presetId: unknown } | { roleId: unknown } }>;

/** The shared Preset and Role arms for hosts that start one agent. */
export const SingleAgentChoiceV1Schema = lazyZodSchema(() => {
  const [first, ...remaining] = AuthoredAgentChoiceV1Schema._zod.def.options.filter((choice): choice is SingleAgentArmV1 =>
    'presetId' in choice.shape || 'roleId' in choice.shape);
  if (!first) throw new Error('Authored agent choice has no Preset or Role arm');
  return z.discriminatedUnion('kind', [first, ...remaining]);
});

/** One draft field couples the Crew reference to its deliberate Bot birth choice. */
export const SessionDraftStartAsV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  SessionStartsAsRoleV1Schema,
  z.extend(SessionStartsAsCrewV1Schema, { keepRunningAsBot: z.optional(z.literal(true)) }),
]));
