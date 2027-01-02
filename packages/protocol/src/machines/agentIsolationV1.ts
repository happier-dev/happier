import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { MachineElevatedNotAppliedResultV1Schema } from './adminAccessV1.js';
import { readMachineMetadataFieldV1, type MachineMetadataFieldDefinitionV1 } from './machineMetadataFieldV1.js';

const id = z.string().check(z.trim(), z.minLength(1));
const version = z.number().check(z.int(), z.nonnegative());

export const MachineAgentIsolationPolicyV1Schema = lazyZodSchema(() => z.strictObject({ enabled: z.boolean(),
  memberProvisioning: z.optional(z.literal('linuxUsersV1')) }));
export type MachineAgentIsolationPolicyV1 = z.infer<typeof MachineAgentIsolationPolicyV1Schema>;
/** Desired execution placement shared by host dispatch and grant disclosure.
 * This grants no requester authority and does not claim native readiness. */
export function resolveMachineAgentExecutionPlacementV1(input: Readonly<{
  policy: MachineAgentIsolationPolicyV1;
  platform: string;
}>): 'daemon' | 'sharedAgent' | 'member' {
  if (!input.policy.enabled) return 'daemon';
  return input.platform === 'linux' && input.policy.memberProvisioning === 'linuxUsersV1' ? 'member' : 'sharedAgent';
}

/** linuxUsersV1 gives each separated member its own workspace at `<root>/<sha256 hex>`, apart from its home.
 * Provisioning creates it there and display reads it back as a place, never as the member digest. */
export const MACHINE_MEMBER_WORKSPACES_ROOT_V1 = '/srv/happier/members';
const MEMBER_WORKSPACE_PATH_V1 = new RegExp(`^${MACHINE_MEMBER_WORKSPACES_ROOT_V1}/[0-9a-f]{64}(?:/+(.*))?$`);
/** The path below a member workspace root (`''` at the root itself), or null for any other path. */
export function readMachineMemberWorkspaceRelativePathV1(path: string): string | null {
  const match = MEMBER_WORKSPACE_PATH_V1.exec(path);
  return match ? (match[1] ?? '').replace(/\/+$/, '') : null;
}

/** linuxUsersV1 gives each separated member its own home at `<root>/<sha256 hex>`. Display reads it back as home. */
export const MACHINE_MEMBER_HOMES_ROOT_V1 = '/var/lib/happier/members';
const MEMBER_HOME_PATH_V1 = new RegExp(`^${MACHINE_MEMBER_HOMES_ROOT_V1}/[0-9a-f]{64}(?:/+(.*))?$`);
/** The path below a member home root (`''` at the root itself), or null for any other path. */
export function readMachineMemberHomeRelativePathV1(path: string): string | null {
  const match = MEMBER_HOME_PATH_V1.exec(path);
  return match ? (match[1] ?? '').replace(/\/+$/, '') : null;
}

export const MachineAgentIsolationPolicyV1StoredSchema = createStoredReadSchema(MachineAgentIsolationPolicyV1Schema);
export const agentIsolationMetadataFieldV1 = {
  field: 'agentIsolation', storedSchema: MachineAgentIsolationPolicyV1StoredSchema,
  defaultValue: (): MachineAgentIsolationPolicyV1 => ({ enabled: false }),
  equal: (left: MachineAgentIsolationPolicyV1, right: MachineAgentIsolationPolicyV1) => left.enabled === right.enabled
    && left.memberProvisioning === right.memberProvisioning,
} satisfies MachineMetadataFieldDefinitionV1<MachineAgentIsolationPolicyV1>;
export function readMachineAgentIsolationPolicyV1(metadata: unknown) {
  return readMachineMetadataFieldV1(metadata, agentIsolationMetadataFieldV1);
}

/** Host-selected identity and fixed probe result only; native output and launch material never cross this boundary. */
export const MachineAgentIsolationProbeFailureV1Schema = lazyZodSchema(() => {
  const common = {
    check: z.enum(['uid', 'home', 'user', 'groups', 'umask', 'managed_payload', 'agent_payload',
      'root_sudo', 'docker_socket', 'private_path', 'mcp_authentication', 'mcp_anonymous', 'workspace', 'launch',
      // sudo itself asked for a password: Happier's own rule is not the one in effect.
      'sudo_password', 'output']),
    identity: z.strictObject({ username: id, uid: z.number().check(z.int(), z.positive()),
      gid: z.number().check(z.int(), z.positive()), home: id, cwd: id }),
  };
  return z.union([z.strictObject({ ...common, exitCode: z.number().check(z.int(), z.nonnegative()) }),
    z.strictObject({ ...common, transportError: z.enum(['spawn_failed', 'signalled', 'execution_failed']) })]);
});
export type MachineAgentIsolationProbeFailureV1 = z.infer<typeof MachineAgentIsolationProbeFailureV1Schema>;

