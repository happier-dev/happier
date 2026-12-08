import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { SESSION_PERMISSION_MODES } from '../../sessions/metadata/sessionPermissionModes.js';

const SessionAgentSpawnPermissionCeilingV1Schema = lazyZodSchema(() => z._default(z.nullable(z
  .enum(SESSION_PERMISSION_MODES)), null));

export const MachineReachV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('any') }),
  z.strictObject({ kind: z.literal('own_machine') }),
  z.strictObject({ kind: z.literal('machines'), machineIds: z.array(z.string().check(z.minLength(1))) }),
]));
export type MachineReachV1 = z.infer<typeof MachineReachV1Schema>;

// Matching 0.3 components evolve together; the reader below migrates stored 0.2 data.
export const SessionAgentSpawnPolicyV1StrictSchema = lazyZodSchema(() => z.strictObject({
  v: z._default(z.literal(1), 1),
  allowCustomDirectory: z._default(z.boolean(), true),
  machineReach: z._default(MachineReachV1Schema, { kind: 'any' }),
  machineReachByMachineId: z._default(z.record(z.string(), MachineReachV1Schema), {}),
  allowBackendTargetOverride: z._default(z.boolean(), true),
  allowModelOverride: z._default(z.boolean(), true),
  allowPermissionModeOverride: z._default(z.boolean(), true),
  allowAgentModeOverride: z._default(z.boolean(), true),
  allowConfigOptionOverrides: z._default(z.boolean(), true),
  allowProfileOverride: z._default(z.boolean(), true),
  allowEnvironmentVariables: z._default(z.boolean(), true),
  allowConnectedServicesOverride: z._default(z.boolean(), true),
  /** Released key; governs the complete skill and MCP session selection. */
  allowMcpSelectionOverride: z._default(z.boolean(), true),
  allowTranscriptStorageOverride: z._default(z.boolean(), true),
  permissionCeiling: SessionAgentSpawnPermissionCeilingV1Schema,
}));

/** Migrate durable 0.2 records without relaxing validation of their other fields. */
export function migrateLegacySessionAgentSpawnPolicyV1(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const record = { ...raw } as Record<string, unknown>;
  if (Object.hasOwn(record, 'allowCrossMachine')
    && (record.allowCrossMachine === undefined || typeof record.allowCrossMachine === 'boolean')) {
    if (record.machineReach === undefined) {
      record.machineReach = { kind: record.allowCrossMachine === false ? 'own_machine' : 'any' };
    }
    delete record.allowCrossMachine;
  }
  return record;
}

// Recover each malformed field through its own default; never erase other
// restrictions because one field is invalid or a newer writer added a key.
export const SessionAgentSpawnPolicyV1Schema = lazyZodSchema(() => (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform((raw) => {
  const migrated = migrateLegacySessionAgentSpawnPolicyV1(raw);
  const record = migrated && typeof migrated === 'object' && !Array.isArray(migrated)
    ? migrated as Record<string, unknown> : {};
  return Object.fromEntries(Object.entries(SessionAgentSpawnPolicyV1StrictSchema.shape).map(([key, schema]) => [
    key, schema.safeParse(record[key]).success ? record[key] : undefined,
  ]));
}), (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: undefined }) as z.ZodMiniObject<T['shape'], z.core.$strip>)(SessionAgentSpawnPolicyV1StrictSchema)));

export type SessionAgentSpawnPolicyV1 = z.infer<typeof SessionAgentSpawnPolicyV1Schema>;

export const DEFAULT_SESSION_AGENT_SPAWN_POLICY_V1: SessionAgentSpawnPolicyV1 =
  SessionAgentSpawnPolicyV1Schema.parse({});

export type SessionAgentStartOverridesV1 = Readonly<{
  customDirectory?: boolean;
  backendTarget?: boolean;
  modelSelection?: boolean;
  permissionMode?: boolean;
  agentModeId?: boolean;
  configOptions?: boolean;
  profileId?: boolean;
  environmentVariables?: boolean;
  connectedServices?: boolean;
  capabilitySelection?: boolean;
  transcriptStorage?: boolean;
  requiredPermissionMode?: unknown;
}>;
