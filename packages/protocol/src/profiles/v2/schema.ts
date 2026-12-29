export { projectLaunchProfileAuthoringPreferencesV1, type LaunchProfileAuthoringPreferencesV1, type LaunchProfileEditorSetupV1 } from './authoringPreferences.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { SessionInitialTriggerV1Schema } from '../../workflows/triggers/workflowTriggerActionsV1.js';
import { createStoredReadSchema, defineStoredReadProjection } from '../../json/storedReadSchema.js';

import {
  BackendTargetKeyV2InputSchema,
} from '../../backends/targets/backendTargetRefV2.js';
import { CodingPromptBehaviorOverridesV1Schema } from '../../prompts/codingPromptBehaviorV1.js';
import { LaunchProfileCheckoutPreferenceV1Schema } from '../launchPreferencesV1.js';
import { SessionSetupBodyV1Schema, SessionPresetStartsAsV1Schema } from '../../sessions/creation/sessionSetupBodyV1.js';
import { SetupNeedsV1Schema } from '../../sessions/creation/setupNeedsV1.js';
import { TranscriptToolCallsSchema } from '../../sessions/metadata/transcriptToolCalls.js';
import { EnvironmentVariableSchema, EnvVarRequirementSchema, ProfileActionEnvironmentVariableV1Schema, type ProfileActionEnvironmentVariableV1 } from '../environmentVariables.js';
import { LaunchProfileIdV2Schema, ProfileRecordIdV1Schema } from './profileId.js';

/**
 * Canonical minimum of routing/auth/model selectors that a launch profile may
 * never own. Agent runtime projections may add more reserved keys at mutation
 * time; the spawn composer remains the final enforcement boundary.
 */
export const LEGACY_AI_LAUNCH_RESERVED_ENV_NAMES_V1 = Object.freeze(new Set([
  'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL',
  'OPENAI_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_MODEL',
  'AZURE_OPENAI_API_KEY', 'AZURE_OPENAI_API_VERSION',
  'DEEPSEEK_BASE_URL', 'DEEPSEEK_AUTH_TOKEN', 'DEEPSEEK_MODEL',
  'Z_AI_BASE_URL', 'Z_AI_AUTH_TOKEN', 'Z_AI_MODEL',
  'GEMINI_API_KEY', 'GEMINI_MODEL', 'GOOGLE_GENAI_USE_VERTEXAI',
]));

export {
  LaunchProfilePlacementPreferenceV1Schema, LaunchProfileCheckoutPreferenceV1Schema,
  LaunchProfilePlacementPreferenceV1ProtocolSchema, LaunchProfileCheckoutPreferenceV1ProtocolSchema,
  resolveLaunchProfilePlacementDirectoryIntentV1,
  type LaunchProfilePlacementPreferenceV1, type LaunchProfileCheckoutPreferenceV1,
} from '../launchPreferencesV1.js';

export const SESSION_PRESET_BODY_VERSION = 3;
export const MAX_SESSION_PRESET_NAME_LENGTH = 100;

/** The name a copied Preset takes when its own is in use: "Name (2)", within the name's limit. */
export function numberSessionPresetName(name: string, copy: number): string {
  const suffix = ` (${copy})`;
  return name.slice(0, MAX_SESSION_PRESET_NAME_LENGTH - suffix.length).trimEnd() + suffix;
}

type LaunchProfileEnvironmentDeclaration = Readonly<{
  extraEnvironmentVariables: readonly Pick<ProfileActionEnvironmentVariableV1, 'name' | 'value'>[];
  envVarRequirements?: readonly Readonly<{ name: string; kind: 'secret' | 'config' }>[];
}>;

/** The names a Preset may not set. A saved secret may use an Agent's own key name; a written value never may. */
function readReservedLaunchProfileNames(profile: LaunchProfileEnvironmentDeclaration, reserved: ReadonlySet<string>): ReadonlySet<string> {
  const written = new Set(profile.extraEnvironmentVariables.filter(entry => entry.value !== '').map(entry => entry.name));
  const secrets = new Set((profile.envVarRequirements ?? [])
    .filter(entry => entry.kind === 'secret' && !written.has(entry.name)).map(entry => entry.name));
  return new Set([...reserved].filter(name => !secrets.has(name)));
}

