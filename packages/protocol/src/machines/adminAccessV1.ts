import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { MachineSetupObservationReasonV1Schema } from './setup/machineSetupObservationReasonV1.js';
import { getMachineMetadataFieldV1, mutateMachineMetadataFieldV1, readMachineMetadataFieldV1,
  type MachineMetadataFieldDefinitionV1, type MachineMetadataFieldPortV1 } from './machineMetadataFieldV1.js';

/** The separately authenticated administrator, never root or the locked daemon. */
export const MachineAdministratorUsernameV1Schema = lazyZodSchema(() => z.string().check(
  z.minLength(1), z.regex(/^[a-zA-Z_][a-zA-Z0-9_.-]*[$]?$/),
  z.refine(value => !['root', 'happier'].includes(value.toLowerCase()), 'Use a non-root administrator account'),
));

export const MachineAdminAccessV1Schema = lazyZodSchema(() => z.discriminatedUnion('mode', [
  z.strictObject({ version: z.literal(1), mode: z.literal('none') }),
  z.strictObject({ version: z.literal(1), mode: z.literal('ask'), administratorUsername: MachineAdministratorUsernameV1Schema }),
  z.strictObject({ version: z.literal(1), mode: z.literal('preauthorized') }),
]));
export type MachineAdminAccessV1 = z.infer<typeof MachineAdminAccessV1Schema>;

/** Nonsecret attendance question; its answer remains in live-only Action custody. */
export const MachineSudoPasswordPromptV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('sudo.password'), adminUsername: MachineAdministratorUsernameV1Schema,
}));
export type MachineSudoPasswordPromptV1 = z.infer<typeof MachineSudoPasswordPromptV1Schema>;

export const MachineTailscaledOperatorObservationV1Schema = lazyZodSchema(() => z.strictObject({
  authorization: z.enum(['allowed', 'denied', 'unavailable', 'unknown']),
}));
const MachineGroupMembershipObservationV1Schema = lazyZodSchema(() => z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('current') }),
  z.strictObject({ state: z.literal('pendingRestart'),
    addedGroups: z.array(z.string().check(z.minLength(1))),
    removedGroups: z.array(z.string().check(z.minLength(1))),
  }),
  z.strictObject({ state: z.literal('unknown') }),
]));
export const MachineAdminAccessObservationV1Schema = lazyZodSchema(() => z.strictObject({
  version: z.literal(1), observedAt: z.number().check(z.int(), z.nonnegative()),
  daemonUid: z.nullable(z.number().check(z.int(), z.nonnegative())),
  daemonUsername: z.nullable(z.string().check(z.minLength(1))),
  /** Absent historical evidence and null observations both mean unknown. */
  daemonPrimaryGroup: z.optional(z.nullable(z.string().check(z.regex(/^[a-z_][a-z0-9_.-]*[$]?$/i)))),
  /** Native account facts, never inferred from the account name. Missing historical evidence is unknown. */
  daemonAccount: z.optional(z.strictObject({ passwordLocked: z.nullable(z.boolean()), loginShell: z.nullable(z.string()) })),
  daemonService: z.optional(z.strictObject({ mode: z.nullable(z.enum(['system', 'user'])),
    /** Configured automatic boot without signing in: enabled unit and, for user scope, linger. Other unit states are unknown. */
    startsAtBoot: z.nullable(z.boolean()) })),
  daemonIdentity: z.enum(['root', 'nonRoot', 'unknown']),
  rootEquivalentGroups: z.nullable(z.array(z.string().check(z.minLength(1)))),
  /** AM-8: account-only additions and still-held process-only removals await restart. */
  groupMembership: z.optional(MachineGroupMembershipObservationV1Schema),
  passwordlessSudoToRoot: z.enum(['allowed', 'denied', 'unavailable', 'unknown']),
  managedDropIn: z.enum(['absent', 'valid', 'invalid', 'unknown']),
  tailscaledOperator: MachineTailscaledOperatorObservationV1Schema,
  reasonCode: z.optional(z.enum(['sudoUnavailable', 'dropInInvalid', 'needs_admin_to_check',
    'platformUnsupported', 'daemonRunningAsRoot', 'observationFailed'])),
}));
export type MachineAdminAccessObservationV1 = z.infer<typeof MachineAdminAccessObservationV1Schema>;

