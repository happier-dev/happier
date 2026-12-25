import { z } from 'zod/mini';
import { SessionSkillSelectionV1Schema } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import { AgentSessionSkillDeliveryV1Schema, SessionSkillPlanV1Schema } from '@happier-dev/protocol/prompts/library/skills/resolveSessionSkillPlanV1';
import { SkillSourceFolderNameV1Schema } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { SkillReadInputV1Schema } from '@happier-dev/protocol/prompts/library/skills/skillReadV1';
import { QualifiedProjectKeyV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { asHostProtocolZod } from '@/plugins/runtime/protocolComposableZodAdapter';

const nonEmptyString = z.string().check(z.minLength(1));

const SelectedSkillIdentitySchema = z.strictObject({
  skillId: nonEmptyString, name: nonEmptyString, digest: nonEmptyString,
});

// The Session host supplies the selection from its own prepared binding,
// independently of the Action's tool arguments.
export const SelectedSkillReadDemandSchema = z.strictObject({
  kind: z.literal('selected_skill_body'),
  item: SelectedSkillIdentitySchema,
  request: asHostProtocolZod(SkillReadInputV1Schema),
});

const SelectedSkillIndexItemSchema = z.strictObject({
  ...SelectedSkillIdentitySchema.shape,
  description: z.string(),
  disableModelInvocation: z.boolean(),
  userInvocable: z.boolean(),
  sourceFolderName: z.optional(asHostProtocolZod(SkillSourceFolderNameV1Schema)),
  updatedAt: z.optional(z.int().check(z.nonnegative())),
});

const skillDelivery = AgentSessionSkillDeliveryV1Schema.shape;
const SelectedSkillDeliverySchema = z.strictObject({
  ...skillDelivery,
  items: z.array(z.strictObject(skillDelivery.items._zod.def.element.shape)),
  nativeDisables: z.array(z.strictObject(skillDelivery.nativeDisables._zod.def.element.shape)),
});

export const SelectedSkillsFactsSchema = z.strictObject({
  kind: z.literal('selected_skills'),
  plan: asHostProtocolZod(SessionSkillPlanV1Schema),
  selectedIds: z.optional(z.array(nonEmptyString)),
  appliedSelection: z.optional(asHostProtocolZod(SessionSkillSelectionV1Schema)),
  delivery: z.optional(asHostProtocolZod(SelectedSkillDeliverySchema)),
  indexItems: z.array(SelectedSkillIndexItemSchema),
  /** More Skills may belong to this Session than the plan names. */
  incomplete: z.optional(z.literal(true)),
  /** The Project the Run took from its Session, kept in its launch record. */
  inheritedProject: z.optional(asHostProtocolZod(QualifiedProjectKeyV1Schema)),
});
