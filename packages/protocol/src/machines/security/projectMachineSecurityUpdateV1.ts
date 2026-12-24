import type { MachineSecurityInspectResultV1 } from './machineSecurityInspectV1.js';
import { MACHINE_SECURITY_INSPECT_ACTION_ID_V1 } from '../../actions/specs/machineConnectionActionIdsV1.js';
import { MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1 } from '../adminAccessActionIdsV1.js';
import { MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '../managed/actionIdsV1.js';
import { MACHINE_REBOOT_ACTION_IDS } from '../rebootActionIdsV1.js';

type Row = MachineSecurityInspectResultV1['rows'][number];

/** Shared classification of the native update facts, including the action that can recover an unread fact. */
export function projectMachineSecurityUpdateV1(
  check: 'osUpdates' | 'rebootRequired',
  updates: MachineSecurityInspectResultV1['updates'] | null,
  options: Readonly<{ machineId?: string; canManage: boolean }>,
): Row {
  const fresh = updates?.status === 'satisfied' || updates?.status === 'drifted';
  const pendingAll = fresh ? updates.pendingAll : undefined;
  const pendingSecurity = fresh ? updates.pendingSecurity : undefined;
  // The restart marker is read on its own; only the waiting packages need the lists.
  const rebootNeeded = fresh || updates?.reason === 'package_lists_missing' ? updates.rebootNeeded : undefined;
  const target = options.machineId ? { machineId: options.machineId } : undefined;
  const packageCounts = {
    ...(pendingAll === undefined ? {} : { pendingAll }),
    ...(pendingSecurity === undefined ? {} : { pendingSecurity }),
  };
  if (check === 'osUpdates') {
    if (pendingSecurity !== undefined && pendingSecurity > 0) return {
      check, state: 'fail', risk: 'gap', evidence: packageCounts,
      ...(options.canManage && target ? { repair: {
        actionId: MACHINE_SETUP_PLAN_ACTION_ID_V1, target, inputHints: { scope: 'security' as const },
      } } : {}),
    };
    if (pendingSecurity === 0 || pendingAll === 0) return { check, state: 'pass', evidence: packageCounts };
  } else if (rebootNeeded !== undefined) {
    return {
      check, state: rebootNeeded ? 'fail' : 'pass', evidence: { rebootNeeded },
      ...(rebootNeeded ? { risk: 'maintenance' as const } : {}),
      ...(rebootNeeded && options.canManage && target ? { repair: { actionId: MACHINE_REBOOT_ACTION_IDS[0], target } } : {}),
    };
  }
  // An outdated tool can be known while the operating system's own answer is missing: then its reason is the one to name.
  const reason = fresh && !updates.reason
    ? check === 'osUpdates' ? 'security_updates_unclassified' : 'reboot_status_unreported'
    : updates?.status === 'unsupported' ? 'updates_unsupported'
      : updates?.reason && updates.reason !== 'required_fact_unavailable' ? updates.reason : 'updates_observation_unavailable';
  const needsAdmin = reason === 'needs_admin_to_check' || reason === 'admin_access_unavailable';
  const retryable = reason === 'package_manager_busy' || reason === 'package_lists_missing'
    || reason === 'updates_observation_unavailable';
  const actionId = needsAdmin && options.canManage ? MACHINE_ADMIN_ACCESS_SET_ACTION_ID_V1
    : retryable ? MACHINE_SECURITY_INSPECT_ACTION_ID_V1 : undefined;
  return {
    check, state: 'unread', reason,
    ...(check === 'osUpdates' && pendingAll !== undefined ? { evidence: packageCounts } : {}),
    ...(actionId && target ? { recovery: { actionId, target } } : {}),
  };
}