/** Missing historical operator evidence is unknown, never a denial or a grant. */
export const StoredMachineAdminAccessObservationV1Schema = lazyZodSchema(() => z.extend(
  createStoredReadSchema(MachineAdminAccessObservationV1Schema), {
    tailscaledOperator: z._default(createStoredReadSchema(MachineTailscaledOperatorObservationV1Schema),
      { authorization: 'unknown' }),
    groupMembership: z._default(createStoredReadSchema(MachineGroupMembershipObservationV1Schema),
      { state: 'unknown' }),
  },
));

/** Nonsecret native recovery material captured by the firewall owner before its first mutation. */
const MachineFirewallRecoveryFileV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('absent') }),
  z.strictObject({ kind: z.literal('file'), content: z.string() }),
]));
export const MachineFirewallRecoveryV1Schema = lazyZodSchema(() => z.strictObject({
  rules: MachineFirewallRecoveryFileV1Schema,
  unit: MachineFirewallRecoveryFileV1Schema,
  table: z.nullable(z.string()),
  boot: z.strictObject({ present: z.boolean(), enabled: z.boolean(), running: z.boolean() }),
  restore: z.optional(z.strictObject({ capturedAt: z.string(), commands: z.array(z.string()) })),
}));
export type MachineFirewallRecoveryV1 = z.infer<typeof MachineFirewallRecoveryV1Schema>;

/** Present only when the same native owner has verified restoration of its captured state. */
export const MachineFirewallRestorationV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.literal('verified'), recovery: MachineFirewallRecoveryV1Schema,
}));
export type MachineFirewallRestorationV1 = z.infer<typeof MachineFirewallRestorationV1Schema>;

/** Closed diagnostics only: private native output never enters retained results. */
const MachineElevationFailureKindV1Schema = lazyZodSchema(() => z.enum([
  'native_protocol_invalid', 'native_check_unavailable', 'native_check_unsupported', 'native_effect_failed',
]));
const MachineElevationMissingProgramV1Schema = lazyZodSchema(() => z.enum(['getfacl', 'setfacl', 'git']));
export type MachineElevationMissingProgramV1 = z.infer<typeof MachineElevationMissingProgramV1Schema>;
export const MachineElevationFailureV1Schema = lazyZodSchema(() => z.strictObject({
  kind: MachineElevationFailureKindV1Schema,
  reason: z.optional(MachineSetupObservationReasonV1Schema),
  stepId: z.optional(z.string().check(z.minLength(1))),
  phase: z.optional(z.enum(['check', 'apply'])),
  requiredFact: z.optional(z.string().check(z.minLength(1))),
  remedy: z.optional(z.string().check(z.minLength(1))),
  missingPrograms: z.optional(z.array(MachineElevationMissingProgramV1Schema).check(z.minLength(1))),
  nativeCommand: z.optional(z.strictObject({
    command: z.literal('apt-get'), phase: z.enum(['update', 'install']),
    exitCode: z.nullable(z.number().check(z.int())),
    category: z.enum(['package_manager_busy', 'package_unavailable', 'package_configuration_failed', 'command_failed']),
  })),
}));
export type MachineElevationFailureV1 = z.infer<typeof MachineElevationFailureV1Schema>;

/** Nonsecret guidance from the target daemon's passwordless elevation observation. */
const MachinePreauthorizationIssueV1Schema = lazyZodSchema(() => z.strictObject({
  cause: z.enum(['sudo_denied', 'sudo_unavailable', 'sudo_unknown']),
  remedy: z.optional(z.strictObject({
    kind: z.literal('console'),
    where: z.literal('target_machine_console'),
    command: z.string().check(z.minLength(1)),
    sudoersRule: z.string().check(z.minLength(1)),
  })),
}));
export type MachinePreauthorizationIssueV1 = z.infer<typeof MachinePreauthorizationIssueV1Schema>;

export const MachineElevatedNotAppliedResultV1Schema = lazyZodSchema(() =>
  z.strictObject({ outcome: z.literal('not_applied'), reasonCode: z.union([z.enum(['mode_none', 'not_preauthorized',
    'denied', 'platform_unsupported', 'plan_stale', 'cancelled', 'managed_cli_unavailable']), MachineElevationFailureKindV1Schema]),
    failure: z.optional(MachineElevationFailureV1Schema),
    preauthorizationIssue: z.optional(MachinePreauthorizationIssueV1Schema),
    recovery: z.optional(z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('install_managed_cli'), executablePath: z.string().check(z.minLength(1)) }),
      z.strictObject({ kind: z.literal('configure_admin_access'), mode: z.literal('preauthorized') }),
    ])),
    restoration: z.optional(MachineFirewallRestorationV1Schema) }));
export type MachineElevatedNotAppliedResultV1 = z.infer<typeof MachineElevatedNotAppliedResultV1Schema>;

