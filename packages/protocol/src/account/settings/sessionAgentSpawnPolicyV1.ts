import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { SESSION_PERMISSION_MODES } from '../../sessions/metadata/sessionPermissionModes.js';

export const WorkDepthLimitV1Schema = lazyZodSchema(() => z.nullable(z.number().check(z.int(), z.nonnegative())));

const SessionAgentSpawnPermissionCeilingV1Schema = lazyZodSchema(() => z._default(z.nullable(z
  .enum(SESSION_PERMISSION_MODES)), null));

export const MachineReachV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('any') }),
  z.strictObject({ kind: z.literal('own_machine') }),
  z.strictObject({ kind: z.literal('machines'), machineIds: z.array(z.string().check(z.minLength(1))) }),
]));
export type MachineReachV1 = z.infer<typeof MachineReachV1Schema>;

export const ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1 = 'account.machineDriveReach.get' as const;
export const ACCOUNT_MACHINE_DRIVE_REACH_SET_ACTION_ID_V1 = 'account.machineDriveReach.set' as const;
export const MACHINE_DRIVE_REACH_GET_ACTION_ID_V1 = 'machines.driveReach.get' as const;
export const MACHINE_DRIVE_REACH_SET_ACTION_ID_V1 = 'machines.driveReach.set' as const;

export const ACCOUNT_MACHINE_DRIVE_REACH_PATH_V1 = '/v1/account/machine-drive-reach';
export const CALLER_MACHINE_DRIVE_REACH_PATH_V1 = '/v1/machines/self/drive-reach';
export const MACHINE_DRIVE_REACH_PATH_V1 = '/v1/machines/:machineId/drive-reach';

export function bindMachineDriveReachPathV1(machineId: string): string {
  return MACHINE_DRIVE_REACH_PATH_V1.replace(':machineId', encodeURIComponent(machineId));
}

const trimmedMachineId = () => z.string().check(z.trim(), z.minLength(1));

export const MachineDriveReachWriteV1Schema = lazyZodSchema(() => z.strictObject({
  rule: z.nullable(MachineReachV1Schema),
}));
export const MachineDriveReachReadV1Schema = lazyZodSchema(() => z.strictObject({
  rule: MachineReachV1Schema,
  override: z.nullable(MachineReachV1Schema),
}));

export const MachineDriveReachMachineReadV1Schema = lazyZodSchema(() => z.strictObject({
  ...MachineDriveReachReadV1Schema.shape,
  accountDefault: MachineReachV1Schema,
}));
export const MachineDriveReachAccountWriteV1Schema = lazyZodSchema(() => z.strictObject({
  ...MachineDriveReachWriteV1Schema.shape,
  ifUnset: z.optional(z.literal(true)),
}));

export const MachineDriveReachGetInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: trimmedMachineId(),
}));
export type MachineDriveReachGetInputV1 = z.infer<typeof MachineDriveReachGetInputV1Schema>;

export const MachineDriveReachSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: trimmedMachineId(),
  ...MachineDriveReachWriteV1Schema.shape,
}));
export type MachineDriveReachSetInputV1 = z.infer<typeof MachineDriveReachSetInputV1Schema>;

export const AccountMachineDriveReachGetInputV1Schema = lazyZodSchema(() => z.strictObject({}));
export type AccountMachineDriveReachGetInputV1 = z.infer<typeof AccountMachineDriveReachGetInputV1Schema>;

export const MachineDriveReachFailureV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.enum(['not_found', 'present_user_required']),
}));
export type MachineDriveReachFailureV1 = z.infer<typeof MachineDriveReachFailureV1Schema>;

export const MachineReachDenialDetailsV1Schema = lazyZodSchema(() => z.strictObject({
  rule: MachineReachV1Schema,
  /** The caller's terminal sign-in belongs to no registered computer, so a limit can't be matched to it. */
  unregisteredComputer: z.optional(z.literal(true)),
}));
export type MachineReachDenialDetailsV1 = z.infer<typeof MachineReachDenialDetailsV1Schema>;

export function readMachineReachDenialDetailsV1(
  rule: MachineReachV1,
  callerMachineId: string | null,
  targetMachineId: string | null,
): MachineReachDenialDetailsV1 | null {
  if (rule.kind === 'any') return null;
  if (targetMachineId !== null && (rule.kind === 'own_machine'
    ? targetMachineId === callerMachineId : rule.machineIds.includes(targetMachineId))) return null;
  return { rule };
}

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
