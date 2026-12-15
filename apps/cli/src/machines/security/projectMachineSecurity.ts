import type { MachineSecurityInspectResultV1, MachineSecurityRouteRepairV1 } from '@happier-dev/protocol/machines/security/machineSecurityInspectV1';
import { MACHINE_SECURITY_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/adminAccessActionIdsV1';
import { MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MACHINE_REBOOT_ACTION_IDS } from '@happier-dev/protocol/machines/rebootActionIdsV1';
import { MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/reachability/actionIdsV1';
import { MACHINE_AGENT_ISOLATION_ACTION_IDS } from '@happier-dev/protocol/actions/specs/machine/agentIsolationActionIdsV1';
import { SSH_HARDENING_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import type { NativeMachineSecurityObservation } from './observeNativeMachineSecurity';

type Projection = MachineSecurityInspectResultV1;
type Row = Projection['rows'][number];
type UnreadRow = Extract<Row, { state: 'unread' }>;
type Observation = Readonly<{ row: Row; family: string; minimum: number; maximum: number }>;
type Unread = Readonly<{ kind: 'unread'; reason: UnreadRow['reason'] }>;

export type MachineSecurityRouteRepair = MachineSecurityRouteRepairV1;
export type MachineSecurityPrivateRoutes = Readonly<{
  routes: readonly (Readonly<{ kind: 'gated' | 'publicApplication' | 'restricted' }>
    | Readonly<{ kind: 'unrestricted'; repair?: MachineSecurityRouteRepair }>)[];
  coverage: 'complete' | 'unread';
}>;

export type MachineSecurityHostObservation = NativeMachineSecurityObservation;

export type MachineSecurityIsolationObservation = Readonly<{ kind: 'effective' | 'not_applicable' }>
  | Readonly<{ kind: 'ineffective'; reason?: 'local_admin_api_accessible' }>
  | Unread;

function band(penalty: number) {
  switch (penalty) {
    case 0: return 'A';
    case 1: return 'B';
    case 2: return 'C';
    case 3: return 'D';
    default: return 'F';
  }
}

function grade(observations: readonly Observation[]): Projection['grade'] {
  const families = new Map<string, { minimum: number; maximum: number }>();
  for (const { row, family, minimum, maximum } of observations) {
    if (row.state === 'inapplicable') continue;
    const prior = families.get(family);
    families.set(family, {
      minimum: Math.max(minimum, prior?.minimum ?? 0),
      maximum: Math.max(maximum, prior?.maximum ?? 0),
    });
  }
  if (!families.size) return { kind: 'no_applicable_evidence' };
  let minimum = 0;
  let maximum = 0;
  for (const bounds of families.values()) {
    minimum += bounds.minimum;
    maximum += bounds.maximum;
  }
  const lowerBand = band(minimum);
  const upperBand = band(maximum);
  return lowerBand === upperBand ? { kind: 'graded', band: lowerBand } : { kind: 'incomplete', lowerBand, upperBand };
}

function unread(check: Row['check'], family: string, maximum: number, reason: UnreadRow['reason'],
  details?: Pick<UnreadRow, 'evidence' | 'recovery'>): Observation {
  return { row: { check, state: 'unread', reason, ...details }, family, minimum: 0, maximum };
}

const riskByPenalty = { 4: 'direct', 2: 'gap', 1: 'maintenance' } as const satisfies Record<number, NonNullable<Exclude<Row, UnreadRow>['risk']>>;
type Penalty = 0 | keyof typeof riskByPenalty;

function checked(check: Row['check'], family: string, penalty: Penalty,
  details?: Pick<Exclude<Row, UnreadRow>, 'evidence' | 'repair' | 'reason'>): Observation {
  const row: Row = penalty === 0
    ? { check, state: 'pass', ...details }
    : { check, state: 'fail', risk: riskByPenalty[penalty], ...details };
  return { row, family, minimum: penalty, maximum: penalty };
}

function inapplicable(check: Row['check'], reason: NonNullable<Exclude<Row, UnreadRow>['reason']>): Observation {
  return { row: { check, state: 'inapplicable', reason }, family: check, minimum: 0, maximum: 0 };
}

export function projectMachineSecurity(params: Readonly<{
  machineId: string;
  canManage: boolean;
  updates: Projection['updates'];
  host?: MachineSecurityHostObservation;
  isolation?: MachineSecurityIsolationObservation;
  privateRoutes?: MachineSecurityPrivateRoutes;
}>): Projection {
  const { updates, machineId, canManage, host, isolation, privateRoutes } = params;
  const target = { machineId };
  const adminRecovery = (reason: UnreadRow['reason']) =>
    canManage && (reason === 'needs_admin_to_check' || reason === 'admin_access_unavailable')
      ? { recovery: { actionId: MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1, target } } : undefined;
  const fresh = updates.status === 'satisfied' || updates.status === 'drifted';
  const pendingAll = fresh ? updates.pendingAll : undefined;
  const pendingSecurity = fresh ? updates.pendingSecurity : undefined;
  const rebootNeeded = fresh ? updates.rebootNeeded : undefined;
  const packageCounts = {
    ...(pendingAll === undefined ? {} : { pendingAll }),
    ...(pendingSecurity === undefined ? {} : { pendingSecurity }),
  };
  const maintenance = (check: Row['check'], penalty: Penalty, evidence: Row['evidence'], repair?: Row['repair']) =>
    checked(check, check, penalty, { evidence, ...(repair && canManage ? { repair } : {}) });
  const missingUpdateFact = (check: 'osUpdates' | 'rebootRequired', maximum: number): Observation => {
    const reason = fresh
      ? check === 'osUpdates' ? 'security_updates_unclassified' : 'reboot_status_unreported'
      : updates.status === 'unsupported' ? 'updates_unsupported'
        : updates.reason && updates.reason !== 'required_fact_unavailable' ? updates.reason : 'updates_observation_unavailable';
    const needsAdmin = reason === 'needs_admin_to_check' || reason === 'admin_access_unavailable';
    const retryable = reason === 'package_manager_busy' || reason === 'updates_observation_unavailable';
    const actionId = needsAdmin && canManage ? MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1
      : retryable ? MACHINE_SECURITY_INSPECT_ACTION_ID_V1 : undefined;
    return unread(check, check, maximum, reason, {
      ...(check === 'osUpdates' && pendingAll !== undefined ? { evidence: packageCounts } : {}),
      ...(actionId ? { recovery: { actionId, target } } : {}),
    });
  };
  let update: Observation;
  if (pendingSecurity !== undefined && pendingSecurity > 0) {
    update = maintenance('osUpdates', 2, packageCounts, {
      actionId: MACHINE_SETUP_PLAN_ACTION_ID_V1, target, inputHints: { scope: 'security' },
    });
  } else if (pendingSecurity === 0 || pendingAll === 0) {
    update = maintenance('osUpdates', 0, packageCounts);
  } else {
    update = missingUpdateFact('osUpdates', 2);
  }
  const reboot = rebootNeeded === undefined ? missingUpdateFact('rebootRequired', 1)
    : maintenance('rebootRequired', rebootNeeded ? 1 : 0, { rebootNeeded },
      rebootNeeded ? { actionId: MACHINE_REBOOT_ACTION_IDS[0], target } : undefined);
  const ssh = host?.kind === 'observed' ? host.ssh : host;
  const sshCheck = (check: 'sshRootCredential' | 'sshPassword', weight: Exclude<Penalty, 0>, allowed: boolean | null | undefined) => {
    if (ssh?.kind === 'no_reachable_listener') return inapplicable(check, 'no_reachable_ssh_listener');
    if (allowed == null) {
      const reason = ssh?.kind === 'unread' ? ssh.reason : ssh?.kind === 'observed' ? 'ssh_policy_unobserved' : 'ssh_reachability_unobserved';
      return unread(check, 'ssh', weight, reason, adminRecovery(reason));
    }
    return checked(check, 'ssh', allowed ? weight : 0, allowed && canManage ? { repair: {
      actionId: MACHINE_SETUP_PLAN_ACTION_ID_V1, target, inputHints: { recipe: SSH_HARDENING_RECIPE_REF_V1 },
    } } : undefined);
  };
  const unrestricted = privateRoutes?.routes.flatMap(route => route.kind === 'unrestricted' ? [route] : []) ?? [];
  const restricted = privateRoutes?.routes.some(route => route.kind === 'restricted');
  const scoped = privateRoutes?.coverage === 'complete' && !restricted;
  const exposure = unrestricted.map(route => checked('privateExposure', 'privateExposure', 4,
    canManage && route.repair ? { repair: route.repair } : undefined));
  if (!scoped) exposure.push(unread('privateExposure', 'privateExposure', 4,
    restricted ? 'private_routes_restricted' : 'private_routes_unobserved'));
  else if (exposure.length === 0) exposure.push(checked('privateExposure', 'privateExposure', 0));

  const hasPublicRoute = unrestricted.length > 0 || privateRoutes?.routes.some(route => route.kind === 'publicApplication');
  const firewall = host?.kind === 'observed' ? host.firewall : host;
  const firewallCheck = (): Observation => {
    if (host?.kind === 'observed' && !host.nonLoopbackListener && scoped && !hasPublicRoute) {
      return inapplicable('firewall', 'no_network_ingress');
    }
    if (!firewall || firewall.kind === 'unread' || (!hasPublicRoute && (host?.kind !== 'observed' || !host.nonLoopbackListener))) {
      const reason = firewall?.kind === 'unread' && firewall.reason !== 'ssh_reachability_unobserved'
        ? firewall.reason : 'firewall_unobserved';
      return unread('firewall', 'firewall', 2, reason, adminRecovery(reason));
    }
    return checked('firewall', 'firewall', firewall.kind === 'ineffective' ? 2 : 0,
      firewall.kind === 'ineffective' && canManage ? { repair: { actionId: MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1, target } } : undefined);
  };

  const isolationCheck = (): Observation => {
    if (!isolation || isolation.kind === 'unread') return unread('isolation', 'isolation', 2, isolation?.reason ?? 'isolation_unobserved');
    if (isolation.kind === 'not_applicable') return inapplicable('isolation', 'no_agent_sessions');
    if (isolation.kind === 'ineffective' && isolation.reason) return checked('isolation', 'isolation', 2, { reason: isolation.reason });
    return checked('isolation', 'isolation', isolation.kind === 'ineffective' ? 2 : 0,
      isolation.kind === 'ineffective' && canManage ? { repair: { actionId: MACHINE_AGENT_ISOLATION_ACTION_IDS[1], target } } : undefined);
  };

  const flags = ssh?.kind === 'observed' ? ssh : undefined;
  const observations = [sshCheck('sshRootCredential', 4, flags?.rootCredentialAllowed), sshCheck('sshPassword', 2, flags?.passwordAllowed),
    ...exposure, firewallCheck(), isolationCheck(), update, reboot];
  return { updates, grade: grade(observations), rows: observations.map(({ row }) => row) };
}
