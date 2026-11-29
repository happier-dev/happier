import type { MachineSecurityInspectResultV1 } from '@happier-dev/protocol/machines/security/machineSecurityInspectV1';
import { MACHINE_SECURITY_INSPECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/adminAccessActionIdsV1';
import { MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { MACHINE_REBOOT_ACTION_IDS } from '@happier-dev/protocol/machines/rebootActionIdsV1';

type Projection = MachineSecurityInspectResultV1;
type Row = Projection['rows'][number];
type UnreadRow = Extract<Row, { state: 'unread' }>;
type Observation = Readonly<{ row: Row; family: string; minimum: number; maximum: number }>;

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

export function projectMachineSecurity(params: Readonly<{
  machineId: string;
  canManage: boolean;
  updates: Projection['updates'];
}>): Projection {
  const { updates, machineId, canManage } = params;
  const target = { machineId };
  const fresh = updates.status === 'satisfied' || updates.status === 'drifted';
  const pendingAll = fresh ? updates.pendingAll : undefined;
  const pendingSecurity = fresh ? updates.pendingSecurity : undefined;
  const rebootNeeded = fresh ? updates.rebootNeeded : undefined;
  const packageCounts = {
    ...(pendingAll === undefined ? {} : { pendingAll }),
    ...(pendingSecurity === undefined ? {} : { pendingSecurity }),
  };
  const maintenance = (check: Row['check'], penalty: number, evidence: Row['evidence'],
    repair?: Row['repair']): Observation => ({
    family: check, minimum: penalty, maximum: penalty,
    row: { check, state: penalty > 0 ? 'fail' : 'pass', evidence, ...(repair && canManage ? { repair } : {}) },
  });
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
    : maintenance('rebootRequired', Number(rebootNeeded), { rebootNeeded },
      rebootNeeded ? { actionId: MACHINE_REBOOT_ACTION_IDS[0], target } : undefined);
  // U4 replaces these gaps with the local owners' settled observations.
  // A deferred control's applicability is still unknown on the enrolled Machine.
  const observations = [
    unread('sshRootCredential', 'ssh', 4, 'ssh_reachability_unobserved'),
    unread('sshPassword', 'ssh', 2, 'ssh_reachability_unobserved'),
    unread('privateExposure', 'privateExposure', 4, 'private_routes_unobserved'),
    unread('firewall', 'firewall', 2, 'firewall_unobserved'),
    unread('isolation', 'isolation', 2, 'isolation_unobserved'),
    update, reboot,
  ];
  return { updates, grade: grade(observations), rows: observations.map(({ row }) => row) };
}