export const MachineAgentIsolationUnavailableStatusV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('unavailable'),
  code: z.enum(['unsupported_platform', 'sudo_unavailable', 'sudoers_invalid', 'agent_user_missing',
    'workspace_not_ready', 'payload_not_accessible', 'workspace_ancestor_not_traversable',
    'agent_launch_kind_unavailable', 'provisioning_unavailable', 'launch_probe_failed',
    'mcp_socket_access_unavailable', 'local_admin_api_accessible', 'local_admin_api_containment_unavailable',
    'metadata_unavailable']),
  probeFailure: z.optional(MachineAgentIsolationProbeFailureV1Schema),
  // Publish only the prerequisite cause, without native recovery payloads.
  setup: z.optional(z.pick(MachineElevatedNotAppliedResultV1Schema, { outcome: true, reasonCode: true, failure: true })),
  // Preparation can stop before native CHECK has a setup result to report.
  prerequisite: z.optional(z.union([z.strictObject({ reason: z.literal('required_fact_unavailable'),
    requiredFact: z.enum(['session_inventory', 'daemon_identity', 'workspace_census', 'workspace_paths']),
    remedy: id,
  }), z.strictObject({ reason: z.literal('native_effect_pending'), requiredFact: id,
    detail: z.optional(id), path: z.optional(id), remedy: z.literal('machines.agentIsolation.preview'),
  })])),
}));
export const MachineAgentIsolationStatusV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('effective'), platform: z.literal('linux'), agentUser: z.literal('happier-agent') }),
  z.strictObject({ kind: z.literal('disabled') }),
  z.strictObject({ kind: z.literal('enable_required'), reason: z.literal('existing_machine_workspace_migration') }),
  z.strictObject({ kind: z.literal('applying'), phase: z.enum(['account', 'sudoers', 'workspace', 'runtime_replacement']) }),
  MachineAgentIsolationUnavailableStatusV1Schema,
]));
export type MachineAgentIsolationStatusV1 = z.infer<typeof MachineAgentIsolationStatusV1Schema>;

const AgentIsolationRetirementEffectV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ stepId: id, kind: id, target: id, observation: z.enum(['present', 'absent', 'unknown']),
    action: z.enum(['remove', 'none']) }),
  z.strictObject({ stepId: id, kind: id, target: id, observation: z.enum(['present', 'unknown']), action: z.literal('retain'),
    reasonCode: z.enum(['ownership_unproven', 'authored_data', 'shared_resource', 'prior_value_unknown',
      'foreign_effect_conflict', 'native_check_unavailable']), remedy: id }),
]));
const AgentIsolationRetirementResultV1Schema = lazyZodSchema(() => z.strictObject({
  removed: z.array(id), retained: z.array(AgentIsolationRetirementEffectV1Schema),
}));

export const AgentIsolationEffectPlanV1Schema = lazyZodSchema(() => z.strictObject({
  memberProvisioning: z.optional(z.literal('linuxUsersV1')),
  roots: z.array(z.strictObject({ rootId: id, path: id,
    changes: z.array(z.enum(['group', 'setgid', 'mode', 'gitShared', 'safeDirectory'])) })),
  ancestorAcls: z.array(z.strictObject({ path: id, add: z.literal('x') })),
  sessionsToReplace: version, requiresAdmin: z.boolean(), planDigest: id,
  retirement: z.optional(z.array(AgentIsolationRetirementEffectV1Schema)),
}));
export type AgentIsolationEffectPlanV1 = z.infer<typeof AgentIsolationEffectPlanV1Schema>;
const previewInput = { serverId: z.optional(id), machineId: id, enabled: z.boolean(),
  memberProvisioning: z.optional(z.literal('linuxUsersV1')) };
