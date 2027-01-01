import { PetImportOutcomeV1Schema } from '../../pets/importActionV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { PortableStartOmissionV1Schema } from '../../artifacts/portableStartArtifactsV1.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ArtifactOwnerV1Schema } from '../../artifacts/artifactOwnerV1.js';
import { ArtifactCreateIdV1Schema } from '../../artifacts/artifactIdV1.js';
import { ArtifactRevisionV1Schema } from '../../artifacts/artifactRevisionV1.js';
import { PrincipalRefV1Schema } from '../../teams/principal.js';
import { BOT_TEMPLATE_ACTION_IDS_V1 } from './botTemplateActionIdsV1.js';
import { BotTemplateCandidatesV1Schema, BotTemplateContentV1Schema, BotTemplateContentV1AuthoringSchema, BotTemplateReleaseV1Schema,
  BotTemplateReleaseSourceV2Schema, BotTemplateSourceSessionRefV1Schema, BotTemplateVersionV1Schema,
  BotTemplatePreviewResultV1Schema } from './botTemplateV1.js';
export { BotTemplateArtifactPresentationV1Schema, type BotTemplateArtifactPresentationV1,
  BotTemplatePreviewResultV1Schema, type BotTemplatePreviewResultV1 } from './botTemplateV1.js';
import { SessionSpawnNewMachineActionInputV2Schema, SessionSpawnNewActionAgentAuthoringInputV2Schema, projectSessionServerStartSpawnDraftV1,
  admitSessionSpawnNewActionInputV2, type SessionServerStartSpawnDraftV1 } from '../../sessions/creation/sessionSpawnNewInputV2.js';
import { SessionSpawnNewMachineActionResultV1Schema } from '../../sessions/creation/sessionSpawnNewResultV1.js';
import { SessionBotFaceV1AuthoringSchema } from '../../sessions/identity/sessionBotFaceV1.js';
import { BotTemplateSetupSelectionsV1Schema } from './templateSetupSelectionsV1.js';
export { BotTemplateSetupSelectionsV1Schema, projectBotTemplateSetupSelectionsForReviewV1,
  type BotTemplateSetupSelectionsV1 } from './templateSetupSelectionsV1.js';
import { BotTemplateUpdateDiffInputV1Schema, BotTemplateUpdateDiffResultV1Schema, BotTemplateUpdateApplyInputV1Schema,
  BotTemplateUpdateApplyResultV1Schema, BotTemplateUpdateSkipInputV1Schema, BotTemplateFollowStopInputV1Schema,
  BotTemplateFollowResultV1Schema } from './templateUpdateActionSchemasV1.js';
export * from './templateUpdateActionSchemasV1.js';
export { BotTemplateInstanceSchema, BotTemplateInstanceV1Schema, BotTemplateInstanceV2Schema,
  type BotTemplateInstance, type BotTemplateInstanceV1, type BotTemplateInstanceV2 } from './templateInstanceV1.js';

