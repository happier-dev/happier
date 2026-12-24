import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { MACHINE_SECURITY_INSPECT_ACTION_ID_V1 } from '../../actions/specs/machineConnectionActionIdsV1.js';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '../adminAccessActionIdsV1.js';
import { MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '../managed/actionIdsV1.js';
import { MACHINE_REBOOT_ACTION_IDS } from '../rebootActionIdsV1.js';
import { LOCAL_SERVICE_PUBLIC_PREVIEW_REVOKE_ACTION_ID_V1 } from '../../actions/actionIds.js';
import { DEPLOYMENT_DOMAINS_REMOVE_ACTION_ID_V1 } from '../../deployments/deploymentActionIdsV1.js';
import { DeploymentDomainRemoveInputV1Schema } from '../../deployments/deploymentDomainV1.js';
import { DaemonLocalServicePublicPreviewRevokeRequestV1Schema } from '../../local/services/public/v1.js';
import { MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1 } from '../reachability/actionIdsV1.js';
import { MACHINE_AGENT_ISOLATION_ACTION_IDS } from '../../actions/specs/machine/agentIsolationActionIdsV1.js';
import { SSH_HARDENING_RECIPE_REF_V1 } from '../setup/machineRecipeReferenceV1.js';
import { MachineSetupUpdatesObservationV1Schema } from '../setup/machineSetupObservationV1.js';
import { MachineSetupObservationReasonV1Schema } from '../setup/machineSetupObservationReasonV1.js';

const id = () => z.string().check(z.trim(), z.minLength(1));
const count = () => z.number().check(z.int(), z.nonnegative());
const band = () => z.enum(['A', 'B', 'C', 'D', 'F']);
const target = () => z.strictObject({ machineId: id() });
const grade = () => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('graded'), band: band() }),
  z.strictObject({ kind: z.literal('incomplete'), lowerBand: band(), upperBand: band() }),
  z.strictObject({ kind: z.literal('no_applicable_evidence') }),
]);
const routeRepairs = () => [
  z.strictObject({ actionId: z.literal(LOCAL_SERVICE_PUBLIC_PREVIEW_REVOKE_ACTION_ID_V1),
    target: DaemonLocalServicePublicPreviewRevokeRequestV1Schema }),
  z.strictObject({ actionId: z.literal(DEPLOYMENT_DOMAINS_REMOVE_ACTION_ID_V1),
    target: z.extend(z.pick(DeploymentDomainRemoveInputV1Schema, {
      environmentId: true, domainId: true, expectedRevision: true, expectedDomainRevision: true,
    }), { machineId: id() }) }),
] as const;
const routeRepair = () => z.discriminatedUnion('actionId', routeRepairs());
export type MachineSecurityRouteRepairV1 = z.infer<ReturnType<typeof routeRepair>>;
const repair = () => z.discriminatedUnion('actionId', [
  z.strictObject({ actionId: z.literal(MACHINE_SETUP_PLAN_ACTION_ID_V1), target: target(),
    inputHints: z.union([
      z.strictObject({ scope: z.enum(['security', 'all']) }),
      z.strictObject({ recipe: z.strictObject({ pluginId: z.literal(SSH_HARDENING_RECIPE_REF_V1.pluginId),
        recipeId: z.literal(SSH_HARDENING_RECIPE_REF_V1.recipeId), revision: z.literal(SSH_HARDENING_RECIPE_REF_V1.revision) }) }),
    ]) }),
  z.strictObject({ actionId: z.literal(MACHINE_REBOOT_ACTION_IDS[0]), target: target() }),
  z.strictObject({ actionId: z.literal(MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1), target: target() }),
  z.strictObject({ actionId: z.literal(MACHINE_AGENT_ISOLATION_ACTION_IDS[1]), target: target() }),
  ...routeRepairs(),
]);
const check = () => z.enum(['sshRootCredential', 'sshPassword', 'privateExposure', 'firewall', 'isolation', 'osUpdates', 'rebootRequired']);
const evidence = () => z.strictObject({
  pendingAll: z.optional(count()), pendingSecurity: z.optional(count()), rebootNeeded: z.optional(z.boolean()),
});
const unreadReason = () => z.union([
  z.enum(MachineSetupObservationReasonV1Schema.options.filter(reason => reason !== 'required_fact_unavailable')),
  z.enum([
    'ssh_reachability_unobserved', 'private_routes_unobserved', 'firewall_unobserved', 'isolation_unobserved',
    'ssh_policy_unobserved', 'private_routes_restricted', 'public_addresses_not_included', 'local_admin_api_containment_unavailable',
    'updates_unsupported', 'updates_observation_unavailable', 'security_updates_unclassified', 'reboot_status_unreported',
  ]),
]);
const recovery = () => z.strictObject({
  actionId: z.enum([MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1, MACHINE_SECURITY_INSPECT_ACTION_ID_V1]),
  target: target(),
});

export const MachineSecurityInspectInputV1Schema = lazyZodSchema(() => z.strictObject({
  machineId: id(), serverId: z.optional(id()),
  /** Reuse the owner's settled fact after an update operation has published it. */
  observation: z.optional(z.literal('settled')),
}));

export const MachineSecurityInspectResultV1Schema = lazyZodSchema(() => z.strictObject({
  grade: grade(),
  rows: z.array(z.discriminatedUnion('state', [
    z.strictObject({
      check: check(), state: z.literal('unread'), reason: unreadReason(), evidence: z.optional(evidence()),
      repair: z.optional(z.never()), recovery: z.optional(recovery()),
    }),
    z.strictObject({
      check: check(), state: z.enum(['pass', 'fail', 'inapplicable']),
      reason: z.optional(z.union([MachineSetupObservationReasonV1Schema,
        z.enum(['no_network_ingress', 'no_reachable_ssh_listener', 'no_agent_sessions', 'local_admin_api_accessible'])])),
      evidence: z.optional(evidence()), repair: z.optional(repair()),
      risk: z.optional(z.enum(['direct', 'gap', 'maintenance'])),
    }),
  ])),
  updates: MachineSetupUpdatesObservationV1Schema,
}));

export type MachineSecurityInspectResultV1 = z.infer<typeof MachineSecurityInspectResultV1Schema>;
