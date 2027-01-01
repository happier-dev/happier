import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { PendingLocalIdSchema } from '../../sessions/pending/pendingLocalId.js';
import { BotTemplateChannelNeedV1Schema, BotTemplateSourceWorkflowV1Schema, BotTemplateDraftRefV1Schema,
  BotTemplateReleaseSourceV1Schema, BotTemplateReleaseSourceV2Schema, BotTemplateVersionV1Schema } from './botTemplateV1.js';

/** Recipient-private lineage; release content remains in the accepted-base Artifact. */
const instanceFields = () => ({
  acceptedVersion: BotTemplateVersionV1Schema,
  acceptedBase: BotTemplateDraftRefV1Schema,
  installedRole: z.strictObject({ id: z.string().check(z.minLength(1)),
    revision: z.strictObject({ headerVersion: z.number().check(z.int(), z.nonnegative()),
      bodyVersion: z.number().check(z.int(), z.nonnegative()) }) }),
  installedPreset: z.strictObject({ id: z.string().check(z.minLength(1)), revision: z.number().check(z.int(), z.nonnegative()) }),
  skillIds: z.record(z.string().check(z.minLength(1)), z.string().check(z.minLength(1))),
  mcpServerIds: z.record(z.string().check(z.minLength(1)), z.string().check(z.minLength(1))),
  channelNeeds: z.optional(z.array(BotTemplateChannelNeedV1Schema)),
  sourceWorkflowNeeds: z.optional(z.array(BotTemplateSourceWorkflowV1Schema)),
  deferredSetupSteps: z.optional(z.array(z.tuple([
    z.enum(['software', 'account', 'mcp', 'channel', 'starterAutomation', 'sourceAutomation']),
    z.string().check(z.minLength(1)),
  ]))),
  /** The accepted release's paused starters wait for this exact input to be taken. */
  starterSetup: z.optional(z.strictObject({ firstInputLocalId: PendingLocalIdSchema,
    initialTriggersDigest: z.string().check(z.minLength(1)), completed: z.optional(z.literal(true)) })),
  follow: z.boolean(),
  skippedVersion: z.optional(BotTemplateVersionV1Schema),
});
export const BotTemplateInstanceV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), source: BotTemplateReleaseSourceV1Schema, ...instanceFields(),
}));
export type BotTemplateInstanceV1 = z.infer<typeof BotTemplateInstanceV1Schema>;
/** V2 adds direct Community provenance while retaining one accepted-base snapshot. */
export const BotTemplateInstanceV2Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(2), source: BotTemplateReleaseSourceV2Schema, ...instanceFields(),
}));
export type BotTemplateInstanceV2 = z.infer<typeof BotTemplateInstanceV2Schema>;
export const BotTemplateInstanceSchema = lazyZodSchema(() => z.discriminatedUnion('v', [
  BotTemplateInstanceV1Schema, BotTemplateInstanceV2Schema,
]));
export type BotTemplateInstance = z.infer<typeof BotTemplateInstanceSchema>;

const StoredBotTemplateInstanceV1Schema = createStoredReadSchema(BotTemplateInstanceV1Schema);
const StoredBotTemplateInstanceSchema = createStoredReadSchema(BotTemplateInstanceSchema);

/** Reads the raw work.templateInstance value; missing or malformed state is absent. */
export function readBotTemplateInstanceV1(value: unknown): BotTemplateInstanceV1 | null {
  const parsed = StoredBotTemplateInstanceV1Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Reads both persisted instance revisions; writers use V2. */
export function readBotTemplateInstance(value: unknown): BotTemplateInstance | null {
  const parsed = StoredBotTemplateInstanceSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