export { BOT_TEMPLATE_ACTION_IDS_V1 } from './botTemplateActionIdsV1.js';
export const BotTemplateActionIdV1Schema = lazyZodSchema(() => z.enum(BOT_TEMPLATE_ACTION_IDS_V1));
export type BotTemplateActionIdV1 = z.infer<typeof BotTemplateActionIdV1Schema>;
export const BotTemplateAuthoredDraftInputV1Schema = lazyZodSchema(() => z.strictObject({
  sourceSessionRef: BotTemplateSourceSessionRefV1Schema,
  draftArtifactId: z.optional(ArtifactCreateIdV1Schema),
  /** The owner for a new draft. Existing drafts keep their admitted owner. */
  owner: z.optional(ArtifactOwnerV1Schema),
  /** Save a distinct draft bound to this Session without changing the Session's default draft. */
  copy: z.optional(z.literal(true)),
  /** An editor's observed snapshot; agent and MCP caller schemas omit it. */
  expectedRevision: z.optional(ArtifactRevisionV1Schema),
  content: BotTemplateContentV1AuthoringSchema, candidates: z.optional(BotTemplateCandidatesV1Schema),
}));
export type BotTemplateAuthoredDraftInputV1 = z.infer<typeof BotTemplateAuthoredDraftInputV1Schema>;
export const BotTemplateDraftInputV1Schema = lazyZodSchema(() => z.union([
  BotTemplateAuthoredDraftInputV1Schema,
  z.strictObject({
    sourceSessionRef: BotTemplateSourceSessionRefV1Schema,
    messageIds: z.array(z.string().check(z.trim(), z.minLength(1))),
  }),
]));
export const BotTemplateReleaseInputV1Schema = lazyZodSchema(() => z.strictObject({
  draftArtifactId: ArtifactCreateIdV1Schema, expectedRevision: ArtifactRevisionV1Schema,
  version: BotTemplateVersionV1Schema, changelog: z.string(),
  releasedAtMs: z.optional(BotTemplateReleaseV1Schema.shape.releasedAtMs),
  share: z.optional(z.strictObject({ recipients: z.array(PrincipalRefV1Schema), signedInLink: z.optional(z.literal(true)) })),
}));
export const BotTemplateOpenInputV1Schema = lazyZodSchema(() => z.strictObject({
  sourceSessionRef: BotTemplateSourceSessionRefV1Schema, draftArtifactId: ArtifactCreateIdV1Schema,
  presentation: z.optional(z.enum(['pane', 'page', 'share'])),
}));
export type BotTemplateDraftInputV1 = z.infer<typeof BotTemplateDraftInputV1Schema>;
export type BotTemplateReleaseInputV1 = z.infer<typeof BotTemplateReleaseInputV1Schema>;
export type BotTemplateOpenInputV1 = z.infer<typeof BotTemplateOpenInputV1Schema>;
export const BotTemplatePreviewInputV1Schema = lazyZodSchema(() => z.strictObject({ source: BotTemplateReleaseSourceV2Schema }));
export const BotTemplateExportFileInputV1Schema = lazyZodSchema(() => z.strictObject({ source: BotTemplateReleaseSourceV2Schema,
  skillKey: z.string().check(z.minLength(1)), path: z.string().check(z.minLength(1)) }));
export const BotTemplateExportFileResultV1Schema = lazyZodSchema(() => z.strictObject({
  fileName: z.string().check(z.minLength(1)), contentBase64: z.string(), contentKind: z.enum(['utf8', 'binary']) }));
export type BotTemplateExportFileResultV1 = z.infer<typeof BotTemplateExportFileResultV1Schema>;
export const BotTemplateSavedSetupV1Schema = lazyZodSchema(() => z.strictObject({
  roleId: ArtifactCreateIdV1Schema, presetId: ArtifactCreateIdV1Schema,
}));
export type BotTemplateSavedSetupV1 = z.infer<typeof BotTemplateSavedSetupV1Schema>;

/** A confirmed start refusal can leave the private setup ready for another launch attempt. */
export const BotTemplateStartRefusalDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  savedSetup: BotTemplateSavedSetupV1Schema, refusal: z.optional(z.unknown()),
}));