/** Own readiness is a read result, never global launch or provisioning authority. */
export const MachineAgentIsolationStatusInputV1Schema = lazyZodSchema(() => z.strictObject({ serverId: z.optional(id), machineId: id }));
export type MachineAgentIsolationStatusInputV1 = z.infer<typeof MachineAgentIsolationStatusInputV1Schema>;
const MachineAgentIsolationMemberEffectiveStatusV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('effective'), platform: z.literal('linux'),
}));
/** Action results may qualify one member; the persisted launch proof remains global. */
const MachineAgentIsolationResultStatusV1Schema = lazyZodSchema(() => z.union([
  MachineAgentIsolationStatusV1Schema, MachineAgentIsolationMemberEffectiveStatusV1Schema,
]));
const MachineAgentIsolationOwnDirectoriesV1Schema = lazyZodSchema(() => z.strictObject({ home: id, workspace: id }));
export const MachineAgentIsolationOwnStatusV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ protection: z.literal('shared_user'), status: z.strictObject({
    kind: z.literal('effective'), platform: z.literal('linux'), agentUser: z.literal('happier-agent'),
  }) }),
  z.strictObject({ protection: z.literal('member_separated'), status: MachineAgentIsolationMemberEffectiveStatusV1Schema,
    directories: z.optional(MachineAgentIsolationOwnDirectoriesV1Schema) }),
  z.strictObject({ protection: z.literal('setup_pending'), status: z.strictObject({ kind: z.literal('member_not_prepared') }),
    directories: z.optional(MachineAgentIsolationOwnDirectoriesV1Schema) }),
  z.strictObject({ protection: z.literal('setup_pending'), status: z.union([
    z.strictObject({ kind: z.literal('disabled') }),
    z.strictObject({ kind: z.literal('enable_required'), reason: z.literal('existing_machine_workspace_migration') }),
    z.strictObject({ kind: z.literal('applying'), phase: z.enum(['account', 'sudoers', 'workspace', 'runtime_replacement']) }),
  ]) }),
  z.strictObject({ protection: z.literal('unavailable'), status: MachineAgentIsolationUnavailableStatusV1Schema }),
  z.strictObject({ protection: z.literal('trusted_administrator'), status: MachineAgentIsolationStatusV1Schema }),
]));
export type MachineAgentIsolationOwnStatusV1 = z.infer<typeof MachineAgentIsolationOwnStatusV1Schema>;
export const MachineAgentIsolationPreviewInputV1Schema = lazyZodSchema(() => z.strictObject(previewInput));
export type MachineAgentIsolationPreviewInputV1 = z.infer<typeof MachineAgentIsolationPreviewInputV1Schema>;
export const MachineAgentIsolationReadyPreviewV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('ready'), plan: AgentIsolationEffectPlanV1Schema, policy: MachineAgentIsolationPolicyV1Schema,
  metadataVersion: version, status: MachineAgentIsolationResultStatusV1Schema,
  // Private manager response for a failed Workspace readiness probe.
  workspacePath: z.optional(id),
}));
export const MachineAgentIsolationPreviewResultV1Schema = lazyZodSchema(() => z.union([
  MachineAgentIsolationReadyPreviewV1Schema,
  z.strictObject({ kind: z.literal('unavailable'), status: MachineAgentIsolationUnavailableStatusV1Schema,
    // Private manager preview only: never published in Machine status or own-status.
    workspaceFailure: z.optional(z.strictObject({ workspaceId: id, path: id, code: id })),
    setup: z.optional(MachineElevatedNotAppliedResultV1Schema) }),
]));
export type MachineAgentIsolationPreviewResultV1 = z.infer<typeof MachineAgentIsolationPreviewResultV1Schema>;
/** The Machine state and controller failure expose the same closed prerequisite cause. */
export function projectMachineAgentIsolationUnavailableStatusV1(
  preview: Extract<MachineAgentIsolationPreviewResultV1, { kind: 'unavailable' }>,
): Extract<MachineAgentIsolationStatusV1, { kind: 'unavailable' }> {
  return { ...preview.status, ...(preview.setup ? { setup: {
    outcome: preview.setup.outcome, reasonCode: preview.setup.reasonCode,
    ...(preview.setup.failure ? { failure: preview.setup.failure } : {}),
  } } : {}) };
}
export const MachineAgentIsolationSetInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...previewInput, expectedMetadataVersion: version, expectedPolicy: MachineAgentIsolationPolicyV1Schema, expectedPlanDigest: id,
}));
export type MachineAgentIsolationSetInputV1 = z.infer<typeof MachineAgentIsolationSetInputV1Schema>;
export const MachineAgentIsolationSetResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ kind: z.literal('accepted'), operationId: id, metadataVersion: version, status: MachineAgentIsolationResultStatusV1Schema,
    workspacePath: z.optional(id), retirement: z.optional(AgentIsolationRetirementResultV1Schema) }),
  z.strictObject({ kind: z.literal('unchanged'), metadataVersion: version, status: MachineAgentIsolationResultStatusV1Schema,
    retirement: z.optional(AgentIsolationRetirementResultV1Schema) }),
  z.strictObject({ kind: z.literal('plan_changed'), current: MachineAgentIsolationReadyPreviewV1Schema,
    operationId: z.optional(id) }),
  z.strictObject({ kind: z.literal('conflict'), policy: MachineAgentIsolationPolicyV1Schema, metadataVersion: version }),
  z.strictObject({ kind: z.literal('failed'), operationId: z.optional(id),
    code: z.enum(['cancelled', 'denied', 'locked', 'invalid', 'unavailable', 'outcome_unknown']),
    setup: z.optional(MachineElevatedNotAppliedResultV1Schema),
    status: z.optional(MachineAgentIsolationUnavailableStatusV1Schema) }),
]));
export type MachineAgentIsolationSetResultV1 = z.infer<typeof MachineAgentIsolationSetResultV1Schema>;
