import type { MachineElevationMissingProgramV1 } from '@happier-dev/protocol/machines/adminAccessV1';
import type { MachineAgentIsolationStatusV1 } from '@happier-dev/protocol/machines/agentIsolationV1';

import { t } from '@/text';

/** The package that brings each program, by the name Linux distributions share. */
const PROGRAM_PACKAGES = { getfacl: 'acl', setfacl: 'acl', git: 'git' } as const satisfies Record<MachineElevationMissingProgramV1, string>;

/** Which packages to install when native setup stopped on missing programs; null when none is missing. */
export function describeMissingMachinePrograms(programs: readonly MachineElevationMissingProgramV1[] | undefined): string | null {
  const packages = [...new Set(programs?.map((program) => PROGRAM_PACKAGES[program]))];
  return packages.length > 0 ? t('errors.machineProgramsMissing', { count: packages.length, packages: packages.join(', ') }) : null;
}

/** `workspacePath` is the folder the readiness check stopped on, where the owner's answer names it. */
export function describeAgentIsolationUnavailable(status: Extract<MachineAgentIsolationStatusV1, { kind: 'unavailable' }>, workspacePath?: string): string {
  if (workspacePath && status.code === 'workspace_not_ready') return t('errors.machineIsolationWorkspaceUnavailable', { path: workspacePath });
  const missing = describeMissingMachinePrograms(status.setup?.failure?.missingPrograms);
  if (missing) return missing;
  if (status.code === 'local_admin_api_accessible' && status.prerequisite?.requiredFact === 'tailscale_local_admin_api') {
    return t('machines.sharing.fallback.tailscaleSocketReachable');
  }
  if (status.prerequisite?.reason === 'native_effect_pending' &&
      status.prerequisite.requiredFact === 'daemon_group_refresh' && status.prerequisite.detail) {
    return status.prerequisite.detail;
  }
  if (status.prerequisite?.reason === 'required_fact_unavailable') return status.prerequisite.remedy;
  if (status.probeFailure?.check === 'sudo_password') return t('machines.sharing.fallback.sudoPasswordRequired');
  return t(`machines.sharing.fallback.prerequisites.${status.code}`);
}
