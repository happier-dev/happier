import * as z from '../../zodRuntimePolicy.js';
import { lazyDefinition } from '../../lazyZodSchema.js';
import { MachineAdministratorUsernameV1Schema, MachineAdminAccessFieldV1, type MachineAdminAccessV1, type MachineAdminAccessMutationV1 } from '../adminAccessV1.js';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '../adminAccessActionIdsV1.js';
import { MACHINE_AGENT_ISOLATION_SET_ACTION_ID_V1 } from '../../actions/specs/machine/agentIsolationActionIdsV1.js';
import { agentIsolationMetadataFieldV1, type MachineAgentIsolationPolicyV1, type MachineAgentIsolationPreviewInputV1, type MachineAgentIsolationSetInputV1 } from '../agentIsolationV1.js';

export { MANAGED_MACHINE_CREATION_CHILD_ACTION_IDS_V1 } from './actionIdsV1.js';

/** A member enrolling their own Account uses requester approval; the custodian uses ordinary host approval. */
export function readManagedMachineRequesterEnrollmentAccountIdV1(row: Readonly<{
  custodianAccountId: string; enrollmentAccountId?: string;
}>): string | undefined {
  const accountId = row.enrollmentAccountId ?? row.custodianAccountId;
  return accountId === row.custodianAccountId ? undefined : accountId;
}

/** Reviewed creation intent; credentials never belong to this retained value. */
export const ManagedMachineEnrollmentIdentityV1Schema = lazyDefinition(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('dedicatedDaemonUser'), username: z.literal('happier'), serviceMode: z.literal('user'),
    role: z.enum(['server', 'deployTarget']), adminAccessAtCreation: z.enum(['preauthorized', 'ask', 'none']),
    administrator: z.optional(z.strictObject({ username: MachineAdministratorUsernameV1Schema })),
  }).check(z.superRefine((value, context) => {
    if (value.adminAccessAtCreation === 'ask' && !value.administrator) {
      context.addIssue({ code: 'custom', path: ['administrator'], message: 'Ask requires a named administrator.' });
    }
  })),
  z.strictObject({ kind: z.literal('existingUser'), role: z.enum(['personal', 'adopted']) }),
  z.strictObject({ kind: z.literal('guestProcess'), role: z.literal('sandbox') }),
]));
export type ManagedMachineEnrollmentIdentityV1 = z.infer<typeof ManagedMachineEnrollmentIdentityV1Schema>;

/** How a new Linux server runs Happier unless its creator chose otherwise. */
export const MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 = { kind: 'dedicatedDaemonUser', username: 'happier', serviceMode: 'user',
  role: 'server', adminAccessAtCreation: 'preauthorized' } as const satisfies ManagedMachineEnrollmentIdentityV1;

/** Personal/adopted enrollment leaves the incumbent missing-field/off policy alone. */
export function resolveManagedMachineEnrollmentAgentIsolationV1(identity: ManagedMachineEnrollmentIdentityV1 | undefined): MachineAgentIsolationPolicyV1 | null {
  return identity?.kind === 'dedicatedDaemonUser' ? { enabled: true, memberProvisioning: 'linuxUsersV1' } : null;
}

/** Creation can only request its reviewed enablement; the field owner preserves stored off. */
export function matchesManagedMachineEnrollmentAgentIsolationV1(target: Readonly<{
  homeId: string; machineId: string; enrollmentIdentity?: ManagedMachineEnrollmentIdentityV1;
}>, request: MachineAgentIsolationPreviewInputV1 | MachineAgentIsolationSetInputV1): boolean {
  const policy = resolveManagedMachineEnrollmentAgentIsolationV1(target.enrollmentIdentity);
  return policy !== null && request.machineId === target.machineId
    && (request.serverId === undefined || request.serverId === target.homeId)
    && agentIsolationMetadataFieldV1.equal(request, policy);
}

/** Creation policy comes from the immutable reviewed intent, never the carrier. */
export function resolveManagedMachineEnrollmentAdminAccessV1(identity: ManagedMachineEnrollmentIdentityV1 | undefined): MachineAdminAccessV1 | null {
  if (identity?.kind !== 'dedicatedDaemonUser') return null;
  return identity.adminAccessAtCreation === 'ask'
    ? { version: 1, mode: 'ask', administratorUsername: identity.administrator!.username }
    : { version: 1, mode: identity.adminAccessAtCreation };
}

/** Creation steps that give nobody access: separating Agents on the new computer, and recording None. Creating it answers them. */
export function isManagedMachineEnrollmentStepWithoutAccessV1(actionId: string, identity: ManagedMachineEnrollmentIdentityV1 | undefined): boolean {
  return identity?.kind === 'dedicatedDaemonUser' && (actionId === MACHINE_AGENT_ISOLATION_SET_ACTION_ID_V1
    || actionId === MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 && identity.adminAccessAtCreation === 'none');
}

/** The creation child can only record its reviewed policy over the initial None. */
export function matchesManagedMachineEnrollmentAdminAccessV1(target: Readonly<{
  homeId: string; machineId: string; enrollmentIdentity?: ManagedMachineEnrollmentIdentityV1;
}>, request: MachineAdminAccessMutationV1 & Readonly<{ serverId?: string; machineId: string }>): boolean {
  const policy = resolveManagedMachineEnrollmentAdminAccessV1(target.enrollmentIdentity);
  return policy !== null && request.machineId === target.machineId
    && (request.serverId === undefined || request.serverId === target.homeId)
    && (request.comparison === 'initial' || request.comparison === 'field') && request.expectedAdminAccess.mode === 'none'
    && MachineAdminAccessFieldV1.equal(policy, request.adminAccess);
}
