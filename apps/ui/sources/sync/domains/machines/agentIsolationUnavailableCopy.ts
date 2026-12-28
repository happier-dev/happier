import type { MachineAgentIsolationStatusV1 } from '@happier-dev/protocol/machines/agentIsolationV1';

import { t } from '@/text';

export function describeAgentIsolationUnavailable(status: Extract<MachineAgentIsolationStatusV1, { kind: 'unavailable' }>): string {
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
