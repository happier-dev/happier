import { exactAnswerPart } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';

import { lazyZodSchema } from '../lazyZodSchema.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { EnvVarRequirementSchema } from '../profiles/environmentVariables.js';
import { ProjectPackageManagerVersionV1Schema } from '../workspaces/projectSetup/projectManifestV1.js';

/** Requested human-review intent; neither scope is itself a setup grant. */
export const ProjectSetupConsentScopeV1Schema = lazyZodSchema(() => z.enum(['thisTime', 'untilChanged']));
export type ProjectSetupConsentScopeV1 = z.infer<typeof ProjectSetupConsentScopeV1Schema>;

/** Passive target-produced review facts; never executable input or a consent grant. */
export const ProjectSetupReviewV1Schema = lazyZodSchema(() => z.strictObject({
  reviewedEffect: StrictJsonValueSchema,
  reviewedEffectDigest: z.string().check(z.minLength(1)),
}));
export type ProjectSetupReviewV1 = z.infer<typeof ProjectSetupReviewV1Schema>;

export const PROJECT_ENVIRONMENT_BINDING_UNAVAILABLE = 'project_environment_binding_unavailable';
export const ProjectEnvironmentRequirementNamesV1Schema = lazyZodSchema(() =>
  z.array(EnvVarRequirementSchema.shape.name).check(z.minLength(1)));
export const ProjectEnvironmentBindingFailureDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  requirementNames: ProjectEnvironmentRequirementNamesV1Schema,
}));

/** Current reviewed target facts; retained operation completion is never a readiness input. */
export const ProjectSetupReadinessV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('current'), reviewedEffectDigest: z.string().check(z.minLength(1)), completedAtMs: z.number().check(z.int(), z.nonnegative()) }),
  z.strictObject({ kind: z.literal('unprepared'), reviewedEffectDigest: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('notRequired'), reviewedEffectDigest: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('needsReview'), code: z.string().check(z.minLength(1)),
    requirementNames: z.optional(ProjectEnvironmentRequirementNamesV1Schema),
    packageManagerVersion: z.optional(ProjectPackageManagerVersionV1Schema) }),
  z.strictObject({ kind: z.literal('unknown'), code: z.string().check(z.minLength(1)) }),
]));
export type ProjectSetupReadinessV1 = z.infer<typeof ProjectSetupReadinessV1Schema>;

/** Redacted producer facts on the incumbent typed Action failure envelope. */
export const ProjectSetupConsentFailureDetailsV1Schema = exactAnswerPart(lazyZodSchema(() => z.strictObject({
  kind: z.literal('pendingApproval'),
  code: z.enum(['project_setup_consent_required', 'project_setup_effect_changed']),
  ...ProjectSetupReviewV1Schema.shape,
  consentScope: z.optional(ProjectSetupConsentScopeV1Schema),
})));
export type ProjectSetupConsentFailureDetailsV1 = z.infer<typeof ProjectSetupConsentFailureDetailsV1Schema>;

/** A terminal Script review is not a setup grant or a resumable setup hold. */
export const ProjectScriptEffectChangedFailureDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('pendingApproval'),
  code: z.literal('project_script_effect_changed'),
  reviewedEffect: StrictJsonValueSchema,
  reviewedEffectDigest: z.string().check(z.minLength(1)),
}));
export type ProjectScriptEffectChangedFailureDetailsV1 = z.infer<typeof ProjectScriptEffectChangedFailureDetailsV1Schema>;