export const MachineElevatedResultV1Schema = lazyZodSchema(() => z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('applied'), observation: MachineAdminAccessObservationV1Schema }),
  MachineElevatedNotAppliedResultV1Schema,
  z.strictObject({ outcome: z.literal('needs_attendance'), operationId: z.string().check(z.minLength(1)),
    prompt: MachineSudoPasswordPromptV1Schema }),
  z.strictObject({ outcome: z.literal('outcome_unknown'), failure: z.optional(MachineElevationFailureV1Schema), restoration: z.optional(MachineFirewallRestorationV1Schema) }),
]));
export type MachineElevatedResultV1 = z.infer<typeof MachineElevatedResultV1Schema>;

export const MachineAdminAccessInspectResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ observation: MachineAdminAccessObservationV1Schema,
    preauthorizationIssue: z.optional(MachinePreauthorizationIssueV1Schema),
    checkedAt: z.number().check(z.int(), z.nonnegative()),
    adminAccess: MachineAdminAccessV1Schema,
    metadataVersion: z.number().check(z.int(), z.nonnegative()) }),
  z.strictObject({ status: z.enum(['locked', 'invalid', 'unavailable']) }),
]));
export type MachineAdminAccessInspectResultV1 = z.infer<typeof MachineAdminAccessInspectResultV1Schema>;

export const MachineAdminAccessMutationResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ status: z.enum(['applied', 'satisfied', 'unchanged']), policy: MachineAdminAccessV1Schema,
    metadataVersion: z.number().check(z.int(), z.nonnegative()), effect: z.optional(MachineElevatedResultV1Schema),
    preauthorizationIssue: z.optional(MachinePreauthorizationIssueV1Schema),
    observation: z.optional(MachineAdminAccessObservationV1Schema) }),
  z.strictObject({ status: z.literal('conflict'), policy: MachineAdminAccessV1Schema,
    metadataVersion: z.number().check(z.int(), z.nonnegative()) }),
  z.strictObject({ status: z.enum(['outcomeUnknown', 'cancelled', 'locked', 'invalid', 'unavailable']) }),
]));
export type MachineAdminAccessMutationResultV1 = z.infer<typeof MachineAdminAccessMutationResultV1Schema>;

export const MachineAdminAccessMutationV1Schema = lazyZodSchema(() => z.strictObject({
  expectedMetadataVersion: z.number().check(z.int(), z.nonnegative()),
  expectedAdminAccess: MachineAdminAccessV1Schema, adminAccess: MachineAdminAccessV1Schema,
  comparison: z.enum(['field', 'revision', 'initial']),
}));
export type MachineAdminAccessMutationV1 = z.infer<typeof MachineAdminAccessMutationV1Schema>;

export const MachineAdminAccessFieldV1: MachineMetadataFieldDefinitionV1<MachineAdminAccessV1> = {
  field: 'adminAccess', storedSchema: MachineAdminAccessV1Schema,
  defaultValue: () => ({ version: 1, mode: 'none' }),
  equal: (left, right) => left.mode === right.mode
    && (left.mode !== 'ask' || right.mode === 'ask' && left.administratorUsername === right.administratorUsername),
};
export function readMachineAdminAccessV1(metadata: unknown) {
  return readMachineMetadataFieldV1(metadata, MachineAdminAccessFieldV1);
}
export function getMachineAdminAccessV1(port: MachineMetadataFieldPortV1) {
  return getMachineMetadataFieldV1(port, MachineAdminAccessFieldV1);
}
export async function mutateMachineAdminAccessV1(input: unknown, port: MachineMetadataFieldPortV1,
  options?: Readonly<{ signal?: AbortSignal; initializeIfAbsent?: boolean }>) {
  const parsed = MachineAdminAccessMutationV1Schema.safeParse(input);
  if (!parsed.success) return { status: 'invalid' as const };
  const { expectedAdminAccess, adminAccess, expectedMetadataVersion, comparison } = parsed.data;
  if (comparison === 'initial' && !options?.initializeIfAbsent) return { status: 'invalid' as const };
  return mutateMachineMetadataFieldV1({ expectedMetadataVersion, comparison: comparison === 'initial' ? 'field' : comparison,
    expectedPolicy: expectedAdminAccess, policy: adminAccess },
    port, MachineAdminAccessFieldV1, { signal: options?.signal,
      ...(options?.initializeIfAbsent ? { seed: { field: MachineAdminAccessFieldV1.field, value: adminAccess } } : {}) });
}
