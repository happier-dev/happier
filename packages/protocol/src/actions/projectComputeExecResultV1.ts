import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { z } from '../zodRuntimePolicy.js';
import { ProjectCommandActionOutputV1Schema } from './actionCompletion.js';
import { ProjectSetupConsentScopeV1Schema } from './projectSetupConsentFailure.js';

export const ProjectSetupConsentRequiredV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('pendingApproval'), code: z.enum(['project_setup_consent_required', 'project_setup_effect_changed']), reviewedEffectDigest: z.string().check(z.minLength(1)),
  consentScope: z.optional(ProjectSetupConsentScopeV1Schema),
}));
export type ProjectSetupConsentRequiredV1 = z.infer<typeof ProjectSetupConsentRequiredV1Schema>;

// Refusal and pre-launch failure use the incumbent ActionExecuteFailure envelope;
// they cannot masquerade as successful launch evidence for generic completion.
export const ProjectComputeExecResultV1Schema = lazyZodSchema(() => z.union([ProjectCommandActionOutputV1Schema, ProjectSetupConsentRequiredV1Schema]));
export const ProjectComputeExecResultV1ProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(ProjectComputeExecResultV1Schema));