const buildLaunchProfileBodySchema = <Variable extends typeof EnvironmentVariableSchema | typeof ProfileActionEnvironmentVariableV1Schema>(
  variable: Variable,
) => z.safeExtend(SessionSetupBodyV1Schema, {
  v: z.literal(SESSION_PRESET_BODY_VERSION),
  id: LaunchProfileIdV2Schema,
  name: z.string().check(z.trim(), z.minLength(1), z.maxLength(MAX_SESSION_PRESET_NAME_LENGTH)),
  description: z.optional(z.string().check(z.maxLength(500))),
  extraEnvironmentVariables: z._default(z.array(variable).check(z.maxLength(256)), []),
  envVarRequirements: z.optional(z.array(EnvVarRequirementSchema).check(z.maxLength(256))),
  compatibilityByTargetKey: z._default(z.record(BackendTargetKeyV2InputSchema, z.boolean()), {}),
  startsAs: z.optional(SessionPresetStartsAsV1Schema),
  needs: z.optional(SetupNeedsV1Schema),
  checkout: z.optional(LaunchProfileCheckoutPreferenceV1Schema),
  codingPromptBehaviorOverrides: z.optional(CodingPromptBehaviorOverridesV1Schema),
  toolCalls: z.optional(TranscriptToolCallsSchema),
  automations: z.optional(z.array(SessionInitialTriggerV1Schema)),
  createdAt: z.number().check(z.nonnegative()),
  updatedAt: z.number().check(z.nonnegative()),
}).check(z.superRefine((profile, ctx) => {
  const seen = new Set<string>();
  const routingNames = readReservedLaunchProfileNames(profile, LEGACY_AI_LAUNCH_RESERVED_ENV_NAMES_V1);
  profile.extraEnvironmentVariables.forEach((entry, index) => {
    if (seen.has(entry.name)) {
      ctx.addIssue({ code: 'custom', path: ['extraEnvironmentVariables', index, 'name'], message: 'Duplicate environment variable' });
    }
    seen.add(entry.name);
    if (routingNames.has(entry.name)) {
      ctx.addIssue({ code: 'custom', path: ['extraEnvironmentVariables', index, 'name'], message: 'Environment variable is owned by agent/provider routing' });
    }
  });
  const requirementNames = new Set<string>();
  (profile.envVarRequirements ?? []).forEach((entry, index) => {
    if (requirementNames.has(entry.name)) {
      ctx.addIssue({ code: 'custom', path: ['envVarRequirements', index, 'name'], message: 'Duplicate environment requirement' });
    }
    requirementNames.add(entry.name);
    if (routingNames.has(entry.name)) {
      ctx.addIssue({ code: 'custom', path: ['envVarRequirements', index, 'name'], message: 'Environment requirement is owned by agent/provider routing' });
    }
  });
}));

export const LaunchProfileV2Schema = lazyZodSchema(() => buildLaunchProfileBodySchema(EnvironmentVariableSchema));
export const LaunchProfileActionBodyV1Schema = lazyZodSchema(() => buildLaunchProfileBodySchema(ProfileActionEnvironmentVariableV1Schema));

export type LaunchProfileV2 = z.infer<typeof LaunchProfileV2Schema>;

/** Representation changes retain admitted predecessor identity and environment sizes;
 * safeExtend preserves the sole owner's routing, uniqueness and target refinements.
 * New logical Profile authoring continues to use LaunchProfileV2Schema;
 * publication retains the admitted body's identity through this schema. */
export const buildStoredLaunchProfileBodySchema = <Variable extends typeof EnvironmentVariableSchema | typeof ProfileActionEnvironmentVariableV1Schema>(
  variable: Variable,
) => z.safeExtend(buildLaunchProfileBodySchema(variable), {
  id: ProfileRecordIdV1Schema,
  name: z.string().check(z.minLength(1), z.maxLength(MAX_SESSION_PRESET_NAME_LENGTH)),
  extraEnvironmentVariables: z._default(z.array(variable), []),
  envVarRequirements: z.optional(z.array(EnvVarRequirementSchema)),
});

export const StoredLaunchProfileV2Schema = lazyZodSchema(() => buildStoredLaunchProfileBodySchema(EnvironmentVariableSchema));
export const StoredLaunchProfileActionBodyV1Schema = lazyZodSchema(() => buildStoredLaunchProfileBodySchema(ProfileActionEnvironmentVariableV1Schema));

// Normalize persisted predecessor content before validation, keeping every field
// available for callers that require the closed sharing schema.
export function normalizeRetainedLaunchProfileVersion(raw: unknown): unknown {
  return raw && typeof raw === 'object' && !Array.isArray(raw) && 'v' in raw && raw.v === 2
    ? { ...raw, v: SESSION_PRESET_BODY_VERSION }
    : raw;
}

defineStoredReadProjection(StoredLaunchProfileV2Schema, () => z.pipe(
  z.transform(normalizeRetainedLaunchProfileVersion), createStoredReadSchema(buildStoredLaunchProfileBodySchema(EnvironmentVariableSchema)),
));

export function validateLaunchProfileV2ReservedEnvironment(
  profile: LaunchProfileEnvironmentDeclaration,
  reservedEnvironmentVariableNames: ReadonlySet<string>,
): void {
  const reserved = readReservedLaunchProfileNames(profile, reservedEnvironmentVariableNames);
  for (const entry of profile.extraEnvironmentVariables) {
    if (reserved.has(entry.name)) {
      throw new Error(`Profile environment variable ${entry.name} is reserved by the selected agent runtime`);
    }
  }
  for (const requirement of profile.envVarRequirements ?? []) {
    if (reserved.has(requirement.name)) {
      throw new Error(`Profile environment requirement ${requirement.name} is reserved by the selected agent runtime`);
    }
  }
}