/** Uses ordinary creation; the host supplies onboarding unless the person will send the first input. */
export const BotTemplateInstantiateInputV1Schema = lazyZodSchema(() => z.strictObject({
  source: BotTemplateReleaseSourceV2Schema, expectedVersion: BotTemplateVersionV1Schema,
  expectedRevision: z.optional(ArtifactRevisionV1Schema), creation: SessionSpawnNewMachineActionInputV2Schema,
  name: z.optional(z.string().check(z.trim(), z.minLength(1))), face: z.optional(SessionBotFaceV1AuthoringSchema),
  setup: z.optional(BotTemplateSetupSelectionsV1Schema),
  savedSetup: z.optional(BotTemplateSavedSetupV1Schema),
  personWillSendFirstInput: z.optional(z.boolean()),
  leaveRequiredNeedsOpen: z.optional(z.boolean()),
  instructions: z.optional(z.string()),
}));
export type BotTemplateInstantiateInputV1 = z.infer<typeof BotTemplateInstantiateInputV1Schema>;
/** Authenticated Agent Sessions inherit omitted Machine and Agent choices at the ordinary start owner. */
export const BotTemplateInstantiateAgentAuthoringInputV1Schema = lazyZodSchema(() => z.extend(BotTemplateInstantiateInputV1Schema, {
  creation: SessionSpawnNewActionAgentAuthoringInputV2Schema,
}));
/** Original requester admission binds the public draft; host-sealed birth operands stay local. */
export function projectBotTemplateInstantiationRequesterInputV1(input: BotTemplateInstantiateInputV1):
  Omit<BotTemplateInstantiateInputV1, 'creation'> & Readonly<{ creation: SessionServerStartSpawnDraftV1 }> {
  return { ...input, creation: projectSessionServerStartSpawnDraftV1(admitSessionSpawnNewActionInputV2(input.creation)) };
}
export const BotTemplateDraftResultV1Schema = lazyZodSchema(() => z.strictObject({
  draftArtifactId: ArtifactCreateIdV1Schema, revision: ArtifactRevisionV1Schema,
  sourceSessionRef: BotTemplateSourceSessionRefV1Schema,
  summary: z.strictObject({ identity: BotTemplateContentV1Schema.shape.identity,
    includes: z.strictObject({ memoryRules: z.number().check(z.int(), z.nonnegative()), skills: z.number().check(z.int(), z.nonnegative()),
      software: z.number().check(z.int(), z.nonnegative()), connectedAccounts: z.number().check(z.int(), z.nonnegative()),
      mcpServers: z.number().check(z.int(), z.nonnegative()) }),
    leftOut: z.strictObject({ memoryRules: z.number().check(z.int(), z.nonnegative()), skills: z.number().check(z.int(), z.nonnegative()),
      setup: z.optional(z.array(PortableStartOmissionV1Schema)) }) }),
}));
export type BotTemplateDraftResultV1 = z.infer<typeof BotTemplateDraftResultV1Schema>;
export const BotTemplateReleaseResultV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: ArtifactCreateIdV1Schema, revision: ArtifactRevisionV1Schema, release: BotTemplateReleaseV1Schema, reused: z.boolean(),
}));
export const BotTemplateActionInputSchemasV1 = {
  'template.draft': BotTemplateDraftInputV1Schema,
  'template.release': BotTemplateReleaseInputV1Schema,
  'template.open': BotTemplateOpenInputV1Schema,
  'template.preview': BotTemplatePreviewInputV1Schema,
  'template.export_file': BotTemplateExportFileInputV1Schema,
  'template.instantiate': BotTemplateInstantiateInputV1Schema,
  'template.updates.diff': BotTemplateUpdateDiffInputV1Schema,
  'template.updates.apply': BotTemplateUpdateApplyInputV1Schema,
  'template.updates.skip': BotTemplateUpdateSkipInputV1Schema,
  'template.follow.stop': BotTemplateFollowStopInputV1Schema,
} as const;
/** Copy reports optional pet import failure without changing ordinary creation outcomes. */
export const BotTemplatePetOutcomeV1Schema: typeof PetImportOutcomeV1Schema = PetImportOutcomeV1Schema;
export type BotTemplatePetOutcomeV1 = z.infer<typeof BotTemplatePetOutcomeV1Schema>;
export const BotTemplateInstantiateResultV1Schema = lazyZodSchema(() => {
  const [started, ...otherOutcomes] = SessionSpawnNewMachineActionResultV1Schema.def.options;
  return z.union([z.extend(started, { petOutcome: z.optional(BotTemplatePetOutcomeV1Schema) }), ...otherOutcomes]);
});
export const BotTemplateActionOutputSchemasV1 = {
  'template.draft': BotTemplateDraftResultV1Schema,
  'template.release': BotTemplateReleaseResultV1Schema,
  'template.open': lazyZodSchema(() => z.strictObject({ opened: z.literal(true) })),
  'template.preview': BotTemplatePreviewResultV1Schema,
  'template.export_file': BotTemplateExportFileResultV1Schema,
  'template.instantiate': BotTemplateInstantiateResultV1Schema,
  'template.updates.diff': BotTemplateUpdateDiffResultV1Schema,
  'template.updates.apply': BotTemplateUpdateApplyResultV1Schema,
  'template.updates.skip': BotTemplateFollowResultV1Schema,
  'template.follow.stop': BotTemplateFollowResultV1Schema,
} as const;
