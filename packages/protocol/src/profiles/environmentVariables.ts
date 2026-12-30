import { lazyDefinition, lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

const ENVIRONMENT_VARIABLE_NAME_REGEX = /^[A-Z_][A-Z0-9_]*$/;

/** A variable with such a name is a secret unless the person marked it otherwise. */
export const SECRET_ENVIRONMENT_VARIABLE_NAME_PATTERN = /TOKEN|KEY|SECRET|AUTH|PASS|PASSWORD|COOKIE/i;

export const EnvironmentVariableSchema = lazyZodSchema(() => z.strictObject({
  name: z.string().check(z.regex(ENVIRONMENT_VARIABLE_NAME_REGEX, 'Invalid environment variable name')),
  value: z.string(),
  // User override:
  // - true: force secret handling in UI (and hint daemon)
  // - false: force non-secret handling in UI (unless daemon enforces)
  // - undefined: auto classification
  isSecret: z.optional(z.boolean()),
}));

export type EnvironmentVariable = z.infer<typeof EnvironmentVariableSchema>;

export const WITHHELD_PROFILE_ENVIRONMENT_VALUE = Object.freeze({ kind: 'withheld' as const });

/** Only Action I/O can carry a withheld value. Stored and executable profiles require strings. */
export const ProfileActionEnvironmentVariableV1Schema = lazyZodSchema(() => z.strictObject({
  ...EnvironmentVariableSchema.shape,
  value: z.union([EnvironmentVariableSchema.shape.value,
    z.strictObject({ kind: z.literal(WITHHELD_PROFILE_ENVIRONMENT_VALUE.kind) })]),
}));
export type ProfileActionEnvironmentVariableV1 = z.infer<typeof ProfileActionEnvironmentVariableV1Schema>;

const RequiredEnvironmentVariableKindSchema = lazyZodSchema(() => z.enum(['secret', 'config']));

export const EnvVarRequirementSchema = lazyZodSchema(() => z.strictObject({
  name: z.string().check(z.regex(ENVIRONMENT_VARIABLE_NAME_REGEX, 'Invalid environment variable name')),
  kind: z._default(RequiredEnvironmentVariableKindSchema, 'secret'),
  // Required=true blocks session creation when unsatisfied.
  // Required=false is “optional” (still useful for vault binding, but does not block).
  required: z._default(z.boolean(), true),
}));

export type EnvVarRequirement = z.infer<typeof EnvVarRequirementSchema>;
/** The same defaulting, value-free requirement parser, composable by feature protocols. */
export const EnvVarRequirementV1ProtocolSchema = lazyDefinition(() => projectZodProtocolSchema(EnvVarRequirementSchema));
