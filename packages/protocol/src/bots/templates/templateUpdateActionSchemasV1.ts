import { z } from '../../zodRuntimePolicy.js';
import { gt as semverGt } from 'semver';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ArtifactRevisionV1Schema } from '../../artifacts/artifactRevisionV1.js';
import { ConnectedServiceBindingsV2Schema } from '../../connect/connectedServiceBindings.js';
import { ThreeWayTextChoiceV1Schema, ThreeWayTextComparisonV1Schema } from '../../diff/threeWayTextSchemas.js';
import { SkillUpdateFileV1Schema } from '../../prompts/library/skills/skillActionSchemasV1.js';
import { BotTemplateInstanceSchema } from './templateInstanceV1.js';
import type { BotTemplateInstance } from './templateInstanceV1.js';
import { BotTemplateSetupSelectionsV1Schema } from './templateSetupSelectionsV1.js';
import { BotTemplateContentV1Schema, BotTemplatePreviewResultV1Schema,
  BotTemplateSourceSessionRefV1Schema, BotTemplateVersionV1Schema } from './botTemplateV1.js';

const fieldChanges = lazyZodSchema(() => z.array(z.strictObject({
  field: z.string(), choice: z.enum(['mine', 'offered', 'same', 'conflict']),
})));
const choices = lazyZodSchema(() => z.record(z.string(), ThreeWayTextChoiceV1Schema));
export const BotTemplateUpdateDiffInputV1Schema = lazyZodSchema(() => z.strictObject({ sessionRef: BotTemplateSourceSessionRefV1Schema }));
export const BotTemplateUpdateDiffResultV1Schema = lazyZodSchema(() => z.strictObject({
  sessionRef: BotTemplateSourceSessionRefV1Schema,
  metadataRevision: z.number().check(z.int(), z.nonnegative()), instance: BotTemplateInstanceSchema,
  executionTarget: z.optional(z.strictObject({ machineId: z.string(), agentId: z.string() })),
  connectedServices: z.optional(ConnectedServiceBindingsV2Schema),
  offer: z.enum(['available', 'current', 'skipped', 'stopped']),
  upstream: BotTemplatePreviewResultV1Schema,
  acceptedSuggestions: z.strictObject({ firstTask: BotTemplateContentV1Schema.shape.firstTask,
    channels: BotTemplateContentV1Schema.shape.needs.shape.channels,
    /** Names of the software, accounts and tools the installed version needed; `needs` below only lists what is new or changed. */
    needs: z.optional(z.array(z.string())),
    pausedWorkflows: BotTemplateContentV1Schema.shape.pausedWorkflows,
    workedExample: BotTemplateContentV1Schema.shape.workedExample }),
  startsAs: z.strictObject({
    role: z.strictObject({ id: z.string(), revision: ArtifactRevisionV1Schema, name: z.string(), fields: fieldChanges,
      comparison: ThreeWayTextComparisonV1Schema }),
    preset: z.strictObject({ id: z.string(), revision: z.number().check(z.int(), z.nonnegative()), name: z.string(), fields: fieldChanges }),
  }),
  skills: z.array(z.strictObject({ key: z.string(), title: z.string(), status: z.enum(['added', 'removed', 'existing', 'deleted']),
    canTake: z.boolean(), skillId: z.optional(z.string()), revision: z.optional(z.string()), files: z.array(SkillUpdateFileV1Schema) })),
  needs: BotTemplateContentV1Schema.shape.needs,
}));
export const BotTemplateUpdateApplyInputV1Schema = lazyZodSchema(() => z.strictObject({
  sessionRef: BotTemplateSourceSessionRefV1Schema, expectedVersion: BotTemplateVersionV1Schema,
  expectedRevision: z.optional(ArtifactRevisionV1Schema),
  startsAs: z.optional(z.strictObject({
    role: z.optional(z.strictObject({ expectedRevision: ArtifactRevisionV1Schema,
      choices: z.optional(choices), markdown: z.optional(z.string()) })),
    preset: z.optional(z.strictObject({ expectedRevision: z.number().check(z.int(), z.nonnegative()) })),
  })),
  skills: z.optional(z.record(z.string(), z.strictObject({ choice: z.enum(['keep', 'take', 'remove', 'skip']),
    expectedRevision: z.optional(z.string()), choices: z.optional(choices), hunkChoices: z.optional(z.record(z.string(), choices)) }))),
  takeIdentity: z.optional(z.boolean()),
  setup: z.optional(BotTemplateSetupSelectionsV1Schema),
  recovery: z.optional(z.strictObject({ skillIds: z.record(z.string(), z.string()), mcpServerIds: z.record(z.string(), z.string()), acceptedBaseId: z.optional(z.string()) })),
}));
export const BotTemplateUpdateApplyResultV1Schema = lazyZodSchema(() => z.strictObject({ acceptedVersion: BotTemplateVersionV1Schema,
  applied: z.array(z.string()), kept: z.array(z.string()), resourceIds: z.array(z.string()) }));
export const BotTemplateUpdateFailureDetailsV1Schema = lazyZodSchema(() => z.strictObject({ applied: z.array(z.string()), remaining: z.array(z.string()),
  resourceIds: z.array(z.string()), skillIds: z.optional(z.record(z.string(), z.string())), mcpServerIds: z.optional(z.record(z.string(), z.string())), acceptedBaseId: z.optional(z.string()) }));
export type BotTemplateUpdateFailureDetailsV1 = z.infer<typeof BotTemplateUpdateFailureDetailsV1Schema>;
export const BotTemplateUpdateSkipInputV1Schema = lazyZodSchema(() => z.strictObject({ sessionRef: BotTemplateSourceSessionRefV1Schema, version: BotTemplateVersionV1Schema }));
export const BotTemplateFollowStopInputV1Schema = BotTemplateUpdateDiffInputV1Schema;
export const BotTemplateFollowResultV1Schema = lazyZodSchema(() => z.strictObject({ instance: BotTemplateInstanceSchema, changed: z.boolean() }));
export type BotTemplateUpdateDiffInputV1 = z.infer<typeof BotTemplateUpdateDiffInputV1Schema>;
export type BotTemplateUpdateDiffResultV1 = z.infer<typeof BotTemplateUpdateDiffResultV1Schema>;
export type BotTemplateUpdateApplyInputV1 = z.infer<typeof BotTemplateUpdateApplyInputV1Schema>;
export type BotTemplateUpdateApplyResultV1 = z.infer<typeof BotTemplateUpdateApplyResultV1Schema>;

/** Both body review and the Info summary use this one offer decision. */
export function readBotTemplateUpdateOfferV1(instance: BotTemplateInstance, offeredVersion: string): 'available' | 'current' | 'skipped' | 'stopped' {
  if (!instance.follow) return 'stopped';
  if (!semverGt(offeredVersion, instance.acceptedVersion)) return 'current';
  return instance.skippedVersion === offeredVersion ? 'skipped' : 'available';
}
